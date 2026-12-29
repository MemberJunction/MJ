import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import { InMemoryYjsRelayBus, InMemoryYjsRoomRelay, type YjsRelayMessage } from '../collaboration/YjsRoomRelay.js';
import {
    AttachDiagramUndoRowGuard,
    DIAGRAM_ANNOTATIONS_MAP,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_GROUPS_MAP,
    DIAGRAM_NODES_MAP,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
    ValidateDiagramCrdt,
} from '@memberjunction/artifacts-core';
import { ValidateIncomingRoomUpdate } from '../collaboration/artifact-room-kind.js';

vi.mock('../config.js', () => ({ configInfo: { apiBasePath: '/', cors: { allowedOrigins: ['*'] } } }));
vi.mock('../context.js', () => ({ getUserPayload: vi.fn(async () => null) }));

class RelayPodAServer extends ArtifactCollaborationServer {
    public constructor() {
        super();
    }
}

class RelayPodBServer extends ArtifactCollaborationServer {
    public constructor() {
        super();
    }
}

const SHARED_DIAGRAM_ID = 'bb220000-2222-4222-8222-222222222222';
const userA = Object.assign(new UserInfo(), { ID: '22220000-0000-4000-8000-000000000001', Name: 'Claire Dubois', IsActive: true });
const userB = Object.assign(new UserInfo(), { ID: '22220000-0000-4000-8000-000000000002', Name: 'ICF Collaborator', IsActive: true });

