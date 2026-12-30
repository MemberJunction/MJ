/**
 * @fileoverview Integration check bundle `'inbox-nocache-policy'` — Real-database deterministic
 * verification across SQL Server and PostgreSQL of Unified Inbox `CachePolicy: 'NoCache'`
 * fail-closed enforcement:
 * - INC1: `MJCollaboration` (`NoCache`) sync persists `NULL` for `BodyPlainText`, `BodyHTML`,
 *   `CanonicalDigest`, `Snippet`, and `TriageSummary`; re-sync scrubs pre-existing stale cached
 *   columns back to `NULL`; authorized `GetThread` live-hydrates bodies in memory with zero DB
 *   write-back; revoking `MJ: Resource Permissions` fails closed (`NULL` body/snippet) and
 *   `Search` refuses to match stale `NoCache` body/snippet tokens.
 * - INC2: Approval requests (`MJ: AI Agent Requests.Request`) on `NoCache` threads keep zero
 *   body/HTML/digest in `MJ: Inbox Messages` even while `Pending Approval`, omit `BodyPreview`
 *   and `ReplySource.BodyPreview`, preserve safe review metadata and cryptographic
 *   `[approval-binding:...]` HMAC binding, dispatch cleanly on approval with immediate post-dispatch
 *   and cancellation DB scrubbing, and block AI triage, drafting, promotion, graph contribution,
 *   and vector indexing.
 * - INC3: Isolated cached `LocalJsonMultiSource` (`EncryptedBodyCache`, constructor-injected fixture
 *   directory + disposable test channel type — zero process-env or shared DB config mutation) proving
 *   normal cached channels across Email, Slack, Teams, and Calendar persist bodies, digests,
 *   snippets, and approval previews.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseProviderBase, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type {
    MJAIAgentEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJInboxAccountEntity,
    MJInboxChannelTypeEntity,
    MJInboxGovernancePolicyEntity,
    MJInboxThreadEntity,
    MJResourcePermissionEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    InboxGraphContributor,
    InboxSemanticVectorService,
    InboxService,
    LoadInboxServer,
    LocalJsonMultiSourceInboxProvider,
    ResolveAccountEffectiveCachePolicy,
} from '@memberjunction/inbox-server';
import {
    Assert,
    AssertEqual,
    IntegrationCheckRegistry,
    type IntegrationCheckContext,
    type NamedCheck,
} from '@memberjunction/testing-integration';
import {
    DeleteRecordChangesForEntityRecord,
    DeleteRecordChangesForUser,
    ExecDialectSQL,
    QuoteIdent,
    QuoteTable,
} from './canon-wave2-security.fixtures.js';
import { DeleteInboxDataForAccount } from './inbox-management-skill.checks.js';

const BUNDLE_NAME = 'inbox-nocache-policy';
const INC_HMAC_SECRET = 'inc-nocache-policy-deterministic-hmac-secret-32bytes';
const CONVERSATIONS_RESOURCE_TYPE_ID = '81D4BC3D-9FEB-EF11-B01A-286B35C04427';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'INC: system user must be available');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'Role')} WHERE LOWER(${QuoteIdent(ctx, 'Name')}) = LOWER('${EscapeSQLString(roleName)}')`,
    );
    Assert(rows.length > 0, `INC: role '${roleName}' must exist in database`);
    return rows[0]!.ID;
}

async function runCleanupSteps(
    steps: ReadonlyArray<{ Label: string; Run: () => Promise<void> }>,
    primaryErr: unknown,
): Promise<void> {
    const teardownErrors: Error[] = [];
    for (const step of steps) {
        try {
            await step.Run();
        } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            teardownErrors.push(new Error(`Cleanup step '${step.Label}' failed: ${msg}`));
        }
    }
    if (teardownErrors.length > 0) {
        if (primaryErr !== undefined) {
            const primary = primaryErr instanceof Error ? primaryErr : new Error(String(primaryErr));
            throw new AggregateError(
                [primary, ...teardownErrors],
                `${primary.message}; additionally ${teardownErrors.length} cleanup error(s) occurred`,
            );
        }
        throw new AggregateError(
            teardownErrors,
            `IT268 cleanup failed with ${teardownErrors.length} error(s): ${teardownErrors.map((e) => e.message).join(' | ')}`,
        );
    }
    if (primaryErr !== undefined) {
        throw primaryErr;
    }
}

async function cleanupFixtureUserRows(ctx: IntegrationCheckContext, userId: string): Promise<void> {
    const safeUserId = EscapeSQLString(userId);
    const runSubquery = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`;
    await runCleanupSteps(
        [
            {
                Label: 'AIAgentRunStep unlink',
                Run: async () => {
                    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIAgentRunStep')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtStartSourceStepID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtEndSourceStepID')} = NULL WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`);
                },
            },
            {
                Label: 'AIAgentRunStep delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`);
                },
            },
            {
                Label: 'AIAgentRun unlink',
                Run: async () => {
                    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIAgentRun')} SET ${QuoteIdent(ctx, 'ParentRunID')} = NULL, ${QuoteIdent(ctx, 'LastRunID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'AIAgentRun delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'AIPromptRun unlink',
                Run: async () => {
                    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIPromptRun')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'RerunFromPromptRunID')} = NULL, ${QuoteIdent(ctx, 'ChildPromptID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'AIPromptRun delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'ActionExecutionLog delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'AIAgentRequest delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'RequestForUserID')} = '${safeUserId}' OR ${QuoteIdent(ctx, 'ResponseByUserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'InboxGovernancePolicy delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxGovernancePolicy')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'UserNotification delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserNotification')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'UserSetting delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'AuditLog delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'UserRole delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'RecordChanges for user delete',
                Run: async () => {
                    await DeleteRecordChangesForUser(ctx, userId);
                },
            },
            {
                Label: 'RecordChanges for User entity delete',
                Run: async () => {
                    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userId);
                },
            },
            {
                Label: 'User delete',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`);
                },
            },
            {
                Label: 'UserCache refresh',
                Run: async () => {
                    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
                },
            },
        ],
        undefined,
    );
}

async function createFixtureUser(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    label: string,
    suffix: string,
): Promise<{ User: UserInfo; Cleanup: () => Promise<void> }> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
    userRec.NewRecord();
    userRec.Name = `inc-${label}-${suffix}`.slice(0, 100);
    userRec.FirstName = label;
    userRec.LastName = `INC-${suffix}`;
    userRec.Email = `${label}.inc.${suffix}@nocache-test.example`;
    userRec.Type = 'User';
    userRec.IsActive = true;
    Assert(await userRec.Save(), `INC: failed creating fixture user '${label}': ${userRec.LatestResult?.CompleteMessage ?? ''}`);

    const cleanup = () => cleanupFixtureUserRows(ctx, userRec.ID);
    try {
        const roleId = await lookupRoleIdByName(ctx, 'UI');
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(await ur.Save(), `INC: failed assigning UI role: ${ur.LatestResult?.CompleteMessage ?? ''}`);
        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
        const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
        Assert(loaded != null, `INC: fixture user '${label}' missing from UserCache`);
        return { User: loaded!, Cleanup: cleanup };
    } catch (err) {
        await runCleanupSteps([{ Label: `rollback fixture user ${label}`, Run: cleanup }], err);
        throw err;
    }
}

async function loadChannelTypeByName(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    name: string,
): Promise<MJInboxChannelTypeEntity> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<MJInboxChannelTypeEntity>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: `Name = '${EscapeSQLString(name)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
        },
        sysUser,
    );
    Assert(res.Success && res.Results.length === 1, `INC: channel type '${name}' must exist`);
    return res.Results[0]!;
}

async function createCollabAccount(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    owner: UserInfo,
    collabChannelTypeId: string,
    suffix: string,
): Promise<string> {
    const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
    acct.NewRecord();
    acct.OwnerUserID = owner.ID;
    acct.ChannelTypeID = collabChannelTypeId;
    acct.AccountScope = 'Native Virtual';
    acct.DisplayLabel = `INC Collab ${suffix}`;
    acct.AddressOrHandle = owner.Email;
    acct.IsActive = true;
    Assert(await acct.Save(), `INC: failed saving MJCollaboration account: ${acct.LatestResult?.CompleteMessage ?? ''}`);
    return acct.ID;
}

async function createSharedConversation(
    ctx: IntegrationCheckContext,
    owner: UserInfo,
    grantee: UserInfo,
    name: string,
    initialBody: string,
): Promise<{ ConversationID: string; DetailID: string; Cleanup: () => Promise<void> }> {
    const conv = await ctx.Provider.GetEntityObject<MJConversationEntity>('MJ: Conversations', owner);
    conv.NewRecord();
    conv.UserID = owner.ID;
    conv.Name = name;
    conv.IsArchived = false;
    Assert(await conv.Save(), `INC: failed saving conversation: ${conv.LatestResult?.CompleteMessage ?? ''}`);
    const convId = conv.ID;

    const cleanup = async (): Promise<void> => {
        const safeConv = EscapeSQLString(convId);
        await runCleanupSteps(
            [
                {
                    Label: `ResourcePermission delete (${convId})`,
                    Run: async () => {
                        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ResourcePermission')} WHERE ${QuoteIdent(ctx, 'ResourceRecordID')} = '${safeConv}'`);
                    },
                },
                {
                    Label: `ConversationDetail delete (${convId})`,
                    Run: async () => {
                        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ConversationDetail')} WHERE ${QuoteIdent(ctx, 'ConversationID')} = '${safeConv}'`);
                    },
                },
                {
                    Label: `Conversation delete (${convId})`,
                    Run: async () => {
                        await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'Conversation')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeConv}'`);
                    },
                },
            ],
            undefined,
        );
    };

    try {
        const perm = await ctx.Provider.GetEntityObject<MJResourcePermissionEntity>('MJ: Resource Permissions', owner);
        perm.NewRecord();
        perm.ResourceTypeID = CONVERSATIONS_RESOURCE_TYPE_ID;
        perm.ResourceRecordID = convId;
        perm.Type = 'User';
        perm.UserID = grantee.ID;
        perm.PermissionLevel = 'Edit';
        perm.Status = 'Approved';
        perm.SharedByUserID = owner.ID;
        Assert(await perm.Save(), `INC: failed saving conversation permission: ${perm.LatestResult?.CompleteMessage ?? ''}`);

        const detail = await ctx.Provider.GetEntityObject<MJConversationDetailEntity>('MJ: Conversation Details', owner);
        detail.NewRecord();
        detail.ConversationID = convId;
        detail.UserID = owner.ID;
        detail.Role = 'User';
        detail.Message = initialBody;
        detail.HiddenToUser = false;
        detail.Status = 'Complete';
        Assert(await detail.Save(), `INC: failed saving conversation detail: ${detail.LatestResult?.CompleteMessage ?? ''}`);

        return { ConversationID: convId, DetailID: detail.ID, Cleanup: cleanup };
    } catch (err) {
        await runCleanupSteps([{ Label: `rollback conversation ${convId}`, Run: cleanup }], err);
        throw err;
    }
}

async function resolveAnyActiveAgentId(ctx: IntegrationCheckContext, sysUser: UserInfo): Promise<string> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const res = await rv.RunView<Pick<MJAIAgentEntity, 'ID'>>(
        {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID'],
            ExtraFilter: `Status = 'Active'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        sysUser,
    );
    Assert(res.Success && res.Results.length === 1, 'INC: at least one Active MJ: AI Agents row must exist');
    return res.Results[0]!.ID;
}

/**
 * INC1: Real-DB verification of `NoCache` sync insert/update scrubbing, live read-through hydration
 * with zero DB write-back, revocation fail-closed, and Search stale-body oracle prevention.
 */
