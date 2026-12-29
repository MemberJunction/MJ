import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine } from '@memberjunction/core-entities';
import { WORKFLOW_DRAFT_MAP, WriteWorkflowDraftMap, type WorkflowMapValue } from '@memberjunction/ai-core-plus';
import { ExportDiagramToJson, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    COLLAB_COMMENTS_ROOT,
    COLLAB_META_ROOT,
    COLLAB_SUGGESTIONS_ROOT,
    GetPopulatedDocRoots,
    MapArtifactTypeNameToRoomKind,
    ResolveArtifactRoomKind,
    ValidateIncomingRoomUpdate,
    ValidateRoomDocStateForKind,
} from '../collaboration/artifact-room-kind.js';
import {
    ApplyDiagramOperationsToCrdt,
    DIAGRAM_NODES_MAP,
    HasDiagramCrdtContent,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ReadRawDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
} from '../collaboration/diagram-room-state.js';

function createIcfDiagram(): DiagramDocument {
    return {
        SchemaVersion: 2, ID: 'icf-cup-flow', Title: 'ICF World Cheese Cup Judging Flow',
        Description: 'Fictional ICF judging workflow curated by Claire Dubois.', Direction: 'vertical',
        Pages: [{ ID: 'page-main', Name: 'Judging Overview', Order: 0 }],
        Layers: [
            { ID: 'layer-open', PageID: 'page-main', Name: 'Editable Layer', Order: 0, Visible: true, Locked: false },
            { ID: 'layer-locked', PageID: 'page-main', Name: 'Locked Standards', Order: 1, Visible: true, Locked: true },
        ],
        Nodes: [
            { ID: 'node-intake', Kind: 'start-end', Label: 'Flight Intake', Position: { X: 100, Y: 60 }, Size: { Width: 200, Height: 64 }, Ports: [], PageID: 'page-main', LayerID: 'layer-open' },
            { ID: 'node-jury', Kind: 'process', Label: 'ICF Jury Review', Position: { X: 100, Y: 200 }, Size: { Width: 200, Height: 64 }, Ports: [], PageID: 'page-main', LayerID: 'layer-locked', Locked: true },
        ],
        Edges: [{ ID: 'edge-1', SourceNodeID: 'node-intake', TargetNodeID: 'node-jury', Label: 'Approved Flight', PageID: 'page-main', LayerID: 'layer-open' }],
        Groups: [{ ID: 'group-cup', Kind: 'group', Label: 'Cup Committee', Position: { X: 60, Y: 30 }, Size: { Width: 280, Height: 280 }, PageID: 'page-main', LayerID: 'layer-open' }],
        Annotations: [{ ID: 'note-claire', Kind: 'sticky', Text: 'Claire Dubois reviews final medal draft.', Position: { X: 360, Y: 60 }, Size: { Width: 180, Height: 80 }, PageID: 'page-main', LayerID: 'layer-open', Anchor: { Kind: 'node', PageID: 'page-main', ElementID: 'node-intake' } }],
    };
}

function makeDeltaFromBase(baseDoc: Y.Doc, mutate: (client: Y.Doc) => void): Uint8Array {
    const client = new Y.Doc();
    try {
        Y.applyUpdate(client, Y.encodeStateAsUpdate(baseDoc));
        client.transact(() => mutate(client), 'local');
        return Y.encodeStateAsUpdate(client, Y.encodeStateVector(baseDoc));
    } finally {
        client.destroy();
    }
}

