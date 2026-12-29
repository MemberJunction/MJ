/**
 * @fileoverview Cross-database (SQL Server + PostgreSQL) security integration checks for
 * Notetaker entity-server guards and Remote Operations (`notetaker-security`, IT230; F23, F24).
 *
 * Proves on BOTH real SQL Server and real PostgreSQL built from migrations:
 * - `NT1`: Direct CRUD boundary (`ServerOperationScopeManager.Instance.RunInClientCrudBoundary`)
 *   refuses non-System client create setting `OwnerUserID`/`VisibilityScope`/`Status='Recording'`,
 *   refuses non-System client update transitioning `Status` past `'Preparing'` or mutating
 *   `OwnerUserID`/`AudioRetentionPolicy`/`VisibilityScope`, refuses System status transitions past
 *   `'Preparing'` inside a direct client CRUD boundary, and allows owner cancellation (`Cancelled`).
 * - `NT2`: `MJNotetakerRecordingShardEntityServer` fails closed when user context is missing and
 *   refuses shard writes against a `'Preparing'` session lacking disclosure.
 * - `NT3`: `Notetaker.StartSession` and `Notetaker.IngestShard` Remote Operations succeed end-to-end
 *   under authenticated user context (ignoring spoofed `OwnerUserID` in client payloads) while
 *   refusing non-owner shard ingestion with `UNAUTHORIZED`.
 */
import {
    DatabaseProviderBase,
    ServerOperationScopeManager,
    UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import type {
    MJNotetakerRecordingShardEntity,
    MJNotetakerSessionEntity,
    MJNotetakerTypeEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import {
    LoadNotetakerRemoteOperations,
    NotetakerIngestShardOperation,
    NotetakerStartSessionOperation,
    StandardNotetaker,
} from '@memberjunction/ai-agents';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import { UserCache } from '@memberjunction/generic-database-provider';
import { BytesToBase64, EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import { Assert, IntegrationCheckRegistry } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
    type SecurityCleanupFn,
} from './canon-wave2-security.fixtures';

LoadNotetakerRemoteOperations();
void StandardNotetaker;

const BUNDLE = 'notetaker-security';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'System user must be available for notetaker-security integration check');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const roleTable = QuoteTable(ctx, 'Role');
    const idCol = QuoteIdent(ctx, 'ID');
    const nameCol = QuoteIdent(ctx, 'Name');
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${idCol} AS ${idCol} FROM ${roleTable} WHERE LOWER(${nameCol}) = LOWER('${EscapeSQLString(roleName)}')`
    );
    Assert(rows.length > 0, `Standard role '${roleName}' must exist in database`);
    return rows[0].ID;
}

async function createTempUserWithRoles(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    opts: { tag: string; label: string; userType: MJUserEntity['Type']; roleNames: readonly string[] }
): Promise<UserInfo> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', systemUser);
    userRec.NewRecord();
    userRec.Name = `nt-${opts.label}-${opts.tag}`.slice(0, 100);
    userRec.FirstName = 'NT';
    userRec.LastName = opts.label;
    userRec.Email = `nt-${opts.label}-${opts.tag}@integration.test`.toLowerCase();
    userRec.Type = opts.userType;
    userRec.IsActive = true;
    Assert(
        await userRec.Save(),
        `Failed creating temp user '${opts.label}': ${userRec.LatestResult?.CompleteMessage}`
    );

    const roleIds: string[] = [];
    for (const roleName of opts.roleNames) {
        const roleId = await lookupRoleIdByName(ctx, roleName);
        roleIds.push(roleId);
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', systemUser);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(
            await ur.Save(),
            `Failed assigning role '${roleName}' to '${opts.label}': ${ur.LatestResult?.CompleteMessage}`
        );
    }

    cleanups.push(async () => {
        const safeUserId = EscapeSQLString(userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerRecordingShard')} WHERE ${QuoteIdent(ctx, 'NotetakerSessionID')} IN (` +
                `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'OwnerUserID')} = '${safeUserId}')`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerSessionParticipant')} WHERE ${QuoteIdent(ctx, 'NotetakerSessionID')} IN (` +
                `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'OwnerUserID')} = '${safeUserId}')`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'OwnerUserID')} = '${safeUserId}'`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`
        );
    });

    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
    Assert(loaded != null, `Temp user '${opts.label}' missing from UserCache after refresh`);
    Assert(loaded!.UserRoles.length >= roleIds.length, `Temp user '${opts.label}' missing expected roles`);
    return loaded!;
}

