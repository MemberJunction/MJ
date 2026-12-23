import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import { IMetadataProvider, RunViewParams, UserInfo } from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ArtifactPermissionEngine } from '@memberjunction/core-entities';
import { Base64ToBytes, BytesToBase64 } from '@memberjunction/global';

vi.mock('../config.js', () => ({
    configInfo: {
        apiBasePath: '/',
        cors: { allowedOrigins: ['*'] }
    }
}));

vi.mock('../context.js', () => ({
    getUserPayload: vi.fn(async () => null)
}));

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    const decorators = [
        'Resolver', 'Query', 'Mutation', 'Subscription', 'Arg', 'Args', 'ArgsType',
        'Ctx', 'Root', 'Info', 'Field', 'FieldResolver', 'ObjectType', 'InputType',
        'InterfaceType', 'Authorized', 'UseMiddleware', 'Extensions', 'Directive', 'PubSub'
    ];
    return {
        ...Object.fromEntries(decorators.map((name) => [name, noopDecorator])),
        Float: class {},
        Int: class {},
        ID: class {},
        PubSubEngine: class {},
        AuthorizationError: class AuthorizationError extends Error {},
        registerEnumType: () => undefined,
        createUnionType: () => class {}
    };
});

import {
    ArtifactCollaborationServer,
    type CollaborationRoom
} from '../collaboration/ArtifactCollaborationServer.js';
import { InMemoryYjsRelayBus, InMemoryYjsRoomRelay, type IYjsRoomRelay, type YjsRelayMessage } from '../collaboration/YjsRoomRelay.js';

function createTestUser(id: string, name: string, email: string): UserInfo {
    const u = new UserInfo();
    u.ID = id;
    u.Name = name;
    u.Email = email;
    u.IsActive = true;
    return u;
}

interface Deferred<T = void> {
    promise: Promise<T>;
    resolve: (v: T) => void;
}

function createDeferred<T = void>(): Deferred<T> {
    let resolve!: (v: T) => void;
    const promise = new Promise<T>((r) => { resolve = r; });
    return { promise, resolve };
}

interface StoredVersionRow {
    ID: string;
    ArtifactID: string;
    VersionNumber: number;
    Content: string;
    ContentHash: string;
    UserID: string;
    Configuration?: string | null;
}

