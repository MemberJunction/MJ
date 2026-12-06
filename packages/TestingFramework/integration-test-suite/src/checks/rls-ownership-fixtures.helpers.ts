/**
 * Fixture seeding, cleanup, and SQL Server no-VIEW-DEFINITION probe helpers for
 * `rls-ownership-triggers-hardening.helpers.ts`.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import sql from 'mssql';
import { RLSSessionContext, UserInfo } from '@memberjunction/core';
import {
    MJAIAgentRunEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJNotetakerSessionEntity,
    MJTranscriptEntity,
} from '@memberjunction/core-entities';
import { GenericDatabaseProvider } from '@memberjunction/generic-database-provider';
import { EscapeSQLString } from '@memberjunction/global';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { Assert } from '@memberjunction/testing-integration';
import { AssertSpecificDBRejection } from './rls-test-assertions.helpers.js';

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