async function createTempNotetakerType(
    ctx: IntegrationCheckContext,
    systemUser: UserInfo,
    cleanups: SecurityCleanupFn[],
    tag: string
): Promise<MJNotetakerTypeEntity> {
    const ntType = await ctx.Provider.GetEntityObject<MJNotetakerTypeEntity>('MJ: Notetaker Types', systemUser);
    ntType.NewRecord();
    ntType.Code = `NTIT_${tag}`.slice(0, 50);
    ntType.Name = `Notetaker IT ${tag}`.slice(0, 100);
    ntType.DriverClass = 'StandardNotetaker';
    ntType.IsActive = true;
    Assert(await ntType.Save(), `Failed creating temp NotetakerType: ${ntType.LatestResult?.CompleteMessage}`);

    cleanups.push(async () => {
        const safeId = EscapeSQLString(ntType.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerRecordingShard')} WHERE ${QuoteIdent(ctx, 'NotetakerSessionID')} IN (` +
                `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'NotetakerTypeID')} = '${safeId}')`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerSessionParticipant')} WHERE ${QuoteIdent(ctx, 'NotetakerSessionID')} IN (` +
                `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'NotetakerTypeID')} = '${safeId}')`
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerSession')} WHERE ${QuoteIdent(ctx, 'NotetakerTypeID')} = '${safeId}'`
        );
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Notetaker Types', ntType.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'NotetakerType')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeId}'`
        );
    });
    return ntType;
}

async function runCleanups(cleanups: SecurityCleanupFn[], ctx: IntegrationCheckContext): Promise<void> {
    for (let i = cleanups.length - 1; i >= 0; i--) {
        try {
            await cleanups[i]();
        } catch (err) {
            console.warn(
                `[${BUNDLE}] teardown step ${i} failed:`,
                err instanceof Error ? err.message : String(err)
            );
        }
    }
    try {
        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    } catch (err) {
        console.warn(
            `[${BUNDLE}] UserCache.Refresh failed during teardown:`,
            err instanceof Error ? err.message : String(err)
        );
    }
}

/**
 * NT1: Real DB proof of `MJNotetakerSessionEntityServer` CRUD boundary guards (F23/F24).
 */
async function checkSessionCrudGuards(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const tag = `${Date.now().toString(36)}s`;
    const systemUser = await resolveSystemUser(ctx);

    try {
        const alice = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'alice',
            userType: 'User',
            roleNames: ['UI'],
        });
        const ntType = await createTempNotetakerType(ctx, systemUser, cleanups, tag);

        // Seed a Preparing session owned by Alice under System authority
        const seeded = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', systemUser);
        seeded.NewRecord();
        seeded.OwnerUserID = alice.ID;
        seeded.NotetakerTypeID = ntType.ID;
        seeded.CaptureSurface = 'Desktop';
        seeded.Status = 'Preparing';
        seeded.Title = 'NT1 Seeded Session';
        Assert(await seeded.Save(), `NT1: failed seeding Preparing session: ${seeded.LatestResult?.CompleteMessage}`);
        const sessionId = seeded.ID;

        await ServerOperationScopeManager.Instance.RunInClientCrudBoundary(async () => {
            // 1. Non-System client create setting OwnerUserID / VisibilityScope / Status='Recording' MUST be refused
            const clientCreate = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                alice
            );
            clientCreate.NewRecord();
            clientCreate.OwnerUserID = alice.ID;
            clientCreate.NotetakerTypeID = ntType.ID;
            clientCreate.VisibilityScope = 'Shared';
            clientCreate.Status = 'Recording';
            const createOk = await clientCreate.Save();
            Assert(!createOk, 'NT1: non-System client create with server-managed fields/Recording must be refused');

            // 2. Non-System client update transitioning Status past Preparing MUST be refused
            const statusProbe = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                alice
            );
            Assert(await statusProbe.Load(sessionId), 'NT1: Alice must load her own Preparing session');
            statusProbe.Status = 'Recording';
            Assert(!(await statusProbe.Save()), 'NT1: non-System client update to Recording must be refused');

            // 3. Non-System client update mutating VisibilityScope / AudioRetentionPolicy MUST be refused
            const scopeProbe = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                alice
            );
            Assert(await scopeProbe.Load(sessionId), 'NT1: Alice reload for VisibilityScope probe');
            scopeProbe.VisibilityScope = 'Shared';
            Assert(!(await scopeProbe.Save()), 'NT1: non-System client update to VisibilityScope must be refused');

            const retentionProbe = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                alice
            );
            Assert(await retentionProbe.Load(sessionId), 'NT1: Alice reload for AudioRetentionPolicy probe');
            retentionProbe.AudioRetentionPolicy = 'Retain Temporarily';
            Assert(
                !(await retentionProbe.Save()),
                'NT1: non-System client update to AudioRetentionPolicy must be refused'
            );

            // 4. Even System inside direct client CRUD boundary CANNOT transition Status past Preparing without a Remote Operation
            const sysCrudProbe = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                systemUser
            );
            Assert(await sysCrudProbe.Load(sessionId), 'NT1: System reload for CRUD boundary probe');
            sysCrudProbe.Status = 'Recording';
            Assert(
                !(await sysCrudProbe.Save()),
                'NT1: direct client CRUD boundary must refuse transition past Preparing even as System'
            );

            // 5. Positive control: non-System owner CAN cancel a Preparing session via CRUD
            const cancelUpdate = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
                'MJ: Notetaker Sessions',
                alice
            );
            Assert(await cancelUpdate.Load(sessionId), 'NT1: Alice reload for Cancelled positive control');
            cancelUpdate.Status = 'Cancelled';
            Assert(
                await cancelUpdate.Save(),
                `NT1: Alice cancelling her own Preparing session must succeed: ${cancelUpdate.LatestResult?.CompleteMessage}`
            );
        });
    } finally {
        await runCleanups(cleanups, ctx);
    }
}

/**
 * NT2: Real DB proof of `MJNotetakerRecordingShardEntityServer` fail-closed guards (F24).
 */
async function checkShardEntityServerGuards(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const tag = `${Date.now().toString(36)}h`;
    const systemUser = await resolveSystemUser(ctx);

    try {
        const alice = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'alice',
            userType: 'User',
            roleNames: ['UI'],
        });
        const ntType = await createTempNotetakerType(ctx, systemUser, cleanups, tag);

        const seeded = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', systemUser);
        seeded.NewRecord();
        seeded.OwnerUserID = alice.ID;
        seeded.NotetakerTypeID = ntType.ID;
        seeded.CaptureSurface = 'Desktop';
        seeded.Status = 'Preparing';
        seeded.Title = 'NT2 Preparing Session';
        Assert(await seeded.Save(), `NT2: failed seeding session: ${seeded.LatestResult?.CompleteMessage}`);

        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3, 4])],
        });

        // 1. Shard save with missing user context MUST fail closed (never treated as System)
        const noUserShard = await ctx.Provider.GetEntityObject<MJNotetakerRecordingShardEntity>(
            'MJ: Notetaker Recording Shards',
            undefined
        );
        noUserShard.NewRecord();
        Object.defineProperty(noUserShard, 'ActiveUser', { get: () => undefined, configurable: true });
        noUserShard.NotetakerSessionID = seeded.ID;
        noUserShard.AudioChannel = 'Mic';
        noUserShard.ShardIndex = 0;
        noUserShard.StartSample = 0;
        noUserShard.SampleCount = 960;
        noUserShard.Bytes = shardBytes.byteLength;
        noUserShard.Sha256 = 'a'.repeat(64);
        noUserShard.Data = BytesToBase64(shardBytes);
        noUserShard.RecordedAt = new Date();
        Assert(!(await noUserShard.Save()), 'NT2: recording shard save with missing user context must fail closed');

        // 2. Shard save against a Preparing session without disclosure MUST fail closed
        const preDisclosureShard = await ctx.Provider.GetEntityObject<MJNotetakerRecordingShardEntity>(
            'MJ: Notetaker Recording Shards',
            alice
        );
        preDisclosureShard.NewRecord();
        preDisclosureShard.NotetakerSessionID = seeded.ID;
        preDisclosureShard.AudioChannel = 'Mic';
        preDisclosureShard.ShardIndex = 0;
        preDisclosureShard.StartSample = 0;
        preDisclosureShard.SampleCount = 960;
        preDisclosureShard.Bytes = shardBytes.byteLength;
        preDisclosureShard.Sha256 = 'b'.repeat(64);
        preDisclosureShard.Data = BytesToBase64(shardBytes);
        preDisclosureShard.RecordedAt = new Date();
        Assert(
            !(await preDisclosureShard.Save()),
            'NT2: recording shard save against Preparing session without disclosure must fail closed'
        );
    } finally {
        await runCleanups(cleanups, ctx);
    }
}

/**
 * NT3: Real DB proof of `Notetaker.StartSession` & `Notetaker.IngestShard` Remote Operations (F23).
 */
async function checkNotetakerRemoteOperations(ctx: IntegrationCheckContext): Promise<void> {
    const cleanups: SecurityCleanupFn[] = [];
    const tag = `${Date.now().toString(36)}r`;
    const systemUser = await resolveSystemUser(ctx);

    try {
        const alice = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'alice',
            userType: 'User',
            roleNames: ['UI'],
        });
        const bob = await createTempUserWithRoles(ctx, systemUser, cleanups, {
            tag,
            label: 'bob',
            userType: 'User',
            roleNames: ['UI'],
        });
        const ntType = await createTempNotetakerType(ctx, systemUser, cleanups, tag);

        const nowIso = new Date().toISOString();
        const startOp = new NotetakerStartSessionOperation();
        const startInputWithSpoofedOwner = {
            Title: 'NT3 RemoteOp Session',
            NotetakerTypeID: ntType.ID,
            CaptureSurface: 'Desktop' as const,
            DisclosureMethod: 'Posted To Meeting' as const,
            DisclosureNoticeText: 'Recording for meeting notes.',
            DisclosurePostedAt: nowIso,
            OwnerUserID: bob.ID,
        };
        const startRes = await startOp.Execute(startInputWithSpoofedOwner, {
            provider: ctx.Provider,
            user: alice,
        });
        Assert(
            startRes.Success && startRes.Output != null,
            `NT3: Notetaker.StartSession failed: ${startRes.ErrorMessage ?? startRes.ResultCode}`
        );
        Assert(
            UUIDsEqual(startRes.Output!.OwnerUserID, alice.ID),
            `NT3: StartSession must derive OwnerUserID from contextUser (${alice.ID}), got ${startRes.Output!.OwnerUserID}`
        );
        Assert(
            startRes.Output!.Status === 'Recording',
            `NT3: StartSession must transition session to Recording, got ${startRes.Output!.Status}`
        );

        // Verify persisted DB state directly
        const verified = await ctx.Provider.GetEntityObject<MJNotetakerSessionEntity>(
            'MJ: Notetaker Sessions',
            systemUser
        );
        Assert(await verified.Load(startRes.Output!.SessionID), 'NT3: persisted session must exist in DB');
        Assert(UUIDsEqual(verified.OwnerUserID, alice.ID), 'NT3: DB OwnerUserID must equal Alice');
        Assert(verified.Status === 'Recording', 'NT3: DB Status must be Recording');

        // Ingest a valid MJOPUS1 shard as Alice -> succeeds
        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([9, 8, 7, 6])],
        });
        const ingestOp = new NotetakerIngestShardOperation();
        const ingestRes = await ingestOp.Execute(
            {
                SessionID: startRes.Output!.SessionID,
                AudioChannel: 'Mic',
                ShardDataBase64: BytesToBase64(shardBytes),
                RecordedAt: nowIso,
            },
            { provider: ctx.Provider, user: alice }
        );
        Assert(
            ingestRes.Success && ingestRes.Output != null && Boolean(ingestRes.Output.ShardID),
            `NT3: Notetaker.IngestShard as owner Alice failed: ${ingestRes.ErrorMessage ?? ingestRes.ResultCode}`
        );

        // Non-owner Bob MUST be refused with UNAUTHORIZED
        const bobRes = await ingestOp.Execute(
            {
                SessionID: startRes.Output!.SessionID,
                AudioChannel: 'Mic',
                ShardDataBase64: BytesToBase64(shardBytes),
                RecordedAt: nowIso,
            },
            { provider: ctx.Provider, user: bob }
        );
        Assert(
            !bobRes.Success && bobRes.ResultCode === 'UNAUTHORIZED',
            `NT3: Notetaker.IngestShard by non-owner Bob must fail with UNAUTHORIZED (got Success=${bobRes.Success}, code=${bobRes.ResultCode})`
        );
    } finally {
        await runCleanups(cleanups, ctx);
    }
}

export const NotetakerSecurityChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE}.NT1`,
        Name: 'Notetaker session CRUD boundary guards (F23/F24) on SQL Server & PostgreSQL',
        Fn: checkSessionCrudGuards,
    },
    {
        Id: `${BUNDLE}.NT2`,
        Name: 'Notetaker recording shard fail-closed entity server guards (F24) on SQL Server & PostgreSQL',
        Fn: checkShardEntityServerGuards,
    },
    {
        Id: `${BUNDLE}.NT3`,
        Name: 'Notetaker.StartSession & Notetaker.IngestShard Remote Operations end-to-end (F23) on SQL Server & PostgreSQL',
        Fn: checkNotetakerRemoteOperations,
    },
];

for (const check of NotetakerSecurityChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