function createMockCollabProvider(opts: {
    onWorkingStateSave?: (yjsState: string) => Promise<boolean>;
    onVersionSave?: (version: StoredVersionRow) => Promise<boolean>;
} = {}) {
    const workingStates = new Map<string, { ID: string; ArtifactID: string; YjsState: string; LastModifiedByUserID: string; __mj_UpdatedAt: Date }>();
    const versions = new Map<string, StoredVersionRow[]>();
    let verSeq = 0;

    const runView = vi.fn(async (params: RunViewParams) => {
            const match = /ArtifactID='([^']+)'/.exec(params.ExtraFilter ?? '');
            const artifactId = match?.[1] ?? '';
            if (params.EntityName === 'MJ: Artifact Working States') {
                const ws = workingStates.get(artifactId);
                return { Success: true, Results: ws ? [ws] : [] };
            }
            if (params.EntityName === 'MJ: Artifact Versions') {
                const list = [...(versions.get(artifactId) ?? [])].sort((a, b) => b.VersionNumber - a.VersionNumber);
                return { Success: true, Results: params.MaxRows ? list.slice(0, params.MaxRows) : list };
            }
            if (params.EntityName === 'MJ: Artifacts') {
                return { Success: true, Results: [{ ID: artifactId, UserID: '11111111-1111-1111-1111-111111111111', TypeID: null }] };
            }
            if (params.EntityName === 'MJ: Artifact Types') {
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

    const provider = {
        RunView: runView,
        RunViews: vi.fn(async (paramsList: RunViewParams[]) => Promise.all(paramsList.map((p) => runView(p)))),
        GetEntityObject: vi.fn(async (entityName: string) => {
            if (entityName === 'MJ: Artifact Working States') {
                const rec: Record<string, unknown> = {
                    ID: '',
                    ArtifactID: '',
                    YjsState: '',
                    LastModifiedByUserID: '',
                    __mj_UpdatedAt: new Date(),
                    NewRecord: () => { rec.ID = `ws-${Math.random().toString(36).slice(2)}`; },
                    LoadFromData: async (d: Record<string, unknown>) => { Object.assign(rec, d); return true; },
                    Save: async () => {
                        const yjsState = String(rec.YjsState ?? '');
                        if (opts.onWorkingStateSave) {
                            const ok = await opts.onWorkingStateSave(yjsState);
                            if (!ok) return false;
                        }
                        const now = new Date();
                        rec.__mj_UpdatedAt = now;
                        workingStates.set(String(rec.ArtifactID), {
                            ID: String(rec.ID),
                            ArtifactID: String(rec.ArtifactID),
                            YjsState: yjsState,
                            LastModifiedByUserID: String(rec.LastModifiedByUserID),
                            __mj_UpdatedAt: now
                        });
                        return true;
                    }
                };
                return rec;
            }
            if (entityName === 'MJ: Artifact Versions') {
                const rec: Record<string, unknown> = {
                    ID: '',
                    ArtifactID: '',
                    VersionNumber: 1,
                    Content: '',
                    ContentHash: '',
                    UserID: '',
                    Configuration: null,
                    NewRecord: () => { rec.ID = `ver-${++verSeq}`; },
                    Save: async () => {
                        const row: StoredVersionRow = {
                            ID: String(rec.ID || `ver-${++verSeq}`),
                            ArtifactID: String(rec.ArtifactID),
                            VersionNumber: Number(rec.VersionNumber),
                            Content: String(rec.Content ?? ''),
                            ContentHash: String(rec.ContentHash ?? ''),
                            UserID: String(rec.UserID ?? ''),
                            Configuration: (rec.Configuration as string | null) ?? null
                        };
                        if (opts.onVersionSave) {
                            const ok = await opts.onVersionSave(row);
                            if (!ok) return false;
                        }
                        const list = versions.get(row.ArtifactID) ?? [];
                        list.push(row);
                        versions.set(row.ArtifactID, list);
                        return true;
                    }
                };
                return rec;
            }
            throw new Error(`Unexpected entity ${entityName}`);
        })
    } as unknown as IMetadataProvider;

    return { provider, workingStates, versions };
}

describe('ArtifactCollaborationServer lifecycle & dirty-flag race fixes', () => {
    const user = createTestUser('11111111-1111-1111-1111-111111111111', 'Alice', 'alice@example.com');
    const systemUser = createTestUser('00000000-0000-0000-0000-000000000001', 'System', 'system@example.com');

    beforeEach(() => {
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);
        vi.spyOn(ArtifactPermissionEngine.Instance, 'ResolvePermissions').mockResolvedValue({
            CanRead: true,
            CanEdit: true,
            CanShare: true,
            CanDelete: true,
            Source: 'Owner'
        } as never);
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_shuttingDown', false);
        server.SetRoomRelay(new InMemoryYjsRoomRelay(new InMemoryYjsRelayBus()));
    });

    afterEach(async () => {
        await ArtifactCollaborationServer.Instance.Shutdown();
        Reflect.set(ArtifactCollaborationServer.Instance, '_shuttingDown', false);
        Reflect.set(ArtifactCollaborationServer.Instance, '_providerOverride', null);
        vi.restoreAllMocks();
    });

    it('FlushWorkingState preserves DirtyWorkingState and flushes concurrent edits that arrive during save', async () => {
        const artifactId = 'aaaaaaaa-0001-0001-0001-000000000001';
        const saveEntered = createDeferred();
        const releaseFirstSave = createDeferred<boolean>();
        let saveCount = 0;

        const { provider, workingStates } = createMockCollabProvider({
            onWorkingStateSave: async () => {
                saveCount++;
                if (saveCount === 1) {
                    saveEntered.resolve();
                    return await releaseFirstSave.promise;
                }
                return true;
            }
        });

        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);

        const room = await server.GetOrCreateRoom(artifactId, user, provider);
        expect(room).not.toBeNull();

        // Gen 1 edit
        room!.Doc.getText('content').insert(0, 'v1');
        room!.DirtyWorkingState = true;
        room!.LastModifiedByUser = user;

        const firstFlush = server.FlushWorkingState(artifactId, user, { provider });
        await saveEntered.promise;

        // Concurrent Gen 2 edit arrives while Gen 1 flush is awaiting entity.Save()
        room!.Doc.getText('content').insert(2, '-v2');
        room!.DirtyWorkingState = true;
        room!.LastModifiedByUser = user;

        releaseFirstSave.resolve(true);
        expect(await firstFlush).toBe(true);

        // DirtyWorkingState MUST remain true because Gen 2 was not in the flushed snapshot
        expect(room!.DirtyWorkingState).toBe(true);
        expect(room!.WorkingStateTimer).not.toBeNull();

        // Shutdown must flush Gen 2 rather than skipping it
        await server.Shutdown();

        const persisted = workingStates.get(artifactId);
        expect(persisted).toBeDefined();
        const verifyDoc = new Y.Doc();
        Y.applyUpdate(verifyDoc, Base64ToBytes(persisted!.YjsState));
        expect(verifyDoc.getText('content').toString()).toBe('v1-v2');
        verifyDoc.destroy();
    });

    it('CompactRoomToArtifactVersion keeps DirtyVersion true across concurrent edits so idle disposal compacts them', async () => {
        const artifactId = 'aaaaaaaa-0002-0002-0002-000000000002';
        const versionSaveEntered = createDeferred();
        const releaseFirstVersionSave = createDeferred<boolean>();
        let versionSaveCount = 0;

        const { provider, versions } = createMockCollabProvider({
            onVersionSave: async () => {
                versionSaveCount++;
                if (versionSaveCount === 1) {
                    versionSaveEntered.resolve();
                    return await releaseFirstVersionSave.promise;
                }
                return true;
            }
        });

        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);

        const room = await server.GetOrCreateRoom(artifactId, user, provider);
        expect(room).not.toBeNull();

        // Gen 1 edit
        room!.Doc.getText('content').insert(0, 'gen1');
        room!.DirtyWorkingState = true;
        room!.DirtyVersion = true;
        room!.LastModifiedByUser = user;

        const preConcurrentSv = Y.encodeStateVector(room!.Doc);
        const firstCompact = server.CompactRoomToArtifactVersion(artifactId, user, { Provider: provider });
        await versionSaveEntered.promise;

        // Concurrent Gen 2 edit arrives while v1 compaction is awaiting versionEntity.Save()
        room!.Doc.getText('content').insert(4, '+gen2');
        room!.DirtyWorkingState = true;
        room!.DirtyVersion = true;
        room!.LastModifiedByUser = user;

        releaseFirstVersionSave.resolve(true);
        const compactRes = await firstCompact;
        expect(compactRes.Saved).toBe(true);
        expect(compactRes.VersionNumber).toBe(1);

        // DirtyVersion MUST still be true because '+gen2' was not included in version 1
        expect(room!.DirtyVersion).toBe(true);
        // LastCompactedStateVector must not advance past the concurrent edit's clock
        const liveSv = Y.encodeStateVector(room!.Doc);
        expect(BytesToBase64(room!.LastCompactedStateVector!)).not.toBe(BytesToBase64(liveSv));
        expect(BytesToBase64(room!.LastCompactedStateVector!)).toBe(BytesToBase64(preConcurrentSv));

        // Idle disposal must see DirtyVersion === true and compact gen2 into version 2
        const disposeRoomIfIdle = Reflect.get(server, 'disposeRoomIfIdle') as (r: CollaborationRoom) => Promise<void>;
        await disposeRoomIfIdle.call(server, room!);

        const savedVersions = versions.get(artifactId) ?? [];
        expect(savedVersions.map((v) => v.Content)).toEqual(['gen1', 'gen1+gen2']);
    });

    it('per-user room quota eviction skips a hydrating room with an in-flight WebSocket upgrade', async () => {
        const { provider } = createMockCollabProvider();
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);

        const relayGate = createDeferred();
        const relayPublished = createDeferred();
        const baseRelay = new InMemoryYjsRoomRelay(new InMemoryYjsRelayBus());
        const gatedArtifactId = 'aaaaaaaa-0003-0003-0003-000000000050';
        const gatedRelay: IYjsRoomRelay = {
            SubscribeRoom: (key, handler) => baseRelay.SubscribeRoom(key, handler),
            PublishToRoom: async (msg: YjsRelayMessage) => {
                if (msg.ArtifactID === gatedArtifactId && msg.MessageType === 'sync-request') {
                    relayPublished.resolve();
                    await relayGate.promise;
                }
                await baseRelay.PublishToRoom(msg);
            },
            Shutdown: () => baseRelay.Shutdown()
        };
        server.SetRoomRelay(gatedRelay);

        // Fill 49 active rooms for the same user (leaving room #50 for the hydrating upgrade)
        const roomsMap = Reflect.get(server, '_rooms') as Map<string, CollaborationRoom>;
        for (let i = 0; i < 49; i++) {
            const id = `aaaaaaaa-0003-0003-0003-${String(i).padStart(12, '0')}`;
            const r = await server.GetOrCreateRoom(id, user, provider);
            // Give each a fake connection so they are non-evictable active rooms
            r!.Connections.add({ Socket: { close: vi.fn() } } as never);
        }

        // Start an upgrade for room #50; it inserts into _rooms and pauses on relay sync-request
        const pendingMap = Reflect.get(server, '_pendingUpgradesByArtifact') as Map<string, number>;
        const getRoomKey = Reflect.get(server, 'getRoomKey') as (id: string, p?: IMetadataProvider | null, u?: UserInfo) => string;
        const room50Key = getRoomKey.call(server, gatedArtifactId, provider, user);

        const authSpy = vi.spyOn(server as unknown as { authenticateUpgradeRequest: () => Promise<unknown> }, 'authenticateUpgradeRequest')
            .mockResolvedValue({ User: user, Provider: provider });
        const wss = Reflect.get(server, '_wss') as { handleUpgrade: (...args: unknown[]) => void };
        const attachSpy = vi.spyOn(server as unknown as { attachClientToRoom: () => void }, 'attachClientToRoom').mockImplementation(() => undefined);
        const handleUpgradeSpy = vi.spyOn(wss, 'handleUpgrade').mockImplementation((_req, _sock, _head, cb) => {
            (cb as (ws: unknown) => void)({ close: vi.fn() });
        });

        const handleAuthenticatedUpgrade = Reflect.get(server, 'handleAuthenticatedUpgrade') as (
            req: IncomingMessage,
            socket: Duplex,
            head: Buffer,
            parsedUrl: URL
        ) => Promise<void>;

        const fakeSocket = { write: vi.fn(), destroy: vi.fn() } as unknown as Duplex;
        const upgradePromise = handleAuthenticatedUpgrade.call(
            server,
            {} as IncomingMessage,
            fakeSocket,
            Buffer.alloc(0),
            new URL(`ws://localhost/collaboration/yjs?artifactId=${gatedArtifactId}`)
        );

        await relayPublished.promise;
        expect(pendingMap.get(room50Key)).toBe(1);
        const room50 = roomsMap.get(room50Key);
        expect(room50).toBeDefined();

        // A 51st room request for the same user hits MAX_ACTIVE_ROOMS_PER_USER (50) and tries quota eviction
        await expect(
            server.GetOrCreateRoom('aaaaaaaa-0003-0003-0003-000000000051', user, provider)
        ).rejects.toThrow(/Per-user active collaboration room limit/);

        // Room #50 MUST NOT have been evicted or destroyed while its upgrade was pending
        expect(roomsMap.get(room50Key)).toBe(room50);

        relayGate.resolve();
        await upgradePromise;

        expect(handleUpgradeSpy).toHaveBeenCalledTimes(1);
        expect(attachSpy).toHaveBeenCalledTimes(1);
        authSpy.mockRestore();
        attachSpy.mockRestore();
        handleUpgradeSpy.mockRestore();
    });

    it('disposeRoomIfIdle does not delete a replacement active room from _rooms after async compaction', async () => {
        const artifactId = 'aaaaaaaa-0004-0004-0004-000000000004';
        const versionSaveEntered = createDeferred();
        const releaseVersionSave = createDeferred<boolean>();

        const { provider } = createMockCollabProvider({
            onVersionSave: async () => {
                versionSaveEntered.resolve();
                return await releaseVersionSave.promise;
            }
        });

        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);

        const oldRoom = await server.GetOrCreateRoom(artifactId, user, provider);
        expect(oldRoom).not.toBeNull();
        oldRoom!.Doc.getText('content').insert(0, 'stale-dirty');
        oldRoom!.DirtyWorkingState = true;
        oldRoom!.DirtyVersion = true;
        oldRoom!.LastModifiedByUser = user;

        const disposeRoomIfIdle = Reflect.get(server, 'disposeRoomIfIdle') as (r: CollaborationRoom) => Promise<void>;
        const disposePromise = disposeRoomIfIdle.call(server, oldRoom!);

        // Wait until disposeRoomIfIdle is suspended inside CompactRoomToArtifactVersion
        await versionSaveEntered.promise;

        // Simulate eviction of oldRoom and creation of a fresh replacement room for the same key
        const roomsMap = Reflect.get(server, '_rooms') as Map<string, CollaborationRoom>;
        roomsMap.delete(oldRoom!.RoomKey);
        const replacementRoom = await server.GetOrCreateRoom(artifactId, user, provider);
        expect(replacementRoom).not.toBe(oldRoom);
        replacementRoom!.Connections.add({ Socket: { close: vi.fn() } } as never);
        expect(roomsMap.get(oldRoom!.RoomKey)).toBe(replacementRoom);

        // Now let oldRoom's compaction finish and disposeRoomIfIdle resume
        releaseVersionSave.resolve(true);
        await disposePromise;

        // Replacement room MUST still be registered in _rooms
        expect(roomsMap.get(oldRoom!.RoomKey)).toBe(replacementRoom);
    });

    it('Shutdown persists an edit that arrives while its own flush is saving', async () => {
        const artifactId = 'aaaaaaaa-0011-0011-0011-000000000011';
        const saveEntered = createDeferred();
        const releaseSave = createDeferred<boolean>();
        let saves = 0;
        const { provider, workingStates } = createMockCollabProvider({
            onWorkingStateSave: async () => {
                if (++saves === 1) {
                    saveEntered.resolve();
                    return await releaseSave.promise;
                }
                return true;
            }
        });
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);
        const room = await server.GetOrCreateRoom(artifactId, user, provider);
        room!.Connections.add({ Socket: { close: vi.fn(), send: vi.fn(), readyState: 1 } } as never);
        room!.Doc.getText('content').insert(0, 'v1');
        room!.DirtyWorkingState = true;
        room!.LastModifiedByUser = user;

        const shutdown = server.Shutdown();
        await saveEntered.promise;
        room!.Doc.getText('content').insert(2, '-v2');
        room!.DirtyWorkingState = true;
        releaseSave.resolve(true);
        await shutdown;

        const verifyDoc = new Y.Doc();
        Y.applyUpdate(verifyDoc, Base64ToBytes(workingStates.get(artifactId)!.YjsState));
        expect(verifyDoc.getText('content').toString()).toBe('v1-v2');
    });

    it('quota eviction does not destroy a hydrating room that a server-side mutation is waiting for', async () => {
        const { provider, versions } = createMockCollabProvider();
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);
        const target = 'aaaaaaaa-0012-0012-0012-000000000050';
        const gate = createDeferred();
        const reached = createDeferred();
        const base = new InMemoryYjsRoomRelay(new InMemoryYjsRelayBus());
        let gated = true;
        const relay: IYjsRoomRelay = {
            SubscribeRoom: (key, handler) => base.SubscribeRoom(key, handler),
            PublishToRoom: async (msg: YjsRelayMessage) => {
                if (gated && msg.ArtifactID === target && msg.MessageType === 'sync-request') {
                    gated = false;
                    reached.resolve();
                    await gate.promise;
                }
                await base.PublishToRoom(msg);
            },
            Shutdown: () => base.Shutdown()
        };
        server.SetRoomRelay(relay);
        for (let i = 0; i < 49; i++) {
            const r = await server.GetOrCreateRoom(`aaaaaaaa-0012-0012-0012-${String(i).padStart(12, '0')}`, user, provider);
            r!.Connections.add({ Socket: { close: vi.fn() } } as never);
        }
        const mutation = server.ApplyServerContentMutation(target, 'agent edit', user, true, undefined, { provider });
        await reached.promise;
        await server.GetOrCreateRoom('aaaaaaaa-0012-0012-0012-000000000051', user, provider).catch(() => null);
        gate.resolve();
        const result = await mutation;
        expect(result.Success).toBe(true);
        expect((versions.get(target) ?? []).map((v) => v.Content)).toEqual(['agent edit']);
    });

    it('pruneExcessIdleRooms keeps a room that is still hydrating', async () => {
        const { provider } = createMockCollabProvider();
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);
        const gate = createDeferred();
        const reached = createDeferred();
        const base = new InMemoryYjsRoomRelay(new InMemoryYjsRelayBus());
        const relay: IYjsRoomRelay = {
            SubscribeRoom: (key, handler) => base.SubscribeRoom(key, handler),
            PublishToRoom: async (msg: YjsRelayMessage) => {
                if (msg.MessageType === 'sync-request') {
                    reached.resolve();
                    await gate.promise;
                }
                await base.PublishToRoom(msg);
            },
            Shutdown: () => base.Shutdown()
        };
        server.SetRoomRelay(relay);

        const pending = server.GetOrCreateRoom('aaaaaaaa-0013-0013-0013-000000000013', user, provider);
        await reached.promise;
        const pruneExcessIdleRooms = Reflect.get(server, 'pruneExcessIdleRooms') as () => void;
        pruneExcessIdleRooms.call(server);
        gate.resolve();
        const room = await pending;

        const rooms = Reflect.get(server, '_rooms') as Map<string, CollaborationRoom>;
        expect(rooms.get(room!.RoomKey)).toBe(room);
    });

    it('ApplyServerContentMutation fails without saving when its room is evicted before the change is applied', async () => {
        const artifactId = 'aaaaaaaa-0014-0014-0014-000000000014';
        const { provider, versions } = createMockCollabProvider();
        const server = ArtifactCollaborationServer.Instance;
        Reflect.set(server, '_providerOverride', provider);
        const room = await server.GetOrCreateRoom(artifactId, user, provider);
        const queueGate = createDeferred();
        room!.ReconcileQueue = queueGate.promise;

        const mutation = server.ApplyServerContentMutation(artifactId, 'agent edit', user, true, undefined, { provider });
        await vi.waitFor(() => expect(room!.PendingReconcileCount).toBe(1));
        const pruneExcessIdleRooms = Reflect.get(server, 'pruneExcessIdleRooms') as () => void;
        pruneExcessIdleRooms.call(server);
        queueGate.resolve();
        const result = await mutation;

        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain('try again');
        expect(versions.get(artifactId) ?? []).toEqual([]);
    });
});
