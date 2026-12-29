import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { BytesToBase64 } from '@memberjunction/global';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import { ComputeCanonicalRevisionHash, SERVER_REPAIR_ORIGIN } from '../collaboration/diagram-room-compaction.js';
import { DIAGRAM_NODES_MAP, ReconstructDiagramJsonFromCrdt } from '../collaboration/diagram-room-state.js';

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

function createInMemoryStorage(initialContent: string, initialWorkingState?: string, initialConfig?: string | null) {
    let workingState = initialWorkingState;
    const versions: Array<{ ID: string; VersionNumber: number; Content: string; Configuration?: string | null }> = [
        { ID: 'ver-1', VersionNumber: 1, Content: initialContent, Configuration: initialConfig ?? null },
    ];
    const query = (req: RunViewParams) => {
        if (req.EntityName === 'MJ: Artifacts') return { Success: true, Results: [{ ID: DIAGRAM_ARTIFACT_ID, Type: 'Diagram', UserID: ownerUser.ID }] };
        if (req.EntityName === 'MJ: Artifact Versions') return { Success: true, Results: versions.slice(-1) };
        return { Success: true, Results: workingState ? [{ ID: 'ws-1', ArtifactID: DIAGRAM_ARTIFACT_ID, YjsState: workingState }] : [] };
    };
    const provider: Partial<IMetadataProvider & IRunViewProvider> = {
        RunView: (async (req: RunViewParams) => query(req)) as IRunViewProvider['RunView'],
        RunViews: (async (reqs: RunViewParams[]) => reqs.map(query)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (name: string) => ({
            ID: `ver-${versions.length + 1}`, VersionNumber: versions.length + 1, Content: '', Configuration: null as string | null, YjsState: '',
            NewRecord() {},
            async LoadFromData() { return true; },
            async Save() {
                if (name === 'MJ: Artifact Versions') versions.push({ ID: this.ID, VersionNumber: this.VersionNumber, Content: this.Content, Configuration: this.Configuration });
                else workingState = this.YjsState;
                return true;
            },
        })) as IMetadataProvider['GetEntityObject'],
    };
    return { versions, provider: provider as IMetadataProvider };
}

describe('PR1-S26: Diagram room lifecycle, ticket capabilities, cold mutation, compaction repair, and server review transactions', () => {
    let server: TestDiagramCollaborationServer;

    beforeEach(() => {
        server = new TestDiagramCollaborationServer();
        server.SetTicketHmacSecret('test-icf-diagram-ticket-secret-at-least-32-bytes!!');
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: DIAGRAM_ARTIFACT_ID, CanRead: true, CanEdit: true, CanDelete: true, CanShare: true, Source: 'Owner', Reason: 'Authorized ICF owner',
        });
    });

    afterEach(async () => {
        await server.Shutdown();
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

        // Cold dry-run mutation (no live room, no working state) must resolve trusted Diagram metadata and reject invalid JSON!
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

        // Concurrent delete leaves raw orphan edge e-1; compaction lease holder cleans with server-repair origin
        room!.Doc.transact(() => { room!.Doc.getMap(DIAGRAM_NODES_MAP).delete('n-evidence'); }, 'remote');
        const origins: unknown[] = [];
        room!.Doc.on('update', (_u, origin) => origins.push(origin));
        const compacted = await server.CompactRoomToArtifactVersion(DIAGRAM_ARTIFACT_ID, ownerUser);
        expect(compacted.Saved).toBe(true);
        expect(origins).toContain(SERVER_REPAIR_ORIGIN);
        expect(room!.Doc.getMap('edges').size).toBe(0);
        expect(ImportDiagramFromJson(db.versions[db.versions.length - 1].Content).Edges).toHaveLength(0);
    });

    it('executes atomic server review transactions, rejecting replay, stale revision, and simultaneous reviewer races', async () => {
        const baseJson = ExportDiagramToJson(makeBaseDiagram(), false);
        const expectedHash = ComputeCanonicalRevisionHash('diagram', baseJson);
        const pending = {
            SuggestionID: 'sugg-icf-1', Domain: 'diagram', ArtifactID: DIAGRAM_ARTIFACT_ID, Status: 'Pending',
            ExpectedRevisionHash: expectedHash, OriginalSlice: 'Committee Review', ProposedReplacement: 'ICF Standards Committee Sign-Off',
        };
        const db = createInMemoryStorage(baseJson, undefined, JSON.stringify({ suggestions: [pending] }));
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(DIAGRAM_ARTIFACT_ID, ownerUser);

        const updatedDoc = makeBaseDiagram();
        updatedDoc.Nodes[1].Label = 'ICF Standards Committee Sign-Off';
        const updatedJson = ExportDiagramToJson(updatedDoc, false);

        const staleRes = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-1', Decision: 'accept',
            User: ownerUser, ExpectedRevisionHash: 'stale-hash-0000', ProposedContent: updatedJson,
        });
        expect(staleRes.Success).toBe(false);
        expect(staleRes.ErrorCode).toBe('STALE_REVISION');

        const [first, second] = await Promise.all([
            server.ApplyServerReviewTransaction({ ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-1', Decision: 'accept', User: ownerUser, ExpectedRevisionHash: expectedHash, ProposedContent: updatedJson }),
            server.ApplyServerReviewTransaction({ ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-1', Decision: 'reject', User: editorUser, ExpectedRevisionHash: expectedHash }),
        ]);
        expect([first, second].filter((r) => r.Success)).toHaveLength(1);
        expect([first, second].filter((r) => !r.Success)[0].ErrorCode).toBe('ALREADY_REVIEWED');

        expect(server.PublishCommentInvalidationSignal(DIAGRAM_ARTIFACT_ID, 'thread-icf-1', 2, db.provider, ownerUser)).toBe(true);
        expect(room!.Doc.getMap<string>('comments').get('thread-icf-1')).toBe('2');

        const beforeReject = ReconstructDiagramJsonFromCrdt(room!.Doc)!;
        room!.Doc.transact(() => {
            room!.Doc.getMap<string>('suggestions').set('sugg-icf-2', JSON.stringify({ SuggestionID: 'sugg-icf-2', Domain: 'diagram', Status: 'Pending' }));
        }, 'server-agent');
        const rejectRes = await server.ApplyServerReviewTransaction({
            ArtifactID: DIAGRAM_ARTIFACT_ID, SuggestionID: 'sugg-icf-2', Decision: 'reject', User: ownerUser, ReviewComment: 'Keep stage wording.',
        });
        expect(rejectRes.Success).toBe(true);
        expect(rejectRes.Status).toBe('Rejected');
        expect(ReconstructDiagramJsonFromCrdt(room!.Doc)).toBe(beforeReject);
    });
});