async function runINC1(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const service = new InboxService({ HmacSecret: INC_HMAC_SECRET });
    const collabCh = await loadChannelTypeByName(ctx, sysUser, 'MJCollaboration');

    const aliceFx = await createFixtureUser(ctx, sysUser, 'alice', suffix);
    let bobFx: { User: UserInfo; Cleanup: () => Promise<void> } | null = null;
    let convFx: { ConversationID: string; DetailID: string; Cleanup: () => Promise<void> } | null = null;
    let aliceAcctId = '';
    let bobAcctId = '';

    let primaryErr: unknown;
    try {
        bobFx = await createFixtureUser(ctx, sysUser, 'bob', suffix);
        const liveSecretBody = `LIVE_NOCACHE_COLLAB_BODY_${suffix}`;
        const convSubject = `INC1 NoCache Board Review ${suffix}`;
        convFx = await createSharedConversation(ctx, aliceFx.User, bobFx.User, convSubject, liveSecretBody);

        aliceAcctId = await createCollabAccount(ctx, sysUser, aliceFx.User, collabCh.ID, `a-${suffix}`);
        bobAcctId = await createCollabAccount(ctx, sysUser, bobFx.User, collabCh.ID, `b-${suffix}`);

        const policyResolved = await ResolveAccountEffectiveCachePolicy(ctx.Provider, aliceFx.User, aliceAcctId);
        AssertEqual(policyResolved, 'NoCache', 'INC1: MJCollaboration account must resolve to NoCache');

        const aliceSync = await service.SyncAccount(ctx.Provider, aliceFx.User, aliceAcctId, true);
        Assert(aliceSync.Success && aliceSync.SyncedMessages >= 1, `INC1: Alice sync failed: ${aliceSync.ErrorMessage ?? ''}`);
        const bobSync = await service.SyncAccount(ctx.Provider, bobFx.User, bobAcctId, true);
        Assert(bobSync.Success && bobSync.SyncedMessages >= 1, `INC1: Bob sync failed: ${bobSync.ErrorMessage ?? ''}`);

        // 1. Direct SQL check: BodyPlainText, BodyHTML, CanonicalDigest, Snippet, TriageSummary MUST be NULL
        const msgRows = await ExecDialectSQL<{
            ID: string;
            ThreadID: string;
            AccountID: string;
            BodyPlainText: string | null;
            BodyHTML: string | null;
            CanonicalDigest: string | null;
        }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ThreadID')} AS ${QuoteIdent(ctx, 'ThreadID')}, ${QuoteIdent(ctx, 'AccountID')} AS ${QuoteIdent(ctx, 'AccountID')}, ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'BodyHTML')} AS ${QuoteIdent(ctx, 'BodyHTML')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'AccountID')} IN ('${EscapeSQLString(aliceAcctId)}', '${EscapeSQLString(bobAcctId)}')`,
        );
        AssertEqual(msgRows.length, 2, 'INC1: expected 1 synced message per user');
        for (const row of msgRows) {
            Assert(row.BodyPlainText === null, 'INC1: synced NoCache BodyPlainText must be NULL in DB');
            Assert(row.BodyHTML === null, 'INC1: synced NoCache BodyHTML must be NULL in DB');
            Assert(row.CanonicalDigest === null, 'INC1: synced NoCache CanonicalDigest must be NULL in DB');
        }
        const aliceMsgRow = msgRows.find((r) => UUIDsEqual(r.AccountID, aliceAcctId))!;
        const bobMsgRow = msgRows.find((r) => UUIDsEqual(r.AccountID, bobAcctId))!;

        const thrRows = await ExecDialectSQL<{ ID: string; Snippet: string | null; TriageSummary: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'Snippet')} AS ${QuoteIdent(ctx, 'Snippet')}, ${QuoteIdent(ctx, 'TriageSummary')} AS ${QuoteIdent(ctx, 'TriageSummary')} FROM ${QuoteTable(ctx, 'InboxThread')} WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(aliceMsgRow.ThreadID)}', '${EscapeSQLString(bobMsgRow.ThreadID)}')`,
        );
        AssertEqual(thrRows.length, 2, 'INC1: expected 2 threads');
        for (const thr of thrRows) {
            Assert(thr.Snippet === null, 'INC1: synced NoCache Snippet must be NULL in DB');
            Assert(thr.TriageSummary === null, 'INC1: synced NoCache TriageSummary must be NULL in DB');
        }

        // 2. Inject pre-existing stale cached body/snippet/triage values via SQL and re-sync -> MUST scrub to NULL!
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'InboxMessage')} SET ${QuoteIdent(ctx, 'BodyPlainText')} = 'STALE_PLAIN_${suffix}', ${QuoteIdent(ctx, 'BodyHTML')} = '<p>STALE</p>', ${QuoteIdent(ctx, 'CanonicalDigest')} = 'stale-digest' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(aliceMsgRow.ID)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'InboxThread')} SET ${QuoteIdent(ctx, 'Snippet')} = 'STALE_SNIPPET_${suffix}', ${QuoteIdent(ctx, 'TriageSummary')} = 'STALE_SUMMARY_${suffix}' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(aliceMsgRow.ThreadID)}'`,
        );
        const resync = await service.SyncAccount(ctx.Provider, aliceFx.User, aliceAcctId, true);
        Assert(resync.Success, `INC1: Alice re-sync failed: ${resync.ErrorMessage ?? ''}`);

        const scrubbedMsg = await ExecDialectSQL<{ BodyPlainText: string | null; BodyHTML: string | null; CanonicalDigest: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'BodyHTML')} AS ${QuoteIdent(ctx, 'BodyHTML')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(aliceMsgRow.ID)}'`,
        );
        Assert(scrubbedMsg[0]?.BodyPlainText === null, 'INC1: re-sync must scrub stale BodyPlainText to NULL');
        Assert(scrubbedMsg[0]?.BodyHTML === null, 'INC1: re-sync must scrub stale BodyHTML to NULL');
        Assert(scrubbedMsg[0]?.CanonicalDigest === null, 'INC1: re-sync must scrub stale CanonicalDigest to NULL');

        const scrubbedThr = await ExecDialectSQL<{ Snippet: string | null; TriageSummary: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'Snippet')} AS ${QuoteIdent(ctx, 'Snippet')}, ${QuoteIdent(ctx, 'TriageSummary')} AS ${QuoteIdent(ctx, 'TriageSummary')} FROM ${QuoteTable(ctx, 'InboxThread')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(aliceMsgRow.ThreadID)}'`,
        );
        Assert(scrubbedThr[0]?.Snippet === null, 'INC1: re-sync must scrub stale Snippet to NULL');
        Assert(scrubbedThr[0]?.TriageSummary === null, 'INC1: re-sync must scrub stale TriageSummary to NULL');

        // 3. Authorized live read-through hydration for BOTH Alice (owner) and Bob (grantee) with ZERO DB write-back
        const aliceView = await service.GetThread(ctx.Provider, aliceFx.User, aliceMsgRow.ThreadID);
        AssertEqual(aliceView.Messages[0]?.BodyPlainText, liveSecretBody, 'INC1: Alice GetThread must live-hydrate body');
        Assert(aliceView.Thread?.Snippet === null, 'INC1: Alice GetThread Snippet must remain null');

        const bobView = await service.GetThread(ctx.Provider, bobFx.User, bobMsgRow.ThreadID);
        AssertEqual(bobView.Messages[0]?.BodyPlainText, liveSecretBody, 'INC1: Bob GetThread must live-hydrate body');

        const afterHydrateDb = await ExecDialectSQL<{ ID: string; BodyPlainText: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(aliceMsgRow.ID)}', '${EscapeSQLString(bobMsgRow.ID)}')`,
        );
        AssertEqual(afterHydrateDb.length, 2, 'INC1: expected both Alice and Bob message rows after hydration');
        Assert(afterHydrateDb.some((r) => UUIDsEqual(r.ID, aliceMsgRow.ID)), 'INC1: Alice message row must exist after hydration');
        Assert(afterHydrateDb.some((r) => UUIDsEqual(r.ID, bobMsgRow.ID)), 'INC1: Bob message row must exist after hydration');
        Assert(afterHydrateDb.every((r) => r.BodyPlainText === null), 'INC1: GetThread hydration must never write back to DB');

        // 4. Revoke Bob's ResourcePermission and inject stale body/snippet on BOTH Bob and Alice ->
        //    Bob (revoked) must fail closed on GetThread & Search, AND Alice (still authorized) must
        //    never match stale body/snippet via Search while still finding her thread by Subject with Snippet=NULL!
        const staleOracleToken = `STALE_ORACLE_${suffix}`;
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'ResourcePermission')} WHERE ${QuoteIdent(ctx, 'ResourceRecordID')} = '${EscapeSQLString(convFx.ConversationID)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'InboxMessage')} SET ${QuoteIdent(ctx, 'BodyPlainText')} = '${EscapeSQLString(staleOracleToken)}' WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(bobMsgRow.ID)}', '${EscapeSQLString(aliceMsgRow.ID)}')`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'InboxThread')} SET ${QuoteIdent(ctx, 'Snippet')} = '${EscapeSQLString(staleOracleToken)}' WHERE ${QuoteIdent(ctx, 'ID')} IN ('${EscapeSQLString(bobMsgRow.ThreadID)}', '${EscapeSQLString(aliceMsgRow.ThreadID)}')`,
        );

        const bobRevokedView = await service.GetThread(ctx.Provider, bobFx.User, bobMsgRow.ThreadID);
        Assert(
            bobRevokedView.Thread === null ||
                (bobRevokedView.Thread.Snippet === null &&
                    bobRevokedView.Messages.every((m) => m.BodyPlainText === null)),
            'INC1: revoked viewer must receive either no thread or strictly null body and snippet',
        );

        const bobOracleSearch = await service.Search(ctx.Provider, bobFx.User, { Query: staleOracleToken });
        Assert(
            !bobOracleSearch.Threads.some((t) => UUIDsEqual(t.ID, bobMsgRow.ThreadID)),
            'INC1: Search for revoked viewer must not match stale BodyPlainText or Snippet',
        );

        const aliceOracleSearch = await service.Search(ctx.Provider, aliceFx.User, { Query: staleOracleToken });
        Assert(
            !aliceOracleSearch.Threads.some((t) => UUIDsEqual(t.ID, aliceMsgRow.ThreadID)),
            'INC1: Search must not match stale BodyPlainText or Snippet on NoCache accounts',
        );
        const aliceSubjectSearch = await service.Search(ctx.Provider, aliceFx.User, { Query: convSubject });
        const matchedAliceThr = aliceSubjectSearch.Threads.find((t) => UUIDsEqual(t.ID, aliceMsgRow.ThreadID));
        Assert(matchedAliceThr != null, 'INC1: Search by Subject must still find authorized NoCache thread');
        Assert(matchedAliceThr?.Snippet === null, 'INC1: Search result must scrub stale Snippet on NoCache thread');
    } catch (err) {
        primaryErr = err;
    } finally {
        const steps: Array<{ Label: string; Run: () => Promise<void> }> = [];
        if (bobAcctId && bobFx) {
            const bobUserId = bobFx.User.ID;
            steps.push({ Label: 'INC1 delete Bob inbox data', Run: () => DeleteInboxDataForAccount(ctx, bobAcctId, bobUserId) });
        }
        if (aliceAcctId) {
            steps.push({ Label: 'INC1 delete Alice inbox data', Run: () => DeleteInboxDataForAccount(ctx, aliceAcctId, aliceFx.User.ID) });
        }
        if (convFx) {
            const convCleanup = convFx.Cleanup;
            steps.push({ Label: 'INC1 delete shared conversation', Run: () => convCleanup() });
        }
        if (bobFx) {
            const bobCleanup = bobFx.Cleanup;
            steps.push({ Label: 'INC1 delete Bob fixture user', Run: () => bobCleanup() });
        }
        steps.push({ Label: 'INC1 delete Alice fixture user', Run: () => aliceFx.Cleanup() });
        await runCleanupSteps(steps, primaryErr);
    }
}

