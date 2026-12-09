/**
 * Fixture seeding, cleanup, and SQL Server no-VIEW-DEFINITION probe helpers for
 * `rls-ownership-triggers-hardening.helpers.ts`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import sql from 'mssql';
import { BuildRLSSessionStamp, RLSSessionContext, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRunEntity,
    MJAgentChannelEntity,
    MJAgentChannelParticipantEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJNotetakerSessionEntity,
    MJTranscriptEntity,
} from '@memberjunction/core-entities';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { EscapeSQLString } from '@memberjunction/global';
import {
    BuildFoldedPostgreSQLBeginAndStampSQL,
    PostgreSQLDataProvider,
    PostgreSQLProviderConfigData,
} from '@memberjunction/postgresql-dataprovider';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { Assert } from '@memberjunction/testing-integration';
import { AssertRLSBlockOrTriggerRejection, AssertSpecificDBRejection, PurgeSoftDeletedTestConversations } from './rls-test-assertions.helpers.js';

export async function SeedOwnedConversation(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    environmentId: string,
    name: string
): Promise<MJConversationEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const c = await admin.GetEntityObject<MJConversationEntity>('MJ: Conversations', sysUser);
            c.NewRecord();
            c.UserID = ownerUserId;
            c.Name = name;
            c.EnvironmentID = environmentId;
            c.IsArchived = false;
            c.IsPinned = false;
            c.IsResolved = false;
            c.Status = 'Available';
            Assert(await c.Save(), `Seed ${name} failed: ${c.LatestResult?.CompleteMessage ?? ''}`);
            return c;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

export async function SeedOwnedConversationDetailId(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUser: UserInfo,
    conversationId: string,
    message: string
): Promise<string> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const d = await admin.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', ownerUser);
            d.NewRecord();
            d.ConversationID = conversationId;
            d.UserID = ownerUser.ID;
            d.Role = 'User';
            d.Message = message;
            d.HiddenToUser = false;
            d.IsPinned = false;
            d.OriginalMessageChanged = false;
            Assert(
                await RLSSessionContext.Instance.RunWithUser(ownerUser, () => d.Save()),
                `Seed ${message} failed: ${d.LatestResult?.CompleteMessage ?? ''}`
            );
            return d.ID;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

export async function SeedOwnedAgentRun(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    agentId: string,
    conversationId: string,
    runName: string
): Promise<MJAIAgentRunEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const r = await admin.GetEntityObject<MJAIAgentRunEntity>('MJ: AI Agent Runs', sysUser);
            r.NewRecord();
            r.AgentID = agentId;
            r.UserID = ownerUserId;
            r.ConversationID = conversationId;
            r.Status = 'Completed';
            r.StartedAt = new Date();
            r.RunName = runName;
            Assert(await r.Save(), `Seed ${runName} failed: ${r.LatestResult?.CompleteMessage ?? ''}`);
            return r;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

export async function SeedNotetakerTranscriptFixture(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    tag: string
): Promise<{ t1: MJTranscriptEntity; t2: MJTranscriptEntity; ns: MJNotetakerSessionEntity }> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const ntTypes = await admin.RunView<{ ID: string }>(
                { EntityName: 'MJ: Notetaker Types', Fields: ['ID'], MaxRows: 1, ResultType: 'simple' },
                sysUser
            );
            Assert(ntTypes.Success && ntTypes.Results.length > 0, 'PT4 F1: requires at least one MJ: Notetaker Types row');

            const t1 = await SeedOwnedTranscript(admin, sysUser, ownerUserId, `PT220_F1_T1_${tag}`);
            const t2 = await SeedOwnedTranscript(admin, sysUser, ownerUserId, `PT220_F1_T2_${tag}`);

            const ns = await admin.GetEntityObject<MJNotetakerSessionEntity>('MJ: Notetaker Sessions', sysUser);
            ns.NewRecord();
            ns.OwnerUserID = ownerUserId;
            ns.NotetakerTypeID = ntTypes.Results[0].ID;
            ns.Title = `PT220_F1_NS_${tag}`;
            ns.TranscriptID = t1.ID;
            ns.Status = 'Completed';
            ns.CaptureSurface = 'Import';
            ns.DisclosureMethod = 'Calendar Invite Notice';
            ns.DisclosurePostedAt = new Date();
            ns.VisibilityScope = 'Private';
            ns.AudioRetentionPolicy = 'Delete After Transcription';
            Assert(await ns.Save(), `Seed ns failed: ${ns.LatestResult?.CompleteMessage ?? ''}`);

            return { t1, t2, ns };
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

export async function SeedOwnedTranscript(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    ownerUserId: string,
    title: string
): Promise<MJTranscriptEntity> {
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        return await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const t = await admin.GetEntityObject<MJTranscriptEntity>('MJ: Transcripts', sysUser);
            t.NewRecord();
            t.OwnerUserID = ownerUserId;
            t.Title = title;
            t.SourceKind = 'FileUpload';
            t.Status = 'Ready';
            t.VisibilityScope = 'Private';
            t.SegmentCount = 0;
            t.WordCount = 0;
            Assert(await t.Save(), `Seed ${title} failed: ${t.LatestResult?.CompleteMessage ?? ''}`);
            return t;
        });
    } finally {
        admin.EnableRLSSessionStamping = prev;
    }
}

export async function CleanupF1Fixture(
    admin: GenericDatabaseProvider,
    sysUser: UserInfo,
    isPG: boolean,
    coreSchema: string,
    convId: string,
    detailId: string,
    runId: string,
    crossParentRunId: string,
    nsId: string,
    t1Id: string,
    t2Id: string,
    tOtherUserId: string
): Promise<void> {
    const statements = [
        isPG ? `DELETE FROM "${coreSchema}"."NotetakerSession" WHERE "ID" = '${nsId}'::uuid` : `DELETE FROM [${coreSchema}].[NotetakerSession] WHERE [ID] = '${nsId}'`,
        isPG
            ? `DELETE FROM "${coreSchema}"."Transcript" WHERE "ID" IN ('${t1Id}'::uuid, '${t2Id}'::uuid, '${tOtherUserId}'::uuid)`
            : `DELETE FROM [${coreSchema}].[Transcript] WHERE [ID] IN ('${t1Id}', '${t2Id}', '${tOtherUserId}')`,
        isPG
            ? `DELETE FROM "${coreSchema}"."AIAgentRun" WHERE "ID" IN ('${runId}'::uuid, '${crossParentRunId}'::uuid)`
            : `DELETE FROM [${coreSchema}].[AIAgentRun] WHERE [ID] IN ('${runId}', '${crossParentRunId}')`,
        isPG ? `DELETE FROM "${coreSchema}"."ConversationDetail" WHERE "ID" = '${detailId}'::uuid` : `DELETE FROM [${coreSchema}].[ConversationDetail] WHERE [ID] = '${detailId}'`,
        isPG ? `DELETE FROM "${coreSchema}"."Conversation" WHERE "ID" = '${convId}'::uuid` : `DELETE FROM [${coreSchema}].[Conversation] WHERE [ID] = '${convId}'`,
    ];
    const prevStamp = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            for (const stmt of statements) {
                await admin
                    .ExecuteSQL(stmt, undefined, { description: 'PT4 F1 cleanup', isMutation: true, ignoreLogging: true }, sysUser)
                    .catch(() => undefined);
            }
        });
    } finally {
        admin.EnableRLSSessionStamping = prevStamp;
    }
}

export async function VerifySQLServerNoViewDefinitionStillEnforced(
    admin: SQLServerDataProvider,
    coreSchema: string,
    convId: string,
    userA: UserInfo,
    tag: string
): Promise<void> {
    const adminPool = admin.ConfigData.ConnectionPool;
    const noVdLogin = `mj_pt220_novd_${tag}`;
    const execOnlyLogin = `mj_pt220_exec_${tag}`;
    const noVdPwd = `NoVd#${randomBytes(6).toString('hex')}!`;
    let noVdPool: sql.ConnectionPool | undefined;
    let execOnlyPool: sql.ConnectionPool | undefined;

    try {
        await adminPool.request().query(`CREATE LOGIN [${noVdLogin}] WITH PASSWORD = N'${EscapeSQLString(noVdPwd)}', CHECK_POLICY = OFF`);
        await adminPool.request().query(`CREATE USER [${noVdLogin}] FOR LOGIN [${noVdLogin}]`);
        // Deliberately NO VIEW DEFINITION grant on schema or database!
        await adminPool.request().query(`GRANT SELECT, UPDATE ON [${coreSchema}].[Conversation] TO [${noVdLogin}]`);

        // Second cdp_UI-style login with ONLY EXECUTE ON spDeleteConversation (zero direct table grants, zero VIEW DEFINITION)
        await adminPool.request().query(`CREATE LOGIN [${execOnlyLogin}] WITH PASSWORD = N'${EscapeSQLString(noVdPwd)}', CHECK_POLICY = OFF`);
        await adminPool.request().query(`CREATE USER [${execOnlyLogin}] FOR LOGIN [${execOnlyLogin}]`);
        await adminPool.request().query(`GRANT EXECUTE ON [${coreSchema}].[spDeleteConversation] TO [${execOnlyLogin}]`);

        const poolCfg = (adminPool as sql.ConnectionPool & { config: sql.config }).config;
        noVdPool = await new sql.ConnectionPool({
            ...poolCfg,
            user: noVdLogin,
            password: noVdPwd,
            pool: { max: 1, min: 1, idleTimeoutMillis: 15000 },
        }).connect();
        execOnlyPool = await new sql.ConnectionPool({
            ...poolCfg,
            user: execOnlyLogin,
            password: noVdPwd,
            pool: { max: 1, min: 1, idleTimeoutMillis: 15000 },
        }).connect();

        const roleIds = (userA.UserRoles ?? []).map(r => r.RoleID.toLowerCase()).join(',');
        const fakeNewId = randomUUID();
        let errCaught: unknown = null;
        try {
            await noVdPool
                .request()
                .input('uid', sql.NVarChar(4000), userA.ID.toLowerCase())
                .input('rids', sql.NVarChar(4000), roleIds)
                .input('cid', sql.UniqueIdentifier, convId)
                .input('newId', sql.UniqueIdentifier, fakeNewId)
                .query(
                    `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
                     EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
                     EXEC sys.sp_set_session_context @key = N'mj.is_anonymous', @value = N'0';
                     UPDATE [${coreSchema}].[Conversation] SET [ID] = @newId WHERE [ID] = @cid;`
                );
        } catch (err) {
            errCaught = err;
        }
        AssertSpecificDBRejection(
            errCaught,
            false,
            'Primary key column ID on Conversation cannot be modified',
            'PT4 F3 SQL Server least-privilege login without VIEW DEFINITION'
        );

        // SF1: Verify pure EXECUTE-only (cdp_UI-style) login with zero direct table grants and zero VIEW DEFINITION
        // can successfully soft-delete its own conversation via spDeleteConversation (fn_mj_rls_trigger_object_id).
        const execRes = await execOnlyPool
            .request()
            .input('uid', sql.NVarChar(4000), userA.ID.toLowerCase())
            .input('rids', sql.NVarChar(4000), roleIds)
            .input('cid', sql.UniqueIdentifier, convId)
            .query<{ ID: string | null }>(
                `EXEC sys.sp_set_session_context @key = N'mj.user_id', @value = @uid;
                 EXEC sys.sp_set_session_context @key = N'mj.role_ids', @value = @rids;
                 EXEC sys.sp_set_session_context @key = N'mj.is_anonymous', @value = N'0';
                 EXEC [${coreSchema}].[spDeleteConversation] @ID = @cid;`
            );
        Assert(
            Boolean(execRes.recordset?.[0]?.ID),
            'PT4 SF1 SQL Server EXECUTE-only (cdp_UI-style) login without direct table grants or VIEW DEFINITION must soft-delete own Conversation via spDeleteConversation'
        );
    } finally {
        if (noVdPool) await noVdPool.close().catch(() => undefined);
        if (execOnlyPool) await execOnlyPool.close().catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${noVdLogin}') DROP USER [${noVdLogin}]`).catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${noVdLogin}') DROP LOGIN [${noVdLogin}]`).catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.database_principals WHERE name = N'${execOnlyLogin}') DROP USER [${execOnlyLogin}]`).catch(() => undefined);
        await adminPool.request().query(`IF EXISTS (SELECT 1 FROM sys.server_principals WHERE name = N'${execOnlyLogin}') DROP LOGIN [${execOnlyLogin}]`).catch(() => undefined);
    }
}

/**
 * Verifies that an Agent Channel (`MJ: Agent Channels`) and its participant row
 * (`MJ: Agent Channel Participants`) are hidden from normal reads when the parent
 * `Conversation` is soft-deleted and reappear when restored.
 */
