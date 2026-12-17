import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BaseEntity, EntityInfo, IMetadataProvider, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import {
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerTypeEntity_INotetakerConfiguration,
} from '@memberjunction/core-entities';
import {
    ComputeFailedShardRetentionUntil,
    DEFAULT_FAILED_SHARD_RETRY_HOURS,
    MAX_NOTETAKER_RECORDING_SHARD_BYTES,
    MJNotetakerRecordingShardEntityServer,
    PurgeNotetakerSessionShards,
    ValidateNotetakerRecordingShardAgainstSession,
} from '../custom/MJNotetakerRecordingShardEntityServer.server';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const SYSTEM_USER_ID = 'ECAFCCEC-6A37-EF11-86D4-000D3A4E707E';
const SESSION_ID = '33333333-3333-4333-8333-333333333333';

const ownerUser = new UserInfo(undefined, {
    ID: OWNER_ID,
    Name: 'Owner',
    Email: 'owner@example.test',
    Type: 'User',
    IsActive: true,
});

const otherUser = new UserInfo(undefined, {
    ID: OTHER_USER_ID,
    Name: 'Other',
    Email: 'other@example.test',
    Type: 'User',
    IsActive: true,
});

const systemUser = new UserInfo(undefined, {
    ID: SYSTEM_USER_ID,
    Name: 'System',
    Email: 'system@example.test',
    Type: 'Owner',
    IsActive: true,
});

const SAMPLE_BYTES = Buffer.from('MJOPUS1\x00test-audio-shard-payload');
const SAMPLE_BASE64 = SAMPLE_BYTES.toString('base64');

function buildMockParentSession(overrides: {
    Status?: MJNotetakerSessionEntity['Status'];
    DisclosureMethod?: MJNotetakerSessionEntity['DisclosureMethod'];
    DisclosurePostedAt?: Date | null;
    OwnerUserID?: string;
    NotetakerTypeID?: string;
    ConfigurationJSONObject?: MJNotetakerTypeEntity_INotetakerConfiguration | null;
} = {}) {
    return {
        ID: SESSION_ID,
        OwnerUserID: overrides.OwnerUserID ?? OWNER_ID,
        NotetakerTypeID: overrides.NotetakerTypeID ?? '44444444-4444-4444-8444-444444444444',
        Status: overrides.Status ?? 'Recording',
        DisclosureMethod: overrides.DisclosureMethod !== undefined ? overrides.DisclosureMethod : 'Posted To Meeting',
        DisclosurePostedAt:
            overrides.DisclosurePostedAt !== undefined
                ? overrides.DisclosurePostedAt
                : new Date('2026-12-04T12:00:00.000Z'),
        ConfigurationJSONObject: overrides.ConfigurationJSONObject ?? null,
    };
}