function makeDiagram(title = 'ICF Sponsorship Review'): DiagramDocument {
    return {
        SchemaVersion: 2, ID: 'icf-sponsorship-map', Title: title, Direction: 'vertical',
        Pages: [{ ID: 'page-1', Name: 'Sponsorship', Order: 0 }],
        Layers: [{ ID: 'layer-1', PageID: 'page-1', Name: 'Primary', Order: 0, Visible: true, Locked: false }],
        Nodes: [
            { ID: 'n-qualify', Kind: 'start-end', Label: 'Qualification', Position: { X: 80, Y: 40 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
            { ID: 'n-proposal', Kind: 'process', Label: 'Proposal Draft', Position: { X: 80, Y: 180 }, Size: { Width: 200, Height: 60 }, Ports: [], PageID: 'page-1', LayerID: 'layer-1' },
        ],
        Edges: [{ ID: 'e-1', SourceNodeID: 'n-qualify', TargetNodeID: 'n-proposal', Label: 'Eligible', PageID: 'page-1', LayerID: 'layer-1' }],
        Groups: [],
    };
}

function createSharedDb(initialJson: string) {
    let workingState: string | undefined;
    const versions: Array<{ ID: string; VersionNumber: number; Content: string }> = [{ ID: 'v-1', VersionNumber: 1, Content: initialJson }];
    const query = (req: RunViewParams) => {
        if (req.EntityName === 'MJ: Artifacts') return { Success: true, Results: [{ ID: SHARED_DIAGRAM_ID, Type: 'Diagram', UserID: userA.ID }] };
        if (req.EntityName === 'MJ: Artifact Versions') return { Success: true, Results: versions.slice(-1) };
        return { Success: true, Results: workingState ? [{ ID: 'ws-shared', ArtifactID: SHARED_DIAGRAM_ID, YjsState: workingState }] : [] };
    };
    const makeProvider = (tag: string): IMetadataProvider => ({
        ProviderKey: tag,
        RunView: (async (req: RunViewParams) => query(req)) as IRunViewProvider['RunView'],
        RunViews: (async (reqs: RunViewParams[]) => reqs.map(query)) as IRunViewProvider['RunViews'],
        GetEntityObject: (async (name: string) => ({
            ID: `v-${versions.length + 1}`, VersionNumber: versions.length + 1, Content: '', YjsState: '',
            NewRecord() {}, async LoadFromData() { return true; },
            async Save() {
                if (name === 'MJ: Artifact Versions') versions.push({ ID: this.ID, VersionNumber: this.VersionNumber, Content: this.Content });
                else workingState = this.YjsState;
                return true;
            },
        })) as IMetadataProvider['GetEntityObject'],
    }) as unknown as IMetadataProvider;
    return { versions, makeProvider };
}

describe('PR1-S26: Two-server Diagram relay, 262,144-byte hydration threshold, provider isolation, and revocation', () => {
    let bus: InMemoryYjsRelayBus;
    let podA: RelayPodAServer;
    let podB: RelayPodBServer;
    let permMap: Map<string, { CanRead: boolean; CanEdit: boolean }>;

    beforeEach(() => {
        bus = new InMemoryYjsRelayBus();
        podA = new RelayPodAServer();
        podB = new RelayPodBServer();
        podA.SetRoomRelay(new InMemoryYjsRoomRelay(bus, 'pod-a'));
        podB.SetRoomRelay(new InMemoryYjsRoomRelay(bus, 'pod-b'));
        permMap = new Map([[userA.ID, { CanRead: true, CanEdit: true }], [userB.ID, { CanRead: true, CanEdit: true }]]);
        vi.spyOn(ArtifactMetadataEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockImplementation(async (_p, artId, u) => {
            const e = permMap.get(u.ID) ?? { CanRead: false, CanEdit: false };
            return { ArtifactID: artId, CanRead: e.CanRead, CanEdit: e.CanEdit, CanDelete: e.CanEdit, CanShare: e.CanEdit, Source: e.CanRead ? 'DirectShare' : 'Denied', Reason: e.CanRead ? 'Allowed' : 'Revoked' };
        });
    });

    afterEach(async () => {
        await podA.Shutdown();
        await podB.Shutdown();
        vi.restoreAllMocks();
    });

    it('converges concurrent edits on two servers over relay and selects a single compaction lease winner', async () => {
        const db = createSharedDb(ExportDiagramToJson(makeDiagram(), false));
        const sharedProvider = db.makeProvider('icf-tenant-1');
        podA.SetMetadataProviderOverride(sharedProvider);
        podB.SetMetadataProviderOverride(sharedProvider);

        const roomA = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, sharedProvider);
        roomA!.Doc.transact(() => { roomA!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-qualify')!.set('Label', 'ICF Qualification Pod A'); }, 'human-a');
        roomB!.Doc.transact(() => { roomB!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-proposal')!.set('Label', 'ICF Proposal Pod B'); }, 'human-b');

        await vi.waitFor(() => {
            const docA = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomA!.Doc)!);
            const docB = ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomB!.Doc)!);
            expect(docA.Nodes.find((n) => n.ID === 'n-qualify')?.Label).toBe('ICF Qualification Pod A');
            expect(docA.Nodes.find((n) => n.ID === 'n-proposal')?.Label).toBe('ICF Proposal Pod B');
            expect(docB.Nodes.find((n) => n.ID === 'n-qualify')?.Label).toBe('ICF Qualification Pod A');
            expect(docB.Nodes.find((n) => n.ID === 'n-proposal')?.Label).toBe('ICF Proposal Pod B');
        });

        expect(bus.TryAcquireLease(SHARED_DIAGRAM_ID, 'pod-a', 5000)).toBe(true);
        expect(bus.TryAcquireLease(SHARED_DIAGRAM_ID, 'pod-b', 5000)).toBe(false);
        bus.ReleaseLease(SHARED_DIAGRAM_ID, 'pod-a');
        expect((await podA.CompactRoomToArtifactVersion(SHARED_DIAGRAM_ID, userA, { Provider: sharedProvider })).Saved).toBe(true);
        expect(db.versions.length).toBe(2);
    });

    it('omits inline savedDocUpdateB64 above the 262,144-byte relay threshold and hydrates from DB working state', async () => {
        const bigDiagram = makeDiagram('Large ICF Catalog Map');
        for (let i = 0; i < 420; i++) {
            bigDiagram.Nodes.push({
                ID: `n-bulk-${i}`, Kind: 'process', Label: `ICF Stage ${i}`, Description: 'X'.repeat(700),
                Position: { X: (i % 20) * 140, Y: Math.floor(i / 20) * 100 }, Size: { Width: 120, Height: 60 },
                Ports: [], PageID: 'page-1', LayerID: 'layer-1',
            });
        }
        const db = createSharedDb(ExportDiagramToJson(makeDiagram(), false));
        const sharedProvider = db.makeProvider('icf-tenant-large');
        podA.SetMetadataProviderOverride(sharedProvider);
        podB.SetMetadataProviderOverride(sharedProvider);

        const publishedMessages: YjsRelayMessage[] = [];
        const origPublish = bus.Publish.bind(bus);
        vi.spyOn(bus, 'Publish').mockImplementation(async (msg) => { publishedMessages.push(msg); return origPublish(msg); });

        const roomA = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        PopulateDiagramCrdt(roomA!.Doc, bigDiagram, { Origin: 'server-agent' });
        roomA!.DirtyWorkingState = true;
        roomA!.DirtyVersion = true;
        expect((await podA.CompactRoomToArtifactVersion(SHARED_DIAGRAM_ID, userA, { Provider: sharedProvider })).Saved).toBe(true);

        const versionSavedMsgs = publishedMessages.filter((m) => m.MessageType === 'version-saved');
        const payload = JSON.parse(versionSavedMsgs[versionSavedMsgs.length - 1].PayloadBase64) as { savedDocUpdateB64?: string; savedContentHash?: string };
        expect(payload.savedDocUpdateB64).toBeUndefined();
        expect(typeof payload.savedContentHash).toBe('string');

        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, sharedProvider);
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomB!.Doc)!).Nodes.length).toBe(bigDiagram.Nodes.length);
    });

    it('isolates two providers sharing the same ArtifactID and propagates permission revocation across pods', async () => {
        const provider1 = createSharedDb(ExportDiagramToJson(makeDiagram('Tenant 1 ICF Map'), false)).makeProvider('tenant-1');
        const provider2 = createSharedDb(ExportDiagramToJson(makeDiagram('Tenant 2 ICF Map'), false)).makeProvider('tenant-2');
        const roomT1 = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, provider1);
        const roomT2 = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, provider2);
        expect(roomT1!.RoomKey).not.toBe(roomT2!.RoomKey);
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomT1!.Doc)!).Title).toBe('Tenant 1 ICF Map');
        expect(ImportDiagramFromJson(ReconstructDiagramJsonFromCrdt(roomT2!.Doc)!).Title).toBe('Tenant 2 ICF Map');

        const closedCodes: number[] = [];
        const mockSocket = { readyState: 1, OPEN: 1, send: vi.fn(), close: vi.fn((c: number) => closedCodes.push(c)) };
        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, provider1);
        roomB!.Connections.add({ Socket: mockSocket as unknown as import('ws').WebSocket, User: userB, ArtifactID: SHARED_DIAGRAM_ID, CanEdit: true, ControlledClientIDs: new Set(), Alive: true });

        permMap.set(userB.ID, { CanRead: false, CanEdit: false });
        await podA.ReevaluateRoomPermissions(SHARED_DIAGRAM_ID, userB.ID, true, undefined, provider1);
        await vi.waitFor(() => {
            expect(closedCodes).toContain(4403);
            expect(roomB!.Connections.size).toBe(0);
        });
    });

    it('preserves retained orphan edges when pod A idles out inside the undo window so a pod B peer undo restores all incident edges, then cleans up only under the compaction lease after the window (Cycle 3 Repair F-1)', async () => {
        const db = createSharedDb(ExportDiagramToJson(makeDiagram('ICF Two-Pod Undo Window'), false));
        const sharedProvider = db.makeProvider('icf-tenant-idle-window');
        podA.SetMetadataProviderOverride(sharedProvider);
        podB.SetMetadataProviderOverride(sharedProvider);

        const relayA = new InMemoryYjsRoomRelay(bus, 'pod-a');
        const relayB = new InMemoryYjsRoomRelay(bus, 'pod-b');
        let podALeaseAttempts = 0;
        const origLeaseA = relayA.TryAcquireCompactionLease.bind(relayA);
        relayA.TryAcquireCompactionLease = async (key, ttl) => {
            podALeaseAttempts += 1;
            return origLeaseA(key, ttl);
        };
        podA.SetRoomRelay(relayA);
        podB.SetRoomRelay(relayB);

        const roomA = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, sharedProvider);

        // Two peers attach to pod B's document: peer B adds edge e-peer, then deletes n-proposal
        const peerB = new Y.Doc();
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(roomB!.Doc));
        const undoB = new Y.UndoManager(
            DIAGRAM_CONTENT_ROOT_NAMES.map((r) => peerB.getMap<unknown>(r)),
            { trackedOrigins: new Set(['local']), captureTimeout: 0 }
        );
        const disposeGuardB = AttachDiagramUndoRowGuard(peerB, undoB);

        peerB.transact(() => {
            const ePeer = new Y.Map<unknown>();
            ePeer.set('ID', 'e-peer');
            ePeer.set('SourceNodeID', 'n-proposal');
            ePeer.set('TargetNodeID', 'n-qualify');
            ePeer.set('Label', 'Return For Evidence');
            ePeer.set('PageID', 'page-1');
            ePeer.set('LayerID', 'layer-1');
            peerB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-peer', ePeer);
        }, 'local');
        Y.applyUpdate(roomB!.Doc, Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(roomB!.Doc)), 'peer-b-add');
        undoB.stopCapturing();

        // Peer B deletes n-proposal; both e-1 and e-peer become retained orphan rows
        peerB.transact(() => {
            peerB.getMap(DIAGRAM_NODES_MAP).delete('n-proposal');
        }, 'local');
        Y.applyUpdate(roomB!.Doc, Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(roomB!.Doc)), 'peer-b-delete');

        // Wait for relay propagation onto pod A (which has 0 local connections and !DirtyVersion)
        await vi.waitFor(() => {
            expect(roomA!.Doc.getMap(DIAGRAM_NODES_MAP).has('n-proposal')).toBe(false);
            expect(roomA!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-1')).toBe(true);
            expect(roomA!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer')).toBe(true);
        });
        expect(roomA!.DirtyVersion).toBe(false);
        expect(roomA!.DiagramRepairEligibleAtMs).toBeGreaterThan(Date.now());

        // Simulate pod A idling out inside the 60s undo window (default idle TTL 30s < undo window 60s)
        const podAControl = podA as unknown as {
            disposeRoomIfIdle: (room: NonNullable<typeof roomA>) => Promise<void>;
            _rooms: Map<string, unknown>;
        };
        await podAControl.disposeRoomIfIdle(roomA!);

        // Pod A evicted locally without acquiring any lease or broadcasting a server-repair deletion!
        expect(podAControl._rooms.has(roomA!.RoomKey)).toBe(false);
        expect(podALeaseAttempts).toBe(0);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-1')).toBe(true);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer')).toBe(true);

        // Even when a locally empty room HAS DirtyVersion=true inside the undo window, compaction defers cleanup!
        const roomA2 = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        roomA2!.DirtyVersion = true;
        roomA2!.DirtyWorkingState = true;
        roomA2!.DiagramRepairEligibleAtMs = Date.now() + 30_000;
        await podAControl.disposeRoomIfIdle(roomA2!);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-1')).toBe(true);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer')).toBe(true);

        // Peer B on pod B undoes deleting n-proposal -> n-proposal AND BOTH incident edges e-1 & e-peer return!
        Y.applyUpdate(peerB, Y.encodeStateAsUpdate(roomB!.Doc, Y.encodeStateVector(peerB)), 'remote');
        expect(undoB.undo()).not.toBeNull();
        Y.applyUpdate(roomB!.Doc, Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(roomB!.Doc)), 'peer-b-undo');

        const restoredDoc = ReadDiagramFromCrdt(roomB!.Doc)!.Document;
        expect(restoredDoc.Nodes.find((n) => n.ID === 'n-proposal')).toBeDefined();
        expect(restoredDoc.Edges.find((e) => e.ID === 'e-1')).toBeDefined();
        expect(restoredDoc.Edges.find((e) => e.ID === 'e-peer')?.Label).toBe('Return For Evidence');

        // Delete again, expire the undo window on pod B, and verify compaction under the lease cleans up orphans
        peerB.transact(() => {
            peerB.getMap(DIAGRAM_NODES_MAP).delete('n-proposal');
        }, 'local');
        Y.applyUpdate(roomB!.Doc, Y.encodeStateAsUpdate(peerB, Y.encodeStateVector(roomB!.Doc)), 'peer-b-delete-2');
        roomB!.DiagramRepairEligibleAtMs = Date.now() - 1;
        const compactRes = await podB.CompactRoomToArtifactVersion(SHARED_DIAGRAM_ID, userB, { Provider: sharedProvider });
        expect(compactRes.Saved).toBe(true);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-1')).toBe(false);
        expect(roomB!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-peer')).toBe(false);

        disposeGuardB();
        undoB.destroy();
        peerB.destroy();
    });

    it('merges concurrent port, default-port, group-layer, and cross-page annotation edits across two pods over relay, serializes cleanly, accepts later edits, and compacts to a saved version (Cycle 5 Repair F-1)', async () => {
        const multiDiagram: DiagramDocument = {
            SchemaVersion: 2,
            ID: 'icf-two-pod-concurrent-repair',
            Title: 'ICF Two-Pod Relay Repair Map',
            Direction: 'horizontal',
            Pages: [
                { ID: 'page-1', Name: 'Judging Floor', Order: 0 },
                { ID: 'page-2', Name: 'Awards Hall', Order: 1 },
            ],
            Layers: [
                { ID: 'layer-1', PageID: 'page-1', Name: 'Layer 1', Order: 0, Visible: true, Locked: false },
                { ID: 'layer-2', PageID: 'page-1', Name: 'Layer 2', Order: 1, Visible: true, Locked: false },
                { ID: 'layer-p2', PageID: 'page-2', Name: 'Awards Layer', Order: 0, Visible: true, Locked: false },
            ],
            Nodes: [
                {
                    ID: 'n-explicit',
                    Kind: 'process',
                    Label: 'Explicit Source',
                    Position: { X: 80, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [
                        { ID: 'p-remove', Direction: 'output', Side: 'right' },
                        { ID: 'p-stay', Direction: 'input', Side: 'left' },
                    ],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'n-default',
                    Kind: 'process',
                    Label: 'Default Target',
                    Position: { X: 360, Y: 40 },
                    Size: { Width: 200, Height: 60 },
                    Ports: [],
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
                {
                    ID: 'n-move-page',
                    Kind: 'process',
                    Label: 'Cross-Page Node',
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
                    ID: 'grp-cup',
                    Kind: 'group',
                    Label: 'Cup Group',
                    Position: { X: 40, Y: 140 },
                    Size: { Width: 280, Height: 180 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
            Annotations: [
                {
                    ID: 'ann-judge',
                    Kind: 'sticky',
                    Text: 'Claire Dubois note',
                    Position: { X: 600, Y: 180 },
                    Size: { Width: 180, Height: 80 },
                    PageID: 'page-1',
                    LayerID: 'layer-1',
                },
            ],
        };

        const db = createSharedDb(ExportDiagramToJson(multiDiagram, false));
        const sharedProvider = db.makeProvider('icf-tenant-two-pod-f1');
        podA.SetMetadataProviderOverride(sharedProvider);
        podB.SetMetadataProviderOverride(sharedProvider);

        const roomA = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, sharedProvider);

        // Buffer relay publications so podA and podB each accept their local client's valid edit concurrently
        const queuedRelayMsgs: YjsRelayMessage[] = [];
        const origPublish = bus.Publish.bind(bus);
        const publishSpy = vi.spyOn(bus, 'Publish').mockImplementation(async (msg) => {
            queuedRelayMsgs.push(msg);
        });

        const clientA = new Y.Doc();
        const clientB = new Y.Doc();
        Y.applyUpdate(clientA, Y.encodeStateAsUpdate(roomA!.Doc));
        Y.applyUpdate(clientB, Y.encodeStateAsUpdate(roomB!.Doc));

        // Client A on Pod A: removes port 'p-remove', adds explicit port on n-default, moves grp-cup to layer-2, moves n-move-page to page-2
        clientA.transact(() => {
            clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-explicit')!.set('Ports', [
                { ID: 'p-stay', Direction: 'input', Side: 'left' },
            ]);
            clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-default')!.set('Ports', [
                { ID: 'p-new-explicit', Direction: 'input', Side: 'left' },
            ]);
            clientA.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-cup')!.set('LayerID', 'layer-2');
            const mp = clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-move-page')!;
            mp.set('PageID', 'page-2');
            mp.set('LayerID', 'layer-p2');
        }, 'local');
        const deltaA = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(roomA!.Doc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: roomA!.Doc,
                HasActiveLocks: false,
                CurrentContent: ReconstructDiagramJsonFromCrdt(roomA!.Doc)!,
                IncomingUpdateBytes: deltaA,
                ActorUserID: userA.ID,
                IsOwner: true,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(roomA!.Doc, deltaA, 'human-a');

        // Client B on Pod B (not yet seeing A): attaches edge using 'p-remove' + default port 'n-default-left', adds node to grp-cup on layer-1, anchors ann-judge on page-1 to n-move-page
        clientB.transact(() => {
            const edgeMap = new Y.Map<unknown>();
            edgeMap.set('ID', 'e-concurrent');
            edgeMap.set('SourceNodeID', 'n-explicit');
            edgeMap.set('TargetNodeID', 'n-default');
            edgeMap.set('SourcePortID', 'p-remove');
            edgeMap.set('TargetPortID', 'n-default-left');
            edgeMap.set('PageID', 'page-1');
            edgeMap.set('LayerID', 'layer-1');
            clientB.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).set('e-concurrent', edgeMap);

            const memberNode = new Y.Map<unknown>();
            memberNode.set('ID', 'n-in-grp');
            memberNode.set('Kind', 'process');
            memberNode.set('Label', 'Member Added On Pod B');
            memberNode.set('Position', { X: 80, Y: 180 });
            memberNode.set('Size', { Width: 180, Height: 60 });
            memberNode.set('Ports', []);
            memberNode.set('PageID', 'page-1');
            memberNode.set('LayerID', 'layer-1');
            memberNode.set('GroupID', 'grp-cup');
            clientB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).set('n-in-grp', memberNode);

            clientB.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP)
                .get('ann-judge')!
                .set('Anchor', { Kind: 'node', PageID: 'page-1', ElementID: 'n-move-page' });
        }, 'local');
        const deltaB = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(roomB!.Doc));
        expect(
            ValidateIncomingRoomUpdate({
                RoomKind: 'diagram',
                RoomDoc: roomB!.Doc,
                HasActiveLocks: false,
                CurrentContent: ReconstructDiagramJsonFromCrdt(roomB!.Doc)!,
                IncomingUpdateBytes: deltaB,
                ActorUserID: userB.ID,
                IsOwner: false,
                ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
            }).Allowed
        ).toBe(true);
        Y.applyUpdate(roomB!.Doc, deltaB, 'human-b');

        // Release queued relay messages so both pods merge each other's updates via onRelayMessage
        publishSpy.mockRestore();
        for (const msg of queuedRelayMsgs) {
            await origPublish(msg);
        }

        await vi.waitFor(() => {
            expect(roomA!.Doc.getMap(DIAGRAM_EDGES_MAP).has('e-concurrent')).toBe(true);
            expect(roomB!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_GROUPS_MAP).get('grp-cup')!.get('LayerID')).toBe('layer-2');
        });

        // Both pods MUST serialize without throwing and converge to identical valid canonical Diagram JSON
        const jsonA = ReconstructDiagramJsonFromCrdt(roomA!.Doc);
        const jsonB = ReconstructDiagramJsonFromCrdt(roomB!.Doc);
        expect(jsonA).not.toBeNull();
        expect(jsonA).toBe(jsonB);
        expect(ValidateDiagramCrdt(roomA!.Doc).Valid).toBe(true);
        expect(ValidateDiagramCrdt(roomB!.Doc).Valid).toBe(true);

        const docA = ImportDiagramFromJson(jsonA!);
        const mergedEdge = docA.Edges.find((e) => e.ID === 'e-concurrent')!;
        expect(mergedEdge.SourcePortID).toBeUndefined();
        expect(mergedEdge.TargetPortID).toBeUndefined();
        expect(docA.Nodes.find((n) => n.ID === 'n-in-grp')!.GroupID).toBeNull();
        expect(docA.Annotations!.find((a) => a.ID === 'ann-judge')!.Anchor).toBeUndefined();

        // Raw CRDT rows remain intact prior to compaction
        expect(roomA!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_EDGES_MAP).get('e-concurrent')!.get('SourcePortID')).toBe('p-remove');
        expect(roomA!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-in-grp')!.get('GroupID')).toBe('grp-cup');

        // A later unrelated label rename on Pod A MUST be accepted cleanly (not rejected!)
        const laterClient = new Y.Doc();
        Y.applyUpdate(laterClient, Y.encodeStateAsUpdate(roomA!.Doc));
        laterClient.transact(() => {
            laterClient.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get('n-explicit')!.set('Label', 'Explicit Source — Post-Merge Edit');
        }, 'local');
        const laterDelta = Y.encodeStateAsUpdate(laterClient, Y.encodeStateVector(roomA!.Doc));
        const laterValidation = ValidateIncomingRoomUpdate({
            RoomKind: 'diagram',
            RoomDoc: roomA!.Doc,
            HasActiveLocks: false,
            CurrentContent: jsonA!,
            IncomingUpdateBytes: laterDelta,
            ActorUserID: userA.ID,
            IsOwner: true,
            ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? '',
        });
        expect(laterValidation.Allowed, `Post-merge label rename rejected: ${laterValidation.Reason}`).toBe(true);
        Y.applyUpdate(roomA!.Doc, laterDelta, 'human-a');

        // Compaction & version persistence succeed cleanly on the converged room
        roomA!.DirtyVersion = true;
        roomA!.DirtyWorkingState = true;
        const compactRes = await podA.CompactRoomToArtifactVersion(SHARED_DIAGRAM_ID, userA, { Provider: sharedProvider });
        expect(compactRes.Saved).toBe(true);
        expect(db.versions.length).toBe(2);
        expect(ImportDiagramFromJson(db.versions[1].Content).Nodes.find((n) => n.ID === 'n-explicit')?.Label).toBe(
            'Explicit Source — Post-Merge Edit'
        );

        laterClient.destroy();
        clientA.destroy();
        clientB.destroy();
    });

    it("accepts and compacts concurrent callout Kind/Card edits across two pods without leaving the room stuck", async () => {
        const cardPayload = {
            Kind: "EntityView" as const,
            ViewID: "v-icf-relay",
            EntityName: "ICF Entries",
            ValueField: "Score",
            Display: "kpi" as const,
        };
        const baseDoc: DiagramDocument = {
            SchemaVersion: 2,
            ID: "icf-two-pod-card-kind-repair",
            Title: "ICF Two-Pod Card Kind Repair",
            Direction: "vertical",
            Pages: [{ ID: "page-1", Name: "Judging Floor", Order: 0 }],
            Layers: [{ ID: "layer-1", PageID: "page-1", Name: "Layer 1", Order: 0, Visible: true, Locked: false }],
            Groups: [],
            Nodes: [
                {
                    ID: "n-relay-card",
                    Kind: "process",
                    Label: "ICF Intake",
                    Position: { X: 80, Y: 40 },
                    Size: { Width: 180, Height: 60 },
                    Ports: [],
                    PageID: "page-1",
                    LayerID: "layer-1",
                    Card: cardPayload,
                },
            ],
            Edges: [],
            Annotations: [
                {
                    ID: "ann-relay-card",
                    Kind: "callout",
                    Text: "ICF Audit Note",
                    Position: { X: 300, Y: 40 },
                    Size: { Width: 200, Height: 80 },
                    PageID: "page-1",
                    LayerID: "layer-1",
                },
            ],
        };

        const db = createSharedDb(ExportDiagramToJson(baseDoc, false));
        const sharedProvider = db.makeProvider("icf-tenant-two-pod-card-kind");
        podA.SetMetadataProviderOverride(sharedProvider);
        podB.SetMetadataProviderOverride(sharedProvider);

        const roomA = await podA.GetOrCreateRoom(SHARED_DIAGRAM_ID, userA, sharedProvider);
        const roomB = await podB.GetOrCreateRoom(SHARED_DIAGRAM_ID, userB, sharedProvider);

        const queuedRelayMsgs: YjsRelayMessage[] = [];
        const origPublish = bus.Publish.bind(bus);
        const publishSpy = vi.spyOn(bus, "Publish").mockImplementation(async (msg) => {
            queuedRelayMsgs.push(msg);
        });

        const clientA = new Y.Doc();
        const clientB = new Y.Doc();
        Y.applyUpdate(clientA, Y.encodeStateAsUpdate(roomA!.Doc));
        Y.applyUpdate(clientB, Y.encodeStateAsUpdate(roomB!.Doc));

        // Pod A accepts annotation Kind -> sticky and node Kind -> card
        clientA.transact(() => {
            clientA.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-relay-card")!.set("Kind", "sticky");
            clientA.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get("n-relay-card")!.set("Kind", "card");
        }, "local");
        const deltaA = Y.encodeStateAsUpdate(clientA, Y.encodeStateVector(roomA!.Doc));
        const valA = ValidateIncomingRoomUpdate({
            RoomKind: "diagram",
            RoomDoc: roomA!.Doc,
            HasActiveLocks: false,
            CurrentContent: ReconstructDiagramJsonFromCrdt(roomA!.Doc)!,
            IncomingUpdateBytes: deltaA,
            ActorUserID: userA.ID,
            IsOwner: true,
            ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? "",
        });
        expect(valA.Allowed, valA.Reason).toBe(true);
        Y.applyUpdate(roomA!.Doc, deltaA, "human-a");

        // Pod B concurrently adds Card to annotation and deletes Card from node
        clientB.transact(() => {
            clientB.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-relay-card")!.set("Card", cardPayload);
            clientB.getMap<Y.Map<unknown>>(DIAGRAM_NODES_MAP).get("n-relay-card")!.delete("Card");
        }, "local");
        const deltaB = Y.encodeStateAsUpdate(clientB, Y.encodeStateVector(roomB!.Doc));
        const valB = ValidateIncomingRoomUpdate({
            RoomKind: "diagram",
            RoomDoc: roomB!.Doc,
            HasActiveLocks: false,
            CurrentContent: ReconstructDiagramJsonFromCrdt(roomB!.Doc)!,
            IncomingUpdateBytes: deltaB,
            ActorUserID: userB.ID,
            IsOwner: false,
            ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? "",
        });
        expect(valB.Allowed, valB.Reason).toBe(true);
        Y.applyUpdate(roomB!.Doc, deltaB, "human-b");

        // Relay updates across both pods
        publishSpy.mockRestore();
        for (const msg of queuedRelayMsgs) {
            await origPublish(msg);
        }
        await vi.waitFor(() => {
            expect(roomA!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-relay-card")!.has("Card")).toBe(true);
            expect(roomB!.Doc.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-relay-card")!.get("Kind")).toBe("sticky");
        });

        const mergedJsonA = ReconstructDiagramJsonFromCrdt(roomA!.Doc);
        const mergedJsonB = ReconstructDiagramJsonFromCrdt(roomB!.Doc);
        expect(mergedJsonA).not.toBeNull();
        expect(mergedJsonA).toBe(mergedJsonB);
        const mergedDoc = ImportDiagramFromJson(mergedJsonA!);
        expect(mergedDoc.Annotations?.[0]?.Kind).toBe("sticky");
        expect(mergedDoc.Annotations?.[0]?.Card).toBeUndefined();
        expect(mergedDoc.Nodes[0]?.Kind).toBe("process");
        expect(mergedDoc.Nodes[0]?.Card).toBeUndefined();

        // Subsequent write, flush, and compaction succeed on the converged room
        const laterClient = new Y.Doc();
        Y.applyUpdate(laterClient, Y.encodeStateAsUpdate(roomA!.Doc));
        laterClient.transact(() => {
            laterClient.getMap<Y.Map<unknown>>(DIAGRAM_ANNOTATIONS_MAP).get("ann-relay-card")!.set("Text", "ICF Post-Merge Note");
        }, "local");
        const laterDelta = Y.encodeStateAsUpdate(laterClient, Y.encodeStateVector(roomA!.Doc));
        const laterVal = ValidateIncomingRoomUpdate({
            RoomKind: "diagram",
            RoomDoc: roomA!.Doc,
            HasActiveLocks: false,
            CurrentContent: mergedJsonA!,
            IncomingUpdateBytes: laterDelta,
            ActorUserID: userA.ID,
            IsOwner: true,
            ExtractContent: (d) => ReconstructDiagramJsonFromCrdt(d) ?? "",
        });
        expect(laterVal.Allowed, laterVal.Reason).toBe(true);
        Y.applyUpdate(roomA!.Doc, laterDelta, "human-a");

        roomA!.DirtyVersion = true;
        roomA!.DirtyWorkingState = true;
        const compactRes = await podA.CompactRoomToArtifactVersion(SHARED_DIAGRAM_ID, userA, { Provider: sharedProvider });
        expect(compactRes.Saved).toBe(true);
        expect(ImportDiagramFromJson(db.versions[db.versions.length - 1]!.Content).Annotations?.[0]?.Text).toBe("ICF Post-Merge Note");

        laterClient.destroy();
        clientA.destroy();
        clientB.destroy();
    });
});
