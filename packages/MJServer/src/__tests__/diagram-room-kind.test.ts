import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import * as encoding from 'lib0/encoding';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ArtifactMetadataEngine, SlideDeckEngine } from '@memberjunction/core-entities';
import { ReadWorkflowDraftMap, WORKFLOW_DRAFT_MAP, WriteWorkflowDraftMap, type WorkflowMapValue } from '@memberjunction/ai-core-plus';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import {
    BuildRoomCapabilities,
    COLLAB_COMMENTS_ROOT,
    COLLAB_META_ROOT,
    COLLAB_SUGGESTIONS_ROOT,
    GetPopulatedDocRoots,
    HasWorkflowVisualRoots,
    MapArtifactTypeNameToRoomKind,
    ResolveArtifactRoomKind,
    ValidateIncomingRoomUpdate,
    ValidateRoomDocStateForKind,
    type ArtifactRoomKind,
    type ArtifactTypeMetadataLike,
} from '../collaboration/artifact-room-kind.js';
import { WriteServerCommentInvalidation } from '../collaboration/diagram-room-compaction.js';
import {
    ApplyDiagramOperationsToCrdt,
    DIAGRAM_ANNOTATIONS_MAP,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_LAYERS_MAP,
    DIAGRAM_META_MAP,
    DIAGRAM_NODES_MAP,
    DIAGRAM_PAGES_MAP,
    HasDiagramCrdtContent,
    MaterializeDiagram,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReadRawDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
} from '@memberjunction/artifacts-core';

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
        PopulateDiagramCrdt(doc, createIcfDiagram(), { Origin: 'seed' });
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
        PopulateDiagramCrdt(roomDoc, createIcfDiagram(), { Origin: 'seed' });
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
        PopulateDiagramCrdt(doc, base, { Origin: 'seed' });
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
        PopulateDiagramCrdt(secondDoc, first.Document, { Origin: 'seed' });
        const second = MaterializeDiagram(ReadRawDiagramFromCrdt(secondDoc).Raw!);
        expect(second.Diagnostics).toEqual([]);
        expect(second.NeedsCompactionCleanup).toBe(false);
        expect(ExportDiagramToJson(second.Document, false)).toBe(ExportDiagramToJson(first.Document, false));
        expect(ValidateDiagramCrdt(secondDoc).Valid).toBe(true);
        expect(ApplyDiagramOperationsToCrdt(secondDoc, [{ Kind: 'delete-page', PageID: 'page-main' }]).Applied).toBe(false);
        secondDoc.destroy();
        doc.destroy();
    });

    it('resolves every shipped text-backed artifact type in metadata/artifact-types, admits custom text-backed types, and refuses binary types & unregistered Diagram/Workflow descendants (F-2)', async () => {
        const artifactTypesDir = resolve(process.cwd(), '../../metadata/artifact-types');
        const files = readdirSync(artifactTypesDir).filter(
            (name) => name.startsWith('.') && name.endsWith('.json') && name !== '.mj-sync.json'
        );
        expect(files.length).toBeGreaterThan(0);

        interface RawMetadataRecord {
            primaryKey?: { ID?: string };
            fields?: {
                Name?: string;
                ParentID?: string | null;
                ContentType?: string;
                ContentCategory?: 'File' | 'Text';
                IsEnabled?: boolean;
            };
        }
        const rawRecords: RawMetadataRecord[] = [];
        for (const file of files) {
            const parsed = JSON.parse(readFileSync(resolve(artifactTypesDir, file), 'utf8')) as unknown;
            if (Array.isArray(parsed)) rawRecords.push(...(parsed as RawMetadataRecord[]));
        }
        const idByName = new Map<string, string>();
        for (const rec of rawRecords) {
            if (rec.fields?.Name && rec.primaryKey?.ID) {
                idByName.set(rec.fields.Name.toLowerCase(), rec.primaryKey.ID);
            }
        }
        const catalog: ArtifactTypeMetadataLike[] = rawRecords
            .filter((r) => r.fields?.Name && r.primaryKey?.ID)
            .map((r) => {
                let parentId: string | null = r.fields?.ParentID ?? null;
                if (typeof parentId === 'string' && parentId.startsWith('@lookup:MJ: Artifact Types.Name=')) {
                    const parentName = parentId.slice('@lookup:MJ: Artifact Types.Name='.length).trim().toLowerCase();
                    parentId = idByName.get(parentName) ?? null;
                }
                return {
                    ID: r.primaryKey!.ID!,
                    Name: r.fields!.Name!,
                    ParentID: parentId,
                    ContentType: r.fields!.ContentType,
                    ContentCategory: r.fields!.ContentCategory ?? 'Text',
                    IsEnabled: r.fields!.IsEnabled ?? true,
                };
            });

        const expectedRefusedBinary = new Set(['PDF', 'Image', 'Audio', 'Video', 'Generic Binary']);
        const expectedStructured = new Map<string, ArtifactRoomKind>([
            ['Presentation', 'deck'],
            ['Excel Spreadsheet', 'workbook'],
            ['Workflow', 'workflow'],
            ['Diagram', 'diagram'],
        ]);

        for (const entry of catalog) {
            const res = await ResolveArtifactRoomKind({ TypeID: entry.ID, ArtifactTypes: catalog });
            if (expectedRefusedBinary.has(entry.Name)) {
                expect(res.Ok, `Binary type '${entry.Name}' must be refused`).toBe(false);
            } else if (expectedStructured.has(entry.Name)) {
                expect(res.Ok, `Structured type '${entry.Name}' must resolve`).toBe(true);
                expect(res.RoomKind).toBe(expectedStructured.get(entry.Name));
            } else {
                expect(res.Ok, `Shipped text-backed type '${entry.Name}' must resolve to 'text'`).toBe(true);
                expect(res.RoomKind).toBe('text');
            }
        }

        // Verify custom text-backed vs custom binary vs unregistered Diagram/Workflow descendants
        const jsonId = idByName.get('json')!;
        const workflowId = idByName.get('workflow')!;
        const diagramId = '22222222-2222-4222-8222-222222222222';
        const extendedCatalog: ArtifactTypeMetadataLike[] = [
            ...catalog,
            { ID: diagramId, Name: 'Diagram', ParentID: jsonId, ContentType: 'application/vnd.mj.diagram+json', ContentCategory: 'Text' },
            { ID: 'aaaa1111-1111-4111-8111-111111111111', Name: 'ICF Tasting Dossier', ParentID: jsonId, ContentType: 'application/vnd.icf.dossier+json', ContentCategory: 'Text' },
            { ID: 'aaaa2222-2222-4222-8222-222222222222', Name: 'ICF Rust Script', ParentID: null, ContentType: 'text/x-rust', ContentCategory: 'Text' },
            { ID: 'aaaa3333-3333-4333-8333-333333333333', Name: 'ICF Zip Bundle', ParentID: null, ContentType: 'application/zip', ContentCategory: 'File' },
            { ID: 'aaaa4444-4444-4444-8444-444444444444', Name: 'ICF Raw Photo', ParentID: null, ContentType: 'image/png', ContentCategory: 'Text' },
            { ID: 'aaaa5555-5555-4555-8555-555555555555', Name: 'ICF Custom Diagram Child', ParentID: diagramId, ContentType: 'application/json', ContentCategory: 'Text' },
            { ID: 'aaaa6666-6666-4666-8666-666666666666', Name: 'ICF Custom Workflow Child', ParentID: workflowId, ContentType: 'application/json', ContentCategory: 'Text' },
            { ID: 'aaaa7777-7777-4777-8777-777777777777', Name: 'ICF Custom Plain Notes', ParentID: null, ContentType: null, ContentCategory: 'Text' },
            { ID: 'aaaa8888-8888-4888-8888-888888888888', Name: 'ICF Untyped Binary Blob', ParentID: null, ContentType: null, ContentCategory: 'File' },
            { ID: 'aaaa9999-9999-4999-8999-999999999999', Name: 'ICF Missing Metadata Fields', ParentID: null, ContentType: null, ContentCategory: undefined },
        ];

        expect(await ResolveArtifactRoomKind({ TypeID: 'aaaa1111-1111-4111-8111-111111111111', ArtifactTypes: extendedCatalog })).toEqual({ Ok: true, RoomKind: 'text', LeafTypeName: 'ICF Tasting Dossier' });
        expect(await ResolveArtifactRoomKind({ TypeName: 'ICF Rust Script', ArtifactTypes: extendedCatalog })).toEqual({ Ok: true, RoomKind: 'text', LeafTypeName: 'ICF Rust Script' });
        expect(await ResolveArtifactRoomKind({ TypeID: 'aaaa7777-7777-4777-8777-777777777777', ArtifactTypes: extendedCatalog })).toEqual({ Ok: true, RoomKind: 'text', LeafTypeName: 'ICF Custom Plain Notes' });
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa3333-3333-4333-8333-333333333333', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa4444-4444-4444-8444-444444444444', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa5555-5555-4555-8555-555555555555', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa6666-6666-4666-8666-666666666666', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa8888-8888-4888-8888-888888888888', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
        expect((await ResolveArtifactRoomKind({ TypeID: 'aaaa9999-9999-4999-8999-999999999999', ArtifactTypes: extendedCatalog })).Ok).toBe(false);
    });

    it('allows echoed tombstones from server meta/comments overwrites during SyncStep2 reconnect while still rejecting live or split-range protected deletions (F-1)', () => {
        const roomDoc = new Y.Doc();
        roomDoc.transact(() => {
            roomDoc.getText('content').insert(0, '# ICF Judging Handbook');
            roomDoc.getMap(COLLAB_META_ROOT).set('versionNumber', 1);
            roomDoc.getMap(COLLAB_META_ROOT).set('roomEpoch', 'epoch-1');
            roomDoc.getMap(COLLAB_META_ROOT).set('versionNumber', 2); // Overwrites earlier key so GC reorders key in probeDoc!
        }, 'version-meta');
        WriteServerCommentInvalidation(roomDoc, 'thread-icf-1', '1');
        WriteServerCommentInvalidation(roomDoc, 'thread-icf-2', '1');
        WriteServerCommentInvalidation(roomDoc, 'thread-icf-1', '2'); // Overwrites earlier comment key so GC reorders key in probeDoc!

        // Client synced the room, disconnected, and sends SyncStep2 (full delete set echoed!)
        const clientDoc = new Y.Doc();
        Y.applyUpdate(clientDoc, Y.encodeStateAsUpdate(roomDoc));
        const noopSyncStep2 = Y.encodeStateAsUpdate(clientDoc, Y.encodeStateVector(roomDoc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'text',
                RoomDoc: roomDoc,
                HasActiveLocks: false,
                CurrentContent: roomDoc.getText('content').toString(),
                IncomingUpdateBytes: noopSyncStep2,
                ActorUserID: 'claire',
                IsOwner: true,
                ExtractContent: (d) => d.getText('content').toString(),
            }).Allowed
        ).toBe(true);

        // Client also makes an offline text edit and sends SyncStep2 carrying BOTH echoed tombstones and the offline edit
        clientDoc.transact(() => {
            clientDoc.getText('content').insert(clientDoc.getText('content').length, '\nSection 2: Raw Milk Criteria');
        }, 'local');
        const offlineEditSyncStep2 = Y.encodeStateAsUpdate(clientDoc, Y.encodeStateVector(roomDoc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'text',
                RoomDoc: roomDoc,
                HasActiveLocks: false,
                CurrentContent: roomDoc.getText('content').toString(),
                IncomingUpdateBytes: offlineEditSyncStep2,
                ActorUserID: 'claire',
                IsOwner: true,
                ExtractContent: (d) => d.getText('content').toString(),
            }).Allowed
        ).toBe(true);

        // Malicious client tries to delete the LIVE meta.versionNumber alongside echoed tombstones (split range!) -> REJECTED
        const evilClient = new Y.Doc();
        Y.applyUpdate(evilClient, Y.encodeStateAsUpdate(roomDoc));
        evilClient.transact(() => {
            evilClient.getMap(COLLAB_META_ROOT).delete('versionNumber');
        }, 'local');
        const evilSyncStep2 = Y.encodeStateAsUpdate(evilClient, Y.encodeStateVector(roomDoc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'text',
                RoomDoc: roomDoc,
                HasActiveLocks: false,
                CurrentContent: roomDoc.getText('content').toString(),
                IncomingUpdateBytes: evilSyncStep2,
                ActorUserID: 'claire',
                IsOwner: true,
                ExtractContent: (d) => d.getText('content').toString(),
            }).Allowed
        ).toBe(false);

        // Malicious client inserts AND deletes a protected meta key in the same gc:false packet -> REJECTED
        const samePacketAttacker = new Y.Doc({ gc: false });
        Y.applyUpdate(samePacketAttacker, Y.encodeStateAsUpdate(roomDoc));
        samePacketAttacker.transact(() => {
            samePacketAttacker.getMap(COLLAB_META_ROOT).set('transientInject', 'bad');
            samePacketAttacker.getMap(COLLAB_META_ROOT).delete('transientInject');
        }, 'local');
        const samePacketBytes = Y.encodeStateAsUpdate(samePacketAttacker, Y.encodeStateVector(roomDoc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'text',
                RoomDoc: roomDoc,
                HasActiveLocks: false,
                CurrentContent: roomDoc.getText('content').toString(),
                IncomingUpdateBytes: samePacketBytes,
                ActorUserID: 'claire',
                IsOwner: true,
                ExtractContent: (d) => d.getText('content').toString(),
            }).Allowed
        ).toBe(false);

        samePacketAttacker.destroy();
        evilClient.destroy();
        clientDoc.destroy();
        roomDoc.destroy();
    });

    it('detects Workflow lifted visual roots and gates WorkflowVisualsWritable by negotiated clientProtocolVersion (F-6)', () => {
        const legacyDraft = JSON.stringify({
            SchemaVersion: 1, Kind: 'Flow', Revision: 1, Agent: { Name: 'ICF Legacy Flow', TypeConfiguration: null },
            StepsByID: {}, PathsByID: {}, VisualNodesByID: {}, VisualEdgesByID: {},
        });
        const upgradedDraft = JSON.stringify({
            SchemaVersion: 1, Kind: 'Flow', Revision: 2, Agent: { Name: 'ICF Upgraded Flow', TypeConfiguration: null },
            StepsByID: { s1: { Name: 'Intake' } }, PathsByID: {},
            VisualNodesByID: { s1: { Position: { X: 120, Y: 80 } } },
        });
        expect(HasWorkflowVisualRoots(legacyDraft)).toBe(false);
        expect(HasWorkflowVisualRoots(upgradedDraft)).toBe(true);

        expect(BuildRoomCapabilities('workflow', { HasWorkflowVisuals: true }).WorkflowVisualsWritable).toBe(false);
        expect(BuildRoomCapabilities('workflow', { HasWorkflowVisuals: true, ClientProtocolVersion: 1 }).WorkflowVisualsWritable).toBe(false);
        expect(BuildRoomCapabilities('workflow', { HasWorkflowVisuals: true, ClientProtocolVersion: 2 }).WorkflowVisualsWritable).toBe(true);
        expect(BuildRoomCapabilities('workflow', { HasWorkflowVisuals: false, ClientProtocolVersion: null }).WorkflowVisualsWritable).toBe(true);
    });

    it('accepts concurrent edits to already-deleted parents across all four structured room kinds (in-flight and on reconnect with unrelated edits) while still rejecting forged, live-primitive, and protected-root parents (F-2)', () => {
        // 1. DIAGRAM: user B deletes node 'a', user A edits 'a' (in-flight & reconnect with edit to live node 'c')
        const diagramBase = createIcfDiagram();
        diagramBase.Nodes.push({
            ID: 'node-c',
            Kind: 'process',
            Label: 'Medal Tally',
            Position: { X: 320, Y: 200 },
            Size: { Width: 200, Height: 64 },
            Ports: [],
            PageID: 'page-main',
            LayerID: 'layer-open',
        });
        const diagramRoom = new Y.Doc();
        PopulateDiagramCrdt(diagramRoom, diagramBase, { Origin: 'seed' });
        const diagA = new Y.Doc();
        const diagB = new Y.Doc();
        Y.applyUpdate(diagA, Y.encodeStateAsUpdate(diagramRoom));
        Y.applyUpdate(diagB, Y.encodeStateAsUpdate(diagramRoom));

        // B deletes node-intake (allowed) and syncs to room (then reload room to simulate full GC)
        diagB.transact(() => { diagB.getMap(DIAGRAM_NODES_MAP).delete('node-intake'); }, 'local');
        const diagBDelta = Y.encodeStateAsUpdate(diagB, Y.encodeStateVector(diagramRoom));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: diagramRoom,
                HasActiveLocks: true,
                CurrentContent: ReconstructDiagramJsonFromCrdt(diagramRoom)!,
                IncomingUpdateBytes: diagBDelta,
                ActorUserID: 'claire-b',
                IsOwner: false,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(diagramRoom, diagBDelta, 'remote');
        const diagReloaded = new Y.Doc();
        Y.applyUpdate(diagReloaded, Y.encodeStateAsUpdate(diagramRoom));

        // In-flight: A moves deleted node-intake (overwriting existing Position & Label, adding Subtitle)
        const diagInFlightA = new Y.Doc();
        Y.applyUpdate(diagInFlightA, Y.encodeStateAsUpdate(diagA));
        diagInFlightA.transact(() => {
            const nodeA = diagInFlightA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!;
            nodeA.set('Position', { X: 444, Y: 222 });
            nodeA.set('Label', 'Flight Intake Moved In-Flight');
            nodeA.set('Subtitle', 'New field on deleted node');
        }, 'local');
        const diagInFlightDelta = Y.encodeStateAsUpdate(diagInFlightA, Y.encodeStateVector(diagReloaded));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: diagReloaded,
                HasActiveLocks: true,
                CurrentContent: ReconstructDiagramJsonFromCrdt(diagReloaded)!,
                IncomingUpdateBytes: diagInFlightDelta,
                ActorUserID: 'claire-a',
                IsOwner: false,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            }).Allowed
        ).toBe(true);

        // Reconnect: A edits deleted node-intake AND edits unrelated live node-c in the same delta
        diagA.transact(() => {
            const nodeA = diagA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!;
            nodeA.set('Position', { X: 510, Y: 310 });
            nodeA.set('Label', 'Offline edit on deleted node');
            const nodeC = diagA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-c')!;
            nodeC.set('Label', 'Medal Tally — Offline Update');
        }, 'local');
        const diagReconnectDelta = Y.encodeStateAsUpdate(diagA, Y.encodeStateVector(diagReloaded));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: diagReloaded,
                HasActiveLocks: true,
                CurrentContent: ReconstructDiagramJsonFromCrdt(diagReloaded)!,
                IncomingUpdateBytes: diagReconnectDelta,
                ActorUserID: 'claire-a',
                IsOwner: false,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(diagReloaded, diagReconnectDelta, 'remote');
        const convergedDiag = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(diagReloaded)!);
        expect(convergedDiag.Nodes.find((n) => n.ID === 'node-intake')).toBeUndefined();
        expect(convergedDiag.Nodes.find((n) => n.ID === 'node-c')?.Label).toBe('Medal Tally — Offline Update');

        // 2. WORKFLOW: user B deletes step 's1', user A edits 's1' in-flight & on reconnect with unrelated edit to 's2'
        const wfDraft = JSON.stringify({
            SchemaVersion: 1,
            Kind: 'Flow',
            Revision: 1,
            Agent: { Name: 'ICF Judging Flow', TypeConfiguration: null },
            Base: {},
            StepsByID: {
                s1: { Name: 'Intake Step', StepType: 'Human', StartingStep: true },
                s2: { Name: 'Scoring Step', StepType: 'Human', StartingStep: false },
            },
            PathsByID: {},
            TriggersByID: {},
            ActionsByID: {},
            PromptsByID: {},
            SubAgentsByID: {},
            Notifications: null,
            FixtureRefsByStepID: {},
        });
        const wfRoom = new Y.Doc();
        wfRoom.transact(() => {
            WriteWorkflowDraftMap(wfRoom.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP), wfDraft, () => new Y.Map<WorkflowMapValue>());
        }, 'seed');
        const wfA = new Y.Doc();
        const wfB = new Y.Doc();
        Y.applyUpdate(wfA, Y.encodeStateAsUpdate(wfRoom));
        Y.applyUpdate(wfB, Y.encodeStateAsUpdate(wfRoom));
        wfB.transact(() => {
            const steps = wfB.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('StepsByID') as Y.Map<WorkflowMapValue>;
            steps.delete('s1');
        }, 'local');
        Y.applyUpdate(wfRoom, Y.encodeStateAsUpdate(wfB, Y.encodeStateVector(wfRoom)), 'remote');
        const wfReloaded = new Y.Doc();
        Y.applyUpdate(wfReloaded, Y.encodeStateAsUpdate(wfRoom));
        const extractWf = (d: Y.Doc) => ReadWorkflowDraftMap(d.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP)) ?? '';

        // In-flight edit to deleted step s1
        const wfInFlightA = new Y.Doc();
        Y.applyUpdate(wfInFlightA, Y.encodeStateAsUpdate(wfA));
        wfInFlightA.transact(() => {
            const s1 = (wfInFlightA.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('StepsByID') as Y.Map<Y.Map<WorkflowMapValue>>).get('s1')!;
            s1.set('Name', 'Renamed Deleted Step');
            s1.set('Description', 'New field on deleted step');
        }, 'local');
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'workflow',
                RoomDoc: wfReloaded,
                HasActiveLocks: false,
                CurrentContent: extractWf(wfReloaded),
                IncomingUpdateBytes: Y.encodeStateAsUpdate(wfInFlightA, Y.encodeStateVector(wfReloaded)),
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractWf,
            }).Allowed
        ).toBe(true);

        // Reconnect edit to deleted step s1 + live step s2
        wfA.transact(() => {
            const steps = wfA.getMap<WorkflowMapValue>(WORKFLOW_DRAFT_MAP).get('StepsByID') as Y.Map<Y.Map<WorkflowMapValue>>;
            steps.get('s1')!.set('Name', 'Deleted Step Offline');
            steps.get('s2')!.set('Name', 'Scoring Step — Offline Edit');
        }, 'local');
        const wfReconnectDelta = Y.encodeStateAsUpdate(wfA, Y.encodeStateVector(wfReloaded));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'workflow',
                RoomDoc: wfReloaded,
                HasActiveLocks: false,
                CurrentContent: extractWf(wfReloaded),
                IncomingUpdateBytes: wfReconnectDelta,
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractWf,
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(wfReloaded, wfReconnectDelta, 'remote');
        const parsedWfAfter = JSON.parse(extractWf(wfReloaded)) as { StepsByID: Record<string, { Name: string }> };
        expect(parsedWfAfter.StepsByID['s1']).toBeUndefined();
        expect(parsedWfAfter.StepsByID['s2']?.Name).toBe('Scoring Step — Offline Edit');

        // 3. DECK: real SlideDeckEngine CRDT — user B deletes 'slide-1', user A concurrently edits 'slide-1' in-flight & on reconnect with 'slide-2'
        const deckRoom = new Y.Doc();
        const initialDeckJson = JSON.stringify({
            SchemaVersion: '1.0',
            DeckID: 'icf-deck-f2',
            Title: 'ICF Annual Briefing',
            AspectRatio: '16:9',
            Slides: [
                { SlideID: 'slide-1', SlideNumber: 1, Layout: 'Blank', Title: 'Opening', SpeakerNotes: '', Regions: [] },
                { SlideID: 'slide-2', SlideNumber: 2, Layout: 'Blank', Title: 'Awards', SpeakerNotes: '', Regions: [] },
            ],
        });
        const parsedDeck = SlideDeckEngine.Instance.ParseDeckSpec(initialDeckJson);
        deckRoom.transact(() => {
            SlideDeckEngine.Instance.InitializeCollaborativeDeck(deckRoom, parsedDeck);
            const slidesById = deckRoom.getMap<string>('slidesById');
            const slideOrder = deckRoom.getArray<string>('slideOrder');
            for (const slide of parsedDeck.Slides) {
                slidesById.set(slide.SlideID, JSON.stringify(slide));
                slideOrder.push([slide.SlideID]);
            }
        }, 'seed');
        const deckA = new Y.Doc();
        const deckB = new Y.Doc();
        Y.applyUpdate(deckA, Y.encodeStateAsUpdate(deckRoom));
        Y.applyUpdate(deckB, Y.encodeStateAsUpdate(deckRoom));
        deckB.transact(() => {
            deckB.getMap('slidesById').delete('slide-1');
            deckB.getArray('slideOrder').delete(0, 1);
        }, 'local');
        Y.applyUpdate(deckRoom, Y.encodeStateAsUpdate(deckB, Y.encodeStateVector(deckRoom)), 'remote');
        const deckReloaded = new Y.Doc();
        Y.applyUpdate(deckReloaded, Y.encodeStateAsUpdate(deckRoom));
        const extractDeck = (d: Y.Doc) => SlideDeckEngine.Instance.SerializeCollaborativeDeck(d);

        const deckInFlightA = new Y.Doc();
        Y.applyUpdate(deckInFlightA, Y.encodeStateAsUpdate(deckA));
        deckInFlightA.transact(() => {
            deckInFlightA.getMap<string>('slidesById').set(
                'slide-1',
                JSON.stringify({ SlideID: 'slide-1', SlideNumber: 1, Layout: 'Blank', Title: 'Opening Updated', SpeakerNotes: '', Regions: [] })
            );
        }, 'local');
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'deck',
                RoomDoc: deckReloaded,
                HasActiveLocks: false,
                CurrentContent: extractDeck(deckReloaded),
                IncomingUpdateBytes: Y.encodeStateAsUpdate(deckInFlightA, Y.encodeStateVector(deckReloaded)),
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractDeck,
            }).Allowed
        ).toBe(true);

        deckA.transact(() => {
            deckA.getMap<string>('slidesById').set(
                'slide-1',
                JSON.stringify({ SlideID: 'slide-1', SlideNumber: 1, Layout: 'Blank', Title: 'Deleted Slide Offline', SpeakerNotes: '', Regions: [] })
            );
            deckA.getMap<string>('slidesById').set(
                'slide-2',
                JSON.stringify({ SlideID: 'slide-2', SlideNumber: 2, Layout: 'Blank', Title: 'Awards — Offline Edit', SpeakerNotes: '', Regions: [] })
            );
        }, 'local');
        const deckReconnectDelta = Y.encodeStateAsUpdate(deckA, Y.encodeStateVector(deckReloaded));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'deck',
                RoomDoc: deckReloaded,
                HasActiveLocks: false,
                CurrentContent: extractDeck(deckReloaded),
                IncomingUpdateBytes: deckReconnectDelta,
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractDeck,
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(deckReloaded, deckReconnectDelta, 'remote');
        const deckAfter = JSON.parse(extractDeck(deckReloaded)) as { Slides: Array<{ SlideID: string; Title: string }> };
        expect(deckAfter.Slides.find((s) => s.SlideID === 'slide-2')?.Title).toBe('Awards — Offline Edit');

        // 4. WORKBOOK: user B deletes nested sheet map 'sheet-1', user A edits 'sheet-1' in-flight & on reconnect with 'sheet-2'
        const wbRoom = new Y.Doc();
        wbRoom.transact(() => {
            wbRoom.getMap('workbookMeta').set('Title', 'ICF Tasting Scores');
            const sh1 = new Y.Map<unknown>();
            sh1.set('SheetID', 'sheet-1');
            sh1.set('Name', 'Preliminaries');
            const sh2 = new Y.Map<unknown>();
            sh2.set('SheetID', 'sheet-2');
            sh2.set('Name', 'Finals');
            wbRoom.getMap<Y.Map<unknown>>('worksheetsById').set('sheet-1', sh1);
            wbRoom.getMap<Y.Map<unknown>>('worksheetsById').set('sheet-2', sh2);
            wbRoom.getArray<string>('sheetOrder').insert(0, ['sheet-1', 'sheet-2']);
        }, 'seed');
        const wbA = new Y.Doc();
        const wbB = new Y.Doc();
        Y.applyUpdate(wbA, Y.encodeStateAsUpdate(wbRoom));
        Y.applyUpdate(wbB, Y.encodeStateAsUpdate(wbRoom));
        wbB.transact(() => {
            wbB.getMap('worksheetsById').delete('sheet-1');
            wbB.getArray('sheetOrder').delete(0, 1);
        }, 'local');
        Y.applyUpdate(wbRoom, Y.encodeStateAsUpdate(wbB, Y.encodeStateVector(wbRoom)), 'remote');
        const wbReloaded = new Y.Doc();
        Y.applyUpdate(wbReloaded, Y.encodeStateAsUpdate(wbRoom));
        const extractWb = (d: Y.Doc) =>
            JSON.stringify({
                Title: d.getMap('workbookMeta').get('Title'),
                Worksheets: Array.from(d.getMap<Y.Map<unknown>>('worksheetsById').values()).map((m) => m.toJSON()),
            });

        const wbInFlightA = new Y.Doc();
        Y.applyUpdate(wbInFlightA, Y.encodeStateAsUpdate(wbA));
        wbInFlightA.transact(() => {
            const sh1 = wbInFlightA.getMap<Y.Map<unknown>>('worksheetsById').get('sheet-1')!;
            sh1.set('Name', 'Preliminaries Revised');
            sh1.set('TabColor', 'gold');
        }, 'local');
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'workbook',
                RoomDoc: wbReloaded,
                HasActiveLocks: false,
                CurrentContent: extractWb(wbReloaded),
                IncomingUpdateBytes: Y.encodeStateAsUpdate(wbInFlightA, Y.encodeStateVector(wbReloaded)),
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractWb,
            }).Allowed
        ).toBe(true);

        wbA.transact(() => {
            wbA.getMap<Y.Map<unknown>>('worksheetsById').get('sheet-1')!.set('Name', 'Deleted Sheet Offline');
            wbA.getMap<Y.Map<unknown>>('worksheetsById').get('sheet-2')!.set('Name', 'Finals — Offline Edit');
        }, 'local');
        const wbReconnectDelta = Y.encodeStateAsUpdate(wbA, Y.encodeStateVector(wbReloaded));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'workbook',
                RoomDoc: wbReloaded,
                HasActiveLocks: false,
                CurrentContent: extractWb(wbReloaded),
                IncomingUpdateBytes: wbReconnectDelta,
                ActorUserID: 'claire-a',
                IsOwner: true,
                ExtractContent: extractWb,
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(wbReloaded, wbReconnectDelta, 'remote');
        expect(wbReloaded.getMap('worksheetsById').has('sheet-1')).toBe(false);
        expect(wbReloaded.getMap<Y.Map<unknown>>('worksheetsById').get('sheet-2')!.get('Name')).toBe('Finals — Offline Edit');

        // 5. NEGATIVE SECURITY CHECKS: forged unknown parents, fabricated raw Y.GC, live primitive parent, and deleted protected meta parent MUST ALL FAIL!
        diagReloaded.transact(() => {
            diagReloaded.getMap(COLLAB_META_ROOT).set('versionNumber', 1);
        }, 'version-meta');
        diagReloaded.transact(() => {
            diagReloaded.getMap(COLLAB_META_ROOT).set('versionNumber', 2);
        }, 'version-meta');
        const currentDiagJson = ReconstructDiagramJsonFromCrdt(diagReloaded)!;
        const validateDiagPacket = (bytes: Uint8Array) =>
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: diagReloaded,
                HasActiveLocks: false,
                CurrentContent: currentDiagJson,
                IncomingUpdateBytes: bytes,
                ActorUserID: 'attacker',
                IsOwner: true,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            });

        // 5a. Fabricated raw Y.GC in incoming packet + child Y.Item pointing to that fabricated GC
        const craftedGcEnc = new Y.UpdateEncoderV1();
        encoding.writeVarUint(craftedGcEnc.restEncoder, 1);
        encoding.writeVarUint(craftedGcEnc.restEncoder, 2);
        encoding.writeVarUint(craftedGcEnc.restEncoder, 777101);
        encoding.writeVarUint(craftedGcEnc.restEncoder, 0);
        encoding.writeUint8(craftedGcEnc.restEncoder, 0); // raw Y.GC
        encoding.writeVarUint(craftedGcEnc.restEncoder, 1);
        new Y.Item(
            Y.createID(777101, 1),
            null, null, null, null,
            Y.createID(777101, 0),
            'spoofed',
            new Y.ContentAny(['payload'])
        ).write(craftedGcEnc, 0);
        encoding.writeVarUint(craftedGcEnc.restEncoder, 0);
        expect(validateDiagPacket(craftedGcEnc.toUint8Array()).Allowed).toBe(false);

        // 5b. Completely unknown parent Y.ID not in roomDoc
        const unknownParentEnc = new Y.UpdateEncoderV1();
        encoding.writeVarUint(unknownParentEnc.restEncoder, 1);
        encoding.writeVarUint(unknownParentEnc.restEncoder, 1);
        encoding.writeVarUint(unknownParentEnc.restEncoder, 777102);
        encoding.writeVarUint(unknownParentEnc.restEncoder, 0);
        new Y.Item(
            Y.createID(777102, 0),
            null, null, null, null,
            Y.createID(999999, 42),
            'ghost',
            new Y.ContentAny(['payload'])
        ).write(unknownParentEnc, 0);
        encoding.writeVarUint(unknownParentEnc.restEncoder, 0);
        expect(validateDiagPacket(unknownParentEnc.toUint8Array()).Allowed).toBe(false);

        // 5c. Child Y.Item targeting a LIVE primitive item in 'meta' AND a DELETED item in 'meta'
        const metaStructs = Array.from(diagReloaded.store.clients.values()).flat().filter(
            (s): s is Y.Item => s instanceof Y.Item && s.parent === diagReloaded.share.get(COLLAB_META_ROOT)
        );
        const liveMetaItem = metaStructs.find((s) => !s.deleted)!;
        const deletedMetaItem = metaStructs.find((s) => s.deleted)!;
        expect(liveMetaItem).toBeDefined();
        expect(deletedMetaItem).toBeDefined();

        for (const [idx, targetMetaItem] of [liveMetaItem, deletedMetaItem].entries()) {
            const metaAttackEnc = new Y.UpdateEncoderV1();
            encoding.writeVarUint(metaAttackEnc.restEncoder, 1);
            encoding.writeVarUint(metaAttackEnc.restEncoder, 1);
            encoding.writeVarUint(metaAttackEnc.restEncoder, 777200 + idx);
            encoding.writeVarUint(metaAttackEnc.restEncoder, 0);
            new Y.Item(
                Y.createID(777200 + idx, 0),
                null, null, null, null,
                targetMetaItem.id,
                'sneakyChild',
                new Y.ContentAny(['bad'])
            ).write(metaAttackEnc, 0);
            encoding.writeVarUint(metaAttackEnc.restEncoder, 0);
            expect(validateDiagPacket(metaAttackEnc.toUint8Array()).Allowed).toBe(false);
        }

        // Cleanup docs
        for (const d of [
            diagramRoom, diagA, diagB, diagReloaded, diagInFlightA,
            wfRoom, wfA, wfB, wfReloaded, wfInFlightA,
            deckRoom, deckA, deckB, deckReloaded, deckInFlightA,
            wbRoom, wbA, wbB, wbReloaded, wbInFlightA,
        ]) {
            d.destroy();
        }
    });

    it('accepts two-client undo-of-delete after concurrent Position, Label, or Size edit with deterministic read-time repair while still rejecting wrong-typed fields (Repair F-2)', () => {
        const cases: Array<{
            Name: string;
            PeerMutate: (nodeMap: Y.Map<unknown>) => void;
            MissingField: 'Position' | 'Label' | 'Size';
        }> = [
            {
                Name: 'concurrent move (Position)',
                PeerMutate: (m) => m.set('Position', { X: 420, Y: 280 }),
                MissingField: 'Position',
            },
            {
                Name: 'concurrent rename (Label)',
                PeerMutate: (m) => m.set('Label', 'Flight Intake — Peer Renamed'),
                MissingField: 'Label',
            },
            {
                Name: 'concurrent resize (Size)',
                PeerMutate: (m) => m.set('Size', { Width: 320, Height: 96 }),
                MissingField: 'Size',
            },
        ];

        for (const tc of cases) {
            const roomDoc = new Y.Doc();
            PopulateDiagramCrdt(roomDoc, createIcfDiagram(), { Origin: 'seed' });

            const clientA = new Y.Doc();
            const clientB = new Y.Doc();
            Y.applyUpdate(clientA, Y.encodeStateAsUpdate(roomDoc));
            Y.applyUpdate(clientB, Y.encodeStateAsUpdate(roomDoc));

            // Raw Y.UndoManager on the seven Diagram roots (origin 'local', captureTimeout 0)
            const undoA = new Y.UndoManager(
                DIAGRAM_CONTENT_ROOT_NAMES.map((rootName) => clientA.getMap<unknown>(rootName)),
                { trackedOrigins: new Set(['local']), captureTimeout: 0 }
            );

            // 1. B edits node-intake and syncs to server
            clientB.transact(() => {
                tc.PeerMutate(clientB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!);
            }, 'local');
            const bDelta = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(roomDoc));
            expect(
                ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: true,
                    CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                    IncomingUpdateBytes: bDelta,
                    ActorUserID: 'claire-b',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                }).Allowed,
                `${tc.Name}: peer update must be allowed`
            ).toBe(true);
            Y.applyUpdate(roomDoc, bDelta, 'remote');

            // 2. A (not yet having B's edit) deletes node-intake
            clientA.transact(() => {
                clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).delete('node-intake');
            }, 'local');

            // 3. A receives B's update
            Y.applyUpdate(clientA, bDelta, 'remote');

            // 4. A undoes the delete (raw Y.UndoManager omits the concurrently-overwritten field)
            expect(undoA.undo()).not.toBeNull();
            expect(clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')?.has(tc.MissingField)).toBe(false);

            // 5. A syncs to server -> MUST be allowed (no rejection / read-only / room reset!)
            const aDelta = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(roomDoc));
            const svBefore = Y.encodeStateVector(roomDoc);
            const validation = ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: roomDoc,
                HasActiveLocks: true,
                CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                IncomingUpdateBytes: aDelta,
                ActorUserID: 'claire-a',
                IsOwner: false,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            });
            expect(validation.Allowed, `${tc.Name}: undo sync rejected with ${validation.Reason}`).toBe(true);
            expect(Y.encodeStateVector(roomDoc)).toEqual(svBefore);

            Y.applyUpdate(roomDoc, aDelta, 'remote');
            const validated = ValidateDiagramCrdt(roomDoc);
            expect(validated.Valid).toBe(true);
            expect(validated.Materialized?.NeedsCompactionCleanup).toBe(true);
            expect(
                validated.Materialized?.Diagnostics.some(
                    (d) => d.Code === 'incomplete-row-repaired' && d.ElementID === 'node-intake'
                )
            ).toBe(true);
            const restoredNode = validated.Materialized?.Document.Nodes.find((n) => n.ID === 'node-intake');
            expect(restoredNode).toBeDefined();
            expect(restoredNode?.Position).toBeDefined();
            expect(restoredNode?.Size).toBeDefined();
            expect(typeof restoredNode?.Label).toBe('string');

            undoA.destroy();
            clientA.destroy();
            clientB.destroy();
            roomDoc.destroy();
        }

        // Negative check: genuinely wrong-typed fields (Position: 'nowhere', Size: {Width: -5}, Label: 42) are STILL rejected!
        const strictDoc = new Y.Doc();
        PopulateDiagramCrdt(strictDoc, createIcfDiagram(), { Origin: 'seed' });
        const currentJson = ReconstructDiagramJsonFromCrdt(strictDoc)!;
        for (const badMutate of [
            (c: Y.Doc) => c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!.set('Position', 'nowhere'),
            (c: Y.Doc) => c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!.set('Size', { Width: -10, Height: 60 }),
            (c: Y.Doc) => c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('node-intake')!.set('Label', 42),
        ]) {
            const badDelta = makeDeltaFromBase(strictDoc, badMutate);
            expect(
                ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: strictDoc,
                    HasActiveLocks: true,
                    CurrentContent: currentJson,
                    IncomingUpdateBytes: badDelta,
                    ActorUserID: 'attacker',
                    IsOwner: true,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                }).Allowed
            ).toBe(false);
        }
        strictDoc.destroy();
    });

    it('accepts concurrent port, default-to-explicit port, group/node layer, nested-group layer, and cross-page annotation edits in both sync orders via ValidateIncomingRoomUpdate without forcing readonly-rejected (Cycle 5 Repair F-1)', () => {
        const makeConcurrentDiagram = (): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-room-concurrent-f1',
            Title: 'ICF Dual-Layer Cup Map',
            Direction: 'horizontal',
            Pages: [
                { ID: 'page-1', Name: 'Page 1', Order: 0 },
                { ID: 'page-2', Name: 'Page 2', Order: 1 },
            ],
            Layers: [
                { ID: 'layer-1', PageID: 'page-1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-2', PageID: 'page-1', Name: 'Layer 2', Order: 1, Visible: true, Locked: false },
                { ID: 'layer-p2', PageID: 'page-2', Name: 'Page 2 Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                {
                    ID: 'n-a',
                    Kind: 'process',
                    Label: 'Source Node',
                    Position: { X: 80, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [
                        { ID: 'port-out', Direction: 'output', Side: 'right' },
                        { ID: 'port-alt', Direction: 'output', Side: 'bottom' },
                    ],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'n-b',
                    Kind: 'process',
                    Label: 'Default Ports Target',
                    Position: { X: 360, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'n-c',
                    Kind: 'process',
                    Label: 'Groupable Node',
                    Position: { X: 80, Y: 180 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'n-d',
                    Kind: 'process',
                    Label: 'Page-Movable Node',
                    Position: { X: 360, Y: 180 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
            Edges: [],
            Groups: [
                {
                    ID: 'g-1',
                    Kind: 'group',
                    Label: 'Primary Group',
                    Position: { X: 40, Y: 150 },
                    Size: { Width: 280, Height: 180 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'g-child',
                    Kind: 'group',
                    Label: 'Child Group',
                    Position: { X: 60, Y: 170 },
                    Size: { Width: 220, Height: 120 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-1',
                    Kind: 'sticky',
                    Text: 'Claire Dubois judging remark',
                    Position: { X: 600, Y: 180 },
                    Size: { Width: 180, Height: 80 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
        });

        const addEdge = (c: Y.Doc, edgeId: string, src: string, tgt: string, srcPort?: string, tgtPort?: string): void => {
            const m = new Y.Map<unknown>();
            m.set('ID', edgeId);
            m.set('SourceNodeID', src);
            m.set('TargetNodeID', tgt);
            if (srcPort) m.set('SourcePortID', srcPort);
            if (tgtPort) m.set('TargetPortID', tgtPort);
            m.set('PageID', 'page-1');
            m.set('LayerID', 'layer-1');
            c.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set(edgeId, m);
        };

        const scenarios: Array<{
            Name: string;
            MutateA: (c: Y.Doc) => void;
            MutateB: (c: Y.Doc) => void;
            ExpectedDiagCode: string;
            ExpectedElementID: string;
            AssertRawRetained: (roomDoc: Y.Doc) => void;
        }> = [
            {
                Name: 'A removes explicit port while B adds edge on it',
                MutateA: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-a')!.set('Ports', [
                        { ID: 'port-alt', Direction: 'output', Side: 'bottom' },
                    ]);
                },
                MutateB: (c) => addEdge(c, 'e-1', 'n-a', 'n-b', 'port-out'),
                ExpectedDiagCode: 'port-reference-cleared',
                ExpectedElementID: 'e-1',
                AssertRawRetained: (d) => expect(d.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-1')!.get('SourcePortID')).toBe('port-out'),
            },
            {
                Name: 'A adds first explicit port while B attaches edge to default port',
                MutateA: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-b')!.set('Ports', [
                        { ID: 'port-custom-in', Direction: 'input', Side: 'left' },
                    ]);
                },
                MutateB: (c) => addEdge(c, 'e-2', 'n-a', 'n-b', 'port-out', 'n-b-left'),
                ExpectedDiagCode: 'port-reference-cleared',
                ExpectedElementID: 'e-2',
                AssertRawRetained: (d) => expect(d.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-2')!.get('TargetPortID')).toBe('n-b-left'),
            },
            {
                Name: 'A moves group to layer-2 while B adds node into it on layer-1',
                MutateA: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('g-1')!.set('LayerID', 'layer-2');
                },
                MutateB: (c) => {
                    const n = new Y.Map<unknown>();
                    n.set('ID', 'n-new');
                    n.set('Kind', 'process');
                    n.set('Label', 'New Group Member');
                    n.set('Position', { X: 90, Y: 200 });
                    n.set('Size', { Width: 180, Height: 60 });
                    n.set('Ports', []);
                    n.set('PageID', 'page-1');
                    n.set('LayerID', 'layer-1');
                    n.set('GroupID', 'g-1');
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-new', n);
                },
                ExpectedDiagCode: 'group-member-lifted',
                ExpectedElementID: 'n-new',
                AssertRawRetained: (d) => expect(d.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-new')!.get('GroupID')).toBe('g-1'),
            },
            {
                Name: 'A moves node to layer-2 while B adds node to group on layer-1',
                MutateA: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-c')!.set('LayerID', 'layer-2');
                },
                MutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-c')!.set('GroupID', 'g-1');
                },
                ExpectedDiagCode: 'group-member-lifted',
                ExpectedElementID: 'n-c',
                AssertRawRetained: (d) => expect(d.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-c')!.get('GroupID')).toBe('g-1'),
            },
            {
                Name: 'A moves parent group to layer-2 while B nests child group under it on layer-1',
                MutateA: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('g-1')!.set('LayerID', 'layer-2');
                },
                MutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('g-child')!.set('ParentGroupID', 'g-1');
                },
                ExpectedDiagCode: 'group-member-lifted',
                ExpectedElementID: 'g-child',
                AssertRawRetained: (d) => expect(d.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('g-child')!.get('ParentGroupID')).toBe('g-1'),
            },
            {
                Name: 'A moves node to page-2 while B anchors annotation on page-1 to it',
                MutateA: (c) => {
                    const nd = c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-d')!;
                    nd.set('PageID', 'page-2');
                    nd.set('LayerID', 'layer-p2');
                },
                MutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                        .get('ann-1')!
                        .set('Anchor', { Kind: 'node', PageID: 'page-1', ElementID: 'n-d' });
                },
                ExpectedDiagCode: 'anchor-detached',
                ExpectedElementID: 'ann-1',
                AssertRawRetained: (d) =>
                    expect(d.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-1')!.get('Anchor')).toEqual({
                        Kind: 'node',
                        PageID: 'page-1',
                        ElementID: 'n-d',
                    }),
            },
            {
                Name: 'A moves annotation to page-2 while B sets canvas anchor on page-1',
                MutateA: (c) => {
                    const ann = c.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-1')!;
                    ann.set('PageID', 'page-2');
                    ann.set('LayerID', 'layer-p2');
                },
                MutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                        .get('ann-1')!
                        .set('Anchor', { Kind: 'canvas', PageID: 'page-1', Point: { X: 200, Y: 140 } });
                },
                ExpectedDiagCode: 'anchor-detached',
                ExpectedElementID: 'ann-1',
                AssertRawRetained: (d) =>
                    expect(d.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get('ann-1')!.get('Anchor')).toEqual({
                        Kind: 'canvas',
                        PageID: 'page-1',
                        Point: { X: 200, Y: 140 },
                    }),
            },
        ];

        for (const sc of scenarios) {
            const outputs: string[] = [];
            for (const order of ['A->B', 'B->A'] as const) {
                const roomDoc = new Y.Doc();
                PopulateDiagramCrdt(roomDoc, makeConcurrentDiagram(), { Origin: 'seed' });
                const clientA = new Y.Doc();
                const clientB = new Y.Doc();
                const seedBytes = Y.encodeStateAsUpdate(roomDoc);
                Y.applyUpdate(clientA, seedBytes);
                Y.applyUpdate(clientB, seedBytes);

                clientA.transact(() => sc.MutateA(clientA), 'local');
                clientB.transact(() => sc.MutateB(clientB), 'local');
                const deltaA = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(roomDoc));
                const deltaB = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(roomDoc));

                const [firstDelta, secondDelta] = order === 'A->B' ? [deltaA, deltaB] : [deltaB, deltaA];
                const check1 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                    IncomingUpdateBytes: firstDelta,
                    ActorUserID: 'claire-1',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(check1.Allowed, `${sc.Name} (${order}) first update rejected: ${check1.Reason}`).toBe(true);
                Y.applyUpdate(roomDoc, firstDelta, 'remote');

                const check2 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                    IncomingUpdateBytes: secondDelta,
                    ActorUserID: 'claire-2',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(check2.Allowed, `${sc.Name} (${order}) second update rejected: ${check2.Reason}`).toBe(true);
                Y.applyUpdate(roomDoc, secondDelta, 'remote');

                const mat = ReadDiagramFromCrdt(roomDoc)!;
                expect(
                    mat.Diagnostics.some((d) => d.Code === sc.ExpectedDiagCode && d.ElementID === sc.ExpectedElementID),
                    `${sc.Name} (${order}) missing diagnostic ${sc.ExpectedDiagCode} for ${sc.ExpectedElementID}`
                ).toBe(true);
                sc.AssertRawRetained(roomDoc);

                const json = ReconstructDiagramJsonFromCrdt(roomDoc)!;
                outputs.push(json);

                // Subsequent unrelated edit (renaming n-a) MUST still pass validation cleanly!
                const followUpDelta = makeDeltaFromBase(roomDoc, (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-a')!.set('Label', 'Source Node — Follow-Up');
                });
                const check3 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: json,
                    IncomingUpdateBytes: followUpDelta,
                    ActorUserID: 'claire-1',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(check3.Allowed, `${sc.Name} (${order}) follow-up rename rejected: ${check3.Reason}`).toBe(true);

                roomDoc.destroy();
                clientA.destroy();
                clientB.destroy();
            }
            expect(outputs[0]).toBe(outputs[1]);
        }
    });

    it('accepts concurrent page-reference TargetPageID edits/page-deletes and all five SemanticModel concurrent merges + delete ops through ValidateIncomingRoomUpdate without rejection (Cycle 4 Repair F-1, F-2)', () => {
        const makeMultiPageDoc = (semanticModel?: DiagramDocument['SemanticModel']): DiagramDocument => ({
            SchemaVersion: 2,
            ID: 'icf-server-f1-f2',
            Title: 'ICF Multi-Page Semantic Board',
            Direction: 'horizontal',
            Pages: [
                { ID: 'p1', Name: 'Judging Floor', Order: 0 },
                { ID: 'p2', Name: 'Empty Annex', Order: 1 },
                { ID: 'p3', Name: 'Finals Hall', Order: 2 },
            ],
            Layers: [
                { ID: 'l1', PageID: 'p1', Name: 'L1', Order: 0, Visible: true, Locked: false },
                { ID: 'l2', PageID: 'p2', Name: 'L2', Order: 0, Visible: true, Locked: false },
                { ID: 'l3', PageID: 'p3', Name: 'L3', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                { ID: 'n1', Kind: 'process', Label: 'Intake', Position: { X: 40, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1', GroupID: 'g1' },
                { ID: 'n2', Kind: 'process', Label: 'Review', Position: { X: 280, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1', GroupID: 'g2' },
                { ID: 'n-ref', Kind: 'page-reference', Label: 'To Finals', Position: { X: 520, Y: 40 }, Size: { Width: 180, Height: 60 }, Ports: [], PageID: 'p1', LayerID: 'l1', TargetPageID: 'p3' },
            ],
            Edges: [
                { ID: 'e1', SourceNodeID: 'n1', TargetNodeID: 'n2', Label: 'Evaluate', PageID: 'p1', LayerID: 'l1' },
            ],
            Groups: [
                { ID: 'g1', Kind: 'group', Label: 'Intake Group', Position: { X: 20, Y: 20 }, Size: { Width: 220, Height: 100 }, PageID: 'p1', LayerID: 'l1' },
                { ID: 'g2', Kind: 'group', Label: 'Review Group', Position: { X: 260, Y: 20 }, Size: { Width: 220, Height: 100 }, PageID: 'p1', LayerID: 'l1' },
            ],
            Annotations: [
                { ID: 'a1', Kind: 'sticky', Text: 'Claire Dubois check', Position: { X: 160, Y: 140 }, Size: { Width: 180, Height: 70 }, PageID: 'p1', LayerID: 'l1' },
            ],
            ...(semanticModel ? { SemanticModel: semanticModel } : {}),
        });

        const scenarios: Array<{
            name: string;
            base: DiagramDocument;
            mutateA: (d: Y.Doc) => void;
            mutateB: (d: Y.Doc) => void;
            verify: (d: Y.Doc) => void;
        }> = [
            {
                name: 'F-1: add page-reference to p2 vs delete empty p2',
                base: makeMultiPageDoc(),
                mutateA: (c) => {
                    const ref = new Y.Map<unknown>();
                    ref.set('ID', 'n-ref-p2');
                    ref.set('Kind', 'page-reference');
                    ref.set('Label', 'To Annex');
                    ref.set('Position', { X: 520, Y: 140 });
                    ref.set('Size', { Width: 180, Height: 60 });
                    ref.set('Ports', []);
                    ref.set('PageID', 'p1');
                    ref.set('LayerID', 'l1');
                    ref.set('TargetPageID', 'p2');
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-ref-p2', ref);
                },
                mutateB: (c) => {
                    c.getMap(DIAGRAM_LAYERS_MAP).delete('l2');
                    c.getMap(DIAGRAM_PAGES_MAP).delete('p2');
                },
                verify: (d) => {
                    const mat = ReadDiagramFromCrdt(d)!;
                    const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-ref-p2')!;
                    expect(repaired.Kind).toBe('process');
                    expect(repaired.TargetPageID).toBeUndefined();
                    expect(d.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref-p2')!.get('TargetPageID')).toBe('p2');
                },
            },
            {
                name: 'F-1: move page-reference onto p2 vs retarget to p2',
                base: makeMultiPageDoc(),
                mutateA: (c) => {
                    const row = c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref')!;
                    row.set('PageID', 'p2');
                    row.set('LayerID', 'l2');
                },
                mutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref')!.set('TargetPageID', 'p2');
                },
                verify: (d) => {
                    const mat = ReadDiagramFromCrdt(d)!;
                    const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-ref')!;
                    expect(repaired.Kind).toBe('process');
                    expect(repaired.TargetPageID).toBeUndefined();
                },
            },
            {
                name: 'F-1: convert page-reference to decision vs retarget TargetPageID',
                base: makeMultiPageDoc(),
                mutateA: (c) => {
                    const row = c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref')!;
                    row.set('Kind', 'decision');
                    row.delete('TargetPageID');
                },
                mutateB: (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-ref')!.set('TargetPageID', 'p2');
                },
                verify: (d) => {
                    const mat = ReadDiagramFromCrdt(d)!;
                    const repaired = mat.Document.Nodes.find((n) => n.ID === 'n-ref')!;
                    expect(repaired.Kind).toBe('decision');
                    expect(repaired.TargetPageID).toBeUndefined();
                },
            },
            {
                name: 'F-2: sequence call event added vs edge e1 deleted',
                base: makeMultiPageDoc({ Kind: 'sequence', Participants: ['n1', 'n2'], Events: [{ Kind: 'phase', Label: 'Round 1' }] }),
                mutateA: (c) => {
                    c.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'sequence',
                        Participants: ['n1', 'n2'],
                        Events: [{ Kind: 'phase', Label: 'Round 1' }, { Kind: 'call', EdgeID: 'e1' }],
                    });
                },
                mutateB: (c) => { c.getMap(DIAGRAM_EDGES_MAP).delete('e1'); },
                verify: (d) => {
                    expect(ReadDiagramFromCrdt(d)!.Document.SemanticModel).toEqual({
                        Kind: 'sequence',
                        Participants: ['n1', 'n2'],
                        Events: [{ Kind: 'phase', Label: 'Round 1' }],
                    });
                },
            },
            {
                name: 'F-2: ER field added on n1 vs n2 deleted',
                base: makeMultiPageDoc({
                    Kind: 'er',
                    Entities: { n1: [{ Name: 'ID', Type: 'uuid', PK: true }], n2: [{ Name: 'Score', Type: 'int' }] },
                }),
                mutateA: (c) => {
                    c.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'er',
                        Entities: {
                            n1: [{ Name: 'ID', Type: 'uuid', PK: true }, { Name: 'Region', Type: 'text' }],
                            n2: [{ Name: 'Score', Type: 'int' }],
                        },
                    });
                },
                mutateB: (c) => {
                    c.getMap(DIAGRAM_NODES_MAP).delete('n2');
                },
                verify: (d) => {
                    const sm = ReadDiagramFromCrdt(d)!.Document.SemanticModel as { Kind: 'er'; Entities: Record<string, unknown> };
                    expect(sm.Entities['n2']).toBeUndefined();
                    expect(sm.Entities['n1']).toBeDefined();
                },
            },
            {
                name: 'F-2: state parent cycle + deleted transition edge',
                base: makeMultiPageDoc({
                    Kind: 'state',
                    States: { n1: { Kind: 'composite' }, n2: { Kind: 'composite', ParentID: 'n1' } },
                    Transitions: ['e1'],
                }),
                mutateA: (c) => {
                    c.getMap(DIAGRAM_META_MAP).set('SemanticModel', {
                        Kind: 'state',
                        States: { n1: { Kind: 'composite', ParentID: 'n2' }, n2: { Kind: 'composite', ParentID: 'n1' } },
                        Transitions: ['e1'],
                    });
                },
                mutateB: (c) => { c.getMap(DIAGRAM_EDGES_MAP).delete('e1'); },
                verify: (d) => {
                    expect(ReadDiagramFromCrdt(d)!.Document.SemanticModel).toEqual({
                        Kind: 'state',
                        States: { n1: { Kind: 'composite', ParentID: 'n2' }, n2: { Kind: 'composite' } },
                        Transitions: [],
                    });
                },
            },
        ];

        for (const sc of scenarios) {
            const outputs: string[] = [];
            for (const order of ['A->B', 'B->A'] as const) {
                const roomDoc = new Y.Doc();
                PopulateDiagramCrdt(roomDoc, sc.base, { Origin: 'seed' });
                const clientA = new Y.Doc();
                const clientB = new Y.Doc();
                const seedBytes = Y.encodeStateAsUpdate(roomDoc);
                Y.applyUpdate(clientA, seedBytes);
                Y.applyUpdate(clientB, seedBytes);

                clientA.transact(() => sc.mutateA(clientA), 'local');
                clientB.transact(() => sc.mutateB(clientB), 'local');
                const deltaA = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(roomDoc));
                const deltaB = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(roomDoc));
                const [first, second] = order === 'A->B' ? [deltaA, deltaB] : [deltaB, deltaA];

                const r1 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                    IncomingUpdateBytes: first,
                    ActorUserID: 'claire-1',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(r1.Allowed, `${sc.name} (${order}) update 1 rejected: ${r1.Reason}`).toBe(true);
                Y.applyUpdate(roomDoc, first, 'remote');

                const r2 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: ReconstructDiagramJsonFromCrdt(roomDoc)!,
                    IncomingUpdateBytes: second,
                    ActorUserID: 'claire-2',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(r2.Allowed, `${sc.name} (${order}) update 2 rejected: ${r2.Reason}`).toBe(true);
                Y.applyUpdate(roomDoc, second, 'remote');

                sc.verify(roomDoc);
                const mergedJson = ReconstructDiagramJsonFromCrdt(roomDoc)!;
                outputs.push(mergedJson);

                // Subsequent unrelated edit on n1 must also be accepted cleanly
                const followUp = makeDeltaFromBase(roomDoc, (c) => {
                    c.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n1')!.set('Label', 'Intake — Follow-Up');
                });
                const r3 = ValidateIncomingRoomUpdate({
                    RoomKind: 'diagram',
                    RoomDoc: roomDoc,
                    HasActiveLocks: false,
                    CurrentContent: mergedJson,
                    IncomingUpdateBytes: followUp,
                    ActorUserID: 'claire-1',
                    IsOwner: false,
                    ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
                });
                expect(r3.Allowed, `${sc.name} (${order}) follow-up rejected: ${r3.Reason}`).toBe(true);

                roomDoc.destroy();
                clientA.destroy();
                clientB.destroy();
            }
            expect(outputs[0]).toBe(outputs[1]);
        }
    });
});
