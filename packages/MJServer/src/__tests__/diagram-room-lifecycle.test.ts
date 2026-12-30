import { BuildWorkflowSuggestionTargetCanonicalPayload, MergeWorkflowDrafts, ParseStoredWorkflowVisualSuggestion, type WorkflowDraftDocument } from '@memberjunction/workflow-studio-core';
import { createHash } from 'node:crypto';
import { ParseWorkflowDraftContent, ReadWorkflowDraftMap, WriteWorkflowDraftMap } from '@memberjunction/ai-core-plus';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket as WsClient } from 'ws';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine, SlideDeckEngine } from '@memberjunction/core-entities';
import { DocumentToolLibrary, GetArtifactLiveMutationHook } from '@memberjunction/ai-agents';
import { WORKFLOW_DRAFT_MAP, type WorkflowMapValue } from '@memberjunction/ai-core-plus';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { BytesToBase64 } from '@memberjunction/global';
import {
    ARTIFACT_COLLABORATION_WS_PATH,
    ArtifactCollaborationServer,
    YJS_MESSAGE_CONTROL,
    YJS_MESSAGE_PERMISSION_STATUS,
    YJS_MESSAGE_SYNC,
    type CollaborationControlFrame,
} from '../collaboration/ArtifactCollaborationServer.js';
import { InMemoryYjsRoomRelay } from '../collaboration/YjsRoomRelay.js';
import {
    BuildRoomCapabilities,
    COLLAB_SUGGESTIONS_ROOT,
    ValidateIncomingRoomUpdate,
    type ArtifactRoomKind,
} from '../collaboration/artifact-room-kind.js';
import {
    ComputeCanonicalRevisionHash,
    ComputeSuggestionTargetHash,
    DeriveStoredWorkflowCandidate,
    ExecuteServerReviewTransactionOnDoc,
    SERVER_REPAIR_ORIGIN,
    ValidateAndStampSuggestionForRoom,
} from '../collaboration/diagram-room-compaction.js';
import {
    AttachDiagramUndoRowGuard,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_NODES_MAP,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
} from '@memberjunction/artifacts-core';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

class TestDiagramCollaborationServer extends ArtifactCollaborationServer {
    public constructor() {
        super();
    }
}

const DIAGRAM_ARTIFACT_ID = 'aa110000-1111-4111-8111-111111111111';
const ownerUser = Object.assign(new UserInfo(), { ID: '11110000-0000-4000-8000-000000000001', Name: 'Claire Dubois', IsActive: true });
const editorUser = Object.assign(new UserInfo(), { ID: '11110000-0000-4000-8000-000000000002', Name: 'ICF Editor', IsActive: true });
const readOnlyUser = Object.assign(new UserInfo(), { ID: '11110000-0000-4000-8000-000000000003', Name: 'ICF Commenter', IsActive: true });

function makeBaseDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2, ID: 'icf-standards-diagram', Title: 'ICF Raw-Milk Aging Standards', Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Standards', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Main', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            { ID: 'n-evidence', Kind: 'start-end', Label: 'Evidence Register', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
            { ID: 'n-committee', Kind: 'process', Label: 'Committee Review', Position: { X: 80, Y: 180 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-evidence', TargetNodeID: 'n-committee', Label: 'Submit', PageID: 'page-1', LayerID: 'layer-1' }],
        Groups: [],
    };
}

function makeBaseDeckJson(): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Title: 'ICF World Cheese Cup Deck',
        Slides: [
            {
                SlideID: 'slide-1',
                Order: 0,
                Title: 'Opening Remarks',
                Layout: 'title',
                Regions: [{ RegionID: 'reg-1', Kind: 'text', Content: 'Welcome to the ICF Cup.' }],
            },
        ],
    });
}

function makeBaseWorkbookJson(): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Title: 'ICF Scoring Ledger',
        Worksheets: [
            {
                SheetID: 'sheet-1',
                Name: 'Flights',
                Order: 0,
                Cells: { A1: { Value: 'Flight 101' }, B1: { Value: 94 } },
            },
        ],
    });
}

function makeBaseWorkflowJson(withVisuals = false): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Kind: 'Flow',
        Revision: 1,
        Agent: { Name: 'ICF Standards Flow', TypeConfiguration: null },
        Base: {},
        StepsByID: {
            'step-1': { Name: 'Evidence Intake', StepType: 'Human', StartingStep: true },
            'step-2': { Name: 'Panel Sign-Off', StepType: 'Decision', StartingStep: false },
        },
        PathsByID: { 'path-1': { OriginStepID: 'step-1', DestinationStepID: 'step-2', Priority: 0, Sequence: 0 } },
        TriggersByID: {},
        ActionsByID: {},
        PromptsByID: {},
        SubAgentsByID: {},
        Notifications: null,
        FixtureRefsByStepID: {},
        ...(withVisuals
            ? {
                  VisualNodesByID: { 'step-1': { Position: { X: 100, Y: 60 }, Size: { Width: 200, Height: 64 } } },
                  VisualSettings: { Direction: 'TB' },
              }
            : {}),
    });
}

function createInMemoryStorage(
    initialContent: string,
    initialWorkingState?: string,
    initialConfig?: string | null,
    options?: { artifactId?: string; artifactType?: string; failVersionSave?: boolean }
) {
    const artId = options?.artifactId ?? DIAGRAM_ARTIFACT_ID;
    const artType = options?.artifactType ?? 'Diagram';
    let workingState = initialWorkingState;
    const versions: Array<{ ID: string; ArtifactID: string; VersionNumber: number; Content: string; Configuration?: string | null }> = [
        { ID: 'ver-1', ArtifactID: artId, VersionNumber: 1, Content: initialContent, Configuration: initialConfig ?? null },
    ];
    const query = (req: RunViewParams) => {
        if (req.EntityName === 'MJ: Artifacts') return { Success: true, Results: [{ ID: artId, Type: artType, UserID: ownerUser.ID }] };
        if (req.EntityName === 'MJ: Artifact Versions') {
            const latest = versions[versions.length - 1]!;
            if (req.ResultType === 'entity_object') {
                return {
                    Success: true,
                    Results: [
                        {
                            ...latest,
                            LatestResult: { CompleteMessage: options?.failVersionSave ? 'Version save blocked' : '' },
                            async Save() {
                                if (options?.failVersionSave) return false;
                                latest.Configuration = this.Configuration;
                                latest.Content = this.Content;
                                return true;
                            },
                        },
                    ],
                };
            }
            return { Success: true, Results: [latest] };
        }
        return { Success: true, Results: workingState ? [{ ID: 'ws-1', ArtifactID: artId, YjsState: workingState }] : [] };
    };
    const provider: Partial<IMetadataProvider & IRunViewProvider> = {
        RunView: (async (req: RunViewParams) => query(req)) as IRunViewProvider['RunView'],
        RunViews: (async (reqs: RunViewParams[]) => reqs.map(query)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (name: string) => ({
            ID: `ver-${versions.length + 1}`,
            ArtifactID: artId,
            VersionNumber: versions.length + 1,
            Content: '',
            Configuration: null as string | null,
            YjsState: '',
            LatestResult: { CompleteMessage: options?.failVersionSave ? 'Version save blocked' : '' },
            NewRecord() {},
            async LoadFromData() { return true; },
            async Save() {
                if (name === 'MJ: Artifact Versions') {
                    if (options?.failVersionSave) return false;
                    versions.push({ ID: this.ID, ArtifactID: this.ArtifactID || artId, VersionNumber: this.VersionNumber, Content: this.Content, Configuration: this.Configuration });
                } else {
                    workingState = this.YjsState;
                }
                return true;
            },
        })) as IMetadataProvider['GetEntityObject'],
    };
    return { versions, provider: provider as IMetadataProvider };
}

async function connectTicketedYjsClient(
    port: number,
    artifactId: string,
    ticket: string,
    existingDoc?: Y.Doc
): Promise<{
    ws: WsClient;
    doc: Y.Doc;
    controlFrames: CollaborationControlFrame[];
    permissionFrames: Array<{ canRead: boolean; canEdit: boolean; reason?: string }>;
    close: () => Promise<void>;
}> {
    const doc = existingDoc ?? new Y.Doc();
    const controlFrames: CollaborationControlFrame[] = [];
    const permissionFrames: Array<{ canRead: boolean; canEdit: boolean; reason?: string }> = [];
    const ws = new WsClient(
        `ws://127.0.0.1:${port}${ARTIFACT_COLLABORATION_WS_PATH}?artifactId=${encodeURIComponent(artifactId)}&ticket=${encodeURIComponent(ticket)}`
    );

    let syncedOnce = false;
    await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Timed out waiting for WebSocket initial sync')), 5000);
        ws.on('error', (err) => {
            clearTimeout(timer);
            reject(err);
        });
        ws.on('message', (raw: Buffer) => {
            const bytes = new Uint8Array(raw);
            const dec = decoding.createDecoder(bytes);
            const msgType = decoding.readVarUint(dec);
            if (msgType === YJS_MESSAGE_SYNC) {
                const enc = encoding.createEncoder();
                encoding.writeVarUint(enc, YJS_MESSAGE_SYNC);
                const syncType = syncProtocol.readSyncMessage(dec, enc, doc, 'server');
                if (encoding.length(enc) > 1 && ws.readyState === WsClient.OPEN) {
                    ws.send(encoding.toUint8Array(enc));
                }
                if (syncType === syncProtocol.messageYjsSyncStep2 && !syncedOnce) {
                    syncedOnce = true;
                    clearTimeout(timer);
                    resolve();
                }
            } else if (msgType === YJS_MESSAGE_CONTROL) {
                controlFrames.push(JSON.parse(decoding.readVarString(dec)) as CollaborationControlFrame);
            } else if (msgType === YJS_MESSAGE_PERMISSION_STATUS) {
                permissionFrames.push(
                    JSON.parse(decoding.readVarString(dec)) as { canRead: boolean; canEdit: boolean; reason?: string }
                );
            }
        });
        ws.on('open', () => {
            const enc = encoding.createEncoder();
            encoding.writeVarUint(enc, YJS_MESSAGE_SYNC);
            syncProtocol.writeSyncStep1(enc, doc);
            ws.send(encoding.toUint8Array(enc));
        });
    });

    const onLocalUpdate = (update: Uint8Array, origin: unknown) => {
        if (origin === 'server' || ws.readyState !== WsClient.OPEN) return;
        const enc = encoding.createEncoder();
        encoding.writeVarUint(enc, YJS_MESSAGE_SYNC);
        syncProtocol.writeUpdate(enc, update);
        ws.send(encoding.toUint8Array(enc));
    };
    doc.on('update', onLocalUpdate);

    return {
        ws,
        doc,
        controlFrames,
        permissionFrames,
        close: async () => {
            doc.off('update', onLocalUpdate);
            if (ws.readyState === WsClient.OPEN || ws.readyState === WsClient.CONNECTING) {
                await new Promise<void>((resolve) => {
                    ws.once('close', () => resolve());
                    ws.close();
                });
            }
        },
    };
}