describe('PR1-S25: Leaf RoomKind resolution and protected Yjs root validation', () => {
    it('maps explicit leaf types and legacy aliases while refusing unknown types', () => {
        expect(MapArtifactTypeNameToRoomKind('Diagram')).toBe('diagram');
        expect(MapArtifactTypeNameToRoomKind('Workflow')).toBe('workflow');
        expect(MapArtifactTypeNameToRoomKind('Presentation')).toBe('deck');
        expect(MapArtifactTypeNameToRoomKind('Slide Deck')).toBe('deck');
        expect(MapArtifactTypeNameToRoomKind('Excel Spreadsheet')).toBe('workbook');
        expect(MapArtifactTypeNameToRoomKind('Markdown')).toBe('text');
        expect(MapArtifactTypeNameToRoomKind('Whiteboard')).toBe('text');
        expect(MapArtifactTypeNameToRoomKind('UnknownCustomBinary')).toBeNull();
        expect(MapArtifactTypeNameToRoomKind('')).toBeNull();
    });

    it('resolves trusted TypeID metadata, detects parent cycles, reloads once on miss, and fails closed when absent', async () => {
        const jsonId = '11111111-1111-4111-8111-111111111111';
        const diagramId = '22222222-2222-4222-8222-222222222222';
        const workflowId = '33333333-3333-4333-8333-333333333333';
        const cycleA = '44444444-4444-4444-8444-444444444444';
        const cycleB = '55555555-5555-4555-8555-555555555555';
        const types = [
            { ID: jsonId, Name: 'JSON', ParentID: null },
            { ID: diagramId, Name: 'Diagram', ParentID: jsonId },
            { ID: workflowId, Name: 'Workflow', ParentID: diagramId },
            { ID: cycleA, Name: 'Diagram', ParentID: cycleB },
            { ID: cycleB, Name: 'JSON', ParentID: cycleA },
        ];

        expect(await ResolveArtifactRoomKind({ TypeID: diagramId.toUpperCase(), ArtifactTypes: types })).toEqual({ Ok: true, RoomKind: 'diagram', LeafTypeName: 'Diagram' });
        expect(await ResolveArtifactRoomKind({ TypeID: workflowId, ArtifactTypes: types })).toEqual({ Ok: true, RoomKind: 'workflow', LeafTypeName: 'Workflow' });
        const cycleRes = await ResolveArtifactRoomKind({ TypeID: cycleA, ArtifactTypes: types });
        expect(cycleRes.Ok).toBe(false);
        expect(cycleRes.Reason).toMatch(/cyclic/i);
        expect((await ResolveArtifactRoomKind({ TypeID: '99999999-9999-4999-8999-999999999999', ArtifactTypes: types })).Ok).toBe(false);

        const configSpy = vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        const reloadMissRes = await ResolveArtifactRoomKind({
            TypeID: '88888888-8888-4888-8888-888888888888',
            Provider: {} as IMetadataProvider,
            ContextUser: { ID: 'u-icf' } as UserInfo,
            ReloadOnMiss: true,
        });
        expect(configSpy).toHaveBeenCalledWith(true, expect.anything(), expect.anything());
        expect(reloadMissRes.Ok).toBe(false);
        configSpy.mockRestore();
    });

    it('distinguishes empty host getter handles from populated foreign roots and blocks mixed schemas across kinds', () => {
        const doc = new Y.Doc();
        PopulateDiagramCrdt(doc, createIcfDiagram(), { origin: 'seed' });
        doc.getText('content');
        doc.getMap('slidesById');
        doc.getMap('worksheetsById');
        const populated = GetPopulatedDocRoots(doc);
        expect(populated.has('content')).toBe(false);
        expect(populated.has('slidesById')).toBe(false);
        expect(populated.has('diagramMeta')).toBe(true);
        expect(ValidateRoomDocStateForKind('diagram', doc, ReconstructDiagramJsonFromCrdt(doc) ?? '').Valid).toBe(true);
        // Reject diagram roots inside deck, workbook, or text rooms
        expect(ValidateRoomDocStateForKind('deck', doc, '').Valid).toBe(false);
        expect(ValidateRoomDocStateForKind('workbook', doc, '').Valid).toBe(false);
        expect(ValidateRoomDocStateForKind('text', doc, '').Valid).toBe(false);
        doc.destroy();
    });

    it('rejects foreign root inserts (even deleted in same packet), protected server signal mutations, non-atomic labels, and locked edits', () => {
        const roomDoc = new Y.Doc();
        PopulateDiagramCrdt(roomDoc, createIcfDiagram(), { origin: 'seed' });
        roomDoc.transact(() => {
            roomDoc.getMap(COLLAB_META_ROOT).set('versionNumber', 1);
            roomDoc.getMap<string>(COLLAB_COMMENTS_ROOT).set('thread-1', 'rev-1');
            roomDoc.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set('sugg-1', JSON.stringify({ SuggestionID: 'sugg-1', Status: 'Pending' }));
        }, 'seed');

        const currentContent = ReconstructDiagramJsonFromCrdt(roomDoc)!;
        const validate = (bytes: Uint8Array, isOwner = false) =>
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram', RoomDoc: roomDoc, HasActiveLocks: true, CurrentContent: currentContent,
                IncomingUpdateBytes: bytes, ActorUserID: 'claire-editor', IsOwner: isOwner,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            });

        // 1. Insert AND immediately delete foreign root 'content' in the same packet
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { const t = c.getText('content'); t.insert(0, 'sneaky'); t.delete(0, t.length); })).Allowed).toBe(false);
        // 2. Delete-only packet targeting server-owned 'comments', 'suggestions', 'meta'
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { c.getMap<string>(COLLAB_COMMENTS_ROOT).delete('thread-1'); })).Allowed).toBe(false);
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { c.getMap<string>(COLLAB_SUGGESTIONS_ROOT).set('sugg-2', '{}'); })).Allowed).toBe(false);
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { c.getMap(COLLAB_META_ROOT).delete('versionNumber'); })).Allowed).toBe(false);
        // 3. Reject Y.Text nested inside an atomic Diagram label field
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { const yt = new Y.Text(); yt.insert(0, 'Bad'); c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!.set('Label', yt); })).Allowed).toBe(false);
        // 4. Enforce locked layer & locked node for non-owner, allow for owner
        const moveLocked = makeDeltaFromBase(roomDoc, (c) => { c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-jury')!.set('Position', { X: 500, Y: 500 }); });
        expect(validate(moveLocked, false).Allowed).toBe(false);
        expect(validate(moveLocked, true).Allowed).toBe(true);
        // 5. Valid unlocked node label update succeeds and failed probes left roomDoc untouched
        expect(validate(makeDeltaFromBase(roomDoc, (c) => { c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!.set('Label', 'ICF Flight Intake Updated'); }), false).Allowed).toBe(true);
        expect(roomDoc.getMap<string>(COLLAB_COMMENTS_ROOT).get('thread-1')).toBe('rev-1');
        expect(HasDiagramCrdtContent(roomDoc)).toBe(true);
        roomDoc.destroy();
    });

    it('rejects Y.Map placed under Agent.TypeConfiguration in Workflow rooms', () => {
        const wfDoc = new Y.Doc();
        const validDraft = JSON.stringify({
            SchemaVersion: 1, Kind: 'Flow', Revision: 1, Agent: { Name: 'ICF Cup Triage', TypeConfiguration: null }, Base: {},
            StepsByID: { s1: { Name: 'Intake', StepType: 'Human', StartingStep: true } },
            PathsByID: {}, TriggersByID: {}, ActionsByID: {}, PromptsByID: {}, SubAgentsByID: {}, Notifications: null, FixtureRefsByStepID: {},
        });
        wfDoc.transact(() => { WriteWorkflowDraftMap(wfDoc.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), validDraft, () => new Y.Map<WorkflowMapValue>()); }, 'seed');
        const badNestedMap = makeDeltaFromBase(wfDoc, (c) => {
            const agent = c.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('Agent') as Y.Map<WorkflowMapValue>;
            const nested = new Y.Map<WorkflowMapValue>();
            nested.set('bad', 'value');
            agent.set('TypeConfiguration', nested);
        });
        const check = ValidateIncomingRoomUpdate({
            RoomKind: 'workflow', RoomDoc: wfDoc, HasActiveLocks: false, CurrentContent: validDraft,
            IncomingUpdateBytes: badNestedMap, ActorUserID: 'claire', IsOwner: true, ExtractContent: () => validDraft,
        });
        expect(check.Allowed).toBe(false);
        expect(check.Reason).toMatch(/TypeConfiguration/i);
        wfDoc.destroy();
    });

    it('performs pure idempotent read-time MaterializeDiagram repair without mutating Y.Doc', () => {
        const doc = new Y.Doc();
        const base = createIcfDiagram();
        base.Groups.push(
            { ID: 'grp-alpha', Kind: 'group', Label: 'Alpha', Position: { X: 0, Y: 0 }, Size: { Width: 100, Height: 100 }, PageID: 'page-main', LayerID: 'layer-open', ParentGroupID: 'grp-zeta' },
            { ID: 'grp-zeta', Kind: 'group', Label: 'Zeta', Position: { X: 10, Y: 10 }, Size: { Width: 100, Height: 100 }, PageID: 'page-main', LayerID: 'layer-open', ParentGroupID: null }
        );
        PopulateDiagramCrdt(doc, base, { origin: 'seed' });
        doc.transact(() => {
            doc.getMap<Y.Map<unknown>>('groups').get('grp-zeta')!.set('ParentGroupID', 'grp-alpha');
            doc.getMap<Y.Map<unknown>>('nodes').delete('node-intake');
        }, 'remote');

        const svBefore = Y.encodeStateVector(doc);
        const first = MaterializeDiagram(ReadRawDiagramFromCrdt(doc).Raw!);
        expect(first.NeedsCompactionCleanup).toBe(true);
        expect(first.Document.Edges).toHaveLength(0);
        expect(first.Diagnostics.some((d) => d.Code === 'orphan-edge-suppressed' && d.ElementID === 'edge-1')).toBe(true);
        expect(first.Document.Annotations![0].Anchor).toBeUndefined();
        expect(first.Diagnostics.some((d) => d.Code === 'anchor-detached' && d.ElementID === 'note-claire')).toBe(true);
        expect(first.Document.Groups.find((g) => g.ID === 'grp-zeta')!.ParentGroupID).toBeNull();
        expect(first.Document.Groups.find((g) => g.ID === 'grp-alpha')!.ParentGroupID).toBe('grp-zeta');
        expect(Y.encodeStateVector(doc)).toEqual(svBefore);

        const secondDoc = new Y.Doc();
        PopulateDiagramCrdt(secondDoc, first.Document, { origin: 'seed' });
        const second = MaterializeDiagram(ReadRawDiagramFromCrdt(secondDoc).Raw!);
        expect(second.Diagnostics).toEqual([]);
        expect(second.NeedsCompactionCleanup).toBe(false);
        expect(ExportDiagramToJson(second.Document, false)).toBe(ExportDiagramToJson(first.Document, false));
        expect(ValidateDiagramCrdt(secondDoc).Valid).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(secondDoc, [{ Kind: 'delete-page', PageID: 'page-main' }]).Applied).toBe(false);
        secondDoc.destroy();
        doc.destroy();
    });
});