export async function VerifyAgentChannelSoftDeleteHidden(
    admin: GenericDatabaseProvider,
    svc: GenericDatabaseProvider,
    sysUser: UserInfo,
    userA: UserInfo,
    environmentId: string,
    agentId: string,
    isPG: boolean,
    coreSchema: string,
    tag: string
): Promise<void> {
    let channelId = '';
    let participantId = '';
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const ch = await admin.GetEntityObject<MJAgentChannelEntity>('MJ: Agent Channels', sysUser);
            ch.NewRecord();
            ch.UserID = userA.ID;
            ch.Name = `PT220_SoftDel_Channel_${tag}`;
            ch.EnvironmentID = environmentId;
            ch.IsArchived = false;
            ch.IsPinned = false;
            ch.IsResolved = false;
            ch.Status = 'Available';
            ch.TypeID = '09E7A069-DB29-4329-BB29-4DF8CB998D94';
            ch.Topic = `PT220 SoftDel Topic ${tag}`;
            Assert(await ch.Save(), `Seed AgentChannel failed: ${ch.LatestResult?.CompleteMessage ?? ''}`);
            channelId = ch.ID;

            const part = await admin.GetEntityObject<MJAgentChannelParticipantEntity>('MJ: Agent Channel Participants', sysUser);
            part.NewRecord();
            part.AgentChannelID = channelId;
            part.UserID = userA.ID;
            part.AgentID = agentId;
            Assert(await part.Save(), `Seed AgentChannelParticipant failed: ${part.LatestResult?.CompleteMessage ?? ''}`);
            participantId = part.ID;
        });

        // Positive control: UserA sees both AgentChannel and AgentChannelParticipant while active
        const liveCh = await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.RunView<{ ID: string }>({ EntityName: 'MJ: Agent Channels', ExtraFilter: `ID = '${channelId}'`, Fields: ['ID'], ResultType: 'simple' }, userA)
        );
        Assert(liveCh.Success && liveCh.Results.length === 1, 'PT4 AgentChannel positive control: UserA must see active AgentChannel');

        // Soft-delete the underlying Conversation directly via spDeleteConversation as UserA
        const softDelChSQL = isPG
            ? `SELECT * FROM "${coreSchema}"."spDeleteConversation"('${channelId}'::uuid)`
            : `EXEC [${coreSchema}].[spDeleteConversation] @ID = '${channelId}'`;
        const softDelChRes = await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.ExecuteSQL<{ ID: string | null }>(softDelChSQL, undefined, { description: 'PT4 AgentChannel soft-delete via spDeleteConversation', isMutation: true, ignoreLogging: true }, userA)
        );
        Assert(Boolean(softDelChRes?.[0]?.ID), 'PT4 AgentChannel: spDeleteConversation must soft-delete own channel conversation');

        // Soft-deleted AgentChannel AND its AgentChannelParticipant MUST be hidden from UserA
        const hiddenCh = await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.RunView<{ ID: string }>({ EntityName: 'MJ: Agent Channels', ExtraFilter: `ID = '${channelId}'`, Fields: ['ID'], ResultType: 'simple' }, userA)
        );
        Assert(hiddenCh.Success && hiddenCh.Results.length === 0, 'PT4 SF1: soft-deleted AgentChannel must be hidden from MJ: Agent Channels reads');

        const hiddenPart = await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.RunView<{ ID: string }>({ EntityName: 'MJ: Agent Channel Participants', ExtraFilter: `ID = '${participantId}'`, Fields: ['ID'], ResultType: 'simple' }, userA)
        );
        Assert(hiddenPart.Success && hiddenPart.Results.length === 0, 'PT4 SF1: participants of a soft-deleted AgentChannel must be hidden');

        // Restore as owner -> AgentChannel reappears
        const restoreSQL = isPG
            ? `UPDATE "${coreSchema}"."Conversation" SET "__mj_DeletedAt" = NULL WHERE "ID" = '${channelId}'::uuid`
            : `UPDATE [${coreSchema}].[Conversation] SET [__mj_DeletedAt] = NULL WHERE [ID] = '${channelId}'`;
        await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.ExecuteSQL(restoreSQL, undefined, { description: 'PT4 AgentChannel owner restore', isMutation: true, ignoreLogging: true }, userA)
        );
        const restoredCh = await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.RunView<{ ID: string }>({ EntityName: 'MJ: Agent Channels', ExtraFilter: `ID = '${channelId}'`, Fields: ['ID'], ResultType: 'simple' }, userA)
        );
        Assert(restoredCh.Success && restoredCh.Results.length === 1, 'PT4 SF1: restored AgentChannel must reappear in MJ: Agent Channels reads');
    } finally {
        admin.EnableRLSSessionStamping = prev;
        if (channelId) {
            const idCol = isPG ? `"ID"` : `[ID]`;
            await PurgeSoftDeletedTestConversations(admin, sysUser, isPG, coreSchema, `${idCol} = '${EscapeSQLString(channelId)}'`);
        }
    }
}

