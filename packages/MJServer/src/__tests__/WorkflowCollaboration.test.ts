import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import {
    ParseWorkflowDraftContent, WORKFLOW_DRAFT_MAP, WriteWorkflowDraftMap, type WorkflowMapValue
} from '@memberjunction/ai-core-plus';
import { BytesToBase64 } from '@memberjunction/global';
import { ArtifactCollaborationServer, type CollaborationRoom } from '../collaboration/ArtifactCollaborationServer.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

class WorkflowRoomServer extends ArtifactCollaborationServer {
    public constructor() { super(); }

    public Accepts(room: CollaborationRoom, user: UserInfo, update: Uint8Array): boolean {
        return this.isIncomingUpdateBlockedByLocks(room, { User: user }, update).Allowed;
    }
}

const artifactID = '54a80935-fc5c-4019-949b-8eb7cec2553d';
const editor = Object.assign(new UserInfo(), { ID: 'editor', Name: 'Editor', IsActive: true });
const base = {
    SchemaVersion: 1, Kind: 'Flow', Revision: 5, Agent: { Name: 'Test' }, Base: {},
    StepsByID: {
        left: { Name: 'Start', StepType: 'Action', StartingStep: true },
        right: { Name: 'Finish', StepType: 'Action', StartingStep: false }
    },
    PathsByID: { next: { OriginStepID: 'left', DestinationStepID: 'right', Priority: 0, Sequence: 0 } },
    TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {}
};

function storage(workingState?: string) {
    const versions = [{ ID: 'v1', VersionNumber: 1, Content: JSON.stringify(base) }];
    const rows = ({ EntityName }: RunViewParams) => {
        if (EntityName === 'MJ: Artifacts') return [{ ID: artifactID, Type: 'Workflow' }];
        if (EntityName === 'MJ: Artifact Versions') return versions.slice(-1);
        return workingState ? [{ ID: 'checkpoint', ArtifactID: artifactID, YjsState: workingState }] : [];
    };
    const query = (request: RunViewParams) => ({ Success: true, Results: rows(request) });
    const save = vi.fn();
    const provider: Partial<IMetadataProvider & IRunViewProvider> = {
        RunView: (async (request: RunViewParams) => query(request)) as IRunViewProvider['RunView'],
        RunViews: (async (requests: RunViewParams[]) => requests.map(query)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (name: string) => ({
            ID: 'v2', VersionNumber: 0, Content: '', YjsState: '',
            NewRecord() {}, async LoadFromData() { return true; },
            async Save() {
                save(name);
                if (name === 'MJ: Artifact Versions') {
                    versions.push({ ID: this.ID, Content: this.Content, VersionNumber: this.VersionNumber });
                } else workingState = this.YjsState;
                return true;
            }
        })) as IMetadataProvider['GetEntityObject']
    };
    return { versions, save, provider: provider as IMetadataProvider };
}

function edit(room: CollaborationRoom, work: (doc: Y.Doc) => void): Uint8Array {
    const client = new Y.Doc();
    try {
        Y.applyUpdate(client, Y.encodeStateAsUpdate(room.Doc));
        client.transact(() => work(client), 'local');
        return Y.encodeStateAsUpdate(client, Y.encodeStateVector(room.Doc));
    } finally {
        client.destroy();
    }
}

const SEEDED_VISUAL_ROOTS = {
    VisualNodesByID: {},
    VisualEdgesByID: {},
    VisualGroupsByID: {},
    VisualAnnotationsByID: {},
    VisualSettings: { SchemaVersion: 1 },
};

