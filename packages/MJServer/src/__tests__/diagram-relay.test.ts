import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { UserInfo, type IMetadataProvider, type IRunViewProvider, type RunViewParams } from '@memberjunction/core';
import { ArtifactMetadataEngine, ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { ExportDiagramToJson, ImportDiagramFromJson, type DiagramDocument } from '@memberjunction/diagram-core';
import { ArtifactCollaborationServer } from '../collaboration/ArtifactCollaborationServer.js';
import { InMemoryYjsRelayBus, InMemoryYjsRoomRelay, type YjsRelayMessage } from '../collaboration/YjsRoomRelay.js';
import {
    AttachDiagramUndoRowGuard,
    DIAGRAM_CONTENT_ROOT_NAMES,
    DIAGRAM_EDGES_MAP,
    DIAGRAM_NODES_MAP,
    PopulateDiagramCrdt,
    ReadDiagramFromCrdt,
    ReconstructDiagramJsonFromCrdt,
} from '@memberjunction/artifacts-core';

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
});
