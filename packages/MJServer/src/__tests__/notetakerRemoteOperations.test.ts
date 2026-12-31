import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { PubSubEngine } from 'type-graphql';

vi.mock('../config.js', () => ({
    configInfo: {},
}));

import {
    DispatchRemoteOperationInProcess,
    type IMetadataProvider,
    type RemoteOpInvokeOptions,
    type RemoteOpResult,
    UserInfo,
    WellKnownUserSource, RemoteOperationGovernanceRegistry, type RemoteOpScopeAuthorizerParams } from '@memberjunction/core';
import { RemoteOperationEngineBase } from '@memberjunction/core-entities';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import { BytesToBase64 } from '@memberjunction/global';
import { ExecuteRemoteOperationResolver } from '../resolvers/ExecuteRemoteOperationResolver.js';
import type { AppContext } from '../types.js';

const ALICE_ID = '11111111-1111-4111-8111-111111111111';
const VICTIM_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const TYPE_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const SHARD_ID = '55555555-5555-4555-8555-555555555555';

interface FakeRecord {
    ID: string;
    [key: string]: unknown;
}

describe('F23: Notetaker Remote Operations through ExecuteRemoteOperationResolver', () => {
    const alice = new UserInfo(undefined, {
        ID: ALICE_ID,
        Name: 'Alice',
        Email: 'alice@example.com',
        Type: 'User',
        IsActive: true,
    });
    const systemUser = new UserInfo(undefined, {
        ID: SYSTEM_ID,
        Name: 'System',
        Email: 'system@example.com',
        Type: 'Owner',
        IsActive: true,
    });

    const pubSub: PubSubEngine = {
        publish: vi.fn(async () => undefined),
        subscribe: vi.fn(async () => 1),
        unsubscribe: vi.fn(),
        asyncIterator: vi.fn(),
    } as PubSubEngine;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(RemoteOperationEngineBase.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(RemoteOperationEngineBase.Instance, 'IsInvokable').mockReturnValue({ Invokable: true });
        vi.spyOn(RemoteOperationEngineBase.Instance, 'GetContractFingerprint').mockReturnValue(undefined);
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation((u) => u?.ID === SYSTEM_ID);
    });

    function createMockContext(actingUser: UserInfo): { ctx: AppContext; tables: Map<string, FakeRecord[]> } {
        const tables = new Map<string, FakeRecord[]>([
            [
                'MJ: Notetaker Types',
                [
                    {
                        ID: TYPE_ID,
                        Code: 'Standard',
                        Name: 'Standard Notetaker',
                        DriverClass: 'StandardNotetaker',
                        EnhancementPromptID: null,
                        DefaultConfigurationObject: null,
                    },
                ],
            ],
            ['MJ: Notetaker Sessions', []],
            ['MJ: Notetaker Recording Shards', []],
            ['MJ: Notetaker Session Participants', []],
        ]);

        const getTable = (name: string): FakeRecord[] => {
            const list = tables.get(name) ?? [];
            tables.set(name, list);
            return list;
        };

        const createHandle = (entityName: string, initial?: FakeRecord): FakeRecord => {
            const handle: FakeRecord = {
                ...(initial ?? { ID: '' }),
                Load: vi.fn(async (id: string) => {
                    const found = getTable(entityName).find((r) => r.ID.toLowerCase() === id.toLowerCase());
                    if (!found) return false;
                    Object.assign(handle, found);
                    return true;
                }),
                Save: vi.fn(async () => {
                    if (!handle.ID) {
                        handle.ID =
                            entityName === 'MJ: Notetaker Sessions'
                                ? SESSION_ID
                                : entityName === 'MJ: Notetaker Recording Shards'
                                  ? SHARD_ID
                                  : '66666666-6666-4666-8666-666666666666';
                    }
                    const snapshot: FakeRecord = { ID: handle.ID };
                    for (const [k, v] of Object.entries(handle)) {
                        if (typeof v !== 'function') snapshot[k] = v;
                    }
                    const table = getTable(entityName);
                    const idx = table.findIndex((r) => r.ID.toLowerCase() === snapshot.ID.toLowerCase());
                    if (idx >= 0) table[idx] = snapshot;
                    else table.push(snapshot);
                    return true;
                }),
            };
            return handle;
        };

        const provider = {
            ProviderType: 'Database',
            Entities: [],
            Roles: [],
            GetEntityObject: vi.fn(async (entityName: string) => createHandle(entityName)),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                const table = getTable(params.EntityName);
                const filter = params.ExtraFilter ?? '';
                let rows = [...table];
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    const idxMatch = /ShardIndex = (\d+)/.exec(filter);
                    rows = rows.filter((r) => !idxMatch || Number(r['ShardIndex']) === Number(idxMatch[1]));
                }
                const results =
                    params.ResultType === 'entity_object'
                        ? rows.map((r) => createHandle(params.EntityName, r))
                        : rows;
                return { Success: true, Results: results };
            }),
            RouteOperation: async <TIn, TOut>(
                key: string,
                opInput: TIn,
                options: RemoteOpInvokeOptions = {}
            ): Promise<RemoteOpResult<TOut>> =>
                DispatchRemoteOperationInProcess<TIn, TOut>(
                    key,
                    opInput,
                    options,
                    provider as unknown as IMetadataProvider,
                    actingUser
                ),
        };

        const ctx: AppContext = {
            dataSource: {} as AppContext['dataSource'],
            dataSources: [],
            providers: [{ provider: provider as unknown as AppContext['providers'][number]['provider'], type: 'Read-Write' }],
            userPayload: {
                email: actingUser.Email,
                userRecord: actingUser,
            },
        };
        return { ctx, tables };
    }

    it('invokes Notetaker.StartSession and Notetaker.IngestShard through GraphQL ExecuteRemoteOperation using request contextUser (ignoring spoofed OwnerUserID)', async () => {
        const resolver = new ExecuteRemoteOperationResolver();
        const { ctx, tables } = createMockContext(alice);
        const nowIso = new Date().toISOString();

        const startRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.StartSession',
                inputJSON: JSON.stringify({
                    Title: 'Board Prep',
                    OwnerUserID: VICTIM_ID, // spoofed user ID MUST be ignored
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording started for notes.',
                    DisclosurePostedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );

        expect(startRes.success).toBe(true);
        expect(startRes.resultCode).toBe('SUCCESS');
        const started = JSON.parse(startRes.outputJSON!) as { SessionID: string; Status: string; OwnerUserID: string };
        expect(started.SessionID).toBe(SESSION_ID);
        expect(started.Status).toBe('Recording');
        expect(started.OwnerUserID).toBe(ALICE_ID);
        expect(tables.get('MJ: Notetaker Sessions')?.[0]?.['OwnerUserID']).toBe(ALICE_ID);

        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3, 4])],
        });

        const ingestRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.IngestShard',
                inputJSON: JSON.stringify({
                    SessionID: SESSION_ID,
                    AudioChannel: 'Mic',
                    ShardDataBase64: BytesToBase64(shardBytes),
                    RecordedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );

        expect(ingestRes.success).toBe(true);
        expect(ingestRes.resultCode).toBe('SUCCESS');
        const ingested = JSON.parse(ingestRes.outputJSON!) as { ShardID: string; ShardIndex: number; Deduplicated: boolean };
        expect(ingested.ShardID).toBe(SHARD_ID);
        expect(ingested.ShardIndex).toBe(0);
        expect(ingested.Deduplicated).toBe(false);

        // Non-owner Bob cannot ingest shards into Alice's session
        const bob = new UserInfo(undefined, {
            ID: VICTIM_ID,
            Name: 'Bob',
            Email: 'bob@example.com',
            Type: 'User',
            IsActive: true,
        });
        const bobCtx: AppContext = {
            ...ctx,
            userPayload: { email: bob.Email, userRecord: bob },
        };
        const deniedIngest = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.IngestShard',
                inputJSON: JSON.stringify({
                    SessionID: SESSION_ID,
                    AudioChannel: 'Mic',
                    ShardDataBase64: BytesToBase64(shardBytes),
                    RecordedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            bobCtx,
            pubSub
        );
        expect(deniedIngest.success).toBe(false);
        expect(deniedIngest.resultCode).toBe('UNAUTHORIZED');

        // Bot-join and Magic Link sessions are refused with exact machine-readable codes
        const botRefused = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.StartSession',
                inputJSON: JSON.stringify({
                    BotJoin: true,
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );
        expect(botRefused.success).toBe(false);
        expect(botRefused.resultCode).toBe('BOT_JOIN_FORBIDDEN');

        const magicUser = new UserInfo(undefined, {
            ID: '77777777-7777-4777-8777-777777777777',
            Name: 'Magic Guest',
            Email: 'guest@magic.local',
            Type: 'User',
            IsActive: true,
        });
        magicUser.IsMagicLinkAnonymous = true;
        const magicRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.StartSession',
                inputJSON: JSON.stringify({
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            { ...ctx, userPayload: { email: magicUser.Email, userRecord: magicUser } },
            pubSub
        );
        expect(magicRes.success).toBe(false);
        expect(magicRes.resultCode).toBe('FORBIDDEN');

        // F23: Restricted API keys lacking RequiredScope ('entity:update') are refused centrally by DispatchRemoteOperationInProcess
        const prevAuthorizer = RemoteOperationGovernanceRegistry.Instance.GetScopeAuthorizer();
        const scopeAuthorizerSpy = vi.fn(async (_params: RemoteOpScopeAuthorizerParams): Promise<void> => {
            throw new Error('API key lacks required scope entity:update');
        });
        RemoteOperationGovernanceRegistry.Instance.RegisterScopeAuthorizer(scopeAuthorizerSpy);
        const apiKeyCtx: AppContext = {
            ...ctx,
            userPayload: {
                ...ctx.userPayload,
                apiKeyId: 'API-KEY-READONLY-1',
                apiKeyHash: 'readonly-api-key-hash-1',
            },
        };
        try {
            const scopeRefused = await resolver.ExecuteRemoteOperation(
                {
                    operationKey: 'Notetaker.StartSession',
                    inputJSON: JSON.stringify({
                        DisclosureMethod: 'Posted To Meeting',
                        DisclosureNoticeText: 'Recording.',
                        DisclosurePostedAt: nowIso,
                    }),
                    invokeMode: 'attached',
                },
                apiKeyCtx,
                pubSub
            );
            expect(scopeAuthorizerSpy).toHaveBeenCalledWith(
                expect.objectContaining({ ScopePath: 'entity:update', ResourceId: 'Notetaker.StartSession' }),
            );
            expect(scopeRefused.success).toBe(false);
            expect(scopeRefused.resultCode).toBe('SCOPE_DENIED');
        } finally {
            RemoteOperationGovernanceRegistry.Instance.RegisterScopeAuthorizer(prevAuthorizer);
        }

        // F23: Runtime input validation rejects invalid AudioChannel, oversized Base64 before decode, and NaN RecordingOffsetMs
        const badChannelRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.IngestShard',
                inputJSON: JSON.stringify({
                    SessionID: SESSION_ID,
                    AudioChannel: 'InvalidChannel',
                    ShardDataBase64: BytesToBase64(shardBytes),
                    RecordedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );
        expect(badChannelRes.success).toBe(false);
        expect(badChannelRes.resultCode).toBe('INVALID_INPUT');

        const hugeBase64Res = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.IngestShard',
                inputJSON: JSON.stringify({
                    SessionID: SESSION_ID,
                    AudioChannel: 'Mic',
                    ShardDataBase64: 'A'.repeat(2_800_000),
                    RecordedAt: nowIso,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );
        expect(hugeBase64Res.success).toBe(false);
        expect(hugeBase64Res.resultCode).toBe('INVALID_INPUT');

        const nanOffsetRes = await resolver.ExecuteRemoteOperation(
            {
                operationKey: 'Notetaker.AppendScratchpadAnchor',
                inputJSON: JSON.stringify({
                    SessionID: SESSION_ID,
                    NoteLine: 'Important point',
                    RecordingOffsetMs: null,
                }),
                invokeMode: 'attached',
            },
            ctx,
            pubSub
        );
        expect(nanOffsetRes.success).toBe(false);
        expect(nanOffsetRes.resultCode).toBe('INVALID_INPUT');
    });
});