/**
 * Verifies:
 * 1. An in-flight `AIAgentRun` (`Status = 'Running'`) attached to a soft-deleted `Conversation`
 *    can still save its completion state (`Status = 'Completed'`) as the owning user, while any
 *    subsequent update to the now-finalized run is rejected.
 * 2. First-binding a detached `AIAgentRun` whose child owner does not match the caller (`UserID IS NULL`)
 *    into a live `Conversation` owned by the caller is rejected (SF2 + 3VL NULL guard).
 */
export async function VerifyAgentRunInFlightAndUnownedFirstBind(
    admin: GenericDatabaseProvider,
    svc: GenericDatabaseProvider,
    sysUser: UserInfo,
    userA: UserInfo,
    softDeletedConvId: string,
    activeOwnedConvId: string,
    agentId: string,
    isPG: boolean,
    coreSchema: string,
    tag: string
): Promise<void> {
    const runningRunId = randomUUID();
    const unownedRunId = randomUUID();
    const prev = admin.EnableRLSSessionStamping;
    admin.EnableRLSSessionStamping = true;
    try {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const insRunning = isPG
                ? `INSERT INTO "${coreSchema}"."AIAgentRun" ("ID", "AgentID", "UserID", "ConversationID", "Status", "StartedAt", "RunName") VALUES ('${runningRunId}'::uuid, '${agentId}'::uuid, '${userA.ID}'::uuid, '${softDeletedConvId}'::uuid, 'Running', NOW(), 'PT220_InFlight_${tag}')`
                : `INSERT INTO [${coreSchema}].[AIAgentRun] ([ID], [AgentID], [UserID], [ConversationID], [Status], [StartedAt], [RunName]) VALUES ('${runningRunId}', '${agentId}', '${userA.ID}', '${softDeletedConvId}', N'Running', GETUTCDATE(), N'PT220_InFlight_${tag}')`;
            await admin.ExecuteSQL(insRunning, undefined, { description: 'PT4 seed in-flight AIAgentRun', isMutation: true, ignoreLogging: true }, sysUser);

            const insUnowned = isPG
                ? `INSERT INTO "${coreSchema}"."AIAgentRun" ("ID", "AgentID", "UserID", "ConversationID", "Status", "StartedAt", "RunName") VALUES ('${unownedRunId}'::uuid, '${agentId}'::uuid, NULL, NULL, 'Completed', NOW(), 'PT220_Unowned_${tag}')`
                : `INSERT INTO [${coreSchema}].[AIAgentRun] ([ID], [AgentID], [UserID], [ConversationID], [Status], [StartedAt], [RunName]) VALUES ('${unownedRunId}', '${agentId}', NULL, NULL, N'Completed', GETUTCDATE(), N'PT220_Unowned_${tag}')`;
            await admin.ExecuteSQL(insUnowned, undefined, { description: 'PT4 seed unowned AIAgentRun', isMutation: true, ignoreLogging: true }, sysUser);
        });

        // 1. In-flight run (Status = 'Running') CAN finalize to 'Completed' even after parent conversation was soft-deleted
        const finalizeSQL = isPG
            ? `UPDATE "${coreSchema}"."AIAgentRun" SET "Status" = 'Completed', "CompletedAt" = NOW() WHERE "ID" = '${runningRunId}'::uuid`
            : `UPDATE [${coreSchema}].[AIAgentRun] SET [Status] = N'Completed', [CompletedAt] = GETUTCDATE() WHERE [ID] = '${runningRunId}'`;
        await RLSSessionContext.Instance.RunWithUser(userA, () =>
            svc.ExecuteSQL(finalizeSQL, undefined, { description: 'PT4 finalize in-flight AIAgentRun on soft-deleted conv', isMutation: true, ignoreLogging: true }, userA)
        );

        // 2. Once finalized ('Completed'), further mutations on that soft-deleted conversation's run MUST be rejected
        const postFinalizeSQL = isPG
            ? `UPDATE "${coreSchema}"."AIAgentRun" SET "RunName" = 'PostFinalizeMut' WHERE "ID" = '${runningRunId}'::uuid`
            : `UPDATE [${coreSchema}].[AIAgentRun] SET [RunName] = N'PostFinalizeMut' WHERE [ID] = '${runningRunId}'`;
        let postFinErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(userA, () =>
                svc.ExecuteSQL(postFinalizeSQL, undefined, { description: 'PT4 post-finalize AIAgentRun update', isMutation: true, ignoreLogging: true }, userA)
            );
        } catch (err) {
            postFinErr = err;
        }
        AssertSpecificDBRejection(
            postFinErr,
            isPG,
            'Cannot write records referencing a soft-deleted Conversation',
            'PT4 SF1 update finalized AIAgentRun on soft-deleted Conversation'
        );

        // 3. SF2 negative control: Caller owns parent Conversation (activeOwnedConvId) but NOT the child AIAgentRun (UserID IS NULL)
        //    Verify raw trigger enforcement under an UPDATE attempt (admin pool with non-bypass role context or service provider)
        const bindUnownedSQL = isPG
            ? `UPDATE "${coreSchema}"."AIAgentRun" SET "ConversationID" = '${activeOwnedConvId}'::uuid WHERE "ID" = '${unownedRunId}'::uuid`
            : `UPDATE [${coreSchema}].[AIAgentRun] SET [ConversationID] = '${activeOwnedConvId}' WHERE [ID] = '${unownedRunId}'`;
        // Under RLS, UserA cannot even update a NULL-UserID row (0 rows affected), so also verify the trigger directly via
        // a non-exempt session where UserA is stamped; if RLS hid the row (0 rows updated), assert ConversationID stayed NULL!
        let bindUnownedErr: unknown = null;
        try {
            await RLSSessionContext.Instance.RunWithUser(userA, () =>
                svc.ExecuteSQL(bindUnownedSQL, undefined, { description: 'PT4 SF2 bind unowned AIAgentRun to owned ConvA', isMutation: true, ignoreLogging: true }, userA)
            );
        } catch (err) {
            bindUnownedErr = err;
        }
        if (bindUnownedErr !== null) {
            AssertSpecificDBRejection(
                bindUnownedErr,
                isPG,
                'ConversationID on AIAgentRun may only be bound to an active Conversation owned by the current user',
                'PT4 SF2 bind unowned AIAgentRun to owned Conversation'
            );
        } else {
            const checkRows = await RLSSessionContext.Instance.RunWithUser(sysUser, () =>
                admin.ExecuteSQL<{ ConversationID: string | null }>(
                    isPG
                        ? `SELECT "ConversationID" FROM "${coreSchema}"."AIAgentRun" WHERE "ID" = '${unownedRunId}'::uuid`
                        : `SELECT [ConversationID] FROM [${coreSchema}].[AIAgentRun] WHERE [ID] = '${unownedRunId}'`,
                    undefined,
                    { description: 'PT4 SF2 verify unowned AIAgentRun stayed NULL', ignoreLogging: true },
                    sysUser
                )
            );
            Assert(
                (checkRows?.length ?? 0) === 1 && checkRows![0].ConversationID === null,
                'PT4 SF2: caller who owns target Conversation but not child AIAgentRun must never bind ConversationID'
            );
        }
    } finally {
        await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
            const delSQL = isPG
                ? `DELETE FROM "${coreSchema}"."AIAgentRun" WHERE "ID" IN ('${runningRunId}'::uuid, '${unownedRunId}'::uuid)`
                : `DELETE FROM [${coreSchema}].[AIAgentRun] WHERE [ID] IN ('${runningRunId}', '${unownedRunId}')`;
            await admin.ExecuteSQL(delSQL, undefined, { description: 'PT4 cleanup in-flight/unowned AIAgentRuns', isMutation: true, ignoreLogging: true }, sysUser).catch(() => undefined);
        });
        admin.EnableRLSSessionStamping = prev;
    }
}