describe('PR1-S26: Diagram room lifecycle, ticket capabilities, cold mutation, compaction repair, reconnects, and server review transactions', () => {
    let server: TestDiagramCollaborationServer;
    let httpServer: HttpServer | null = null;

    beforeEach(() => {
        server = new TestDiagramCollaborationServer();
        server.SetTicketHmacSecret('test-icf-diagram-ticket-secret-at-least-32-bytes!!');
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_p, artId, u) => {
            if (u.ID === readOnlyUser.ID) {
                return { ArtifactID: artId, CanRead: true, CanEdit: false, CanDelete: false, CanShare: false, Source: 'DirectShare', Reason: 'Comment-only ICF reviewer' };
            }
            return { ArtifactID: artId, CanRead: true, CanEdit: true, CanDelete: true, CanShare: true, Source: u.ID === ownerUser.ID ? 'Owner' : 'DirectShare', Reason: 'Authorized ICF member' };
        });
    });

    afterEach(async () => {
        await server.Shutdown();
        if (httpServer) {
            await new Promise<void>((resolve) => httpServer!.close(() => resolve()));
            httpServer = null;
        }
        vi.restoreAllMocks();
    });

    it('issues/consumes single-use tickets with leaf RoomKind capabilities and resolves cold dry-run mutation from trusted metadata', async () => {
        const issued = server.IssueTicket({ ArtifactID: DIAGRAM_ARTIFACT_ID, User: ownerUser, RoomKind: 'diagram' });
        expect(issued.RoomKind).toBe('diagram');
        expect(issued.Capabilities?.StructuredRoots).toBe(true);
        expect(issued.Capabilities?.ServerOwnedReview).toBe(true);
        const consumed = await server.ConsumeTicket(issued.Ticket, DIAGRAM_ARTIFACT_ID);
        expect(consumed?.RoomKind).toBe('diagram');
        expect(await server.ConsumeTicket(issued.Ticket, DIAGRAM_ARTIFACT_ID)).toBeNull();

        const db = createInMemoryStorage(ExportDiagramToJson(makeBaseDiagram(), false));
        server.SetMetadataProviderOverride(db.provider);
        const invalidCold = await server.ApplyServerContentMutation(DIAGRAM_ARTIFACT_ID, 'not-a-diagram', ownerUser, false, undefined, { dryRun: true, provider: db.provider });
        expect(invalidCold.Success).toBe(false);
        const validCold = await server.ApplyServerContentMutation(DIAGRAM_ARTIFACT_ID, ExportDiagramToJson(makeBaseDiagram(), false), ownerUser, false, undefined, { dryRun: true, provider: db.provider });
        expect(validCold.Success).toBe(true);
    });

    it('hydrates legacy Y.Text Diagram checkpoint into 7 keyed maps and runs lease-holder compaction repair with server-repair origin', async () => {
        const legacyDoc = new Y.Doc();
        legacyDoc.getText('content').insert(0, ExportDiagramToJson(makeBaseDiagram(), false));
        const legacyB64 = BytesToBase64(Y.encodeStateAsUpdate(legacyDoc));
        legacyDoc.destroy();

        const db = createInMemoryStorage(ExportDiagramToJson(makeBaseDiagram(), false), legacyB64);
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(DIAGRAM_ARTIFACT_ID, ownerUser);
        expect(room!.RoomKind).toBe('diagram');
        expect(room!.Doc.getText('content').length).toBe(0);
        expect(room!.Doc.getMap(DIAGRAM_NODES_MAP).size).toBe(2);

        room!.Doc.transact(() => { room!.Doc.getMap(DIAGRAM_NODES_MAP).delete('n-evidence'); }, 'remote');
        // Inside the undo window, compaction saves clean materialized JSON while retaining raw orphan edges for peer undo (F-1)
        const duringWindow = await server.CompactRoomToArtifactVersion(DIAGRAM_ARTIFACT_ID, ownerUser);
        expect(duringWindow.Saved).toBe(true);
        expect(room!.Doc.getMap('edges').size).toBe(1);
        expect(ImportDiagramFromJson(db.versions[db.versions.length - 1].Content).Edges).toHaveLength(0);

        // Once the undo window elapses, the compaction lease holder cleans up raw orphan rows with server-repair origin
        room!.DiagramRepairEligibleAtMs = Date.now() - 1;
        const origins: unknown[] = [];
        room!.Doc.on('update', (_u, origin) => origins.push(origin));
        const compacted = await server.CompactRoomToArtifactVersion(DIAGRAM_ARTIFACT_ID, ownerUser);
        expect(compacted.Saved).toBe(true);
        expect(origins).toContain(SERVER_REPAIR_ORIGIN);
        expect(room!.Doc.getMap('edges').size).toBe(0);
        expect(ImportDiagramFromJson(db.versions[db.versions.length - 1].Content).Edges).toHaveLength(0);
    });

    it('executes atomic server review transactions: enforces stored target hash, derives edits from stored suggestion, rejects tampered content, skips staleness on reject, and checks Workflow visual-only under lock (F-4)', async () => {
        const baseJson = ExportDiagramToJson(makeBaseDiagram(), false);
        const committeeAnchor = { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-committee' };
        const committeeTargetHash = ComputeSuggestionTargetHash('diagram', baseJson, {
            Anchor: { Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-committee' },
            OriginalSlice: 'Committee Review',
            ProposedReplacement: 'ICF Standards Committee Sign-Off',
        });
        const pendingSuggestions = [
            {
                SuggestionID: 'sugg-icf-1',
                Domain: 'diagram',
                ArtifactID: DIAGRAM_ARTIFACT_ID,
                Anchor: committeeAnchor,
                Status: 'Pending',
                ExpectedRevisionHash: committeeTargetHash,
                OriginalSlice: 'Committee Review',
                ProposedReplacement: 'ICF Standards Committee Sign-Off',
            },
            {
                SuggestionID: 'sugg-icf-stale',
                Domain: 'diagram',
                ArtifactID: DIAGRAM_ARTIFACT_ID,
                Anchor: committeeAnchor,
                Status: 'Pending',
                ExpectedRevisionHash: 'older-stale-target-hash-0000',
                OriginalSlice: 'Committee Review',
                ProposedReplacement: 'Old Rename',
            },
        ];
        const db = createInMemoryStorage(baseJson, undefined, JSON.stringify({ suggestions: pendingSuggestions }));
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(DIAGRAM_ARTIFACT_ID, ownerUser);

        // 1. F-4(1): Passing current doc hash + destructive ProposedContent CANNOT accept a stale suggestion!
        const emptyNodesDiagram = makeBaseDiagram();
        emptyNodesDiagram.Nodes = [];
        emptyNodesDiagram.Edges = [];
        const destructiveJson = ExportDiagramToJson(emptyNodesDiagram, false);
        const staleBypassAttempt = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            SuggestionID: 'sugg-icf-stale',
            Decision: 'accept',
            User: ownerUser,
            ExpectedRevisionHash: ComputeCanonicalRevisionHash('diagram', baseJson),
            ProposedContent: destructiveJson,
        });
        expect(staleBypassAttempt.Success).toBe(false);
        expect(staleBypassAttempt.ErrorCode).toBe('STALE_REVISION');

        // 2. F-4(1)+F-4(3): Passing destructive ProposedContent on a NON-stale suggestion is rejected as INVALID_CONTENT!
        const tamperedContentAttempt = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            SuggestionID: 'sugg-icf-1',
            Decision: 'accept',
            User: ownerUser,
            ProposedContent: destructiveJson,
        });
        expect(tamperedContentAttempt.Success).toBe(false);
        expect(tamperedContentAttempt.ErrorCode).toBe('INVALID_CONTENT');

        // 3. F-4(target hash): Editing an UNRELATED node (`n-evidence`) does NOT stale `sugg-icf-1` (anchored to `n-committee`)!
        room!.Doc.transact(() => {
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-evidence')!.set('Label', 'Evidence Register v2');
        }, 'remote');

        // 4. Simultaneous reviewer race: accept by SuggestionID ALONE (no ProposedContent, no ExpectedRevisionHash!) vs concurrent reject
        const [first, second] = await Promise.all([
            server.ApplyServerReviewTransaction({ ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-1', Decision: 'accept', User: ownerUser }),
            server.ApplyServerReviewTransaction({ ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-1', Decision: 'reject', User: editorUser }),
        ]);
        expect([first, second].filter((r) => r.Success)).toHaveLength(1);
        expect([first, second].filter((r) => !r.Success)[0].ErrorCode).toBe('ALREADY_REVIEWED');
        const postAcceptDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(room!.Doc)!);
        expect(postAcceptDoc.Nodes.find((n) => n.ID === 'n-committee')?.Label).toBe('ICF Standards Committee Sign-Off');
        expect(postAcceptDoc.Nodes.find((n) => n.ID === 'n-evidence')?.Label).toBe('Evidence Register v2');

        // 5. F-4(2): Rejecting `sugg-icf-stale` (stale stored hash + NO caller hash) SUCCEEDS and leaves content untouched!
        const beforeReject = ReconstructDiagramJsonFromCrdt(room!.Doc)!;
        const rejectStaleRes = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            SuggestionID: 'sugg-icf-stale',
            Decision: 'reject',
            User: ownerUser,
            ReviewComment: 'Already superseded.',
        });
        expect(rejectStaleRes.Success).toBe(true);
        expect(rejectStaleRes.Status).toBe('Rejected');
        expect(ReconstructDiagramJsonFromCrdt(room!.Doc)).toBe(beforeReject);

        // 6. F-4(lock-bound Workflow visual-only check): Non-visual Workflow suggestion rejected inside room lock; visual-only accepted by ID alone!
        const wfArtifactId = 'aa110000-1111-4111-8111-222222222222';
        const baseWf = makeBaseWorkflowJson(true);
        const execMutatedWf = JSON.parse(baseWf) as Record<string, unknown>;
        (execMutatedWf['StepsByID'] as Record<string, { Name: string }>)['step-1'].Name = 'Hacked Executable Step';
        const visualPatch = JSON.stringify({ VisualNodesByID: { 'step-1': { Position: { X: 320, Y: 140 }, Size: { Width: 200, Height: 64 } } } });
        const wfExecHash = ComputeSuggestionTargetHash('workflow', baseWf, { ProposedReplacement: JSON.stringify(execMutatedWf) });
        const wfVisHash = ComputeSuggestionTargetHash('workflow', baseWf, { ProposedReplacement: visualPatch });
        const wfSuggestions = [
            { SuggestionID: 'wf-bad-exec', Domain: 'workflow', ArtifactID: wfArtifactId, Status: 'Pending', ExpectedRevisionHash: wfExecHash, ProposedReplacement: JSON.stringify(execMutatedWf) },
            { SuggestionID: 'wf-good-vis', Domain: 'workflow', ArtifactID: wfArtifactId, Status: 'Pending', ExpectedRevisionHash: wfVisHash, ProposedReplacement: visualPatch },
        ];
        const wfDb = createInMemoryStorage(baseWf, undefined, JSON.stringify({ suggestions: wfSuggestions }), { artifactId: wfArtifactId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(wfDb.provider);
        const badWfRes = await server.ApplyServerReviewTransaction({
            ArtifactID: wfArtifactId, SuggestionID: 'wf-bad-exec', Decision: 'accept', User: ownerUser, Provider: wfDb.provider,
        });
        expect(badWfRes.Success).toBe(false);
        expect(badWfRes.ErrorCode).toBe('INVALID_CONTENT');

        const goodWfRes = await server.ApplyServerReviewTransaction({
            ArtifactID: wfArtifactId, SuggestionID: 'wf-good-vis', Decision: 'accept', User: ownerUser, Provider: wfDb.provider,
        });
        expect(goodWfRes.Success).toBe(true);
        expect(goodWfRes.Status).toBe('Accepted');
        expect(JSON.parse(goodWfRes.UpdatedContent!).VisualNodesByID['step-1'].Position).toEqual({ X: 320, Y: 140 });
    });

    it('supports read-only suggestion proposals via ApplyServerSuggestionProposal without reverting concurrent reviews and rolls back on save failure (F-5)', async () => {
        const baseJson = ExportDiagramToJson(makeBaseDiagram(), false);
        const existingPending = {
            SuggestionID: 'sugg-existing-1',
            Domain: 'diagram',
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            Status: 'Pending',
            ExpectedRevisionHash: ComputeSuggestionTargetHash('diagram', baseJson, {
                OriginalSlice: 'Committee Review',
                ProposedReplacement: 'Grand Jury Review',
            }),
            OriginalSlice: 'Committee Review',
            ProposedReplacement: 'Grand Jury Review',
        };
        const db = createInMemoryStorage(baseJson, undefined, JSON.stringify({ suggestions: [existingPending] }));
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(DIAGRAM_ARTIFACT_ID, ownerUser, db.provider);

        // First accept `sugg-existing-1` so live room has it as Accepted
        const accepted = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            SuggestionID: 'sugg-existing-1',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
            SaveVersion: false,
        });
        expect(accepted.Success).toBe(true);

        // Now read-only user (`CanRead: true, CanEdit: false`) proposes a brand-new suggestion!
        const proposalRes = await server.ApplyServerSuggestionProposal({
            ArtifactID: DIAGRAM_ARTIFACT_ID,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-readonly-2',
                Domain: 'diagram',
                ArtifactID: DIAGRAM_ARTIFACT_ID,
                Status: 'Pending',
                AuthorUserID: readOnlyUser.ID,
                OriginalSlice: 'Evidence Register',
                ProposedReplacement: 'ICF Tasting Ledger',
            },
        });
        expect(proposalRes.Success).toBe(true);
        expect(proposalRes.SuggestionID).toBe('sugg-readonly-2');

        // Verify live room has BOTH suggestions AND `sugg-existing-1` STAYED `Accepted` (never reverted to Pending!)
        const liveExisting = JSON.parse(room!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).get('sugg-existing-1')!) as { Status: string };
        const liveProposed = JSON.parse(room!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).get('sugg-readonly-2')!) as { Status: string; AuthorUserID: string };
        expect(liveExisting.Status).toBe('Accepted');
        expect(liveProposed.Status).toBe('Pending');
        expect(liveProposed.AuthorUserID).toBe(readOnlyUser.ID);

        // Verify persistence failure does NOT mutate room Y.Doc or emit any phantom update broadcast!
        const failArtId = 'aa110000-1111-4111-8111-333333333333';
        const failDb = createInMemoryStorage(baseJson, undefined, null, { artifactId: failArtId, failVersionSave: true });
        server.SetMetadataProviderOverride(failDb.provider);
        const failRoom = await server.GetOrCreateRoom(failArtId, ownerUser, failDb.provider);
        let phantomBroadcasts = 0;
        failRoom!.Doc.on('update', () => { phantomBroadcasts++; });
        const failProposal = await server.ApplyServerSuggestionProposal({
            ArtifactID: failArtId,
            User: readOnlyUser,
            Provider: failDb.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-will-rollback',
                Domain: 'diagram',
                ArtifactID: failArtId,
                Status: 'Pending',
                OriginalSlice: 'Evidence Register',
                ProposedReplacement: 'Should Rollback',
            },
        });
        expect(failProposal.Success).toBe(false);
        expect(failRoom!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).has('sugg-will-rollback')).toBe(false);
        expect(phantomBroadcasts).toBe(0);

        // Verify a stale room.BaseConfiguration (Pending) NEVER reverts a persisted Accepted suggestion on DB!
        const staleBaseArtId = 'aa110000-1111-4111-8111-444444444444';
        const persistedAccepted = {
            SuggestionID: 'sugg-already-accepted',
            Domain: 'diagram',
            ArtifactID: staleBaseArtId,
            Status: 'Accepted',
            OriginalSlice: 'Committee Review',
            ProposedReplacement: 'Grand Jury Review',
        };
        const staleDb = createInMemoryStorage(baseJson, undefined, JSON.stringify({ suggestions: [persistedAccepted] }), { artifactId: staleBaseArtId });
        server.SetMetadataProviderOverride(staleDb.provider);
        const staleRoom = await server.GetOrCreateRoom(staleBaseArtId, ownerUser, staleDb.provider);
        staleRoom!.BaseConfiguration = JSON.stringify({
            suggestions: [{ ...persistedAccepted, Status: 'Pending' }],
        });
        const appendRes = await server.ApplyServerSuggestionProposal({
            ArtifactID: staleBaseArtId,
            User: readOnlyUser,
            Provider: staleDb.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-readonly-3',
                Domain: 'diagram',
                ArtifactID: staleBaseArtId,
                Status: 'Pending',
                OriginalSlice: 'Evidence Register',
                ProposedReplacement: 'ICF Master Ledger',
            },
        });
        expect(appendRes.Success).toBe(true);
        const savedAfterAppend = JSON.parse(staleDb.versions[0]!.Configuration ?? '{}') as {
            suggestions: Array<{ SuggestionID: string; Status: string }>;
        };
        expect(savedAfterAppend.suggestions.find((s) => s.SuggestionID === 'sugg-already-accepted')?.Status).toBe('Accepted');
        expect(savedAfterAppend.suggestions.find((s) => s.SuggestionID === 'sugg-readonly-3')?.Status).toBe('Pending');
    });

    it('reconnects WebSocket editors across ALL FIVE room kinds after version saves and repeated comment signals, with and without offline edits (F-1)', async () => {
        httpServer = createServer();
        httpServer.on('upgrade', (req, socket, head) => {
            server.TryHandleUpgrade(req, socket, head);
        });
        await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', () => resolve()));
        const port = (httpServer.address() as AddressInfo).port;

        const cases: Array<{
            kind: ArtifactRoomKind;
            artifactId: string;
            artifactType: string;
            initialContent: string;
            applyOfflineEdit: (doc: Y.Doc) => void;
            verifyOfflineEditOnServer: (roomDoc: Y.Doc) => void;
        }> = [
            {
                kind: 'text',
                artifactId: 'bb010000-0000-4000-8000-000000000001',
                artifactType: 'Markdown Document',
                initialContent: '# ICF Handbook\n\nInitial tasting guidelines.',
                applyOfflineEdit: (d) => d.transact(() => d.getText('content').insert(d.getText('content').length, '\nOffline note.'), 'local'),
                verifyOfflineEditOnServer: (d) => expect(d.getText('content').toString()).toContain('Offline note.'),
            },
            {
                kind: 'deck',
                artifactId: 'bb020000-0000-4000-8000-000000000002',
                artifactType: 'Presentation',
                initialContent: makeBaseDeckJson(),
                applyOfflineEdit: (d) => d.transact(() => {
                    const slideMap = d.getMap<Y.Map<unknown>>('slidesById').get('slide-1');
                    if (slideMap instanceof Y.Map) slideMap.set('Title', 'Opening Remarks — Offline Update');
                    else d.getMap<unknown>('deckMeta').set('Title', 'ICF World Cheese Cup Deck — Offline Update');
                }, 'local'),
                verifyOfflineEditOnServer: (d) => {
                    const serialized = JSON.stringify(d.getMap('slidesById').toJSON()) + JSON.stringify(d.getMap('deckMeta').toJSON());
                    expect(serialized).toContain('Offline Update');
                },
            },
            {
                kind: 'workbook',
                artifactId: 'bb030000-0000-4000-8000-000000000003',
                artifactType: 'Excel Spreadsheet',
                initialContent: makeBaseWorkbookJson(),
                applyOfflineEdit: (d) => d.transact(() => {
                    d.getMap<unknown>('workbookMeta').set('Title', 'ICF Scoring Ledger — Offline Edit');
                }, 'local'),
                verifyOfflineEditOnServer: (d) => expect(d.getMap<unknown>('workbookMeta').get('Title')).toBe('ICF Scoring Ledger — Offline Edit'),
            },
            {
                kind: 'workflow',
                artifactId: 'bb040000-0000-4000-8000-000000000004',
                artifactType: 'Workflow',
                initialContent: makeBaseWorkflowJson(true),
                applyOfflineEdit: (d) => d.transact(() => {
                    const wf = d.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP);
                    const agent = wf.get('Agent');
                    if (agent instanceof Y.Map) agent.set('Name', 'ICF Standards Flow — Offline');
                }, 'local'),
                verifyOfflineEditOnServer: (d) => {
                    const agent = d.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
                    expect(agent instanceof Y.Map ? agent.get('Name') : '').toBe('ICF Standards Flow — Offline');
                },
            },
            {
                kind: 'diagram',
                artifactId: 'bb050000-0000-4000-8000-000000000005',
                artifactType: 'Diagram',
                initialContent: ExportDiagramToJson(makeBaseDiagram(), false),
                applyOfflineEdit: (d) => d.transact(() => {
                    d.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-evidence')!.set('Label', 'Evidence Register — Offline');
                }, 'local'),
                verifyOfflineEditOnServer: (d) => {
                    expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(d)!).Nodes.find((n) => n.ID === 'n-evidence')?.Label).toBe('Evidence Register — Offline');
                },
            },
        ];

        for (const testCase of cases) {
            const db = createInMemoryStorage(testCase.initialContent, undefined, null, {
                artifactId: testCase.artifactId,
                artifactType: testCase.artifactType,
            });
            server.SetMetadataProviderOverride(db.provider);
            const room = await server.GetOrCreateRoom(testCase.artifactId, ownerUser, db.provider);
            expect(room!.RoomKind).toBe(testCase.kind);

            // 1. Initial connection & sync
            const t1 = server.IssueTicket({
                ArtifactID: testCase.artifactId,
                User: ownerUser,
                Provider: db.provider,
                RoomKind: testCase.kind,
                Capabilities: BuildRoomCapabilities(testCase.kind, { ClientProtocolVersion: 2, HasWorkflowVisuals: testCase.kind === 'workflow' }),
                ClientProtocolVersion: 2,
            });
            const client1 = await connectTicketedYjsClient(port, testCase.artifactId, t1.Ticket);

            // 2. Server writes version save (overwrites meta.versionNumber twice!) AND two comment signals on the same thread!
            room!.DirtyVersion = true;
            await server.CompactRoomToArtifactVersion(testCase.artifactId, ownerUser, { Provider: db.provider });
            room!.Doc.transact(() => { room!.Doc.getMap('meta').set('versionNumber', 99); }, 'version-meta');
            server.PublishCommentInvalidationSignal(testCase.artifactId, 'thread-icf-reconnect', 'rev-1', db.provider, ownerUser);
            server.PublishCommentInvalidationSignal(testCase.artifactId, 'thread-icf-reconnect', 'rev-2', db.provider, ownerUser);

            // Wait until client receives the overwritten meta & comment tombstones
            await vi.waitFor(() => {
                expect(client1.doc.getMap('meta').get('versionNumber')).toBe(99);
                expect(client1.doc.getMap<string>('comments').get('thread-icf-reconnect')).toBe('rev-2');
            });
            await client1.close();

            // 3. Reconnect A (no-op SyncStep2 echoing all meta + comments tombstones) -> MUST NOT reject!
            const t2 = server.IssueTicket({
                ArtifactID: testCase.artifactId,
                User: ownerUser,
                Provider: db.provider,
                RoomKind: testCase.kind,
                Capabilities: BuildRoomCapabilities(testCase.kind, { ClientProtocolVersion: 2, HasWorkflowVisuals: testCase.kind === 'workflow' }),
                ClientProtocolVersion: 2,
            });
            const reconnectNoop = await connectTicketedYjsClient(port, testCase.artifactId, t2.Ticket, client1.doc);
            await new Promise((r) => setTimeout(r, 40));
            const rejectedNoop = reconnectNoop.controlFrames.filter((f) => f.action === 'readonly-rejected');
            expect(
                rejectedNoop,
                `Room kind '${testCase.kind}' no-op reconnect must not emit readonly-rejected: ${JSON.stringify(rejectedNoop)}`
            ).toHaveLength(0);
            await reconnectNoop.close();

            // 4. Reconnect B (offline edit + echoed tombstones in SyncStep2) -> MUST accept & converge!
            testCase.applyOfflineEdit(client1.doc);
            const t3 = server.IssueTicket({
                ArtifactID: testCase.artifactId,
                User: ownerUser,
                Provider: db.provider,
                RoomKind: testCase.kind,
                Capabilities: BuildRoomCapabilities(testCase.kind, { ClientProtocolVersion: 2, HasWorkflowVisuals: testCase.kind === 'workflow' }),
                ClientProtocolVersion: 2,
            });
            const reconnectWithEdit = await connectTicketedYjsClient(port, testCase.artifactId, t3.Ticket, client1.doc);
            await vi.waitFor(() => {
                testCase.verifyOfflineEditOnServer(room!.Doc);
            });
            expect(
                reconnectWithEdit.controlFrames.filter((f) => f.action === 'readonly-rejected'),
                `Room kind '${testCase.kind}' offline-edit reconnect must not emit readonly-rejected`
            ).toHaveLength(0);
            await reconnectWithEdit.close();
            client1.doc.destroy();
        }
    });

    it('downgrades old-client WebSocket connections to read-only on Workflow drafts with visual roots while allowing v2 clients to edit (F-6)', async () => {
        httpServer = createServer();
        httpServer.on('upgrade', (req, socket, head) => {
            server.TryHandleUpgrade(req, socket, head);
        });
        await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', () => resolve()));
        const port = (httpServer.address() as AddressInfo).port;

        const wfId = 'bb060000-0000-4000-8000-000000000006';
        const db = createInMemoryStorage(makeBaseWorkflowJson(true), undefined, null, { artifactId: wfId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(wfId, ownerUser, db.provider);

        // Old client ticket (ClientProtocolVersion=1, WorkflowVisualsWritable=false)
        const oldTicket = server.IssueTicket({
            ArtifactID: wfId,
            User: ownerUser,
            Provider: db.provider,
            RoomKind: 'workflow',
            Capabilities: BuildRoomCapabilities('workflow', { ClientProtocolVersion: 1, HasWorkflowVisuals: true }),
            ClientProtocolVersion: 1,
        });
        expect(oldTicket.Capabilities?.WorkflowVisualsWritable).toBe(false);
        const oldClient = await connectTicketedYjsClient(port, wfId, oldTicket.Ticket);
        oldClient.doc.transact(() => {
            const agent = oldClient.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            if (agent instanceof Y.Map) agent.set('Name', 'Old Client Unauthorized Write');
        }, 'local');
        await vi.waitFor(() => {
            expect(oldClient.controlFrames.some((f) => f.action === 'readonly-rejected')).toBe(true);
        });
        await oldClient.close();
        oldClient.doc.destroy();

        // Ticket omitting both ClientProtocolVersion and explicit Capabilities MUST STILL be downgraded at upgrade time!
        const omittedVersionTicket = server.IssueTicket({
            ArtifactID: wfId,
            User: ownerUser,
            Provider: db.provider,
            RoomKind: 'workflow',
        });
        const omittedClient = await connectTicketedYjsClient(port, wfId, omittedVersionTicket.Ticket);
        omittedClient.doc.transact(() => {
            const agent = omittedClient.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            if (agent instanceof Y.Map) agent.set('Name', 'Legacy Ticket Without Version Write');
        }, 'local');
        await vi.waitFor(() => {
            expect(omittedClient.controlFrames.some((f) => f.action === 'readonly-rejected')).toBe(true);
        });
        await omittedClient.close();
        omittedClient.doc.destroy();

        // Upgraded client ticket (ClientProtocolVersion=2, WorkflowVisualsWritable=true)
        const newTicket = server.IssueTicket({
            ArtifactID: wfId,
            User: ownerUser,
            Provider: db.provider,
            RoomKind: 'workflow',
            Capabilities: BuildRoomCapabilities('workflow', { ClientProtocolVersion: 2, HasWorkflowVisuals: true }),
            ClientProtocolVersion: 2,
        });
        expect(newTicket.Capabilities?.WorkflowVisualsWritable).toBe(true);
        const newClient = await connectTicketedYjsClient(port, wfId, newTicket.Ticket);
        newClient.doc.transact(() => {
            const agent = newClient.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            if (agent instanceof Y.Map) agent.set('Name', 'Upgraded Protocol 2 Client Write');
        }, 'local');
        await vi.waitFor(() => {
            const agent = room!.Doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            expect(agent instanceof Y.Map ? agent.get('Name') : '').toBe('Upgraded Protocol 2 Client Write');
        });
        expect(newClient.controlFrames.filter((f) => f.action === 'readonly-rejected')).toHaveLength(0);
        await newClient.close();
        newClient.doc.destroy();
    });

    it('keeps downgraded pre-v2 Workflow clients read-only across periodic heartbeat permission sweeps and downgrades live legacy clients when a room first gains visual roots (FINAL F-1)', async () => {
        httpServer = createServer();
        httpServer.on('upgrade', (req, socket, head) => {
            server.TryHandleUpgrade(req, socket, head);
        });
        await new Promise<void>((resolve) => httpServer!.listen(0, '127.0.0.1', () => resolve()));
        const port = (httpServer.address() as AddressInfo).port;
        const sweepableServer = server as unknown as { runHeartbeatAndPermissionSweep(): Promise<void> };

        // Part A: Workflow room already has visuals; old client connects downgraded; sweep MUST NOT restore CanEdit=true
        const wfVisualId = 'bb070000-0000-4000-8000-000000000007';
        const dbVisual = createInMemoryStorage(makeBaseWorkflowJson(true), undefined, null, { artifactId: wfVisualId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(dbVisual.provider);
        const visualRoom = await server.GetOrCreateRoom(wfVisualId, ownerUser, dbVisual.provider);

        const oldTicket = server.IssueTicket({
            ArtifactID: wfVisualId,
            User: ownerUser,
            Provider: dbVisual.provider,
            RoomKind: 'workflow',
            Capabilities: BuildRoomCapabilities('workflow', { ClientProtocolVersion: 1, HasWorkflowVisuals: true }),
            ClientProtocolVersion: 1,
        });
        const oldClient = await connectTicketedYjsClient(port, wfVisualId, oldTicket.Ticket);
        const oldConn = Array.from(visualRoom!.Connections)[0]!;
        expect(oldConn.CanEdit).toBe(false);
        expect(oldConn.ClientProtocolVersion).toBe(1);
        expect(oldConn.Capabilities?.WorkflowVisualsWritable).toBe(false);

        // Run heartbeat permission sweep (with ResolvePermissions returning CanEdit=true for ownerUser!)
        oldConn.Alive = true;
        await sweepableServer.runHeartbeatAndPermissionSweep();
        oldConn.Alive = true;
        await server.ReevaluateRoomPermissions(wfVisualId, ownerUser.ID, false, undefined, dbVisual.provider);
        await new Promise((r) => setTimeout(r, 40));

        expect(oldConn.CanEdit).toBe(false);
        expect(oldClient.permissionFrames.some((f) => f.canEdit === true)).toBe(false);
        oldClient.doc.transact(() => {
            const agent = oldClient.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            if (agent instanceof Y.Map) agent.set('Name', 'Post-Sweep Unauthorized Write');
        }, 'local');
        await vi.waitFor(() => {
            expect(oldClient.controlFrames.some((f) => f.action === 'readonly-rejected')).toBe(true);
        });
        await oldClient.close();
        oldClient.doc.destroy();

        // Part B: Legacy Workflow room starts WITHOUT visual roots; old client starts editable, then v2 client adds visual roots -> old client immediately downgraded and stays downgraded after sweep!
        const wfLegacyId = 'bb080000-0000-4000-8000-000000000008';
        const dbLegacy = createInMemoryStorage(makeBaseWorkflowJson(false), undefined, null, { artifactId: wfLegacyId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(dbLegacy.provider);
        const legacyRoom = await server.GetOrCreateRoom(wfLegacyId, ownerUser, dbLegacy.provider);

        const legacyOldTicket = server.IssueTicket({
            ArtifactID: wfLegacyId,
            User: ownerUser,
            Provider: dbLegacy.provider,
            RoomKind: 'workflow',
            Capabilities: BuildRoomCapabilities('workflow', { ClientProtocolVersion: 1, HasWorkflowVisuals: false }),
            ClientProtocolVersion: 1,
        });
        const legacyV2Ticket = server.IssueTicket({
            ArtifactID: wfLegacyId,
            User: editorUser,
            Provider: dbLegacy.provider,
            RoomKind: 'workflow',
            Capabilities: BuildRoomCapabilities('workflow', { ClientProtocolVersion: 2, HasWorkflowVisuals: false }),
            ClientProtocolVersion: 2,
        });
        const legacyOldClient = await connectTicketedYjsClient(port, wfLegacyId, legacyOldTicket.Ticket);
        const legacyV2Client = await connectTicketedYjsClient(port, wfLegacyId, legacyV2Ticket.Ticket);
        const legacyOldConn = Array.from(legacyRoom!.Connections).find((c) => c.User.ID === ownerUser.ID)!;
        const legacyV2Conn = Array.from(legacyRoom!.Connections).find((c) => c.User.ID === editorUser.ID)!;
        expect(legacyOldConn.CanEdit).toBe(true);
        expect(legacyV2Conn.CanEdit).toBe(true);

        // v2 client adds visual roots for the first time
        legacyV2Client.doc.transact(() => {
            const wfRoot = legacyV2Client.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP);
            const visNodes = new Y.Map<WorkflowMapValue>();
            visNodes.set('step-1', { Position: { X: 250, Y: 140 }, Size: { Width: 220, Height: 72 } });
            wfRoot.set('VisualNodesByID', visNodes);
        }, 'local');

        await vi.waitFor(() => {
            expect(legacyOldConn.CanEdit).toBe(false);
            expect(legacyOldClient.permissionFrames.some((f) => f.canEdit === false)).toBe(true);
        });
        expect(legacyV2Conn.CanEdit).toBe(true);

        // Sweep afterwards MUST keep legacyOldConn read-only and legacyV2Conn editable
        legacyOldConn.Alive = true;
        legacyV2Conn.Alive = true;
        await sweepableServer.runHeartbeatAndPermissionSweep();
        expect(legacyOldConn.CanEdit).toBe(false);
        expect(legacyV2Conn.CanEdit).toBe(true);

        // Old client's next write is rejected
        legacyOldClient.doc.transact(() => {
            const agent = legacyOldClient.doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent');
            if (agent instanceof Y.Map) agent.set('Name', 'Old Client After Visual Upgrade');
        }, 'local');
        await vi.waitFor(() => {
            expect(legacyOldClient.controlFrames.some((f) => f.action === 'readonly-rejected')).toBe(true);
        });

        await legacyOldClient.close();
        await legacyV2Client.close();
        legacyOldClient.doc.destroy();
        legacyV2Client.doc.destroy();
    });

    it('round-trips typed Diagram operation suggestions (single object and array payloads) and rejects stale touched elements (FINAL F-3)', async () => {
        const baseJson = ExportDiagramToJson(makeBaseDiagram(), false);
        const opArtId = 'bb090000-0000-4000-8000-000000000009';
        const db = createInMemoryStorage(baseJson, undefined, null, { artifactId: opArtId });
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(opArtId, ownerUser, db.provider);

        // 1. Propose ARRAY of typed operations WITHOUT passing Operations explicitly (only ProposedReplacement!)
        const arrayOpsPayload = JSON.stringify([
            {
                Kind: 'upsert-node',
                Node: {
                    ID: 'n-awards',
                    Kind: 'process',
                    Label: 'ICF Medal Ceremony',
                    Position: { X: 360, Y: 200 },
                    Size: { Width: 210, Height: 64 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            },
            {
                Kind: 'upsert-edge',
                Edge: {
                    ID: 'e-awards',
                    SourceNodeID: 'n-committee',
                    TargetNodeID: 'n-awards',
                    Label: 'Award',
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            },
        ]);
        const arrayProposal = await server.ApplyServerSuggestionProposal({
            ArtifactID: opArtId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-op-array',
                Domain: 'diagram',
                ArtifactID: opArtId,
                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-committee' },
                Status: 'Pending',
                OriginalSlice: 'Committee Review',
                ProposedReplacement: arrayOpsPayload,
            },
        });
        expect(arrayProposal.Success).toBe(true);

        // Accept with no intervening edits -> MUST succeed (not STALE_REVISION!)
        const acceptArrayRes = await server.ApplyServerReviewTransaction({
            ArtifactID: opArtId,
            SuggestionID: 'sugg-op-array',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptArrayRes.Success).toBe(true);
        expect(acceptArrayRes.Status).toBe('Accepted');
        const afterArrayDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(room!.Doc)!);
        expect(afterArrayDoc.Nodes.find((n) => n.ID === 'n-awards')?.Label).toBe('ICF Medal Ceremony');
        expect(afterArrayDoc.Edges.find((e) => e.ID === 'e-awards')).toBeDefined();

        // 2. Propose SINGLE operation object (delete-node) and accept -> succeeds!
        const singleOpPayload = JSON.stringify({ Kind: 'delete-node', NodeID: 'n-awards', CascadeEdges: true });
        const singleProposal = await server.ApplyServerSuggestionProposal({
            ArtifactID: opArtId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-op-single',
                Domain: 'diagram',
                ArtifactID: opArtId,
                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-awards' },
                Status: 'Pending',
                OriginalSlice: 'ICF Medal Ceremony',
                ProposedReplacement: singleOpPayload,
            },
        });
        expect(singleProposal.Success).toBe(true);
        const acceptSingleRes = await server.ApplyServerReviewTransaction({
            ArtifactID: opArtId,
            SuggestionID: 'sugg-op-single',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptSingleRes.Success).toBe(true);
        const afterSingleDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(room!.Doc)!);
        expect(afterSingleDoc.Nodes.find((n) => n.ID === 'n-awards')).toBeUndefined();

        // 3. Real concurrent edit to a touched element STILL returns STALE_REVISION!
        const staleOpPayload = JSON.stringify([
            {
                Kind: 'upsert-node',
                Node: {
                    ID: 'n-evidence',
                    Kind: 'start-end',
                    Label: 'Evidence Register — Proposed',
                    Position: { X: 80, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            },
        ]);
        const staleProposal = await server.ApplyServerSuggestionProposal({
            ArtifactID: opArtId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-op-stale',
                Domain: 'diagram',
                ArtifactID: opArtId,
                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-evidence' },
                Status: 'Pending',
                OriginalSlice: 'Evidence Register',
                ProposedReplacement: staleOpPayload,
            },
        });
        expect(staleProposal.Success).toBe(true);

        // Concurrently mutate touched node 'n-evidence'
        room!.Doc.transact(() => {
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-evidence')!.set('Label', 'Evidence Register — Live Edit');
        }, 'remote');

        const staleAccept = await server.ApplyServerReviewTransaction({
            ArtifactID: opArtId,
            SuggestionID: 'sugg-op-stale',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(staleAccept.Success).toBe(false);
        expect(staleAccept.ErrorCode).toBe('STALE_REVISION');
    });

    it('prevents anchored Workflow suggestions (both full-draft and multi-row visual patches) from silently reverting concurrent edits to non-anchored rows, and writes only changed rows (FINAL F-4)', async () => {
        const wfId = 'bb100000-0000-4000-8000-000000000010';
        const initialDraft = {
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Two-Step Judging', TypeConfiguration: null },
            Base: {},
            StepsByID: {
                'step-1': { Name: 'Triage', StepType: 'Human', StartingStep: true },
                'step-2': { Name: 'Final Judging', StepType: 'Human', StartingStep: false },
            },
            PathsByID: {},
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            VisualNodesByID: {
                'step-1': { Position: { X: 100, Y: 0 }, Size: { Width: 200, Height: 64 } },
                'step-2': { Position: { X: 300, Y: 0 }, Size: { Width: 200, Height: 64 } },
            },
            VisualSettings: { Direction: 'TB' },
        };
        const db = createInMemoryStorage(JSON.stringify(initialDraft), undefined, null, { artifactId: wfId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(wfId, ownerUser, db.provider);

        const step1Anchor = { domain: 'workflow', pageId: 'flow', kind: 'node', elementId: 'step-1' };

        // Shape 1: Full-draft replacement anchored to step-1 (keeps step-2 at (300, 0))
        const fullDraftReplacement = structuredClone(initialDraft);
        fullDraftReplacement.VisualNodesByID['step-1'].Position = { X: 150, Y: 50 };
        const propFull = await server.ApplyServerSuggestionProposal({
            ArtifactID: wfId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'wf-anchored-full',
                Domain: 'workflow',
                ArtifactID: wfId,
                Anchor: step1Anchor,
                Status: 'Pending',
                OriginalSlice: 'Triage',
                ProposedReplacement: JSON.stringify(fullDraftReplacement),
            },
        });
        expect(propFull.Success).toBe(true);

        // Shape 2: Visual patch anchored to step-1 that ALSO lists step-2 at (10, 10)
        const multiRowPatch = JSON.stringify({
            VisualNodesByID: {
                'step-1': { Position: { X: 160, Y: 60 }, Size: { Width: 200, Height: 64 } },
                'step-2': { Position: { X: 10, Y: 10 }, Size: { Width: 200, Height: 64 } },
            },
        });
        const propMulti = await server.ApplyServerSuggestionProposal({
            ArtifactID: wfId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'wf-anchored-multi-patch',
                Domain: 'workflow',
                ArtifactID: wfId,
                Anchor: step1Anchor,
                Status: 'Pending',
                OriginalSlice: 'Triage',
                ProposedReplacement: multiRowPatch,
            },
        });
        expect(propMulti.Success).toBe(true);

        // Shape 3: Single-row visual patch anchored to step-1 touching ONLY step-1
        const singleRowPatch = JSON.stringify({
            VisualNodesByID: {
                'step-1': { Position: { X: 180, Y: 80 }, Size: { Width: 200, Height: 64 } },
            },
        });
        const propSingle = await server.ApplyServerSuggestionProposal({
            ArtifactID: wfId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'wf-anchored-single-patch',
                Domain: 'workflow',
                ArtifactID: wfId,
                Anchor: step1Anchor,
                Status: 'Pending',
                OriginalSlice: 'Triage',
                ProposedReplacement: singleRowPatch,
            },
        });
        expect(propSingle.Success).toBe(true);

        // Concurrently move non-anchored step-2 to (999, 999) in the live room!
        room!.Doc.transact(() => {
            const visNodes = room!.Doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('VisualNodesByID') as Y.Map<WorkflowMapValue>;
            visNodes.set('step-2', { Position: { X: 999, Y: 999 }, Size: { Width: 200, Height: 64 } });
        }, 'remote');

        // Accepting Shape 1 (full-draft) MUST fail with STALE_REVISION and NOT revert step-2!
        const resFull = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'wf-anchored-full',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(resFull.Success).toBe(false);
        expect(resFull.ErrorCode).toBe('STALE_REVISION');

        // Accepting Shape 2 (multi-row patch listing step-2) MUST fail with STALE_REVISION and NOT revert step-2!
        const resMulti = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'wf-anchored-multi-patch',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(resMulti.Success).toBe(false);
        expect(resMulti.ErrorCode).toBe('STALE_REVISION');

        // Accepting Shape 3 (single-row patch touching ONLY step-1) SUCCEEDS and preserves step-2 at (999, 999)!
        const resSingle = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'wf-anchored-single-patch',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(resSingle.Success).toBe(true);
        const liveWf = JSON.parse(resSingle.UpdatedContent!) as {
            VisualNodesByID: Record<string, { Position: { X: number; Y: number } }>;
        };
        expect(liveWf.VisualNodesByID['step-1'].Position).toEqual({ X: 180, Y: 80 });
        expect(liveWf.VisualNodesByID['step-2'].Position).toEqual({ X: 999, Y: 999 });
    });

    it('returns STALE_REVISION for delete-group with DeleteMembers:true when a member, incident edge, or child group is added after proposal (Repair F-1)', async () => {
        const groupedBase = makeBaseDiagram();
        groupedBase.Groups = [
            { ID: 'grp-tasting', Kind: 'group', Label: 'Tasting Panel', Position: { X: 40, Y: 20 }, Size: { Width: 280, Height: 260 }, PageID: 'page-1', LayerID: 'layer-1' },
        ];
        groupedBase.Nodes[0]!.GroupID = 'grp-tasting';
        groupedBase.Nodes.push({
            ID: 'n-outside',
            Kind: 'process',
            Label: 'Public Press Release',
            Position: { X: 420, Y: 120 },
            Size: { Width: 200, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });

        const artId = 'bb110000-0000-4000-8000-000000000011';
        const db = createInMemoryStorage(ExportDiagramToJson(groupedBase, false), undefined, null, { artifactId: artId });
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(artId, ownerUser, db.provider);

        const deleteGroupPayload = JSON.stringify({ Kind: 'delete-group', GroupID: 'grp-tasting', DeleteMembers: true });
        const proposeDeleteGroup = (id: string) =>
            server.ApplyServerSuggestionProposal({
                ArtifactID: artId,
                User: readOnlyUser,
                Provider: db.provider,
                SuggestionRecord: {
                    SuggestionID: id,
                    Domain: 'diagram',
                    ArtifactID: artId,
                    Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'group', elementId: 'grp-tasting' },
                    Status: 'Pending',
                    OriginalSlice: 'Tasting Panel',
                    ProposedReplacement: deleteGroupPayload,
                },
            });

        // Case 1: Propose delete-group -> concurrently add node 'n-z' into 'grp-tasting' -> accept MUST return STALE_REVISION!
        expect((await proposeDeleteGroup('sugg-dg-member')).Success).toBe(true);
        room!.Doc.transact(() => {
            const zMap = new Y.Map<unknown>();
            zMap.set('ID', 'n-z');
            zMap.set('Kind', 'process');
            zMap.set('Label', 'Newly Added Member');
            zMap.set('Position', { X: 100, Y: 120 });
            zMap.set('Size', { Width: 180, Height: 60 });
            zMap.set('Ports', []);
            zMap.set('PageID', 'page-1');
            zMap.set('LayerID', 'layer-1');
            zMap.set('GroupID', 'grp-tasting');
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-z', zMap);
        }, 'remote');

        const acceptAfterMember = await server.ApplyServerReviewTransaction({
            ArtifactID: artId,
            SuggestionID: 'sugg-dg-member',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptAfterMember.Success).toBe(false);
        expect(acceptAfterMember.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(room!.Doc)!).Nodes.some((n) => n.ID === 'n-z')).toBe(true);

        // Case 2: Propose delete-group (now seeing n-evidence & n-z) -> concurrently add an incident edge to n-z -> accept MUST return STALE_REVISION!
        expect((await proposeDeleteGroup('sugg-dg-edge')).Success).toBe(true);
        room!.Doc.transact(() => {
            const edgeMap = new Y.Map<unknown>();
            edgeMap.set('ID', 'e-new-incident');
            edgeMap.set('SourceNodeID', 'n-z');
            edgeMap.set('TargetNodeID', 'n-outside');
            edgeMap.set('Label', 'Publish');
            edgeMap.set('PageID', 'page-1');
            edgeMap.set('LayerID', 'layer-1');
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-new-incident', edgeMap);
        }, 'remote');

        const acceptAfterEdge = await server.ApplyServerReviewTransaction({
            ArtifactID: artId,
            SuggestionID: 'sugg-dg-edge',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptAfterEdge.Success).toBe(false);
        expect(acceptAfterEdge.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(room!.Doc)!).Edges.some((e) => e.ID === 'e-new-incident')).toBe(true);

        // Case 3: Propose delete-group -> concurrently add a child group under 'grp-tasting' -> accept MUST return STALE_REVISION!
        expect((await proposeDeleteGroup('sugg-dg-child-group')).Success).toBe(true);
        room!.Doc.transact(() => {
            const cgMap = new Y.Map<unknown>();
            cgMap.set('ID', 'grp-child');
            cgMap.set('Kind', 'group');
            cgMap.set('Label', 'Sub-Committee');
            cgMap.set('Position', { X: 60, Y: 60 });
            cgMap.set('Size', { Width: 160, Height: 120 });
            cgMap.set('PageID', 'page-1');
            cgMap.set('LayerID', 'layer-1');
            cgMap.set('ParentGroupID', 'grp-tasting');
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).set('grp-child', cgMap);
        }, 'remote');

        const acceptAfterChildGroup = await server.ApplyServerReviewTransaction({
            ArtifactID: artId,
            SuggestionID: 'sugg-dg-child-group',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptAfterChildGroup.Success).toBe(false);
        expect(acceptAfterChildGroup.ErrorCode).toBe('STALE_REVISION');

        // Case 4: Propose delete-group -> edit an UNRELATED node ('n-outside') -> accept SUCCEEDS cleanly and lifts child group!
        expect((await proposeDeleteGroup('sugg-dg-unrelated-ok')).Success).toBe(true);
        room!.Doc.transact(() => {
            room!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-outside')!.set('Label', 'Public Press Release v2');
        }, 'remote');

        const acceptUnrelated = await server.ApplyServerReviewTransaction({
            ArtifactID: artId,
            SuggestionID: 'sugg-dg-unrelated-ok',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptUnrelated.Success).toBe(true);
        const finalDoc = ImportDiagramFromJson(acceptUnrelated.UpdatedContent!);
        expect(finalDoc.Groups.find((g) => g.ID === 'grp-tasting')).toBeUndefined();
        expect(finalDoc.Groups.find((g) => g.ID === 'grp-child')?.ParentGroupID).toBeNull();
        expect(finalDoc.Nodes.find((n) => n.ID === 'n-z')).toBeUndefined();
        expect(finalDoc.Nodes.find((n) => n.ID === 'n-outside')?.Label).toBe('Public Press Release v2');
    });

    it('rejects un-acceptable Diagram suggestions at proposal time without storing or throwing TypeError (Repair F-5)', async () => {
        const multiPageDiagram = makeBaseDiagram();
        multiPageDiagram.Pages!.push({ ID: 'page-2', Name: 'Appendix', Order: 1 });
        multiPageDiagram.Layers!.push(
            { ID: 'layer-2', PageID: 'page-1', Name: 'Overlay', Order: 1, Visible: true, Locked: false },
            { ID: 'layer-p2', PageID: 'page-2', Name: 'Appendix Main', Order: 0, Visible: true, Locked: false }
        );
        const artId = 'bb120000-0000-4000-8000-000000000012';
        const db = createInMemoryStorage(ExportDiagramToJson(multiPageDiagram, false), undefined, null, { artifactId: artId });
        server.SetMetadataProviderOverride(db.provider);

        const badCases: Array<{ id: string; replacement: string; anchor?: Record<string, string>; label: string }> = [
            {
                id: 'sugg-nonempty-page',
                label: 'nonempty delete-page',
                replacement: JSON.stringify({ Kind: 'delete-page', PageID: 'page-1' }),
            },
            {
                id: 'sugg-nonempty-layer',
                label: 'nonempty delete-layer',
                replacement: JSON.stringify({ Kind: 'delete-layer', LayerID: 'layer-1' }),
            },
            {
                id: 'sugg-unknown-group-patch',
                label: 'unknown GroupID in element patch',
                anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-evidence' },
                replacement: JSON.stringify({ GroupID: 'nonexistent-group' }),
            },
            {
                id: 'sugg-unsupported-prop',
                label: 'unsupported property in element patch',
                anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-evidence' },
                replacement: JSON.stringify({ UnsupportedField: 'boom' }),
            },
            {
                id: 'sugg-bare-upsert-node',
                label: 'bare {Kind:upsert-node} missing Node payload',
                replacement: JSON.stringify({ Kind: 'upsert-node' }),
            },
            {
                id: 'sugg-malformed-op-array',
                label: 'array containing malformed operation',
                replacement: JSON.stringify([{ Kind: 'delete-node' }]),
            },
        ];

        for (const tc of badCases) {
            const res = await server.ApplyServerSuggestionProposal({
                ArtifactID: artId,
                User: readOnlyUser,
                Provider: db.provider,
                SuggestionRecord: {
                    SuggestionID: tc.id,
                    Domain: 'diagram',
                    ArtifactID: artId,
                    ...(tc.anchor ? { Anchor: tc.anchor } : {}),
                    Status: 'Pending',
                    OriginalSlice: 'Evidence Register',
                    ProposedReplacement: tc.replacement,
                },
            });
            expect(res.Success, `Proposal '${tc.label}' must be rejected`).toBe(false);
            expect(typeof res.ErrorMessage).toBe('string');
        }
        // None of the invalid suggestions should have been persisted
        expect(db.versions[0]!.Configuration).toBeNull();
    });

    it('rejects malformed Workflow visual overlay values, non-object rows, unknown properties, and nonexistent IDs at proposal and accept (Repair F-6)', async () => {
        const wfId = 'bb130000-0000-4000-8000-000000000013';
        const wfJson = makeBaseWorkflowJson(true);
        const db = createInMemoryStorage(wfJson, undefined, null, { artifactId: wfId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(db.provider);

        const badWorkflowPayloads: Array<{ label: string; payload: unknown }> = [
            { label: 'string Position', payload: { VisualNodesByID: { 'step-1': { Position: 'nowhere' } } } },
            { label: 'primitive numeric row', payload: { VisualNodesByID: { 'step-1': 42 } } },
            { label: 'nonexistent step ghost', payload: { VisualNodesByID: { ghost: { Position: { X: 10, Y: 20 }, Size: { Width: 200, Height: 60 } } } } },
            { label: 'non-positive Size Width', payload: { VisualNodesByID: { 'step-1': { Size: { Width: 0, Height: 60 } } } } },
            { label: 'unknown node overlay property', payload: { VisualNodesByID: { 'step-1': { Position: { X: 10, Y: 20 }, HackedFlag: true } } } },
            { label: 'nonexistent path ID in VisualEdgesByID', payload: { VisualEdgesByID: { 'ghost-path': { Routing: 'orthogonal' } } } },
            { label: 'nonexistent GroupID on visual node', payload: { VisualNodesByID: { 'step-1': { GroupID: 'missing-group' } } } },
            { label: 'invalid VisualSettings Direction', payload: { VisualSettings: { Direction: 'DIAGONAL' } } },
            { label: 'unknown VisualSettings property', payload: { VisualSettings: { Direction: 'TB', Extra: 1 } } },
            { label: 'mismatched group ID in VisualGroupsByID', payload: { VisualGroupsByID: { 'g-1': { ID: 'g-other', Kind: 'group', Label: 'Zone', Position: { X: 0, Y: 0 }, Size: { Width: 200, Height: 120 } } } } },
        ];

        for (const [idx, tc] of badWorkflowPayloads.entries()) {
            const raw = JSON.stringify(tc.payload);
            const derived = DeriveStoredWorkflowCandidate(wfJson, { ProposedReplacement: raw });
            expect(derived.DraftJson, `DeriveStoredWorkflowCandidate must reject '${tc.label}'`).toBeUndefined();
            expect(typeof derived.Error).toBe('string');

            const proposed = await server.ApplyServerSuggestionProposal({
                ArtifactID: wfId,
                User: readOnlyUser,
                Provider: db.provider,
                SuggestionRecord: {
                    SuggestionID: `wf-bad-${idx}`,
                    Domain: 'workflow',
                    ArtifactID: wfId,
                    Status: 'Pending',
                    ProposedReplacement: raw,
                },
            });
            expect(proposed.Success, `ApplyServerSuggestionProposal must reject '${tc.label}'`).toBe(false);
        }

        // Full-draft replacement carrying malformed VisualNodesByID must also be rejected!
        const badFullDraft = JSON.parse(wfJson) as Record<string, unknown>;
        badFullDraft['VisualNodesByID'] = { ghost: { Position: { X: 10, Y: 20 } } };
        expect(
            DeriveStoredWorkflowCandidate(wfJson, { ProposedReplacement: JSON.stringify(badFullDraft) }).DraftJson
        ).toBeUndefined();
        expect(db.versions[0]!.Configuration).toBeNull();
    });

    it('keeps trusted text rooms editable and saveable for deck-shaped and workbook-shaped JSON payloads and clears legacy roots on hydration (Cycle 2 Repair F-1)', async () => {
        const deckShapedJson = JSON.stringify({
            SchemaVersion: '1.0',
            DeckID: 'icf-json-deck-sample',
            Title: 'ICF Deck Schema Sample',
            AspectRatio: '16:9',
            Theme: SlideDeckEngine.Instance.CreateDefaultDeck().Theme,
            Master: SlideDeckEngine.Instance.CreateDefaultDeck().Master,
            Slides: [
                { SlideID: 'slide-1', SlideNumber: 1, Layout: 'Title', Title: 'ICF Overview', Regions: [] },
            ],
        });
        const workbookShapedJson = JSON.stringify({
            WorkbookID: 'icf-json-wb-sample',
            Title: 'ICF Sheet Schema Sample',
            ActiveSheetID: 'sheet-1',
            Worksheets: [
                {
                    SheetID: 'sheet-1',
                    Name: 'Judges',
                    Rows: [{ RowID: 'r1', Index: 0 }],
                    Columns: [{ ColumnID: 'c1', Index: 0 }],
                    Cells: { A1: { Address: 'A1', RowID: 'r1', ColumnID: 'c1', RawValue: 'Claire Dubois' } },
                    LiveTables: [],
                },
            ],
            NamedRanges: [],
        });

        const assertClientEditFlushAndSaveSucceed = async (
            artifactId: string,
            roomDoc: Y.Doc,
            provider: IMetadataProvider,
            versions: Array<{ Content: string }>,
            marker: string
        ) => {
            const clientDoc = new Y.Doc();
            Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(roomDoc));
            clientDoc.transact(() => {
                const yt = clientDoc.getText('content');
                yt.insert(yt.length, `\n/* ${marker} */`);
            }, 'local');
            const delta = Y.encodeStateAsUpdate(clientDoc, Y.encodeStateVector(roomDoc));
            const check = ValidateIncomingRoomUpdate({
                RoomKind: 'text',
                RoomDoc: roomDoc,
                HasActiveLocks: false,
                CurrentContent: roomDoc.getText('content').toString(),
                IncomingUpdateBytes: delta,
                ActorUserID: ownerUser.ID,
                IsOwner: true,
                ExtractContent: (d) => d.getText('content').toString(),
            });
            expect(check.Allowed, `Client keystroke in '${artifactId}' must succeed: ${check.Reason ?? ''}`).toBe(true);
            Y.applyUpdate(roomDoc, delta, 'remote');
            clientDoc.destroy();

            expect(await server.FlushWorkingState(artifactId, ownerUser, { provider })).toBe(true);
            const versionsBefore = versions.length;
            const compacted = await server.CompactRoomToArtifactVersion(artifactId, ownerUser, { Provider: provider });
            expect(compacted.Saved).toBe(true);
            expect(versions.length).toBe(versionsBefore + 1);
            expect(versions[versions.length - 1]!.Content).toContain(marker);
        };

        // (a) Type 'JSON' with deck-shaped {Theme, Slides:[...]} + ApplyServerContentMutation(saveVersion=true)
        const jsonDeckId = 'bb210000-0000-4000-8000-000000000021';
        const dbDeckJson = createInMemoryStorage('{"initial":true}', undefined, null, { artifactId: jsonDeckId, artifactType: 'JSON' });
        server.SetMetadataProviderOverride(dbDeckJson.provider);
        const dryDeckRes = await server.ApplyServerContentMutation(jsonDeckId, deckShapedJson, ownerUser, false, '{"initial":true}', {
            dryRun: true,
            provider: dbDeckJson.provider,
        });
        expect(dryDeckRes.Success).toBe(true);
        const mutDeckRes = await server.ApplyServerContentMutation(jsonDeckId, deckShapedJson, ownerUser, true, '{"initial":true}', {
            provider: dbDeckJson.provider,
        });
        expect(mutDeckRes.Success, `Expected saveVersion=true to succeed: ${mutDeckRes.ErrorMessage ?? ''}`).toBe(true);
        const roomDeckJson = await server.GetOrCreateRoom(jsonDeckId, ownerUser, dbDeckJson.provider);
        expect(roomDeckJson!.RoomKind).toBe('text');
        expect(roomDeckJson!.Doc.getMap('deckMeta').size).toBe(0);
        expect(roomDeckJson!.Doc.getMap('slidesById').size).toBe(0);
        expect(roomDeckJson!.Doc.getArray('slideOrder').length).toBe(0);
        await assertClientEditFlushAndSaveSucceed(jsonDeckId, roomDeckJson!.Doc, dbDeckJson.provider, dbDeckJson.versions, 'deck-json-edit');

        // (b) Types 'JSON' and 'Data Snapshot' with Worksheets payload
        for (const [idx, artType] of (['JSON', 'Data Snapshot'] as const).entries()) {
            const artId = `bb220000-0000-4000-8000-00000000002${idx + 2}`;
            const dbWb = createInMemoryStorage('{"rows":[]}', undefined, null, { artifactId: artId, artifactType: artType });
            server.SetMetadataProviderOverride(dbWb.provider);
            const mutRes = await server.ApplyServerContentMutation(artId, workbookShapedJson, ownerUser, true, '{"rows":[]}', {
                provider: dbWb.provider,
            });
            expect(mutRes.Success, `Type '${artType}' workbook-shaped JSON save failed: ${mutRes.ErrorMessage ?? ''}`).toBe(true);
            const roomWb = await server.GetOrCreateRoom(artId, ownerUser, dbWb.provider);
            expect(roomWb!.RoomKind).toBe('text');
            expect(roomWb!.Doc.getMap('worksheetsById').size).toBe(0);
            expect(roomWb!.Doc.getMap('workbookMeta').size).toBe(0);
            await assertClientEditFlushAndSaveSucceed(artId, roomWb!.Doc, dbWb.provider, dbWb.versions, `wb-json-edit-${idx}`);
        }

        // (c) Upgrade case: JSON artifact whose persisted working state already holds legacy deck roots from base code
        const upgradeId = 'bb230000-0000-4000-8000-000000000025';
        const legacyDoc = new Y.Doc();
        legacyDoc.transact(() => {
            legacyDoc.getText('content').insert(0, deckShapedJson);
            legacyDoc.getMap<string>('deckMeta').set('DeckID', 'icf-json-deck-sample');
            legacyDoc.getMap<string>('deckMeta').set('StructuredInitialized', 'true');
            legacyDoc.getMap<string>('slidesById').set('slide-1', JSON.stringify({ SlideID: 'slide-1', Title: 'ICF Overview', Regions: [] }));
            legacyDoc.getArray<string>('slideOrder').insert(0, ['slide-1']);
        }, 'seed');
        const legacyWorkingB64 = BytesToBase64(Y.encodeStateAsUpdate(legacyDoc));
        legacyDoc.destroy();

        const dbUpgrade = createInMemoryStorage(deckShapedJson, legacyWorkingB64, null, { artifactId: upgradeId, artifactType: 'JSON' });
        server.SetMetadataProviderOverride(dbUpgrade.provider);
        const upgradedRoom = await server.GetOrCreateRoom(upgradeId, ownerUser, dbUpgrade.provider);
        expect(upgradedRoom!.RoomKind).toBe('text');
        expect(upgradedRoom!.Doc.getMap('deckMeta').size).toBe(0);
        expect(upgradedRoom!.Doc.getMap('slidesById').size).toBe(0);
        expect(upgradedRoom!.Doc.getArray('slideOrder').length).toBe(0);
        expect(upgradedRoom!.Doc.getText('content').toString()).toBe(deckShapedJson);
        await assertClientEditFlushAndSaveSucceed(upgradeId, upgradedRoom!.Doc, dbUpgrade.provider, dbUpgrade.versions, 'upgrade-json-edit');

        // (d) Compaction returns an explicit ErrorMessage when room state validation refuses the doc
        const invalidId = 'bb240000-0000-4000-8000-000000000026';
        const dbInvalid = createInMemoryStorage('Plain text body', undefined, null, { artifactId: invalidId, artifactType: 'JSON' });
        server.SetMetadataProviderOverride(dbInvalid.provider);
        const invalidRoom = await server.GetOrCreateRoom(invalidId, ownerUser, dbInvalid.provider);
        invalidRoom!.Doc.transact(() => {
            invalidRoom!.Doc.getMap('deckMeta').set('DeckID', 'corrupt-foreign-root');
        }, 'test-corrupt');
        const refusedCompact = await server.CompactRoomToArtifactVersion(invalidId, ownerUser, { Provider: dbInvalid.provider });
        expect(refusedCompact.Saved).toBe(false);
        expect(refusedCompact.ErrorMessage).toMatch(/deckMeta.*forbidden/i);
    });

    it('applies only the changed text range when accepting a text suggestion, preserving concurrent typing and co-editor undo (Cycle 2 Repair F-2)', () => {
        const initialText = 'Intro para.\nBody para.\nClosing para.';

        // 1. Concurrent insert outside the anchor must remain in place (NOT shifted to index 0)
        const serverDoc = new Y.Doc();
        serverDoc.transact(() => {
            serverDoc.getText('content').insert(0, initialText);
            serverDoc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                'sugg-text-closing',
                JSON.stringify({
                    SuggestionID: 'sugg-text-closing',
                    Status: 'Pending',
                    OriginalSlice: 'Closing para.',
                    ProposedReplacement: 'Closing summary.',
                })
            );
        }, 'seed');

        const peerDoc = new Y.Doc();
        Y.applyUpdate(peerDoc, Y.encodeStateAsUpdate(serverDoc));

        // Co-editor concurrently inserts 'CLAIRE ' after 'Intro ' while server accepts closing-paragraph suggestion
        peerDoc.transact(() => {
            peerDoc.getText('content').insert('Intro '.length, 'CLAIRE ');
        }, 'local');
        const peerDelta = Y.encodeStateAsUpdate(peerDoc, Y.encodeStateVector(serverDoc));

        const reviewRes = ExecuteServerReviewTransactionOnDoc(serverDoc, {
            RoomKind: 'text',
            SuggestionID: 'sugg-text-closing',
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: serverDoc.getText('content').toString(),
        });
        expect(reviewRes.Success).toBe(true);
        expect(serverDoc.getText('content').toString()).toBe('Intro para.\nBody para.\nClosing summary.');

        const serverDelta = Y.encodeStateAsUpdate(serverDoc, Y.encodeStateVector(peerDoc));
        Y.applyUpdate(serverDoc, peerDelta, 'remote');
        Y.applyUpdate(peerDoc, serverDelta, 'remote');
        expect(serverDoc.getText('content').toString()).toBe('Intro CLAIRE para.\nBody para.\nClosing summary.');
        expect(peerDoc.getText('content').toString()).toBe('Intro CLAIRE para.\nBody para.\nClosing summary.');

        serverDoc.destroy();
        peerDoc.destroy();

        // 2. Co-editor's undo of their own earlier insertion still works cleanly AFTER text suggestion accept
        const docServer2 = new Y.Doc();
        docServer2.transact(() => {
            docServer2.getText('content').insert(0, initialText);
            docServer2.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                'sugg-text-undo',
                JSON.stringify({
                    SuggestionID: 'sugg-text-undo',
                    Status: 'Pending',
                    OriginalSlice: 'Closing para.',
                    ProposedReplacement: 'Closing summary.',
                })
            );
        }, 'seed');

        const docEditor = new Y.Doc();
        Y.applyUpdate(docEditor, Y.encodeStateAsUpdate(docServer2));
        const undoManager = new Y.UndoManager(docEditor.getText('content'), {
            trackedOrigins: new Set(['local']),
            captureTimeout: 0,
        });

        // Co-editor types 'CLAIRE ' after 'Intro ' and syncs to server BEFORE accept
        docEditor.transact(() => {
            docEditor.getText('content').insert('Intro '.length, 'CLAIRE ');
        }, 'local');
        Y.applyUpdate(docServer2, Y.encodeStateAsUpdate(docEditor, Y.encodeStateVector(docServer2)), 'remote');
        expect(docServer2.getText('content').toString()).toBe('Intro CLAIRE para.\nBody para.\nClosing para.');

        // Server accepts suggestion on closing paragraph and syncs to co-editor
        const accept2 = ExecuteServerReviewTransactionOnDoc(docServer2, {
            RoomKind: 'text',
            SuggestionID: 'sugg-text-undo',
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: docServer2.getText('content').toString(),
        });
        expect(accept2.Success).toBe(true);
        Y.applyUpdate(docEditor, Y.encodeStateAsUpdate(docServer2, Y.encodeStateVector(docEditor)), 'remote');
        expect(docEditor.getText('content').toString()).toBe('Intro CLAIRE para.\nBody para.\nClosing summary.');

        // Co-editor undoes their own insertion — ONLY 'CLAIRE ' is reverted; accepted suggestion stays intact!
        undoManager.undo();
        expect(docEditor.getText('content').toString()).toBe('Intro para.\nBody para.\nClosing summary.');

        undoManager.destroy();
        docEditor.destroy();
        docServer2.destroy();
    });

    it('refuses accepting unhashed Diagram/Workflow FallbackSuggestions while still allowing reject, and validates+stamps hashes on the live propose_suggestion hook (Cycle 2 Repair F-3)', async () => {
        // Source 1a: Diagram FallbackSuggestion in version Configuration with full-document replacement and NO stored hash
        const diagArtId = 'bb310000-0000-4000-8000-000000000031';
        const baseDoc = makeBaseDiagram();
        const baseJson = ExportDiagramToJson(baseDoc, false);
        const proposedDoc = makeBaseDiagram();
        proposedDoc.Title = 'ICF Full-Doc Proposed Title';
        const proposedFullJson = ExportDiagramToJson(proposedDoc, false);

        const unhashedFallbackSuggestion = {
            SuggestionID: 'sugg-unhashed-fallback-diag',
            Domain: 'diagram',
            ArtifactID: diagArtId,
            Status: 'Pending',
            ProposedReplacement: proposedFullJson,
        };
        const dbDiag = createInMemoryStorage(baseJson, undefined, JSON.stringify({ suggestions: [unhashedFallbackSuggestion] }), {
            artifactId: diagArtId,
            artifactType: 'Diagram',
        });
        server.SetMetadataProviderOverride(dbDiag.provider);
        const roomDiag = await server.GetOrCreateRoom(diagArtId, ownerUser, dbDiag.provider);
        // Simulate newer work (node n-added) added after the unhashed suggestion was written to Configuration
        const withAdded = makeBaseDiagram();
        withAdded.Nodes.push({
            ID: 'n-added',
            Kind: 'process',
            Label: 'New Concurrent Node',
            Position: { X: 360, Y: 120 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        PopulateDiagramCrdt(roomDiag!.Doc, withAdded, { Origin: 'remote' });
        // Remove from live map so FallbackSuggestions path is exercised directly
        roomDiag!.Doc.transact(() => {
            roomDiag!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).delete('sugg-unhashed-fallback-diag');
        }, 'test-setup');

        const acceptUnhashedDiag = await server.ApplyServerReviewTransaction({
            ArtifactID: diagArtId,
            SuggestionID: 'sugg-unhashed-fallback-diag',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbDiag.provider,
        });
        expect(acceptUnhashedDiag.Success).toBe(false);
        expect(acceptUnhashedDiag.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomDiag!.Doc)!).Nodes.some((n) => n.ID === 'n-added')).toBe(true);

        // Reject MUST STILL BE ALLOWED on unhashed Diagram suggestion
        const rejectUnhashedDiag = await server.ApplyServerReviewTransaction({
            ArtifactID: diagArtId,
            SuggestionID: 'sugg-unhashed-fallback-diag',
            Decision: 'reject',
            User: ownerUser,
            Provider: dbDiag.provider,
        });
        expect(rejectUnhashedDiag.Success).toBe(true);
        expect(rejectUnhashedDiag.Status).toBe('Rejected');

        // Source 1b: Workflow FallbackSuggestion without stored hash is also refused on accept and allowed on reject
        const wfArtId = 'bb320000-0000-4000-8000-000000000032';
        const baseWf = makeBaseWorkflowJson(true);
        const wfPatch = JSON.stringify({ VisualNodesByID: { 'step-1': { Position: { X: 250, Y: 120 }, Size: { Width: 200, Height: 64 } } } });
        const dbWf = createInMemoryStorage(
            baseWf,
            undefined,
            JSON.stringify({
                suggestions: [
                    { SuggestionID: 'sugg-unhashed-wf', Domain: 'workflow', ArtifactID: wfArtId, Status: 'Pending', ProposedReplacement: wfPatch },
                ],
            }),
            { artifactId: wfArtId, artifactType: 'Workflow' }
        );
        server.SetMetadataProviderOverride(dbWf.provider);
        const acceptUnhashedWf = await server.ApplyServerReviewTransaction({
            ArtifactID: wfArtId,
            SuggestionID: 'sugg-unhashed-wf',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbWf.provider,
        });
        expect(acceptUnhashedWf.Success).toBe(false);
        expect(acceptUnhashedWf.ErrorCode).toBe('STALE_REVISION');
        const rejectUnhashedWf = await server.ApplyServerReviewTransaction({
            ArtifactID: wfArtId,
            SuggestionID: 'sugg-unhashed-wf',
            Decision: 'reject',
            User: ownerUser,
            Provider: dbWf.provider,
        });
        expect(rejectUnhashedWf.Success).toBe(true);
        expect(rejectUnhashedWf.Status).toBe('Rejected');

        // Source 2: Live 'propose_suggestion' hook MUST validate candidates AND stamp ExpectedRevisionHash!
        const hookArtId = 'bb330000-0000-4000-8000-000000000033';
        const hookBaseJson = ExportDiagramToJson(makeBaseDiagram(), false);
        const dbHook = createInMemoryStorage(hookBaseJson, undefined, null, { artifactId: hookArtId, artifactType: 'Diagram' });
        server.SetMetadataProviderOverride(dbHook.provider);
        const hookRoom = await server.GetOrCreateRoom(hookArtId, ownerUser, dbHook.provider);
        const liveHook = GetArtifactLiveMutationHook();
        expect(liveHook).toBeTypeOf('function');

        // 2a. Invalid Diagram suggestion via live hook (bare {Kind:'upsert-node'}) MUST be rejected and NOT stored
        const invalidHookRes = await liveHook!({
            artifactId: hookArtId,
            previousContent: hookBaseJson,
            updatedContent: hookBaseJson,
            tool: 'propose_suggestion',
            contextUser: ownerUser,
            configurationPatch: {
                suggestions: [
                    {
                        SuggestionID: 'sugg-live-hook-invalid',
                        Domain: 'diagram',
                        ArtifactID: hookArtId,
                        Status: 'Pending',
                        ProposedReplacement: JSON.stringify({ Kind: 'upsert-node' }),
                    },
                ],
            },
        });
        expect(invalidHookRes).toBeUndefined();
        expect(hookRoom!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).has('sugg-live-hook-invalid')).toBe(false);

        // 2b. Valid full-document Diagram suggestion emitted WITHOUT hash via live hook gets hash-stamped automatically;
        //     then adding node n-later makes accept fail with STALE_REVISION instead of deleting n-later!
        const validHookRes = await liveHook!({
            artifactId: hookArtId,
            previousContent: hookBaseJson,
            updatedContent: hookBaseJson,
            tool: 'propose_suggestion',
            contextUser: ownerUser,
            configurationPatch: {
                suggestions: [
                    {
                        SuggestionID: 'sugg-live-hook-valid',
                        Domain: 'diagram',
                        ArtifactID: hookArtId,
                        Status: 'Pending',
                        ProposedReplacement: proposedFullJson,
                    },
                ],
            },
        });
        expect(validHookRes).toBeDefined();
        const storedFromHook = JSON.parse(
            hookRoom!.Doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).get('sugg-live-hook-valid')!
        ) as { ExpectedRevisionHash?: string };
        expect(typeof storedFromHook.ExpectedRevisionHash).toBe('string');
        expect(storedFromHook.ExpectedRevisionHash!.length).toBe(64);

        // Add node n-later concurrently -> accepting the hook-stamped suggestion MUST return STALE_REVISION and preserve n-later!
        const withLater = makeBaseDiagram();
        withLater.Nodes.push({
            ID: 'n-later',
            Kind: 'process',
            Label: 'Later Addition',
            Position: { X: 400, Y: 100 },
            Size: { Width: 180, Height: 60 },
            Ports: [],
            PageID: 'page-1',
            LayerID: 'layer-1',
        });
        PopulateDiagramCrdt(hookRoom!.Doc, withLater, { Origin: 'remote' });
        const staleAfterHook = await server.ApplyServerReviewTransaction({
            ArtifactID: hookArtId,
            SuggestionID: 'sugg-live-hook-valid',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbHook.provider,
        });
        expect(staleAfterHook.Success).toBe(false);
        expect(staleAfterHook.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(hookRoom!.Doc)!).Nodes.some((n) => n.ID === 'n-later')).toBe(true);
    });

    it('enforces block-anchored text suggestions from real DocumentToolLibrary (empty slice, duplicate slice, unanchored denial, and block-level target hash) (Cycle 3 Repair F-1)', async () => {
        const docLib = new DocumentToolLibrary();
        const sevenBlockDoc = [
            '# ICF Flight Sheet Charter',
            '',
            'Overview of Claire Dubois tasting governance.',
            '',
            'Judges must sign before release.',
            '',
            '## Archival Controls',
            '',
            'Stewards must sign before archive.',
            '',
            '## Closing Note',
            '',
            'Draft archive note.',
        ].join('\n');

        const parsedBlocks = docLib.ParseLogicalBlocks(sevenBlockDoc);
        expect(parsedBlocks).toHaveLength(7);
        expect(parsedBlocks[2]!.blockId).toBe('blk-3');
        expect(parsedBlocks[4]!.blockId).toBe('blk-5');
        expect(parsedBlocks[6]!.blockId).toBe('blk-7');

        // (a) Real DocumentToolLibrary propose_suggestion with blk-7 and empty originalSlice ""
        const emptySliceProposal = await docLib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { blockId: 'blk-7' },
                originalSlice: '',
                proposedReplacement: 'Flight sheets are archived.',
                rationale: 'Finalize archival confirmation in blk-7.',
            },
            sevenBlockDoc,
            { artifactId: 'bb410000-0000-4000-8000-000000000041', contextUser: ownerUser }
        );
        expect(emptySliceProposal.success).toBe(true);
        const emptySliceRecord = (emptySliceProposal.data as { suggestion: Record<string, string | object> }).suggestion;

        // ValidateAndStampSuggestionForRoom accepts it AND stamps a 64-hex block-level hash
        const stampDocA = new Y.Doc();
        stampDocA.getText('content').insert(0, sevenBlockDoc);
        const stampedEmpty = ValidateAndStampSuggestionForRoom({
            RoomKind: 'text',
            Doc: stampDocA,
            LiveContent: sevenBlockDoc,
            SuggestionRecord: emptySliceRecord as Record<string, never>,
        });
        expect(stampedEmpty.Ok).toBe(true);
        expect(typeof stampedEmpty.Record?.['ExpectedRevisionHash']).toBe('string');
        expect((stampedEmpty.Record?.['ExpectedRevisionHash'] as string).length).toBe(64);
        stampDocA.destroy();

        // Accepting the RAW tool record (even without stamped hash) replaces ONLY blk-7, preserving blocks 1..6!
        const docEmpty = new Y.Doc();
        docEmpty.transact(() => {
            docEmpty.getText('content').insert(0, sevenBlockDoc);
            docEmpty.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                String(emptySliceRecord['SuggestionID']),
                JSON.stringify(emptySliceRecord)
            );
        }, 'seed');
        const emptyAccept = ExecuteServerReviewTransactionOnDoc(docEmpty, {
            RoomKind: 'text',
            SuggestionID: String(emptySliceRecord['SuggestionID']),
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: sevenBlockDoc,
        });
        expect(emptyAccept.Success).toBe(true);
        const afterEmptyText = docEmpty.getText('content').toString();
        expect(afterEmptyText).toContain('# ICF Flight Sheet Charter');
        expect(afterEmptyText).toContain('Judges must sign before release.');
        expect(afterEmptyText).toContain('Stewards must sign before archive.');
        expect(afterEmptyText).toContain('Flight sheets are archived.');
        expect(afterEmptyText).not.toContain('Draft archive note.');
        expect(docLib.ParseLogicalBlocks(afterEmptyText)).toHaveLength(7);
        docEmpty.destroy();

        // Editing blk-7 concurrently invalidates the stamped block-level hash (STALE_REVISION), while editing blk-2 keeps it valid!
        const docHashCheck = new Y.Doc();
        const editedBlk2 = sevenBlockDoc.replace('Overview of Claire Dubois tasting governance.', 'Updated overview for Claire Dubois.');
        docHashCheck.transact(() => {
            docHashCheck.getText('content').insert(0, editedBlk2);
            docHashCheck.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                String(stampedEmpty.SuggestionID),
                JSON.stringify(stampedEmpty.Record)
            );
        }, 'seed');
        const okAfterUnrelatedBlk2Edit = ExecuteServerReviewTransactionOnDoc(docHashCheck, {
            RoomKind: 'text',
            SuggestionID: String(stampedEmpty.SuggestionID),
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: editedBlk2,
        });
        expect(okAfterUnrelatedBlk2Edit.Success).toBe(true);
        expect(docHashCheck.getText('content').toString()).toContain('Updated overview for Claire Dubois.');
        expect(docHashCheck.getText('content').toString()).toContain('Flight sheets are archived.');
        docHashCheck.destroy();

        const docStaleBlk7 = new Y.Doc();
        const editedBlk7 = sevenBlockDoc.replace('Draft archive note.', 'Peer edited blk-7 directly.');
        docStaleBlk7.transact(() => {
            docStaleBlk7.getText('content').insert(0, editedBlk7);
            docStaleBlk7.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                String(stampedEmpty.SuggestionID),
                JSON.stringify(stampedEmpty.Record)
            );
        }, 'seed');
        const staleBlk7Res = ExecuteServerReviewTransactionOnDoc(docStaleBlk7, {
            RoomKind: 'text',
            SuggestionID: String(stampedEmpty.SuggestionID),
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: editedBlk7,
        });
        expect(staleBlk7Res.Success).toBe(false);
        expect(staleBlk7Res.ErrorCode).toBe('STALE_REVISION');
        docStaleBlk7.destroy();

        // (b) Real DocumentToolLibrary propose_suggestion with duplicated "must sign" anchored specifically to blk-5
        const dupSliceProposal = await docLib.InvokeTool(
            'propose_suggestion',
            {
                anchor: { blockId: 'blk-5' },
                originalSlice: 'must sign',
                proposedReplacement: 'must countersign',
                rationale: 'Stewards require dual countersignature.',
            },
            sevenBlockDoc,
            { artifactId: 'bb420000-0000-4000-8000-000000000042', contextUser: ownerUser }
        );
        expect(dupSliceProposal.success).toBe(true);
        const dupSliceRecord = (dupSliceProposal.data as { suggestion: Record<string, string | object> }).suggestion;

        const docDup = new Y.Doc();
        docDup.transact(() => {
            docDup.getText('content').insert(0, sevenBlockDoc);
            docDup.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                String(dupSliceRecord['SuggestionID']),
                JSON.stringify(dupSliceRecord)
            );
        }, 'seed');
        const dupAccept = ExecuteServerReviewTransactionOnDoc(docDup, {
            RoomKind: 'text',
            SuggestionID: String(dupSliceRecord['SuggestionID']),
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: sevenBlockDoc,
        });
        expect(dupAccept.Success).toBe(true);
        const afterDupText = docDup.getText('content').toString();
        expect(afterDupText).toContain('Judges must sign before release.'); // blk-3 UNTOUCHED!
        expect(afterDupText).toContain('Stewards must countersign before archive.'); // blk-5 UPDATED!
        docDup.destroy();

        // If "must sign" is removed from blk-5 (even while still in blk-3), accept MUST return STALE_REVISION!
        const docMissingInBlk5 = new Y.Doc();
        const blk5Changed = sevenBlockDoc.replace('Stewards must sign before archive.', 'Stewards archive electronically.');
        docMissingInBlk5.transact(() => {
            docMissingInBlk5.getText('content').insert(0, blk5Changed);
            docMissingInBlk5.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                String(dupSliceRecord['SuggestionID']),
                JSON.stringify(dupSliceRecord)
            );
        }, 'seed');
        const staleInBlk5 = ExecuteServerReviewTransactionOnDoc(docMissingInBlk5, {
            RoomKind: 'text',
            SuggestionID: String(dupSliceRecord['SuggestionID']),
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: blk5Changed,
        });
        expect(staleInBlk5.Success).toBe(false);
        expect(staleInBlk5.ErrorCode).toBe('STALE_REVISION');
        docMissingInBlk5.destroy();

        // (c) Unanchored empty slice AND unanchored duplicate slice are rejected at BOTH proposal time AND accept time!
        const docUnanchored = new Y.Doc();
        docUnanchored.transact(() => {
            docUnanchored.getText('content').insert(0, sevenBlockDoc);
            docUnanchored.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                'sugg-unanchored-empty',
                JSON.stringify({
                    SuggestionID: 'sugg-unanchored-empty',
                    Status: 'Pending',
                    OriginalSlice: '',
                    ProposedReplacement: 'Wipe whole document.',
                })
            );
            docUnanchored.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(
                'sugg-unanchored-dup',
                JSON.stringify({
                    SuggestionID: 'sugg-unanchored-dup',
                    Status: 'Pending',
                    OriginalSlice: 'must sign',
                    ProposedReplacement: 'must countersign',
                })
            );
        }, 'seed');

        expect(
            ValidateAndStampSuggestionForRoom({
                RoomKind: 'text',
                Doc: docUnanchored,
                LiveContent: sevenBlockDoc,
                SuggestionRecord: {
                    SuggestionID: 'sugg-unanchored-empty',
                    Status: 'Pending',
                    OriginalSlice: '',
                    ProposedReplacement: 'Wipe whole document.',
                },
            }).Ok
        ).toBe(false);
        expect(
            ValidateAndStampSuggestionForRoom({
                RoomKind: 'text',
                Doc: docUnanchored,
                LiveContent: sevenBlockDoc,
                SuggestionRecord: {
                    SuggestionID: 'sugg-unanchored-dup',
                    Status: 'Pending',
                    OriginalSlice: 'must sign',
                    ProposedReplacement: 'must countersign',
                },
            }).Ok
        ).toBe(false);

        const acceptEmptyUnanchored = ExecuteServerReviewTransactionOnDoc(docUnanchored, {
            RoomKind: 'text',
            SuggestionID: 'sugg-unanchored-empty',
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: sevenBlockDoc,
        });
        expect(acceptEmptyUnanchored.Success).toBe(false);
        expect(acceptEmptyUnanchored.ErrorCode).toBe('INVALID_CONTENT');
        expect(docUnanchored.getText('content').toString()).toBe(sevenBlockDoc);

        const acceptDupUnanchored = ExecuteServerReviewTransactionOnDoc(docUnanchored, {
            RoomKind: 'text',
            SuggestionID: 'sugg-unanchored-dup',
            Decision: 'accept',
            ReviewerUserID: ownerUser.ID,
            IsOwner: true,
            CurrentContent: sevenBlockDoc,
        });
        expect(acceptDupUnanchored.Success).toBe(false);
        expect(acceptDupUnanchored.ErrorCode).toBe('INVALID_CONTENT');
        expect(docUnanchored.getText('content').toString()).toBe(sevenBlockDoc);
        docUnanchored.destroy();
    });

    it('retains orphan Diagram edges across suggestion accept + default version save so peer undo restores the deleted node and peer edge, then cleans up after undo window (Cycle 3 Repair F-2)', async () => {
        const artId = 'bb430000-0000-4000-8000-000000000043';
        const baseDoc = makeBaseDiagram();
        const baseJson = ExportDiagramToJson(baseDoc, false);
        const db = createInMemoryStorage(baseJson, undefined, null, { artifactId: artId, artifactType: 'Diagram' });
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(artId, ownerUser, db.provider);

        // Two peers sync from the live server room
        const peerA = new Y.Doc();
        const peerB = new Y.Doc();
        Y.applyUpdate(peerA, Y.encodeStateAsUpdate(room!.Doc));
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(room!.Doc));
        const undoA = new Y.UndoManager(
            DIAGRAM_CONTENT_ROOT_NAMES.map((r) => peerA.getMap<unknown>(r)),
            { trackedOrigins: new Set(['local']), captureTimeout: 0 }
        );
        const disposeGuardA = AttachDiagramUndoRowGuard(peerA, undoA);

        // Peer B adds edge e-peer-2 to n-evidence while Peer A deletes n-evidence concurrently
        peerB.transact(() => {
            const e2 = new Y.Map<unknown>();
            e2.set('ID', 'e-peer-2');
            e2.set('SourceNodeID', 'n-committee');
            e2.set('TargetNodeID', 'n-evidence');
            e2.set('Label', 'Audit Escalation');
            e2.set('PageID', 'page-1');
            e2.set('LayerID', 'layer-1');
            peerB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-peer-2', e2);
        }, 'local');
        peerA.transact(() => {
            peerA.getMap(DIAGRAM_NODES_MAP).delete('n-evidence');
        }, 'local');

        Y.applyUpdate(room!.Doc, Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(room!.Doc)), 'remote');
        Y.applyUpdate(room!.Doc, Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(room!.Doc)), 'remote');
        expect(room!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer-2')).toBe(true);
        expect(ReadDiagramFromCrdt(room!.Doc)!.Document.Edges).toHaveLength(0);

        // Propose and accept an unrelated label suggestion on n-committee with default SaveVersion: true
        const liveBeforePropose = ReconstructDiagramJsonFromCrdt(room!.Doc)!;
        const propRes = await server.ApplyServerSuggestionProposal({
            ArtifactID: artId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-f2-label',
                Domain: 'diagram',
                ArtifactID: artId,
                Anchor: { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-committee' },
                OriginalSlice: 'Committee Review',
                ProposedReplacement: 'ICF Jury Sign-Off',
                Status: 'Pending',
                ExpectedRevisionHash: ComputeSuggestionTargetHash('diagram', liveBeforePropose, {
                    Anchor: { Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-committee' },
                    OriginalSlice: 'Committee Review',
                    ProposedReplacement: 'ICF Jury Sign-Off',
                }),
            },
        });
        expect(propRes.Success).toBe(true);

        const acceptRes = await server.ApplyServerReviewTransaction({
            ArtifactID: artId,
            SuggestionID: 'sugg-f2-label',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptRes.Success).toBe(true);
        expect(acceptRes.VersionSaved).toBe(true);
        expect(acceptRes.VersionID).toBeTruthy();

        // Saved version is clean materialized JSON (0 dangling edges), yet raw e-peer-2 is STILL retained for peer undo!
        const savedVersionDoc = ImportDiagramFromJson(db.versions[db.versions.length - 1]!.Content);
        expect(savedVersionDoc.Nodes.find((n) => n.ID === 'n-committee')?.Label).toBe('ICF Jury Sign-Off');
        expect(savedVersionDoc.Edges).toHaveLength(0);
        expect(room!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer-2')).toBe(true);

        // Sync server updates to Peer A, Peer A undoes deleting n-evidence, syncs back -> BOTH n-evidence AND e-peer-2 return!
        Y.applyUpdate(peerA, Y.encodeStateAsUpdate(room!.Doc, Y.encodeStateVector(peerA)), 'remote');
        expect(undoA.undo()).not.toBeNull();
        Y.applyUpdate(room!.Doc, Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(room!.Doc)), 'remote');

        const afterUndoDoc = ReadDiagramFromCrdt(room!.Doc)!.Document;
        expect(afterUndoDoc.Nodes.find((n) => n.ID === 'n-evidence')).toBeDefined();
        expect(afterUndoDoc.Nodes.find((n) => n.ID === 'n-committee')?.Label).toBe('ICF Jury Sign-Off');
        expect(afterUndoDoc.Edges.find((e) => e.ID === 'e-peer-2')?.Label).toBe('Audit Escalation');

        // Active connected room also defers cleanup during undo window and cleans up once window elapses
        peerA.transact(() => { peerA.getMap(DIAGRAM_NODES_MAP).delete('n-evidence'); }, 'local');
        Y.applyUpdate(room!.Doc, Y.encodeStateAsUpdate(peerA, Y.encodeStateVector(room!.Doc)), 'remote');
        const fakeConn = {
            User: ownerUser,
            Socket: { readyState: WsClient.CLOSED, send: () => undefined },
        } as unknown as Parameters<typeof room.Connections.add>[0];
        room!.Connections.add(fakeConn);
        try {
            const withinWindow = await server.CompactRoomToArtifactVersion(artId, ownerUser, { Provider: db.provider });
            expect(withinWindow.Saved).toBe(true);
            expect(room!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer-2')).toBe(true);

            // Advance past undo window -> compaction now runs SERVER_REPAIR_ORIGIN cleanup!
            room!.DiagramRepairEligibleAtMs = Date.now() - 1;
            const origins: unknown[] = [];
            room!.Doc.on('update', (_u, o) => origins.push(o));
            const afterWindow = await server.CompactRoomToArtifactVersion(artId, ownerUser, { Provider: db.provider });
            expect(afterWindow.Saved).toBe(true);
            expect(origins).toContain(SERVER_REPAIR_ORIGIN);
            expect(room!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer-2')).toBe(false);
        } finally {
            room!.Connections.delete(fakeConn);
        }

        disposeGuardA();
        undoA.destroy();
        peerA.destroy();
        peerB.destroy();
    });

    it('reports VersionSaved=false and VersionSaveError explicitly when version compaction fails after applying a review (Cycle 3 Repair F-3)', async () => {
        const makeReviewRoom = async (artId: string, failVersionSave: boolean) => {
            const baseJson = ExportDiagramToJson(makeBaseDiagram(), false);
            const anchor = { domain: 'diagram', pageId: 'page-1', kind: 'node', elementId: 'n-committee' };
            const hash = ComputeSuggestionTargetHash('diagram', baseJson, {
                Anchor: { Domain: 'diagram', PageID: 'page-1', Kind: 'node', ElementID: 'n-committee' },
                OriginalSlice: 'Committee Review',
                ProposedReplacement: 'ICF Final Panel',
            });
            const cfg = JSON.stringify({
                suggestions: [
                    {
                        SuggestionID: 'sugg-f3-save-fail',
                        Domain: 'diagram',
                        ArtifactID: artId,
                        Anchor: anchor,
                        Status: 'Pending',
                        ExpectedRevisionHash: hash,
                        OriginalSlice: 'Committee Review',
                        ProposedReplacement: 'ICF Final Panel',
                    },
                ],
            });
            const db = createInMemoryStorage(baseJson, undefined, cfg, { artifactId: artId, artifactType: 'Diagram' });
            if (failVersionSave) {
                const origGet = db.provider.GetEntityObject.bind(db.provider);
                db.provider.GetEntityObject = (async (entityName: string, user?: UserInfo) => {
                    const obj = await origGet(entityName, user);
                    if (entityName === 'MJ: Artifact Versions') {
                        (obj as { Save: () => Promise<boolean>; LatestResult: { CompleteMessage: string } }).Save = async () => {
                            (obj as { LatestResult: { CompleteMessage: string } }).LatestResult = {
                                CompleteMessage: 'DB deadlock while persisting version row',
                            };
                            return false;
                        };
                    }
                    return obj;
                }) as IMetadataProvider['GetEntityObject'];
            }
            return db;
        };

        // Case 1: Compaction lease held by another server instance
        const leaseArtId = 'bb440000-0000-4000-8000-000000000044';
        const dbLease = await makeReviewRoom(leaseArtId, false);
        server.SetMetadataProviderOverride(dbLease.provider);
        const busyRelay = Object.assign(new InMemoryYjsRoomRelay(), {
            TryAcquireCompactionLease: async () => false,
            ReleaseCompactionLease: async () => undefined,
        });
        server.SetRoomRelay(busyRelay);
        const leaseRes = await server.ApplyServerReviewTransaction({
            ArtifactID: leaseArtId,
            SuggestionID: 'sugg-f3-save-fail',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbLease.provider,
        });
        expect(leaseRes.Success).toBe(true);
        expect(leaseRes.Status).toBe('Accepted');
        expect(leaseRes.VersionSaved).toBe(false);
        expect(leaseRes.VersionID).toBeUndefined();
        expect(leaseRes.VersionNumber).toBeUndefined();
        expect(leaseRes.VersionSaveError).toMatch(/compaction lease/i);
        expect(leaseRes.ErrorMessage).toMatch(/compaction lease/i);

        // Case 2: Version entity Save() fails with a database error
        await server.Shutdown();
        server = new TestDiagramCollaborationServer();
        const dbFailArtId = 'bb450000-0000-4000-8000-000000000045';
        const dbFail = await makeReviewRoom(dbFailArtId, true);
        server.SetMetadataProviderOverride(dbFail.provider);
        const dbFailRes = await server.ApplyServerReviewTransaction({
            ArtifactID: dbFailArtId,
            SuggestionID: 'sugg-f3-save-fail',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbFail.provider,
        });
        expect(dbFailRes.Success).toBe(true);
        expect(dbFailRes.Status).toBe('Accepted');
        expect(dbFailRes.VersionSaved).toBe(false);
        expect(dbFailRes.VersionID).toBeUndefined();
        expect(dbFailRes.VersionSaveError).toMatch(/DB deadlock while persisting version row/i);
    });

    it('includes Metadata and SemanticModel in set-meta suggestion target hashes so concurrent edits return STALE_REVISION (Cycle 3 Repair F-2)', async () => {
        const makeMetaDiagram = () => {
            const d = makeBaseDiagram();
            d.Groups.push({
                ID: 'grp-meta',
                Kind: 'group',
                Label: 'Governance',
                Position: { X: 40, Y: 20 },
                Size: { Width: 300, Height: 220 },
                PageID: 'page-1',
                LayerID: 'layer-1',
            });
            d.Metadata = { Reviewed: false, Budget: 1000 };
            d.SemanticModel = { Kind: 'flowchart', Directions: { 'grp-meta': 'TB' } };
            return d;
        };

        // 1. Concurrent Metadata edit invalidates a set-meta suggestion targeting Metadata
        const metaArtId = 'bb460000-0000-4000-8000-000000000046';
        const baseMetaJson = ExportDiagramToJson(makeMetaDiagram(), false);
        const dbMeta = createInMemoryStorage(baseMetaJson, undefined, null, { artifactId: metaArtId, artifactType: 'Diagram' });
        server.SetMetadataProviderOverride(dbMeta.provider);
        const roomMeta = await server.GetOrCreateRoom(metaArtId, ownerUser, dbMeta.provider);

        const metaOp = { Kind: 'set-meta' as const, Changes: { Metadata: { Reviewed: true, Budget: 2500 } } };
        const propMeta = await server.ApplyServerSuggestionProposal({
            ArtifactID: metaArtId,
            User: readOnlyUser,
            Provider: dbMeta.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-meta-1',
                Domain: 'diagram',
                ArtifactID: metaArtId,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify(metaOp),
            },
        });
        expect(propMeta.Success).toBe(true);

        const peerMetaDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomMeta!.Doc)!);
        peerMetaDoc.Metadata = { Reviewed: true, Budget: 9999 };
        PopulateDiagramCrdt(roomMeta!.Doc, peerMetaDoc, { Origin: 'remote' });

        const staleMeta = await server.ApplyServerReviewTransaction({
            ArtifactID: metaArtId,
            SuggestionID: 'sugg-meta-1',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbMeta.provider,
        });
        expect(staleMeta.Success).toBe(false);
        expect(staleMeta.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomMeta!.Doc)!).Metadata).toEqual({
            Reviewed: true,
            Budget: 9999,
        });

        // 2. Concurrent SemanticModel edit invalidates a set-meta suggestion targeting SemanticModel
        const semArtId = 'bb470000-0000-4000-8000-000000000047';
        const dbSem = createInMemoryStorage(baseMetaJson, undefined, null, { artifactId: semArtId, artifactType: 'Diagram' });
        server.SetMetadataProviderOverride(dbSem.provider);
        const roomSem = await server.GetOrCreateRoom(semArtId, ownerUser, dbSem.provider);

        const semOp = { Kind: 'set-meta' as const, Changes: { SemanticModel: { Kind: 'flowchart' as const, Directions: { 'grp-meta': 'LR' as const } } } };
        const propSem = await server.ApplyServerSuggestionProposal({
            ArtifactID: semArtId,
            User: readOnlyUser,
            Provider: dbSem.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-sem-1',
                Domain: 'diagram',
                ArtifactID: semArtId,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify(semOp),
            },
        });
        expect(propSem.Success).toBe(true);

        const peerSemDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomSem!.Doc)!);
        peerSemDoc.SemanticModel = {
            Kind: 'state',
            States: { 'n-evidence': { Kind: 'state' } },
            Transitions: [],
        };
        PopulateDiagramCrdt(roomSem!.Doc, peerSemDoc, { Origin: 'remote' });

        const staleSem = await server.ApplyServerReviewTransaction({
            ArtifactID: semArtId,
            SuggestionID: 'sugg-sem-1',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbSem.provider,
        });
        expect(staleSem.Success).toBe(false);
        expect(staleSem.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomSem!.Doc)!).SemanticModel).toEqual({
            Kind: 'state',
            States: { 'n-evidence': { Kind: 'state' } },
            Transitions: [],
        });
    });

    it('re-resolves shifted positional blk-N text suggestions on insert/delete above while rejecting genuine edits and ambiguous duplicates (Cycle 3 Repair F-4)', () => {
        const docLib = new DocumentToolLibrary();
        const baseMarkdown = [
            '# ICF Judging Standards',
            '',
            'Preamble authored by Claire Dubois.',
            '',
            'Judges must sign before release.',
            '',
            'Stewards archive the blind tasting ledger.',
        ].join('\n');

        expect(docLib.ParseLogicalBlocks(baseMarkdown)[2]!.blockId).toBe('blk-3');
        expect(docLib.ParseLogicalBlocks(baseMarkdown)[3]!.blockId).toBe('blk-4');

        // Stamp a slice suggestion on blk-3 and a whole-block suggestion on blk-4
        const seedDoc = new Y.Doc();
        seedDoc.getText('content').insert(0, baseMarkdown);
        const stampedSlice = ValidateAndStampSuggestionForRoom({
            RoomKind: 'text',
            Doc: seedDoc,
            LiveContent: baseMarkdown,
            SuggestionRecord: {
                SuggestionID: 'sugg-shift-blk3',
                Domain: 'document',
                Anchor: { domain: 'document', blockId: 'blk-3' },
                OriginalSlice: 'must sign',
                ProposedReplacement: 'must countersign',
                Status: 'Pending',
            },
        });
        expect(stampedSlice.Ok).toBe(true);

        const stampedWhole = ValidateAndStampSuggestionForRoom({
            RoomKind: 'text',
            Doc: seedDoc,
            LiveContent: baseMarkdown,
            SuggestionRecord: {
                SuggestionID: 'sugg-shift-blk4',
                Domain: 'document',
                Anchor: { domain: 'document', blockId: 'blk-4' },
                OriginalSlice: '',
                ProposedReplacement: 'Stewards seal and archive the blind tasting ledger.',
                Status: 'Pending',
            },
        });
        expect(stampedWhole.Ok).toBe(true);
        seedDoc.destroy();

        const runAccept = (liveContent: string, record: Record<string, unknown>) => {
            const doc = new Y.Doc();
            doc.transact(() => {
                doc.getText('content').insert(0, liveContent);
                doc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set(String(record['SuggestionID']), JSON.stringify(record));
            }, 'seed');
            const res = ExecuteServerReviewTransactionOnDoc(doc, {
                RoomKind: 'text',
                SuggestionID: String(record['SuggestionID']),
                Decision: 'accept',
                ReviewerUserID: ownerUser.ID,
                IsOwner: true,
                CurrentContent: liveContent,
            });
            const after = doc.getText('content').toString();
            doc.destroy();
            return { res, after };
        };

        // 1. Insert unrelated paragraph ABOVE blk-3 -> old blk-3 shifts to blk-4 -> accept SUCCEEDS!
        const insertedAbove = [
            '# ICF Judging Standards',
            '',
            'Newly inserted board charter notice.',
            '',
            'Preamble authored by Claire Dubois.',
            '',
            'Judges must sign before release.',
            '',
            'Stewards archive the blind tasting ledger.',
        ].join('\n');
        const insertRes = runAccept(insertedAbove, stampedSlice.Record!);
        expect(insertRes.res.Success).toBe(true);
        expect(insertRes.after).toContain('Newly inserted board charter notice.');
        expect(insertRes.after).toContain('Judges must countersign before release.');

        // 2. Delete unrelated paragraph ABOVE blk-3 (and blk-4 shifts to blk-3 so blk-4 no longer exists!) -> BOTH succeed!
        const deletedAbove = [
            '# ICF Judging Standards',
            '',
            'Judges must sign before release.',
            '',
            'Stewards archive the blind tasting ledger.',
        ].join('\n');
        const deleteRes = runAccept(deletedAbove, stampedSlice.Record!);
        expect(deleteRes.res.Success).toBe(true);
        expect(deleteRes.after).toContain('Judges must countersign before release.');

        const deleteWholeRes = runAccept(deletedAbove, stampedWhole.Record!);
        expect(deleteWholeRes.res.Success).toBe(true);
        expect(deleteWholeRes.after).toContain('Stewards seal and archive the blind tasting ledger.');

        // 3. Genuine edit to target blk-3 -> 0 matching hashed blocks -> STALE_REVISION!
        const targetEdited = baseMarkdown.replace(
            'Judges must sign before release.',
            'Judges must sign promptly before release.'
        );
        const editedRes = runAccept(targetEdited, stampedSlice.Record!);
        expect(editedRes.res.Success).toBe(false);
        expect(editedRes.res.ErrorCode).toBe('STALE_REVISION');
        expect(editedRes.after).toBe(targetEdited);

        // 4. Shifted target with TWO identical copies -> ambiguous (> 1 match) -> STALE_REVISION!
        const ambiguousShift = [
            '# ICF Judging Standards',
            '',
            'Inserted notice above.',
            '',
            'Preamble authored by Claire Dubois.',
            '',
            'Judges must sign before release.',
            '',
            'Judges must sign before release.',
        ].join('\n');
        const ambigRes = runAccept(ambiguousShift, stampedSlice.Record!);
        expect(ambigRes.res.Success).toBe(false);
        expect(ambigRes.res.ErrorCode).toBe('STALE_REVISION');
        expect(ambigRes.after).toBe(ambiguousShift);
    });

    it('proposes and accepts delete-node / delete-edge / delete-group / delete-annotation with anchored annotations and detects concurrent annotation changes (Cycle 3 Repair F-5)', async () => {
        const makeAnnotatedDiagram = () => {
            const d = makeBaseDiagram();
            d.Groups.push({
                ID: 'grp-review',
                Kind: 'group',
                Label: 'Review Stage',
                Position: { X: 40, Y: 20 },
                Size: { Width: 300, Height: 260 },
                PageID: 'page-1',
                LayerID: 'layer-1',
            });
            d.Nodes[0].GroupID = 'grp-review';
            d.Annotations = [
                {
                    ID: 'ann-node',
                    Kind: 'callout',
                    Text: 'Verify Claire Dubois flight sign-off',
                    Position: { X: 320, Y: 40 },
                    Size: { Width: 180, Height: 70 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                    Anchor: { Kind: 'node', PageID: 'page-1', ElementID: 'n-evidence' },
                },
                {
                    ID: 'ann-edge',
                    Kind: 'sticky',
                    Text: 'Escalation link note',
                    Position: { X: 320, Y: 130 },
                    Size: { Width: 180, Height: 70 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                    Anchor: { Kind: 'edge', PageID: 'page-1', ElementID: 'e-1' },
                },
            ];
            return d;
        };

        // 1. Propose + accept delete-node with both a node-anchored and an edge-anchored annotation
        const artOk = 'bb480000-0000-4000-8000-000000000048';
        const dbOk = createInMemoryStorage(ExportDiagramToJson(makeAnnotatedDiagram(), false), undefined, null, {
            artifactId: artOk,
            artifactType: 'Diagram',
        });
        server.SetMetadataProviderOverride(dbOk.provider);
        const roomOk = await server.GetOrCreateRoom(artOk, ownerUser, dbOk.provider);

        const propDelNode = await server.ApplyServerSuggestionProposal({
            ArtifactID: artOk,
            User: readOnlyUser,
            Provider: dbOk.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-del-node-ann',
                Domain: 'diagram',
                ArtifactID: artOk,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify({ Kind: 'delete-node', NodeID: 'n-evidence', CascadeEdges: true }),
            },
        });
        expect(propDelNode.Success, propDelNode.ErrorMessage).toBe(true);

        const acceptDelNode = await server.ApplyServerReviewTransaction({
            ArtifactID: artOk,
            SuggestionID: 'sugg-del-node-ann',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbOk.provider,
        });
        expect(acceptDelNode.Success, acceptDelNode.ErrorMessage).toBe(true);
        const afterDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomOk!.Doc)!);
        expect(afterDoc.Nodes.find((n) => n.ID === 'n-evidence')).toBeUndefined();
        expect(afterDoc.Annotations?.find((a) => a.ID === 'ann-node')?.Anchor).toBeUndefined();
        expect(afterDoc.Annotations?.find((a) => a.ID === 'ann-node')?.Text).toBe('Verify Claire Dubois flight sign-off');
        expect(afterDoc.Annotations?.find((a) => a.ID === 'ann-edge')?.Anchor).toBeUndefined();

        // 2. Concurrent edit to an affected anchored annotation between propose and accept -> STALE_REVISION!
        const artStale = 'bb490000-0000-4000-8000-000000000049';
        const dbStale = createInMemoryStorage(ExportDiagramToJson(makeAnnotatedDiagram(), false), undefined, null, {
            artifactId: artStale,
            artifactType: 'Diagram',
        });
        server.SetMetadataProviderOverride(dbStale.provider);
        const roomStale = await server.GetOrCreateRoom(artStale, ownerUser, dbStale.provider);

        const propStale = await server.ApplyServerSuggestionProposal({
            ArtifactID: artStale,
            User: readOnlyUser,
            Provider: dbStale.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-del-node-ann-stale',
                Domain: 'diagram',
                ArtifactID: artStale,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify({ Kind: 'delete-node', NodeID: 'n-evidence', CascadeEdges: true }),
            },
        });
        expect(propStale.Success).toBe(true);

        const editedAnnDoc = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomStale!.Doc)!);
        editedAnnDoc.Annotations!.find((a) => a.ID === 'ann-node')!.Text = 'Updated critical audit remark';
        PopulateDiagramCrdt(roomStale!.Doc, editedAnnDoc, { Origin: 'remote' });

        const staleRes = await server.ApplyServerReviewTransaction({
            ArtifactID: artStale,
            SuggestionID: 'sugg-del-node-ann-stale',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbStale.provider,
        });
        expect(staleRes.Success).toBe(false);
        expect(staleRes.ErrorCode).toBe('STALE_REVISION');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomStale!.Doc)!).Nodes.find((n) => n.ID === 'n-evidence')).toBeDefined();

        // 3. Concurrent addition of a new annotation anchored to the target edge -> STALE_REVISION!
        const artEdgeAnn = 'bb500000-0000-4000-8000-000000000050';
        const dbEdge = createInMemoryStorage(ExportDiagramToJson(makeBaseDiagram(), false), undefined, null, {
            artifactId: artEdgeAnn,
            artifactType: 'Diagram',
        });
        server.SetMetadataProviderOverride(dbEdge.provider);
        const roomEdge = await server.GetOrCreateRoom(artEdgeAnn, ownerUser, dbEdge.provider);

        const propDelEdge = await server.ApplyServerSuggestionProposal({
            ArtifactID: artEdgeAnn,
            User: readOnlyUser,
            Provider: dbEdge.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-del-edge-ann',
                Domain: 'diagram',
                ArtifactID: artEdgeAnn,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify({ Kind: 'delete-edge', EdgeID: 'e-1' }),
            },
        });
        expect(propDelEdge.Success).toBe(true);

        const withNewAnn = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomEdge!.Doc)!);
        withNewAnn.Annotations = [
            {
                ID: 'ann-new-on-edge',
                Kind: 'sticky',
                Text: 'Peer added note on e-1',
                Position: { X: 280, Y: 120 },
                Size: { Width: 160, Height: 60 },
                PageID: 'page-1',
                LayerID: 'layer-1',
                Anchor: { Kind: 'edge', PageID: 'page-1', ElementID: 'e-1' },
            },
        ];
        PopulateDiagramCrdt(roomEdge!.Doc, withNewAnn, { Origin: 'remote' });

        const staleEdgeRes = await server.ApplyServerReviewTransaction({
            ArtifactID: artEdgeAnn,
            SuggestionID: 'sugg-del-edge-ann',
            Decision: 'accept',
            User: ownerUser,
            Provider: dbEdge.provider,
        });
        expect(staleEdgeRes.Success).toBe(false);
        expect(staleEdgeRes.ErrorCode).toBe('STALE_REVISION');
    });

    it('PR1-M07 F-1: concurrent two-Y.Doc single-axis moves (X-only vs Y-only) and resizes (Width-only vs Height-only) converge mirrors to winning visual tuple and merge without throwing', () => {
        const makeDraft = (x: number, y: number, w: number, h: number): string =>
            JSON.stringify({
                SchemaVersion: 1,
                Kind: 'Flow',
                Revision: 1,
                Agent: { Name: 'ICF Single-Axis Flow', TypeConfiguration: null },
                Base: {},
                StepsByID: {
                    'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true, PositionX: x, PositionY: y, Width: w, Height: h },
                },
                PathsByID: {},
                TriggersByID: {},
                ActionsByID: {},
                PromptsByID: {},
                SubAgentsByID: {},
                Notifications: null,
                FixtureRefsByStepID: {},
                VisualNodesByID: {
                    'step-1': { Position: { X: x, Y: y }, Size: { Width: w, Height: h } },
                },
                VisualSettings: { SchemaVersion: 1, Direction: 'TB' },
            });

        const baseStr = makeDraft(100, 100, 220, 72);
        const baseObj = JSON.parse(baseStr) as WorkflowDraftDocument;

        // Case 1: Author A moves X-only (100->300), Author B moves Y-only (100->400)
        const docA = new Y.Doc();
        const docB = new Y.Doc();
        const docObs = new Y.Doc();
        docA.transact(() => WriteWorkflowDraftMap(docA.getMap(WORKFLOW_DRAFT_MAP), baseStr, () => new Y.Map()));
        const initUpdate = Y.encodeStateAsUpdate(docA);
        Y.applyUpdate(docB, initUpdate);
        Y.applyUpdate(docObs, initUpdate);

        const aDraftStr = makeDraft(300, 100, 220, 72);
        const bDraftStr = makeDraft(100, 400, 220, 72);
        docA.transact(() => WriteWorkflowDraftMap(docA.getMap(WORKFLOW_DRAFT_MAP), aDraftStr, () => new Y.Map()));
        docB.transact(() => WriteWorkflowDraftMap(docB.getMap(WORKFLOW_DRAFT_MAP), bDraftStr, () => new Y.Map()));

        const uA = Y.encodeStateAsUpdate(docA);
        const uB = Y.encodeStateAsUpdate(docB);
        Y.applyUpdate(docA, uB);
        Y.applyUpdate(docB, uA);
        Y.applyUpdate(docObs, uA);
        Y.applyUpdate(docObs, uB);

        for (const [label, d] of [['A', docA], ['B', docB], ['Observer', docObs]] as const) {
            const readStr = ReadWorkflowDraftMap(d.getMap(WORKFLOW_DRAFT_MAP))!;
            const parsed = JSON.parse(readStr) as WorkflowDraftDocument;
            expect(parsed.StepsByID['step-1'].PositionX, `${label} PositionX matches visual`).toBe(parsed.VisualNodesByID!['step-1'].Position!.X);
            expect(parsed.StepsByID['step-1'].PositionY, `${label} PositionY matches visual`).toBe(parsed.VisualNodesByID!['step-1'].Position!.Y);
            expect(() => MergeWorkflowDrafts(baseObj, parsed, JSON.parse(aDraftStr) as WorkflowDraftDocument)).not.toThrow();
            expect(() => MergeWorkflowDrafts(baseObj, parsed, JSON.parse(bDraftStr) as WorkflowDraftDocument)).not.toThrow();
        }

        // Case 2: Author A resizes Width-only (220->340), Author B resizes Height-only (72->140)
        const rDocA = new Y.Doc();
        const rDocB = new Y.Doc();
        rDocA.transact(() => WriteWorkflowDraftMap(rDocA.getMap(WORKFLOW_DRAFT_MAP), baseStr, () => new Y.Map()));
        Y.applyUpdate(rDocB, Y.encodeStateAsUpdate(rDocA));
        const rAStr = makeDraft(100, 100, 340, 72);
        const rBStr = makeDraft(100, 100, 220, 140);
        rDocA.transact(() => WriteWorkflowDraftMap(rDocA.getMap(WORKFLOW_DRAFT_MAP), rAStr, () => new Y.Map()));
        rDocB.transact(() => WriteWorkflowDraftMap(rDocB.getMap(WORKFLOW_DRAFT_MAP), rBStr, () => new Y.Map()));
        const ruA = Y.encodeStateAsUpdate(rDocA);
        const ruB = Y.encodeStateAsUpdate(rDocB);
        Y.applyUpdate(rDocA, ruB);
        Y.applyUpdate(rDocB, ruA);
        const rParsed = JSON.parse(ReadWorkflowDraftMap(rDocA.getMap(WORKFLOW_DRAFT_MAP))!) as WorkflowDraftDocument;
        expect(rParsed.StepsByID['step-1'].Width).toBe(rParsed.VisualNodesByID!['step-1'].Size!.Width);
        expect(rParsed.StepsByID['step-1'].Height).toBe(rParsed.VisualNodesByID!['step-1'].Size!.Height);
        expect(() => MergeWorkflowDrafts(baseObj, rParsed, JSON.parse(rAStr) as WorkflowDraftDocument)).not.toThrow();
    });

    it('PR1-M07 F-2 & F-3: Studio parser and Server DeriveStoredWorkflowCandidate agree across tool commands, overlay patches, plain-text group/annotation replacements, tinted annotations, step/path anchors, collapsed groups, and enum LabelPlacement', () => {
        const wfDraftObj = {
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 2,
            Agent: { Name: 'ICF Triage Flow', TypeConfiguration: null },
            Base: {},
            StepsByID: {
                'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true },
                'step-2': { Name: 'Review', StepType: 'Decision', StartingStep: false },
            },
            PathsByID: {
                'path-1': { OriginStepID: 'step-1', DestinationStepID: 'step-2', Priority: 0, Sequence: 0 },
            },
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            VisualNodesByID: {
                'step-1': { Position: { X: 100, Y: 60 }, Size: { Width: 200, Height: 64 } },
            },
            VisualEdgesByID: {
                'path-1': { Routing: 'orthogonal', LabelPlacement: 'center' },
            },
            VisualGroupsByID: {
                'zone-intake': {
                    ID: 'zone-intake',
                    Kind: 'group',
                    Label: '1 · Intake',
                    Position: { X: 40, Y: 20 },
                    Size: { Width: 320, Height: 200 },
                    Collapsed: true,
                    AccentToken: 'var(--mj-brand-primary)',
                },
            },
            VisualAnnotationsByID: {
                'sticky-note': {
                    ID: 'sticky-note',
                    Kind: 'sticky',
                    Text: 'Initial triage note',
                    Position: { X: 400, Y: 60 },
                    Size: { Width: 180, Height: 90 },
                    Tone: 'warning',
                    AccentToken: 'var(--mj-status-warning)',
                    Anchor: { Kind: 'step', ElementID: 'step-1' },
                },
                'callout-edge': {
                    ID: 'callout-edge',
                    Kind: 'callout',
                    Text: 'VIP path note',
                    Position: { X: 400, Y: 180 },
                    Size: { Width: 180, Height: 90 },
                    Anchor: { Kind: 'path', ElementID: 'path-1' },
                },
            },
            VisualSettings: { SchemaVersion: 1, Direction: 'TB' },
        };
        const wfJson = JSON.stringify(wfDraftObj);
        const typedDraft = wfDraftObj as unknown as WorkflowDraftDocument;

        const cases: Array<{ name: string; record: Record<string, ArtifactJsonValue> }> = [
            {
                name: 'guarded visual tool command (set_visual_geometry)',
                record: {
                    ProposedReplacement: JSON.stringify({
                        tool: 'set_visual_geometry',
                        input: { StepID: 'step-1', Geometry: { Position: { X: 180, Y: 90 } } },
                    }),
                },
            },
            {
                name: 'visual overlay patch with enum LabelPlacement and tinted annotation',
                record: {
                    ProposedReplacement: JSON.stringify({
                        VisualEdgesByID: { 'path-1': { Routing: 'orthogonal', LabelPlacement: 'start' } },
                        VisualAnnotationsByID: {
                            'sticky-note': {
                                ID: 'sticky-note',
                                Kind: 'sticky',
                                Text: 'Updated triage note',
                                Position: { X: 410, Y: 70 },
                                Size: { Width: 180, Height: 90 },
                                Tone: 'info',
                                AccentToken: 'var(--mj-status-info)',
                                Anchor: { Kind: 'step', ElementID: 'step-1' },
                            },
                        },
                    }),
                },
            },
            {
                name: 'plain-text anchored group label replacement',
                record: {
                    Anchor: { ElementKind: 'group', ElementID: 'zone-intake' },
                    ProposedReplacement: '1 · Evidence Intake',
                },
            },
            {
                name: 'plain-text anchored annotation text replacement',
                record: {
                    Anchor: { ElementKind: 'annotation', ElementID: 'sticky-note' },
                    ProposedReplacement: 'Verify ICF certification before escalation',
                },
            },
        ];

        for (const c of cases) {
            const studioParsed = ParseStoredWorkflowVisualSuggestion(c.record as Record<string, unknown>, typedDraft);
            expect(studioParsed.Error, `Studio must parse '${c.name}'`).toBeUndefined();
            expect((studioParsed.Operations ?? []).length, `Studio must produce ops for '${c.name}'`).toBeGreaterThan(0);

            const serverDerived = DeriveStoredWorkflowCandidate(wfJson, c.record);
            expect(serverDerived.Error, `Server must accept '${c.name}'`).toBeUndefined();
            expect(serverDerived.DraftJson, `Server must return DraftJson for '${c.name}'`).toBeDefined();
        }
    });

    it('PR1-M07 C5-1: two-Y.Doc routed connector Waypoints serialize PathPoints as JSON string of {X,Y} and pass ParseWorkflowDraftContent', () => {
        const makeRouted = (wps: Array<{ X: number; Y: number }>): string =>
            JSON.stringify({
                SchemaVersion: 1,
                Kind: 'Flow',
                Revision: 1,
                Agent: { Name: 'ICF Routed Flow', TypeConfiguration: null },
                Base: {},
                StepsByID: {
                    'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true },
                    'step-2': { Name: 'Decision', StepType: 'Decision', StartingStep: false },
                },
                PathsByID: {
                    'path-1': {
                        OriginStepID: 'step-1',
                        DestinationStepID: 'step-2',
                        Priority: 0,
                        Sequence: 0,
                        PathPoints: JSON.stringify(wps),
                    },
                },
                TriggersByID: {},
                ActionsByID: {},
                PromptsByID: {},
                SubAgentsByID: {},
                Notifications: null,
                FixtureRefsByStepID: {},
                VisualEdgesByID: {
                    'path-1': { Routing: 'orthogonal', Waypoints: wps },
                },
                VisualSettings: { SchemaVersion: 1, Direction: 'TB' },
            });

        const docA = new Y.Doc();
        const docB = new Y.Doc();
        docA.transact(() => WriteWorkflowDraftMap(docA.getMap(WORKFLOW_DRAFT_MAP), makeRouted([{ X: 140, Y: 120 }]), () => new Y.Map()));
        Y.applyUpdate(docB, Y.encodeStateAsUpdate(docA));
        docA.transact(() => WriteWorkflowDraftMap(docA.getMap(WORKFLOW_DRAFT_MAP), makeRouted([{ X: 180, Y: 120 }, { X: 180, Y: 240 }]), () => new Y.Map()));
        docB.transact(() => WriteWorkflowDraftMap(docB.getMap(WORKFLOW_DRAFT_MAP), makeRouted([{ X: 260, Y: 140 }]), () => new Y.Map()));
        const uA = Y.encodeStateAsUpdate(docA);
        const uB = Y.encodeStateAsUpdate(docB);
        Y.applyUpdate(docA, uB);
        Y.applyUpdate(docB, uA);

        const rawRead = ReadWorkflowDraftMap(docA.getMap(WORKFLOW_DRAFT_MAP))!;
        const validated = ParseWorkflowDraftContent(rawRead);
        expect(validated).not.toBeNull();
        expect(typeof validated!.PathsByID['path-1'].PathPoints).toBe('string');
        expect(JSON.parse(validated!.PathsByID['path-1'].PathPoints!)).toEqual(validated!.VisualEdgesByID!['path-1'].Waypoints);
    });

    it('PR1-M07 C5-2 & C5-3: unmocked Studio ReviewVisualSuggestion accept payload succeeds on MJServer for tool commands and detects concurrent edits to targeted groups', async () => {
        const wfId = 'cc770000-0000-4000-8000-000000000077';
        const baseObj = {
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Studio Roundtrip Flow', TypeConfiguration: null },
            Base: {},
            StepsByID: {
                'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true, PositionX: 100, PositionY: 60, Width: 200, Height: 64 },
            },
            PathsByID: {},
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            VisualNodesByID: {
                'step-1': { Position: { X: 100, Y: 60 }, Size: { Width: 200, Height: 64 } },
            },
            VisualGroupsByID: {
                'zone-a': { ID: 'zone-a', Kind: 'group', Label: 'Zone A', Position: { X: 40, Y: 20 }, Size: { Width: 320, Height: 200 } },
            },
            VisualSettings: { SchemaVersion: 1, Direction: 'TB' },
        };
        const db = createInMemoryStorage(JSON.stringify(baseObj), undefined, null, { artifactId: wfId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(db.provider);

        // 1. Propose a guarded visual tool command (exact format Studio displays)
        const prop = await server.ApplyServerSuggestionProposal({
            ArtifactID: wfId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-studio-tool-1',
                Domain: 'workflow',
                ArtifactID: wfId,
                Status: 'Pending',
                ProposedReplacement: JSON.stringify({
                    tool: 'set_visual_geometry',
                    input: { StepID: 'step-1', Geometry: { Position: { X: 260, Y: 140 } } },
                }),
            },
        });
        expect(prop.Success).toBe(true);

        // 2. Accept with the exact payload Studio sends (no non-canonical hash, no ProposedContent)
        const acceptRes = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'sugg-studio-tool-1',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(acceptRes.Success).toBe(true);
        expect(acceptRes.Status).toBe('Accepted');
        expect(JSON.parse(acceptRes.UpdatedContent!).VisualNodesByID['step-1'].Position).toEqual({ X: 260, Y: 140 });

        // 3. C5-3: Tool command anchored to step-1 that upserts zone-a must return STALE_REVISION if zone-a changes concurrently
        const propGroup = await server.ApplyServerSuggestionProposal({
            ArtifactID: wfId,
            User: readOnlyUser,
            Provider: db.provider,
            SuggestionRecord: {
                SuggestionID: 'sugg-studio-group-stale',
                Domain: 'workflow',
                ArtifactID: wfId,
                Anchor: { domain: 'workflow', pageId: 'flow', kind: 'node', elementId: 'step-1' },
                Status: 'Pending',
                ProposedReplacement: JSON.stringify({
                    tool: 'upsert_visual_group',
                    input: {
                        GroupID: 'zone-a',
                        Group: { Kind: 'group', Label: 'Zone A Renamed', Position: { X: 40, Y: 20 }, Size: { Width: 320, Height: 200 } },
                    },
                }),
            },
        });
        expect(propGroup.Success).toBe(true);

        // Collaborator moves zone-a in the live room
        const room = await server.GetOrCreateRoom(wfId, ownerUser, db.provider);
        room!.Doc.transact(() => {
            const wfRoot = room!.Doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP);
            const grpMap = wfRoot.get('VisualGroupsByID') as Y.Map<WorkflowMapValue>;
            grpMap.set('zone-a', { ID: 'zone-a', Kind: 'group', Label: 'Zone A Moved', Position: { X: 99, Y: 88 }, Size: { Width: 320, Height: 200 } });
        }, 'collab');

        const staleRes = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'sugg-studio-group-stale',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(staleRes.Success).toBe(false);
        expect(staleRes.ErrorCode).toBe('STALE_REVISION');
    });

    it('PR1-M07 C5-2b: agent-authored WorkflowToolLibrary suggestion stamped with ExpectedTargetHash (via shared L0 target payload) is accepted by MJServer ApplyServerReviewTransaction', async () => {
        const wfId = 'cc780000-0000-4000-8000-000000000078';
        const baseObj = {
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Agent Suggestion Flow', TypeConfiguration: null },
            Base: {},
            StepsByID: {
                'step-1': { Name: 'Intake', StepType: 'Human', StartingStep: true, PositionX: 100, PositionY: 60, Width: 200, Height: 64 },
            },
            PathsByID: {},
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
            VisualNodesByID: {
                'step-1': { Position: { X: 100, Y: 60 }, Size: { Width: 200, Height: 64 } },
            },
            VisualSettings: { SchemaVersion: 1, Direction: 'TB' },
        };
        const replacement = JSON.stringify({
            tool: 'set_visual_geometry',
            input: { StepID: 'step-1', Geometry: { Position: { X: 240, Y: 160 } } },
        });
        // Exact hash produced by WorkflowToolLibrary.propose_suggestion (ComputeWorkflowSuggestionTargetHash)
        const agentExpectedTargetHash = createHash('sha256')
            .update(
                BuildWorkflowSuggestionTargetCanonicalPayload(baseObj as unknown as WorkflowDraftDocument, {
                    ProposedReplacement: replacement,
                    AnchorKind: 'step',
                    AnchorElementID: 'step-1',
                }),
                'utf8',
            )
            .digest('hex');

        // Persist directly in ArtifactVersion.Configuration (exact path WorkflowToolLibrary writes without ApplyServerSuggestionProposal)
        const config = JSON.stringify({
            suggestions: [
                {
                    SuggestionID: 'sugg-agent-wftool-1',
                    Domain: 'workflow',
                    ArtifactID: wfId,
                    Status: 'Pending',
                    Anchor: { Domain: 'workflow', PageId: 'flow', ElementKind: 'step', ElementId: 'step-1' },
                    ExpectedTargetHash: agentExpectedTargetHash,
                    ProposedReplacement: replacement,
                },
            ],
        });
        const db = createInMemoryStorage(JSON.stringify(baseObj), undefined, config, { artifactId: wfId, artifactType: 'Workflow' });
        server.SetMetadataProviderOverride(db.provider);

        const res = await server.ApplyServerReviewTransaction({
            ArtifactID: wfId,
            SuggestionID: 'sugg-agent-wftool-1',
            Decision: 'accept',
            User: ownerUser,
            Provider: db.provider,
        });
        expect(res.Success).toBe(true);
        expect(res.Status).toBe('Accepted');
        expect(JSON.parse(res.UpdatedContent!).VisualNodesByID['step-1'].Position).toEqual({ X: 240, Y: 160 });
    });
});