describe('Workflow room reconciliation and checkpoints', () => {
    let server: WorkflowRoomServer;
    beforeEach(() => {
        server = new WorkflowRoomServer();
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            ArtifactID: artifactID, CanRead: true, CanEdit: true, CanDelete: true, CanShare: true,
            Source: 'Owner', Reason: 'Editor'
        });
    });
    afterEach(async () => {
        await server.Shutdown();
        vi.restoreAllMocks();
    });

    async function open(workingState?: string) {
        const db = storage(workingState);
        server.SetMetadataProviderOverride(db.provider);
        const room = await server.GetOrCreateRoom(artifactID, editor);
        if (!room) throw new Error('Room did not open');
        return { ...db, room };
    }

    it.each(['agent', 'inline save'])('merges a concurrent human edit and %s at different revisions before compaction', async source => {
        const { room, versions } = await open();
        expect(room.Doc.getText('content').length).toBe(0);
        const human = structuredClone(base);
        human.StepsByID.left.Name = 'Human edit';
        human.Revision += 2;
        const agent = structuredClone(base);
        agent.StepsByID.right.Name = 'Agent edit';
        agent.Revision++;
        const update = edit(room, doc => WriteWorkflowDraftMap(
            doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), JSON.stringify(human), () => new Y.Map<WorkflowMapValue>()
        ));
        expect(server.Accepts(room, editor, update)).toBe(true);
        Y.applyUpdate(room.Doc, update, 'human');
        const result = await server.ApplyServerContentMutation(
            artifactID, JSON.stringify(agent), editor, true, source === 'agent' ? JSON.stringify(base) : undefined
        );
        expect(result.Success).toBe(true);
        expect(result.HadConflict).toBe(false);
        expect(result.RejectedAgentHunks).toEqual([]);
        expect(versions).toHaveLength(2);
        const merged = structuredClone(human);
        merged.StepsByID.right.Name = agent.StepsByID.right.Name;
        expect(ParseWorkflowDraftContent(versions[1].Content)).toEqual({ ...merged, ...SEEDED_VISUAL_ROOTS });
        expect(ParseWorkflowDraftContent(result.MergedContent!)).toEqual({ ...merged, ...SEEDED_VISUAL_ROOTS });
        expect(room.Doc.getText('content').length).toBe(0);
    });

    it.each([false, true])('reuses the published receipt when only Y.Map key order differs (reconciled=%s)', async reconciled => {
        const { room, versions, save } = await open();
        const reordered = {
            ...base,
            StepsByID: {
                right: base.StepsByID.right,
                left: { StartingStep: true, StepType: 'Action', Name: 'Start' }
            }
        };
        const receipt = JSON.stringify(Object.fromEntries(Object.entries(reordered).reverse()));
        expect(receipt).not.toBe(await server.GetRoomContent(artifactID, editor));
        versions.push({ ID: 'published', VersionNumber: 2, Content: receipt });
        if (reconciled) {
            const result = await server.ApplyServerContentMutation(artifactID, receipt, editor, false, JSON.stringify(base), {
                persistedVersionId: 'published', persistedVersionNumber: 2, persistedContent: receipt
            });
            expect(result.Success).toBe(true);
            expect(room.DirtyVersion).toBe(false);
        }
        // Last disconnect can compact immediately, before the working-state flush.
        expect(await server.CompactRoomToArtifactVersion(artifactID, editor)).toEqual({
            Saved: true, VersionID: 'published', VersionNumber: 2
        });
        expect(save).not.toHaveBeenCalledWith('MJ: Artifact Versions');
        expect(versions).toHaveLength(2);
        expect(room.DirtyVersion).toBe(false);
        expect(room.BaseVersionID).toBe('published');
    });

    it('preserves genuine field conflicts while reconciling Revision by maximum, regardless of editor order', () => {
        const human = { ...base, Revision: 6, Agent: { Name: 'Human' } };
        const agent = { ...base, Revision: 9, Agent: { Name: 'Agent' } };
        const merged = server.MergeConcurrentDocumentEditsDetailed(JSON.stringify(base), JSON.stringify(human), JSON.stringify(agent));
        expect(merged.HadConflict).toBe(true);
        expect(merged.RejectedAgentHunks).toHaveLength(1);
        expect(ParseWorkflowDraftContent(merged.MergedText)).toEqual({ ...human, Revision: 9 });
    });

    it('accepts an in-flight human delta after an agent updates another step against the same baseline', async () => {
        const { room, versions } = await open();
        const human = structuredClone(base);
        human.StepsByID.left.Name = 'Independent human edit';
        human.Revision++;
        const update = edit(room, doc => WriteWorkflowDraftMap(
            doc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), JSON.stringify(human), () => new Y.Map<WorkflowMapValue>()
        ));
        const agent = structuredClone(base);
        agent.StepsByID.right.Name = 'Independent agent edit';
        agent.Revision += 2;
        const result = await server.ApplyServerContentMutation(artifactID, JSON.stringify(agent), editor, false, JSON.stringify(base));
        expect(result.Success).toBe(true);
        expect(server.Accepts(room, editor, update)).toBe(true);
        Y.applyUpdate(room.Doc, update, 'human');
        expect((await server.CompactRoomToArtifactVersion(artifactID, editor)).Saved).toBe(true);
        const expected = structuredClone(agent);
        expected.StepsByID.left.Name = human.StepsByID.left.Name;
        expect(ParseWorkflowDraftContent(versions[1].Content)).toEqual({ ...expected, ...SEEDED_VISUAL_ROOTS });
    });

    it.each(['{"Revision":6,"Agent":6,"Agent":', '{}', JSON.stringify({ ...base, StepsByID: { left: {} } })])(
        'rejects malformed content before accepting a frame, flushing or writing a version (%s)', async content => {
            const { room, versions, save } = await open();
            save.mockClear();
            const update = edit(room, doc => {
                doc.getMap(WORKFLOW_DRAFT_MAP).clear();
                doc.getText('content').insert(0, content);
            });
            expect(server.Accepts(room, editor, update)).toBe(false);
            const result = await server.ApplyServerContentMutation(artifactID, content, editor, true, JSON.stringify(base));
            expect(result.Success).toBe(false);
            // A damaged relay/checkpoint must also fail closed without relying on WebSocket validation.
            Y.applyUpdate(room.Doc, update, 'relay');
            expect(await server.FlushWorkingState(artifactID, editor)).toBe(false);
            expect(await server.CompactRoomToArtifactVersion(artifactID, editor)).toMatchObject({ Saved: false, ErrorMessage: expect.any(String) });
            expect(save).not.toHaveBeenCalled();
            expect(versions).toHaveLength(1);
            expect(versions[0].Content).toBe(JSON.stringify(base));
        }
    );

    it('does not save parseable maps with invalid step shapes', async () => {
        const { room, versions, save } = await open();
        save.mockClear();
        const update = edit(room, doc => {
            doc.getMap(WORKFLOW_DRAFT_MAP).set('StepsByID', { a: { Name: 4, StepType: 'Action', StartingStep: true } });
        });
        expect(server.Accepts(room, editor, update)).toBe(false);
        Y.applyUpdate(room.Doc, update, 'relay');
        expect(await server.CompactRoomToArtifactVersion(artifactID, editor)).toMatchObject({ Saved: false, ErrorMessage: expect.any(String) });
        expect(await server.FlushWorkingState(artifactID, editor)).toBe(false);
        expect(save).not.toHaveBeenCalled();
        expect(versions).toHaveLength(1);
    });

    it.each([true, false])('migrates a valid legacy checkpoint and falls back to the saved draft for corrupt text (valid=%s)', async valid => {
        const legacy = new Y.Doc();
        const newer = { ...base, Revision: 7, Agent: { Name: 'Uncompacted' } };
        legacy.getText('content').insert(0, valid ? JSON.stringify(newer) : '{"Revision":6,"Agent":6,"Agent":');
        const { room } = await open(BytesToBase64(Y.encodeStateAsUpdate(legacy)));
        legacy.destroy();
        expect(room.Doc.getText('content').length).toBe(0);
        expect(room.Doc.getMap(WORKFLOW_DRAFT_MAP).size).toBeGreaterThan(0);
        expect(ParseWorkflowDraftContent(await server.GetRoomContent(artifactID, editor))).toEqual({ ...(valid ? newer : base), ...SEEDED_VISUAL_ROOTS });
    });
});