/**
 * PostgreSQL: Verifies that a minimal non-owner login holding ONLY `cdp_UI` membership
 * (and NO schema-wide `GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA __mj`) can write a
 * `ConversationDetail` into an active owned conversation without `permission denied for function
 * fn_mj_rls_is_conversation_soft_deleted`, while writes targeting a soft-deleted conversation
 * are still rejected.
 */
export async function VerifyPostgreSQLMinimalCdpUIChildWrite(
    admin: PostgreSQLDataProvider,
    sysUser: UserInfo,
    userA: UserInfo,
    activeConvId: string,
    softDeletedConvId: string,
    coreSchema: string,
    tag: string
): Promise<void> {
    const pool = admin.DatabaseConnection;
    const minRole = `mj_pt220_cdpui_${tag}`;
    const minPwd = `MinCdp#${randomBytes(6).toString('hex')}!`;
    const okDetailId = randomUUID();
    const blockedDetailId = randomUUID();
    let minProvider: PostgreSQLDataProvider | undefined;

    try {
        await pool.query(`CREATE ROLE "${minRole}" LOGIN NOSUPERUSER NOBYPASSRLS PASSWORD '${EscapeSQLString(minPwd)}'`);
        // Deliberately grant ONLY cdp_UI membership (and table DML on ConversationDetail/Conversation if not inherited)
        // with ZERO schema-wide GRANT EXECUTE ON ALL FUNCTIONS!
        await pool.query(`GRANT "cdp_UI" TO "${minRole}"`);
        await pool.query(`GRANT USAGE ON SCHEMA "${coreSchema}" TO "${minRole}"`);
        await pool.query(`GRANT SELECT, INSERT, UPDATE ON "${coreSchema}"."ConversationDetail" TO "${minRole}"`);
        await pool.query(`GRANT SELECT ON "${coreSchema}"."Conversation", "${coreSchema}"."UserRole", "${coreSchema}"."ResourcePermission", "${coreSchema}"."AgentChannelParticipant", "${coreSchema}"."Project", "${coreSchema}"."EntityPermission", "${coreSchema}"."ConversationDetailRating" TO "${minRole}"`);

        const connCfg = admin.ConfigData.ConnectionConfig;
        minProvider = new PostgreSQLDataProvider();
        await minProvider.Config(
            new PostgreSQLProviderConfigData(
                {
                    Host: connCfg.Host,
                    Port: connCfg.Port,
                    Database: connCfg.Database,
                    User: minRole,
                    Password: minPwd,
                    SSL: connCfg.SSL,
                    MaxConnections: 1,
                    MinConnections: 1,
                },
                coreSchema,
                0,
                undefined,
                undefined,
                false
            ),
            admin
        );

        const stamp = BuildRLSSessionStamp(userA);
        const client = await minProvider.DatabaseConnection.connect();
        try {
            const beginSQL = BuildFoldedPostgreSQLBeginAndStampSQL(stamp, s => client.escapeLiteral(s));

            // 1. Positive control: active conversation child INSERT MUST succeed (no permission denied for fn_mj_rls_is_conversation_soft_deleted!)
            await client.query(beginSQL);
            await client.query(
                `INSERT INTO "${coreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged")
                 VALUES ($1::uuid, $2::uuid, $3::uuid, 'User', 'minimal cdp_UI active insert', FALSE, FALSE, FALSE)`,
                [okDetailId, activeConvId, userA.ID]
            );
            await client.query('COMMIT;');

            // 2. Negative control: soft-deleted conversation child INSERT MUST be rejected by trigger/RLS (NOT permission denied for function!)
            let softDelErr: unknown = null;
            await client.query(beginSQL);
            try {
                await client.query(
                    `INSERT INTO "${coreSchema}"."ConversationDetail" ("ID", "ConversationID", "UserID", "Role", "Message", "HiddenToUser", "IsPinned", "OriginalMessageChanged")
                     VALUES ($1::uuid, $2::uuid, $3::uuid, 'User', 'minimal cdp_UI soft-deleted insert', FALSE, FALSE, FALSE)`,
                    [blockedDetailId, softDeletedConvId, userA.ID]
                );
                await client.query('COMMIT;');
            } catch (err) {
                softDelErr = err;
                await client.query('ROLLBACK;').catch(() => undefined);
            }
            const errMsg = softDelErr instanceof Error ? softDelErr.message : String(softDelErr ?? '');
            Assert(
                !errMsg.toLowerCase().includes('permission denied for function'),
                `PT4 PG minimal cdp_UI write must not fail with permission denied for function: ${errMsg}`
            );
            AssertRLSBlockOrTriggerRejection(softDelErr, true, 'PT4 PG minimal cdp_UI write into soft-deleted Conversation');
        } finally {
            client.release();
        }
    } finally {
        if (minProvider) await minProvider.Dispose().catch(() => undefined);
        const prev = admin.EnableRLSSessionStamping;
        admin.EnableRLSSessionStamping = true;
        try {
            await RLSSessionContext.Instance.RunWithUser(sysUser, async () => {
                await admin.ExecuteSQL(
                    `DELETE FROM "${coreSchema}"."ConversationDetail" WHERE "ID" IN ('${okDetailId}'::uuid, '${blockedDetailId}'::uuid)`,
                    undefined,
                    { description: 'PT4 cleanup minimal cdp_UI detail', isMutation: true, ignoreLogging: true },
                    sysUser
                ).catch(() => undefined);
            });
        } finally {
            admin.EnableRLSSessionStamping = prev;
        }
        await pool.query(`REASSIGN OWNED BY "${minRole}" TO CURRENT_USER`).catch(() => undefined);
        await pool.query(`DROP OWNED BY "${minRole}"`).catch(() => undefined);
        await pool.query(`DROP ROLE IF EXISTS "${minRole}"`).catch(() => undefined);
    }
}