/**
 * INC2: Real-DB verification of `NoCache` zero-persistence pending approval rows, approval request
 * redaction, cryptographic HMAC binding + live reply-source verification, post-dispatch & cancellation
 * DB scrubbing, and blocking of AI triage/draft/promotion/graph/vectors.
 */
async function runINC2(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const service = new InboxService({ HmacSecret: INC_HMAC_SECRET });
    const collabCh = await loadChannelTypeByName(ctx, sysUser, 'MJCollaboration');
    const agentId = await resolveAnyActiveAgentId(ctx, sysUser);

    const aliceFx = await createFixtureUser(ctx, sysUser, 'alice2', suffix);
    let bobFx: { User: UserInfo; Cleanup: () => Promise<void> } | null = null;
    let convFx: { ConversationID: string; DetailID: string; Cleanup: () => Promise<void> } | null = null;
    let aliceAcctId = '';
    let userPolicyId = '';
    const approvalReqIds: string[] = [];

    let primaryErr: unknown;
    try {
        bobFx = await createFixtureUser(ctx, sysUser, 'bob2', suffix);
        const sourceSecret = `SOURCE_SECRET_INC2_${suffix}`;
        const replySecret = `REPLY_SECRET_INC2_${suffix}`;
        const cancelSecret = `CANCEL_SECRET_INC2_${suffix}`;
        convFx = await createSharedConversation(ctx, aliceFx.User, bobFx.User, `INC2 Approval Thread ${suffix}`, sourceSecret);
        aliceAcctId = await createCollabAccount(ctx, sysUser, aliceFx.User, collabCh.ID, `inc2-${suffix}`);

        const pol = await ctx.Provider.GetEntityObject<MJInboxGovernancePolicyEntity>('MJ: Inbox Governance Policies', sysUser);
        pol.NewRecord();
        pol.Name = `INC2 User Approval ${suffix}`;
        pol.ScopeLevel = 'User';
        pol.UserID = aliceFx.User.ID;
        pol.Priority = 1;
        pol.AllowAgentDrafting = true;
        pol.AllowExternalAutoSend = false;
        pol.AllowInternalAutoSend = false;
        pol.RequireApprovalForExternal = true;
        pol.MaxAutoSendsPerHour = 0;
        pol.UndoWindowSeconds = 0;
        pol.EnableAITriage = true;
        pol.IsActive = true;
        Assert(await pol.Save(), `INC2: failed saving user governance policy: ${pol.LatestResult?.CompleteMessage ?? ''}`);
        userPolicyId = pol.ID;

        const syncRes = await service.SyncAccount(ctx.Provider, aliceFx.User, aliceAcctId, true);
        Assert(syncRes.Success, `INC2: sync failed: ${syncRes.ErrorMessage ?? ''}`);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const thrRes = await rv.RunView<Pick<MJInboxThreadEntity, 'ID'>>(
            {
                EntityName: 'MJ: Inbox Threads',
                Fields: ['ID'],
                ExtraFilter: `AccountID = '${EscapeSQLString(aliceAcctId)}'`,
                MaxRows: 1,
                ResultType: 'simple',
            },
            aliceFx.User,
        );
        Assert(thrRes.Success && thrRes.Results.length === 1, 'INC2: synced thread must exist');
        const threadId = thrRes.Results[0]!.ID;

        // 1. Agent reply creates Pending Approval row with ZERO body/HTML/digest in DB AND omits BodyPreview/ReplySource.BodyPreview
        const send1 = await service.SendOrReply(ctx.Provider, aliceFx.User, {
            ThreadID: threadId,
            MessageKind: 'Reply',
            Subject: `Re: INC2 Approval Thread ${suffix}`,
            BodyPlainText: replySecret,
            TrustedAgentID: agentId,
        });
        Assert(send1.Success && send1.OutboxState === 'Pending Approval' && Boolean(send1.ApprovalRequestID), `INC2: expected Pending Approval, got ${send1.OutboxState} (${send1.ErrorMessage ?? ''})`);
        approvalReqIds.push(send1.ApprovalRequestID!);

        const pendingMsgDb = await ExecDialectSQL<{ BodyPlainText: string | null; BodyHTML: string | null; CanonicalDigest: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'BodyHTML')} AS ${QuoteIdent(ctx, 'BodyHTML')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send1.MessageID!)}'`,
        );
        Assert(pendingMsgDb[0]?.BodyPlainText === null, 'INC2: pending-approval NoCache BodyPlainText must be NULL in DB');
        Assert(pendingMsgDb[0]?.BodyHTML === null, 'INC2: pending-approval NoCache BodyHTML must be NULL in DB');
        Assert(pendingMsgDb[0]?.CanonicalDigest === null, 'INC2: pending-approval NoCache CanonicalDigest must be NULL in DB');

        const reqRows = await ExecDialectSQL<{ Request: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'Request')} AS ${QuoteIdent(ctx, 'Request')} FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send1.ApprovalRequestID!)}'`,
        );
        AssertEqual(reqRows.length, 1, 'INC2: approval request row must exist in DB');
        const rawReq = reqRows[0]!.Request ?? '';
        Assert(!rawReq.includes(replySecret), 'INC2: approval Request must NOT leak outbound BodyPreview');
        Assert(!rawReq.includes(sourceSecret), 'INC2: approval Request must NOT leak ReplySource.BodyPreview');
        Assert(/\[approval-binding:[a-f0-9]+\]/i.test(rawReq), 'INC2: approval Request must retain HMAC approval-binding tag');
        const parsedReq = JSON.parse(rawReq.replace(/\s*\[approval-binding:[a-f0-9]+\]\s*$/i, '').trim()) as Record<string, unknown>;
        AssertEqual(parsedReq['CachePolicy'], 'NoCache', 'INC2: approval Request must stamp CachePolicy=NoCache');
        Assert(parsedReq['BodyPreview'] === undefined, 'INC2: BodyPreview key must be omitted');
        const replySrc = parsedReq['ReplySource'] as Record<string, unknown> | undefined;
        Assert(replySrc != null && replySrc['BodyPreview'] === undefined, 'INC2: ReplySource.BodyPreview must be omitted');

        // 2. Approve via DB update + ProcessApprovedSendRequests -> dispatches to ConversationDetail AND keeps InboxMessage NULL!
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentRequest')} SET ${QuoteIdent(ctx, 'Status')} = 'Approved', ${QuoteIdent(ctx, 'ResponseByUserID')} = '${EscapeSQLString(aliceFx.User.ID)}' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send1.ApprovalRequestID!)}'`,
        );
        const processedApprove = await service.ProcessApprovedSendRequests(ctx.Provider, aliceFx.User);
        AssertEqual(processedApprove.Errors.length, 0, `INC2: approval dispatch errors: ${processedApprove.Errors.join('; ')}`);
        AssertEqual(processedApprove.SentCount, 1, 'INC2: expected 1 dispatched NoCache message');

        const dispatchedDetails = await ExecDialectSQL<{ Message: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'Message')} AS ${QuoteIdent(ctx, 'Message')} FROM ${QuoteTable(ctx, 'ConversationDetail')} WHERE ${QuoteIdent(ctx, 'ConversationID')} = '${EscapeSQLString(convFx.ConversationID)}'`,
        );
        Assert(dispatchedDetails.some((d) => d.Message === replySecret), 'INC2: dispatched message must land in MJ: Conversation Details');

        const sentMsgDb = await ExecDialectSQL<{ BodyPlainText: string | null; BodyHTML: string | null; CanonicalDigest: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'BodyHTML')} AS ${QuoteIdent(ctx, 'BodyHTML')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send1.MessageID!)}'`,
        );
        Assert(sentMsgDb[0]?.BodyPlainText === null, 'INC2: post-dispatch NoCache BodyPlainText must be NULL');
        Assert(sentMsgDb[0]?.BodyHTML === null, 'INC2: post-dispatch NoCache BodyHTML must be NULL');
        Assert(sentMsgDb[0]?.CanonicalDigest === null, 'INC2: post-dispatch NoCache CanonicalDigest must be NULL');

        // 3. Reject a second approval after injecting legacy stale columns + malformed MetadataJSON ->
        //    atomic transactional DB cancellation MUST transition to Cancelled AND scrub all 4 columns to NULL (H3, H4)!
        const send2 = await service.SendOrReply(ctx.Provider, aliceFx.User, {
            ThreadID: threadId,
            MessageKind: 'Reply',
            Subject: `Re: INC2 Approval Thread ${suffix}`,
            BodyPlainText: cancelSecret,
            TrustedAgentID: agentId,
        });
        Assert(send2.Success && send2.OutboxState === 'Pending Approval' && Boolean(send2.ApprovalRequestID), 'INC2: second reply must pend approval');
        approvalReqIds.push(send2.ApprovalRequestID!);
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'InboxMessage')} SET ${QuoteIdent(ctx, 'BodyPlainText')} = 'LEGACY_PENDING_BODY_${suffix}', ${QuoteIdent(ctx, 'BodyHTML')} = '<p>LEGACY</p>', ${QuoteIdent(ctx, 'CanonicalDigest')} = 'legacy-digest', ${QuoteIdent(ctx, 'MetadataJSON')} = '{"bodyPreview":"TRUNCATED_STALE_${suffix}",' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send2.MessageID!)}'`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentRequest')} SET ${QuoteIdent(ctx, 'Status')} = 'Rejected', ${QuoteIdent(ctx, 'ResponseByUserID')} = '${EscapeSQLString(aliceFx.User.ID)}' WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send2.ApprovalRequestID!)}'`,
        );
        const processedReject = await service.ProcessApprovedSendRequests(ctx.Provider, aliceFx.User);
        AssertEqual(processedReject.CancelledCount, 1, 'INC2: expected 1 cancelled NoCache message');
        const cancelledMsgDb = await ExecDialectSQL<{
            OutboxState: string | null;
            BodyPlainText: string | null;
            BodyHTML: string | null;
            CanonicalDigest: string | null;
            MetadataJSON: string | null;
        }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'OutboxState')} AS ${QuoteIdent(ctx, 'OutboxState')}, ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'BodyHTML')} AS ${QuoteIdent(ctx, 'BodyHTML')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')}, ${QuoteIdent(ctx, 'MetadataJSON')} AS ${QuoteIdent(ctx, 'MetadataJSON')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(send2.MessageID!)}'`,
        );
        AssertEqual(cancelledMsgDb[0]?.OutboxState, 'Cancelled', 'INC2: rejected NoCache message must be Cancelled');
        Assert(cancelledMsgDb[0]?.BodyPlainText === null, 'INC2: cancelled NoCache BodyPlainText must be NULL');
        Assert(cancelledMsgDb[0]?.BodyHTML === null, 'INC2: cancelled NoCache BodyHTML must be NULL');
        Assert(cancelledMsgDb[0]?.CanonicalDigest === null, 'INC2: cancelled NoCache CanonicalDigest must be NULL');
        Assert(cancelledMsgDb[0]?.MetadataJSON === null, 'INC2: cancelled NoCache malformed MetadataJSON must be scrubbed to NULL');

        // 4. AI triage, DraftReply (AI AND direct PersistDraft), Promotion, GraphContributor, and Vector Indexing MUST all fail closed!
        const triageRes = await service.TriageThread(ctx.Provider, aliceFx.User, threadId);
        Assert(!triageRes.Success && triageRes.ErrorCode === 'NOCACHE_POLICY_BLOCKED', `INC2: expected NOCACHE_POLICY_BLOCKED, got ${triageRes.ErrorCode ?? ''}`);

        const draftRes = await service.DraftReply(ctx.Provider, aliceFx.User, { ThreadID: threadId });
        Assert(!draftRes.Success && draftRes.ErrorCode === 'DRAFT_BLOCKED', `INC2: expected DRAFT_BLOCKED, got ${draftRes.ErrorCode ?? ''}`);

        const directDraftRes = await service.DraftReply(ctx.Provider, aliceFx.User, {
            ThreadID: threadId,
            BodyPlainText: 'DIRECT_DRAFT_BLOCKED_INC2',
            PersistDraft: true,
        });
        Assert(!directDraftRes.Success && directDraftRes.ErrorCode === 'DRAFT_BLOCKED', 'INC2: direct PersistDraft must be blocked on NoCache');

        const previewRes = await service.PreviewPromotion(ctx.Provider, aliceFx.User, threadId, send1.MessageID!, []);
        Assert(!previewRes.Success && /NoCache/i.test(previewRes.ErrorMessage ?? ''), 'INC2: PreviewPromotion must refuse NoCache threads');

        const contributor = new InboxGraphContributor();
        const graphCtx = await contributor.ExtractQueryContext({ EntityName: 'MJ: Inbox Threads', RecordID: threadId }, aliceFx.User, ctx.Provider);
        Assert(graphCtx === null, 'INC2: InboxGraphContributor must return null for NoCache threads');

        const semSvc = new InboxSemanticVectorService();
        const vecRes = await semSvc.IndexMessage(ctx.Provider, aliceFx.User, {
            ID: send1.MessageID!,
            ThreadID: threadId,
            AccountID: aliceAcctId,
            OwnerUserID: aliceFx.User.ID,
            Subject: 'NoCache Vector Block',
            BodyPlainText: 'SHOULD_NEVER_INDEX',
        });
        Assert(!vecRes.Indexed && vecRes.RedactionModeID === 'NoCacheBlocked', 'INC2: InboxSemanticVectorService must refuse NoCache accounts');
        const vecOverrideRes = await semSvc.IndexMessage(
            ctx.Provider,
            aliceFx.User,
            {
                ID: send1.MessageID!,
                ThreadID: threadId,
                AccountID: aliceAcctId,
                OwnerUserID: aliceFx.User.ID,
                Subject: 'NoCache Vector Override Block',
                BodyPlainText: 'SHOULD_NEVER_INDEX_WITH_OVERRIDE',
            },
            { CachePolicy: 'EncryptedBodyCache' },
        );
        Assert(!vecOverrideRes.Indexed && vecOverrideRes.RedactionModeID === 'NoCacheBlocked', 'INC2: unverified EncryptedBodyCache override must remain blocked on NoCache account');
    } catch (err) {
        primaryErr = err;
    } finally {
        const steps: Array<{ Label: string; Run: () => Promise<void> }> = [];
        if (aliceAcctId) {
            steps.push({ Label: 'INC2 delete Alice inbox data', Run: () => DeleteInboxDataForAccount(ctx, aliceAcctId, aliceFx.User.ID) });
        }
        for (const reqId of approvalReqIds) {
            steps.push({
                Label: `INC2 delete approval request ${reqId}`,
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(reqId)}'`);
                },
            });
        }
        if (userPolicyId) {
            steps.push({
                Label: 'INC2 delete user governance policy',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxGovernancePolicy')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(userPolicyId)}'`);
                },
            });
        }
        if (convFx) {
            const convCleanup = convFx.Cleanup;
            steps.push({ Label: 'INC2 delete conversation', Run: () => convCleanup() });
        }
        if (bobFx) {
            const bobCleanup = bobFx.Cleanup;
            steps.push({ Label: 'INC2 delete Bob fixture user', Run: () => bobCleanup() });
        }
        steps.push({ Label: 'INC2 delete Alice fixture user', Run: () => aliceFx.Cleanup() });
        await runCleanupSteps(steps, primaryErr);
    }
}

/**
 * INC3: Concurrency-safe regression proof that normal cached channels (`LocalJsonMultiSource` ->
 * `EncryptedBodyCache`) across Email, Slack, Teams, and Calendar continue persisting bodies,
 * canonical digests, snippets, and approval `BodyPreview` / `ReplySource.BodyPreview`.
 * Uses a disposable test channel type and constructor-injected temp fixture directory — ZERO
 * process-wide `process.env` mutation and ZERO mutation of shared seeded channel type records!
 */
async function runINC3(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const service = new InboxService({ HmacSecret: INC_HMAC_SECRET });
    const agentId = await resolveAnyActiveAgentId(ctx, sysUser);

    // Read-only assertion that the seeded LocalJsonMultiSource metadata declares EncryptedBodyCache
    const seededLocalCh = await loadChannelTypeByName(ctx, sysUser, 'LocalJsonMultiSource');
    const seededCaps = JSON.parse(seededLocalCh.CapabilitiesJSON ?? '{}') as Record<string, unknown>;
    AssertEqual(seededCaps['CachePolicy'], 'EncryptedBodyCache', 'INC3: seeded LocalJsonMultiSource metadata must declare EncryptedBodyCache');

    const aliceFx = await createFixtureUser(ctx, sysUser, 'alice3', suffix);
    const mailbox = aliceFx.User.Email;
    let tmpDir = '';
    let testChannelTypeId = '';
    let accountId = '';
    let userPolicyId = '';
    let approvalReqId = '';
    let primaryErr: unknown;

    try {
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `mj-inc3-${suffix}-`));
        // Register an isolated constructor-injected LocalJson driver under a disposable unique DriverClass
        // strictly on this check's InboxService instance (satisfies UQ_InboxChannelType_DriverClass and
        // avoids mutating shared seeded channel rows or process.env).
        const isolatedDriverClass = `INC3LocalJson-${suffix}`;
        service.ChannelRegistry.RegisterDriver(isolatedDriverClass, new LocalJsonMultiSourceInboxProvider(tmpDir));

        // Create a disposable test-scoped MJ: Inbox Channel Types row so we NEVER mutate shared seeded rows
        const testCh = await ctx.Provider.GetEntityObject<MJInboxChannelTypeEntity>('MJ: Inbox Channel Types', sysUser);
        testCh.NewRecord();
        testCh.Name = isolatedDriverClass;
        testCh.DisplayName = `INC3 Cached MultiSource ${suffix}`;
        testCh.DriverClass = isolatedDriverClass;
        testCh.Category = seededLocalCh.Category;
        testCh.CapabilitiesJSON = seededLocalCh.CapabilitiesJSON;
        testCh.IsActive = true;
        Assert(await testCh.Save(), `INC3: failed creating disposable channel type: ${testCh.LatestResult?.CompleteMessage ?? ''}`);
        testChannelTypeId = testCh.ID;

        const inboundBody = `CACHED_INBOUND_BODY_INC3_${suffix}`;
        const outboundBody = `CACHED_OUTBOUND_PREVIEW_INC3_${suffix}`;
        const slackBody = `CACHED_SLACK_BODY_INC3_${suffix}`;
        const teamsBody = `CACHED_TEAMS_BODY_INC3_${suffix}`;
        const calBody = `CACHED_CALENDAR_BODY_INC3_${suffix}`;
        fs.writeFileSync(
            path.join(tmpDir, `${mailbox}.json`),
            JSON.stringify({
                Mailbox: mailbox,
                Messages: [
                    {
                        ID: `inc3-msg-${suffix}`,
                        ThreadID: `inc3-thr-${suffix}`,
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'partner@nocache-test.example',
                        FromName: 'Partner',
                        To: mailbox,
                        ToRecipients: [mailbox],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: `INC3 Cached Mail ${suffix}`,
                        Body: inboundBody,
                        IsRead: false,
                        CreatedAt: '2026-12-29T18:00:00.000Z',
                    },
                ],
                Events: [
                    {
                        ID: `inc3-cal-${suffix}`,
                        Subject: `INC3 Cached Calendar ${suffix}`,
                        Body: calBody,
                        Organizer: 'partner@nocache-test.example',
                        Attendees: [{ Email: mailbox, Name: 'Alice', Required: true, Response: 'NotResponded' }],
                        StartTime: '2026-12-30T15:00:00.000Z',
                        EndTime: '2026-12-30T16:00:00.000Z',
                        IsRead: false,
                        LastModified: '2026-12-29T18:05:00.000Z',
                    },
                ],
                SlackChannels: [
                    {
                        ID: `C-INC3-${suffix}`,
                        Name: 'inc3-general',
                        Kind: 'Channel',
                        Participants: [
                            { Handle: 'partner', Name: 'Partner', Email: 'partner@nocache-test.example' },
                            { Handle: 'alice', Name: 'Alice', Email: mailbox },
                        ],
                    },
                ],
                SlackMessages: [
                    {
                        ID: `sm-inc3-${suffix}`,
                        Ts: '1767031800.000100',
                        ChannelID: `C-INC3-${suffix}`,
                        SenderHandle: 'partner',
                        SenderName: 'Partner',
                        SenderEmail: 'partner@nocache-test.example',
                        Body: slackBody,
                        IsRead: false,
                        CreatedAt: '2026-12-29T18:10:00.000Z',
                    },
                ],
                TeamsChats: [
                    {
                        ID: `chat-inc3-${suffix}`,
                        Topic: `INC3 Teams ${suffix}`,
                        Participants: [
                            { Email: 'partner@nocache-test.example', Name: 'Partner' },
                            { Email: mailbox, Name: 'Alice' },
                        ],
                    },
                ],
                TeamsMessages: [
                    {
                        ID: `tm-inc3-${suffix}`,
                        ChatID: `chat-inc3-${suffix}`,
                        SenderEmail: 'partner@nocache-test.example',
                        SenderName: 'Partner',
                        Body: teamsBody,
                        IsRead: false,
                        CreatedAt: '2026-12-29T18:15:00.000Z',
                    },
                ],
            }),
            'utf8',
        );

        const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', aliceFx.User);
        acct.NewRecord();
        acct.OwnerUserID = aliceFx.User.ID;
        acct.ChannelTypeID = testChannelTypeId;
        acct.DisplayLabel = `INC3 Cached ${suffix}`;
        acct.AddressOrHandle = mailbox;
        acct.AccountScope = 'Personal';
        acct.IsActive = true;
        acct.SyncPolicyJSON = JSON.stringify({ PersistWrites: false, Sources: ['Email', 'Slack', 'Teams', 'Calendar'] });
        Assert(await acct.Save(), `INC3: save account failed: ${acct.LatestResult?.CompleteMessage ?? ''}`);
        accountId = acct.ID;

        const effectivePolicy = await ResolveAccountEffectiveCachePolicy(
            ctx.Provider,
            aliceFx.User,
            accountId,
            service.ChannelRegistry,
        );
        AssertEqual(effectivePolicy, 'EncryptedBodyCache', 'INC3: LocalJsonMultiSource must resolve to EncryptedBodyCache');

        const syncRes = await service.SyncAccount(ctx.Provider, aliceFx.User, accountId, true);
        Assert(syncRes.Success && syncRes.SyncedMessages === 4, `INC3: expected 4 synced multi-source messages, got ${syncRes.SyncedMessages} (${syncRes.ErrorMessage ?? ''})`);

        const msgRows = await ExecDialectSQL<{
            ID: string;
            ThreadID: string;
            SourceChannelKind: string | null;
            BodyPlainText: string | null;
            CanonicalDigest: string | null;
        }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'ID')} AS ${QuoteIdent(ctx, 'ID')}, ${QuoteIdent(ctx, 'ThreadID')} AS ${QuoteIdent(ctx, 'ThreadID')}, ${QuoteIdent(ctx, 'SourceChannelKind')} AS ${QuoteIdent(ctx, 'SourceChannelKind')}, ${QuoteIdent(ctx, 'BodyPlainText')} AS ${QuoteIdent(ctx, 'BodyPlainText')}, ${QuoteIdent(ctx, 'CanonicalDigest')} AS ${QuoteIdent(ctx, 'CanonicalDigest')} FROM ${QuoteTable(ctx, 'InboxMessage')} WHERE ${QuoteIdent(ctx, 'AccountID')} = '${EscapeSQLString(accountId)}'`,
        );
        AssertEqual(msgRows.length, 4, 'INC3: expected 4 cached messages across Email, Slack, Teams, and Calendar');
        for (const row of msgRows) {
            Assert(typeof row.BodyPlainText === 'string' && row.BodyPlainText.length > 0, `INC3: cached ${row.SourceChannelKind ?? ''} message must persist BodyPlainText`);
            Assert(Boolean(row.CanonicalDigest), `INC3: cached ${row.SourceChannelKind ?? ''} message must persist CanonicalDigest`);
        }
        const emailRow = msgRows.find((r) => r.SourceChannelKind === 'Email')!;
        Assert(emailRow != null, 'INC3: Email message row must exist');
        AssertEqual(emailRow.BodyPlainText, inboundBody, 'INC3: cached Email must persist exact BodyPlainText');
        Assert(msgRows.some((r) => r.SourceChannelKind === 'Slack' && r.BodyPlainText === slackBody), 'INC3: cached Slack must persist BodyPlainText');
        Assert(msgRows.some((r) => r.SourceChannelKind === 'Teams' && r.BodyPlainText === teamsBody), 'INC3: cached Teams must persist BodyPlainText');
        Assert(msgRows.some((r) => r.SourceChannelKind === 'Calendar' && Boolean(r.BodyPlainText?.includes(calBody))), 'INC3: cached Calendar must persist BodyPlainText');

        const thrRows = await ExecDialectSQL<{ Snippet: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'Snippet')} AS ${QuoteIdent(ctx, 'Snippet')} FROM ${QuoteTable(ctx, 'InboxThread')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(emailRow.ThreadID)}'`,
        );
        Assert(Boolean(thrRows[0]?.Snippet?.includes(inboundBody)), 'INC3: cached channel must persist Thread.Snippet');

        // Agent approval request on cached channel MUST retain BodyPreview and ReplySource.BodyPreview
        const pol = await ctx.Provider.GetEntityObject<MJInboxGovernancePolicyEntity>('MJ: Inbox Governance Policies', sysUser);
        pol.NewRecord();
        pol.Name = `INC3 User Approval ${suffix}`;
        pol.ScopeLevel = 'User';
        pol.UserID = aliceFx.User.ID;
        pol.Priority = 1;
        pol.AllowAgentDrafting = true;
        pol.AllowExternalAutoSend = false;
        pol.AllowInternalAutoSend = false;
        pol.RequireApprovalForExternal = true;
        pol.MaxAutoSendsPerHour = 0;
        pol.UndoWindowSeconds = 0;
        pol.EnableAITriage = true;
        pol.IsActive = true;
        Assert(await pol.Save(), 'INC3: save user policy failed');
        userPolicyId = pol.ID;

        const sendRes = await service.SendOrReply(ctx.Provider, aliceFx.User, {
            ThreadID: emailRow.ThreadID,
            MessageKind: 'Reply',
            Recipients: [{ Address: 'partner@nocache-test.example', Role: 'To', IsExternal: false }],
            Subject: `Re: INC3 Cached Mail ${suffix}`,
            BodyPlainText: outboundBody,
            TrustedAgentID: agentId,
        });
        Assert(sendRes.Success && sendRes.OutboxState === 'Pending Approval' && Boolean(sendRes.ApprovalRequestID), `INC3: expected Pending Approval: ${sendRes.ErrorMessage ?? ''}`);
        approvalReqId = sendRes.ApprovalRequestID!;

        const reqRows = await ExecDialectSQL<{ Request: string | null }>(
            ctx,
            `SELECT ${QuoteIdent(ctx, 'Request')} AS ${QuoteIdent(ctx, 'Request')} FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(approvalReqId)}'`,
        );
        const rawReq = reqRows[0]?.Request ?? '';
        const parsedReq = JSON.parse(rawReq.replace(/\s*\[approval-binding:[a-f0-9]+\]\s*$/i, '').trim()) as Record<string, unknown>;
        Assert(String(parsedReq['BodyPreview'] ?? '').includes(outboundBody), 'INC3: cached channel approval must keep BodyPreview');
        const replySrc = parsedReq['ReplySource'] as Record<string, unknown> | undefined;
        Assert(String(replySrc?.['BodyPreview'] ?? '').includes(inboundBody), 'INC3: cached channel approval must keep ReplySource.BodyPreview');
    } catch (err) {
        primaryErr = err;
    } finally {
        const steps: Array<{ Label: string; Run: () => Promise<void> }> = [];
        if (accountId) {
            steps.push({ Label: 'INC3 delete Alice inbox data', Run: () => DeleteInboxDataForAccount(ctx, accountId, aliceFx.User.ID) });
        }
        if (approvalReqId) {
            steps.push({
                Label: 'INC3 delete approval request',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRequest')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(approvalReqId)}'`);
                },
            });
        }
        if (userPolicyId) {
            steps.push({
                Label: 'INC3 delete user governance policy',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxGovernancePolicy')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(userPolicyId)}'`);
                },
            });
        }
        if (testChannelTypeId) {
            steps.push({
                Label: 'INC3 delete disposable channel type record changes',
                Run: () => DeleteRecordChangesForEntityRecord(ctx, 'MJ: Inbox Channel Types', testChannelTypeId),
            });
            steps.push({
                Label: 'INC3 delete disposable channel type row',
                Run: async () => {
                    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'InboxChannelType')} WHERE ${QuoteIdent(ctx, 'ID')} = '${EscapeSQLString(testChannelTypeId)}'`);
                },
            });
        }
        if (tmpDir) {
            steps.push({
                Label: 'INC3 remove temp mock dir',
                Run: async () => {
                    fs.rmSync(tmpDir, { recursive: true, force: true });
                },
            });
        }
        steps.push({ Label: 'INC3 delete Alice fixture user', Run: () => aliceFx.Cleanup() });
        await runCleanupSteps(steps, primaryErr);
    }
}

export const InboxNoCachePolicyChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE_NAME}.INC1`,
        Name: 'INC1 — NoCache sync insert/update scrubbing, live read-through hydration, revocation, and Search oracle guard',
        Fn: runINC1,
    },
    {
        Id: `${BUNDLE_NAME}.INC2`,
        Name: 'INC2 — NoCache zero-persistence approvals, payload redaction, HMAC binding, scrub, and AI/vector/graph/promotion blocking',
        Fn: runINC2,
    },
    {
        Id: `${BUNDLE_NAME}.INC3`,
        Name: 'INC3 — Isolated cached channel (LocalJsonMultiSource Email/Slack/Teams/Calendar) preserves bodies, digests, snippets, and approval previews',
        Fn: runINC3,
    },
];

for (const check of InboxNoCachePolicyChecks) IntegrationCheckRegistry.Instance.Register(check);