function buildMockShardServer(options: {
    user: UserInfo;
    parentSession: ReturnType<typeof buildMockParentSession> | null;
    notetakerTypeConfig?: MJNotetakerTypeEntity_INotetakerConfiguration | null;
    recordedAt?: Date;
    bytes?: number;
    dataBase64?: string;
}): MJNotetakerRecordingShardEntityServer {
    const entityInfo = new EntityInfo({
        ID: 'e0000000-0000-0000-0000-000000000099',
        Name: 'MJ: Notetaker Recording Shards',
        BaseTable: 'NotetakerRecordingShard',
        BaseView: 'vwNotetakerRecordingShards',
        SchemaName: '__mj',
        Fields: [
            { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
            { Name: 'NotetakerSessionID', Type: 'uniqueidentifier', AllowUpdateAPI: true },
            { Name: 'AudioChannel', Type: 'nvarchar', AllowUpdateAPI: true },
            { Name: 'ShardIndex', Type: 'int', AllowUpdateAPI: true },
            { Name: 'StartSample', Type: 'bigint', AllowUpdateAPI: true },
            { Name: 'SampleCount', Type: 'int', AllowUpdateAPI: true },
            { Name: 'Bytes', Type: 'int', AllowUpdateAPI: true },
            { Name: 'Sha256', Type: 'nvarchar', AllowUpdateAPI: true },
            { Name: 'Data', Type: 'varbinary', AllowUpdateAPI: true },
            { Name: 'RecordedAt', Type: 'datetimeoffset', AllowUpdateAPI: true },
        ],
    });
    const fakeProvider = {
        ProviderType: 'Database',
        Entities: [entityInfo],
        Roles: [],
        GetEntityObject: vi.fn().mockImplementation(async (entityName: string) => {
            if (entityName === 'MJ: Notetaker Types') {
                return {
                    ID: options.parentSession?.NotetakerTypeID ?? '44444444-4444-4444-8444-444444444444',
                    DefaultConfigurationObject: options.notetakerTypeConfig ?? null,
                    Load: vi.fn().mockResolvedValue(true),
                };
            }
            return {
                ...(options.parentSession ?? {}),
                Load: vi.fn().mockResolvedValue(options.parentSession != null),
            };
        }),
    };
    const shard = new MJNotetakerRecordingShardEntityServer(entityInfo);
    Object.defineProperty(shard, 'ProviderToUse', { get: () => fakeProvider, configurable: true });
    shard.ContextCurrentUser = options.user;
    shard.NotetakerSessionID = SESSION_ID;
    shard.AudioChannel = 'Mic';
    shard.ShardIndex = 0;
    shard.StartSample = 0;
    shard.SampleCount = 240000;
    shard.Bytes = options.bytes ?? SAMPLE_BYTES.byteLength;
    shard.Sha256 = '0'.repeat(64);
    shard.Data = options.dataBase64 ?? SAMPLE_BASE64;
    shard.RecordedAt = options.recordedAt ?? new Date('2026-12-04T12:00:05.000Z');
    return shard;
}

describe('MJNotetakerRecordingShardEntityServer disclosure, size, and purge enforcement', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(BaseEntity.prototype, 'Save').mockResolvedValue(true);
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(
            (u) => u?.ID === SYSTEM_USER_ID
        );
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(systemUser);
    });

    it('rejects shard insert while parent NotetakerSession is still Preparing', async () => {
        const shard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({ Status: 'Preparing', DisclosurePostedAt: null, DisclosureMethod: null }),
        });
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain("Preparing");
    });

    it('rejects shard insert while parent NotetakerSession is Cancelled', async () => {
        const shard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({ Status: 'Cancelled' }),
        });
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain("Cancelled");
    });

    it('rejects shard insert when parent NotetakerSession has missing disclosure fields', async () => {
        const shard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({ Status: 'Recording', DisclosurePostedAt: null }),
        });
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain('Mandatory disclosure');
    });

    it('rejects offline mobile shard whose RecordedAt precedes parent DisclosurePostedAt', async () => {
        const shard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({
                Status: 'Recording',
                DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                DisclosurePostedAt: new Date('2026-12-04T12:05:00.000Z'),
            }),
            recordedAt: new Date('2026-12-04T12:04:59.000Z'),
        });
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain('cannot precede');
    });

    it('enforces organization allowedDisclosureMethods and maxShardBytes strictly from NotetakerType policy (ignoring session ConfigurationJSON)', async () => {
        const refusal = ValidateNotetakerRecordingShardAgainstSession({
            shardBytes: SAMPLE_BYTES.byteLength,
            shardDataBase64: SAMPLE_BASE64,
            shardRecordedAt: new Date('2026-12-04T12:00:10.000Z'),
            parentSession: buildMockParentSession({
                DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                // User-writable session ConfigurationJSON tries to widen allowed methods — MUST be ignored!
                ConfigurationJSONObject: {
                    allowedDisclosureMethods: ['Spoken Notice Confirmed By Owner'],
                    maxShardBytes: MAX_NOTETAKER_RECORDING_SHARD_BYTES,
                },
            }),
            notetakerTypeConfig: {
                allowedDisclosureMethods: ['Posted To Meeting', 'Calendar Invite Notice'],
            },
            contextUser: ownerUser,
            isSystemUser: false,
        });
        expect(refusal).toContain('disallowed by organization policy');

        // Also verify full entity Save() loads NotetakerType org policy and refuses session-level override
        const shardOverridingPolicy = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({
                DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                ConfigurationJSONObject: {
                    allowedDisclosureMethods: ['Spoken Notice Confirmed By Owner'],
                    maxShardBytes: MAX_NOTETAKER_RECORDING_SHARD_BYTES,
                },
            }),
            notetakerTypeConfig: {
                allowedDisclosureMethods: ['Posted To Meeting'],
                maxShardBytes: 8,
            },
        });
        expect(await shardOverridingPolicy.Save()).toBe(false);
        expect(shardOverridingPolicy.LatestResult?.Message).toContain('disallowed by organization policy');

        // Verify NotetakerType maxShardBytes is enforced even when DisclosureMethod is permitted
        const shardOverTypeMax = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession({
                DisclosureMethod: 'Posted To Meeting',
                ConfigurationJSONObject: {
                    maxShardBytes: MAX_NOTETAKER_RECORDING_SHARD_BYTES,
                },
            }),
            notetakerTypeConfig: {
                allowedDisclosureMethods: ['Posted To Meeting'],
                maxShardBytes: 8,
            },
        });
        expect(await shardOverTypeMax.Save()).toBe(false);
        expect(shardOverTypeMax.LatestResult?.Message).toContain('exceeds organization maxShardBytes limit');
    });

    it('rejects shards exceeding the 2 MiB ceiling or mismatched byte length', async () => {
        const tooBig = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
            bytes: MAX_NOTETAKER_RECORDING_SHARD_BYTES + 1,
        });
        expect(await tooBig.Save()).toBe(false);
        expect(tooBig.LatestResult?.Message).toContain('2 MiB');

        const mismatch = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
            bytes: SAMPLE_BYTES.byteLength + 10,
        });
        expect(await mismatch.Save()).toBe(false);
        expect(mismatch.LatestResult?.Message).toContain('does not match decoded Data length');
    });

    it('rejects shard upload from a non-owner user and allows disclosed owner/system uploads', async () => {
        const nonOwner = buildMockShardServer({
            user: otherUser,
            parentSession: buildMockParentSession(),
        });
        expect(await nonOwner.Save()).toBe(false);
        expect(nonOwner.LatestResult?.Message).toContain('Only the owner');

        const ownerOk = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
            recordedAt: new Date('2026-12-04T12:00:00.000Z'),
        });
        expect(await ownerOk.Save()).toBe(true);

        const systemOk = buildMockShardServer({
            user: systemUser,
            parentSession: buildMockParentSession(),
            recordedAt: new Date('2026-12-04T12:00:15.000Z'),
        });
        expect(await systemOk.Save()).toBe(true);
    });

    it('purges all session shards immediately on transcription completion and after failure retry window', async () => {
        const deletedIds: string[] = [];
        const makeShard = (id: string) => ({
            ID: id,
            Delete: vi.fn().mockImplementation(async () => {
                deletedIds.push(id);
                return true;
            }),
        });

        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [makeShard('shard-0'), makeShard('shard-1'), makeShard('shard-2')],
            }),
        } as unknown as RunView);

        const session = {
            ID: SESSION_ID,
            Status: 'Failed',
            ShardsPurgedAt: null as Date | null,
            FailedShardRetentionUntil: null as Date | null,
            Save: vi.fn().mockResolvedValue(true),
        };

        // Failure path: sets explicit 24h retry retention window before janitor purge
        const failedAt = new Date('2026-12-04T12:00:00.000Z');
        session.FailedShardRetentionUntil = ComputeFailedShardRetentionUntil(failedAt);
        expect(session.FailedShardRetentionUntil.getTime() - failedAt.getTime()).toBe(
            DEFAULT_FAILED_SHARD_RETRY_HOURS * 60 * 60 * 1000
        );

        // Once transcription succeeds OR retry retention expires, purge deletes every shard and stamps ShardsPurgedAt
        const purgeTime = new Date('2026-12-05T12:01:00.000Z');
        const res = await PurgeNotetakerSessionShards(
            {} as IMetadataProvider,
            session as unknown as MJNotetakerSessionEntity,
            systemUser,
            purgeTime
        );
        expect(res.PurgedShardCount).toBe(3);
        expect(deletedIds).toEqual(['shard-0', 'shard-1', 'shard-2']);
        expect(session.ShardsPurgedAt).toEqual(purgeTime);
        expect(session.Save).toHaveBeenCalledTimes(1);
    });

    it('F24: refuses shard save fail-closed when ContextCurrentUser is missing (never treats null user as System)', async () => {
        const directRefusal = ValidateNotetakerRecordingShardAgainstSession({
            shardBytes: SAMPLE_BYTES.byteLength,
            shardDataBase64: SAMPLE_BASE64,
            shardRecordedAt: new Date('2026-12-04T12:00:05.000Z'),
            parentSession: buildMockParentSession(),
            contextUser: null,
            isSystemUser: false,
        });
        expect(directRefusal).toContain('Authenticated user context');

        const shard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
        });
        shard.ContextCurrentUser = undefined as unknown as UserInfo;
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain('Authenticated user context');
    });

    it('F24: enforces shard guard regardless of provider ProviderType (not limited to Database)', async () => {
        const shard = buildMockShardServer({
            user: otherUser,
            parentSession: buildMockParentSession(),
        });
        const nonDbProvider = {
            ProviderType: 'Network',
            Entities: [],
            Roles: [],
            GetEntityObject: vi.fn().mockResolvedValue({
                ...buildMockParentSession(),
                Load: vi.fn().mockResolvedValue(true),
            }),
        };
        Object.defineProperty(shard, 'ProviderToUse', { get: () => nonDbProvider, configurable: true });
        expect(await shard.Save()).toBe(false);
        expect(shard.LatestResult?.Message).toContain('Only the owner');
    });

    it('validates Data byte length against decoded base64 bytes rather than base64 string length', () => {
        const validShard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
            bytes: SAMPLE_BYTES.byteLength,
            dataBase64: SAMPLE_BASE64,
        });
        const validResult = validShard.Validate();
        expect(validResult.Success).toBe(true);
        expect(validResult.Errors).toHaveLength(0);

        const mismatchedShard = buildMockShardServer({
            user: ownerUser,
            parentSession: buildMockParentSession(),
            bytes: SAMPLE_BASE64.length, // base64 string length !== decoded byte length
            dataBase64: SAMPLE_BASE64,
        });
        const mismatchedResult = mismatchedShard.Validate();
        expect(mismatchedResult.Success).toBe(false);
        expect(mismatchedResult.Errors.some((e) => e.Source === 'Bytes')).toBe(true);

        // Verify the base generated MJNotetakerRecordingShardEntity (used on client + server)
        // also checks decoded byte length cleanly via ValidateDataLengthMatchesBytes.
        const baseEntityInfo = new EntityInfo({
            ID: 'e0000000-0000-0000-0000-000000000099',
            Name: 'MJ: Notetaker Recording Shards',
            BaseTable: 'NotetakerRecordingShard',
            BaseView: 'vwNotetakerRecordingShards',
            SchemaName: '__mj',
            Fields: [
                { Name: 'ID', IsPrimaryKey: true, Type: 'uniqueidentifier', AllowUpdateAPI: false },
                { Name: 'Bytes', Type: 'int', AllowUpdateAPI: true },
                { Name: 'Data', Type: 'varbinary', AllowUpdateAPI: true },
                { Name: 'ShardIndex', Type: 'int', AllowUpdateAPI: true },
                { Name: 'StartSample', Type: 'bigint', AllowUpdateAPI: true },
                { Name: 'SampleCount', Type: 'int', AllowUpdateAPI: true },
            ],
        });
        const baseValid = new MJNotetakerRecordingShardEntity(baseEntityInfo);
        baseValid.Bytes = SAMPLE_BYTES.byteLength;
        baseValid.Data = SAMPLE_BASE64;
        baseValid.ShardIndex = 0;
        baseValid.StartSample = 0;
        baseValid.SampleCount = 100;
        expect(baseValid.Validate().Success).toBe(true);

        const baseMismatch = new MJNotetakerRecordingShardEntity(baseEntityInfo);
        baseMismatch.Bytes = SAMPLE_BASE64.length;
        baseMismatch.Data = SAMPLE_BASE64;
        baseMismatch.ShardIndex = 0;
        baseMismatch.StartSample = 0;
        baseMismatch.SampleCount = 100;
        const baseMismatchResult = baseMismatch.Validate();
        expect(baseMismatchResult.Success).toBe(false);
        expect(baseMismatchResult.Errors.some((e) => e.Source === 'Bytes')).toBe(true);
    });
});
