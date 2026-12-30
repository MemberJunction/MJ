/**
 * @fileoverview Integration check bundle `'inbox-snooze-mirror'` (`IT262`) — Real-database
 * deterministic verification of opt-in Inbox snooze folder mirroring (`MJ Snoozed`),
 * `SupportsSnoozeFolderMirror` channel metadata, `Inbox.MirrorSnoozeToFolder` persistence in
 * `MJ: User Settings`, mixed inbound/outbound safety, and full folder restore across manual
 * unsnooze, account-scoped timer expiry (`WakeExpiredSnoozedThreads`), and inbound reply wake-up.
 *
 * Uses a disposable isolated fixture user (never mutates pre-existing owners) and scopes expiry
 * sweeps strictly to the disposable fixture account (`AccountID`).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { DatabaseProviderBase, RunView, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import type {
    MJInboxAccountEntity,
    MJInboxChannelTypeEntity,
    MJInboxMessageEntity,
    MJInboxThreadEntity,
    MJUserEntity,
    MJUserRoleEntity,
    MJUserSettingEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    INBOX_MIRROR_SNOOZE_SETTING_KEY,
    INBOX_SNOOZE_MIRROR_FOLDER_NAME,
    InboxService,
    LoadInboxServer,
    LocalJsonMultiSourceInboxProvider,
    ParseMessageSnoozeMirror,
    RunInInboxServerWriteScope,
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

const BUNDLE_NAME = 'inbox-snooze-mirror';
const IT262_HMAC_SECRET = 'it262-snooze-mirror-deterministic-hmac-secret';
const INBOX_UNIFIED_SETTINGS_KEY = 'Inbox/UserSettings';

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'IT262: system user must be available');
    return sys!;
}

async function lookupRoleIdByName(ctx: IntegrationCheckContext, roleName: string): Promise<string> {
    const roleTable = QuoteTable(ctx, 'Role');
    const idCol = QuoteIdent(ctx, 'ID');
    const nameCol = QuoteIdent(ctx, 'Name');
    const rows = await ExecDialectSQL<{ ID: string }>(
        ctx,
        `SELECT ${idCol} AS ${idCol} FROM ${roleTable} WHERE LOWER(${nameCol}) = LOWER('${EscapeSQLString(roleName)}')`,
    );
    Assert(rows.length > 0, `IT262: standard role '${roleName}' must exist in database`);
    return rows[0]!.ID;
}

async function createIsolatedFixtureOwner(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    suffix: string,
): Promise<{ User: UserInfo; Cleanup: () => Promise<void> }> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
    userRec.NewRecord();
    userRec.Name = `it262-snooze-${suffix}`.slice(0, 100);
    userRec.FirstName = 'Claire';
    userRec.LastName = `IT262-${suffix}`;
    userRec.Email = `claire.it262.${suffix}@icf-demo.example`;
    userRec.Type = 'Owner';
    userRec.IsActive = true;
    Assert(
        await userRec.Save(),
        `IT262: failed creating isolated fixture user: ${userRec.LatestResult?.CompleteMessage ?? 'unknown error'}`,
    );

    const cleanup = async (): Promise<void> => {
        const safeUserId = EscapeSQLString(userRec.ID);
        // Clean up any Inbox Triage agent run / prompt run / action execution log rows triggered during SyncAccount
        // before removing the disposable fixture User (FK_ActionExecutionLog_User, FK_AIAgentRun_User, FK_AIPromptRun_User).
        const runSubquery = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`;
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentRunStep')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtStartSourceStepID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtEndSourceStepID')} = NULL WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIAgentRun')} SET ${QuoteIdent(ctx, 'ParentRunID')} = NULL, ${QuoteIdent(ctx, 'LastRunID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `UPDATE ${QuoteTable(ctx, 'AIPromptRun')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'RerunFromPromptRunID')} = NULL, ${QuoteIdent(ctx, 'ChildPromptID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`,
        );
        await DeleteRecordChangesForUser(ctx, userRec.ID);
        await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userRec.ID);
        await ExecDialectSQL(
            ctx,
            `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`,
        );
        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
    };

    // R2-M6: Guarantee disposal of the saved Owner user if role assignment or cache refresh fails.
    try {
        const roleId = await lookupRoleIdByName(ctx, 'UI');
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(
            await ur.Save(),
            `IT262: failed assigning UI role to fixture user: ${ur.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );

        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
        const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
        Assert(loaded != null, 'IT262: isolated fixture user missing from UserCache after refresh');
        return { User: loaded!, Cleanup: cleanup };
    } catch (err) {
        await cleanup().catch(() => undefined);
        throw err;
    }
}

async function resolveChannelTypeByName(
    ctx: IntegrationCheckContext,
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
        ctx.User,
    );
    Assert(
        res.Success && res.Results.length === 1,
        `IT262: expected seeded MJ: Inbox Channel Types row '${name}'`,
    );
    return res.Results[0]!;
}

async function upsertUserSetting(
    ctx: IntegrationCheckContext,
    owner: UserInfo,
    settingKey: string,
    value: string | null,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const existingRes = await rv.RunView<MJUserSettingEntity>(
        {
            EntityName: 'MJ: User Settings',
            ExtraFilter: `UserID = '${EscapeSQLString(owner.ID)}' AND Setting = '${EscapeSQLString(settingKey)}'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
        },
        owner,
    );
    Assert(existingRes.Success, `IT262: failed querying MJ: User Settings: ${existingRes.ErrorMessage ?? ''}`);
    const existing = existingRes.Results[0] ?? null;

    if (value === null) {
        if (existing) {
            Assert(await existing.Delete(), existing.LatestResult?.CompleteMessage ?? 'IT262: delete setting failed');
        }
        return;
    }

    const entity =
        existing ?? (await ctx.Provider.GetEntityObject<MJUserSettingEntity>('MJ: User Settings', owner));
    if (!existing) {
        entity.UserID = owner.ID;
        entity.Setting = settingKey;
    }
    entity.Value = value;
    Assert(await entity.Save(), entity.LatestResult?.CompleteMessage ?? 'IT262: save setting failed');
}

async function setMirrorSnoozePreference(
    ctx: IntegrationCheckContext,
    owner: UserInfo,
    enabled: boolean,
): Promise<void> {
    // Explicitly control BOTH standalone and unified settings on the isolated fixture owner (L1).
    await upsertUserSetting(ctx, owner, INBOX_MIRROR_SNOOZE_SETTING_KEY, enabled ? 'true' : 'false');
    await upsertUserSetting(
        ctx,
        owner,
        INBOX_UNIFIED_SETTINGS_KEY,
        JSON.stringify({ Sync: { MirrorSnoozeToFolder: enabled } }),
    );
}

async function ism1CapabilitiesAndDefaultOptOut(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const { User: owner, Cleanup: cleanupUser } = await createIsolatedFixtureOwner(ctx, sysUser, `ism1-${suffix}`);
    const service = new InboxService({ HmacSecret: IT262_HMAC_SECRET });

    try {
        const expectedCaps: Array<[string, boolean]> = [
            ['OutlookGraph', true],
            ['GmailOAuth', true],
            ['LocalJsonMultiSource', true],
            ['SharedMailbox', false],
            ['TeamsDelegatedChat', false],
            ['MJCollaboration', false],
        ];
        for (const [name, expected] of expectedCaps) {
            const chType = await resolveChannelTypeByName(ctx, name);
            const parsed = JSON.parse(chType.CapabilitiesJSON ?? '{}') as { SupportsSnoozeFolderMirror?: boolean };
            AssertEqual(
                parsed.SupportsSnoozeFolderMirror,
                expected,
                `Channel '${name}' CapabilitiesJSON.SupportsSnoozeFolderMirror`,
            );
        }

        // Default opt-out for a clean user with zero settings rows
        const defaults = await service.LoadUserInboxSettings(ctx.Provider, owner);
        AssertEqual(defaults.Sync.MirrorSnoozeToFolder, false, 'MirrorSnoozeToFolder defaults false');

        // Standalone setting enables opt-in when unified setting does not specify it
        await upsertUserSetting(ctx, owner, INBOX_MIRROR_SNOOZE_SETTING_KEY, 'true');
        const enabledStandalone = await service.LoadUserInboxSettings(ctx.Provider, owner);
        AssertEqual(enabledStandalone.Sync.MirrorSnoozeToFolder, true, 'Standalone Inbox.MirrorSnoozeToFolder enables opt-in');

        // Unified setting takes precedence when both are present
        await upsertUserSetting(
            ctx,
            owner,
            INBOX_UNIFIED_SETTINGS_KEY,
            JSON.stringify({ Sync: { MirrorSnoozeToFolder: false } }),
        );
        const unifiedOff = await service.LoadUserInboxSettings(ctx.Provider, owner);
        AssertEqual(unifiedOff.Sync.MirrorSnoozeToFolder, false, 'Unified Sync.MirrorSnoozeToFolder takes precedence');
    } finally {
        await cleanupUser();
    }
}

async function ism2EndToEndMirrorAndRestoreLifecycle(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const { User: owner, Cleanup: cleanupUser } = await createIsolatedFixtureOwner(ctx, sysUser, `ism2-${suffix}`);
    const service = new InboxService({ HmacSecret: IT262_HMAC_SECRET });

    const prevMockDir = process.env['MJ_MOCK_COMM_DIR'];
    let tmpDir: string | null = null;
    let localChannelType: MJInboxChannelTypeEntity | null = null;
    let prevChannelActive = true;
    const mailbox = `claire.it262.${suffix}@icf-demo.example`;
    const fixtureFilename = `it262-${suffix}.json`;
    const inboundProviderId = `it262-msg-in-${suffix}`;
    const outboundProviderId = `it262-msg-out-${suffix}`;
    let accountId: string | null = null;

    try {
        localChannelType = await resolveChannelTypeByName(ctx, 'LocalJsonMultiSource');
        prevChannelActive = Boolean(localChannelType.IsActive);
        tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mj-it262-snooze-'));
        const fixturePath = path.join(tmpDir, fixtureFilename);
        if (!prevChannelActive) {
            localChannelType.IsActive = true;
            Assert(await localChannelType.Save(), 'IT262: failed activating LocalJsonMultiSource channel type');
        }

        fs.writeFileSync(
            fixturePath,
            JSON.stringify({
                Mailbox: mailbox,
                Folders: ['Inbox', 'Sent', 'Archive', 'VIP Sponsors'],
                Messages: [
                    {
                        ID: inboundProviderId,
                        ThreadID: `it262-th-1-${suffix}`,
                        Direction: 'Inbound',
                        From: 'henri.moreau@fromagerie-saint-clair.fr',
                        FromName: 'Henri Moreau',
                        To: mailbox,
                        Subject: 'IT262 Lyon Pavilion Snooze Mirror Proof',
                        Body: 'Confirming VIP sponsor booth sizing for the 2027 Lyon Pavilion.',
                        Folder: 'VIP Sponsors',
                        IsRead: false,
                        CreatedAt: '2026-12-29T10:00:00.000Z',
                        ReceivedAt: '2026-12-29T10:00:00.000Z',
                    },
                    {
                        ID: outboundProviderId,
                        ThreadID: `it262-th-1-${suffix}`,
                        Direction: 'Outbound',
                        From: mailbox,
                        FromName: 'Claire Dubois',
                        To: 'henri.moreau@fromagerie-saint-clair.fr',
                        Subject: 'Re: IT262 Lyon Pavilion Snooze Mirror Proof',
                        Body: 'Received! Reviewing booth blueprint with our team.',
                        Folder: 'Sent',
                        IsRead: true,
                        CreatedAt: '2026-12-29T10:15:00.000Z',
                        SentAt: '2026-12-29T10:15:00.000Z',
                    },
                ],
            }),
            'utf-8',
        );
        process.env['MJ_MOCK_COMM_DIR'] = tmpDir;

        const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', owner);
        acct.NewRecord();
        acct.OwnerUserID = owner.ID;
        acct.ChannelTypeID = localChannelType.ID;
        acct.DisplayLabel = `IT262 Snooze Mirror ${suffix}`;
        acct.AddressOrHandle = mailbox;
        acct.AccountScope = 'Personal';
        acct.IsActive = true;
        acct.SyncPolicyJSON = JSON.stringify({
            FixtureFile: fixtureFilename,
            PersistWrites: true,
            IncludedFolders: ['Inbox', 'Sent', 'VIP Sponsors'],
            InitialSyncWindowDays: 30,
        });
        Assert(await acct.Save(), acct.LatestResult?.CompleteMessage ?? 'IT262: save account failed');
        accountId = acct.ID;

        const localDriver = service.ChannelRegistry.ResolveDriver(localChannelType) as LocalJsonMultiSourceInboxProvider;
        localDriver.ResetOverlays();

        const sync1 = await service.SyncAccount(ctx.Provider, owner, accountId, true);
        Assert(sync1.Success, `IT262: initial sync failed: ${sync1.ErrorMessage ?? ''}`);

        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const threadsRes = await rv.RunView<MJInboxThreadEntity>(
            {
                EntityName: 'MJ: Inbox Threads',
                ExtraFilter: `AccountID = '${EscapeSQLString(accountId)}'`,
                BypassCache: true,
                ResultType: 'entity_object',
            },
            owner,
        );
        Assert(threadsRes.Success && threadsRes.Results.length === 1, 'IT262: expected 1 synced thread');
        const threadId = threadsRes.Results[0]!.ID;

        const loadInboundMsg = async (): Promise<MJInboxMessageEntity> => {
            const mRes = await rv.RunView<MJInboxMessageEntity>(
                {
                    EntityName: 'MJ: Inbox Messages',
                    ExtraFilter: `ThreadID = '${EscapeSQLString(threadId)}' AND ProviderMessageID = '${EscapeSQLString(inboundProviderId)}'`,
                    BypassCache: true,
                    ResultType: 'entity_object',
                },
                owner,
            );
            Assert(mRes.Success && mRes.Results.length === 1, 'IT262: expected inbound synced message');
            return mRes.Results[0]!;
        };

        const readFolder = (providerId: string): string => {
            const state = JSON.parse(fs.readFileSync(fixturePath, 'utf-8')) as {
                Messages?: Array<{ ID?: string; Folder?: string }>;
            };
            return state.Messages?.find((m) => UUIDsEqual(m.ID, providerId))?.Folder ?? '';
        };

        // 1. Default opt-out: snooze must NOT move mailbox message
        await setMirrorSnoozePreference(ctx, owner, false);
        const snoozeOff = await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, {
            Status: 'Snoozed',
            SnoozedUntil: new Date(Date.now() + 3_600_000),
        });
        Assert(snoozeOff.Success, `IT262: opt-out snooze failed: ${snoozeOff.ErrorMessage ?? ''}`);
        AssertEqual(readFolder(inboundProviderId), 'VIP Sponsors', 'opt-out snooze keeps original folder');
        AssertEqual(readFolder(outboundProviderId), 'Sent', 'opt-out snooze keeps outbound in Sent');
        AssertEqual(ParseMessageSnoozeMirror((await loadInboundMsg()).MetadataJSON), null, 'opt-out has no mirror metadata');

        // Reopen before opt-in test
        await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, { Status: 'Open' });

        // 2. Opt-in: snooze moves ONLY inbound message to MJ Snoozed; outbound stays in Sent
        await setMirrorSnoozePreference(ctx, owner, true);
        const snoozeOn = await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, {
            Status: 'Snoozed',
            SnoozedUntil: new Date(Date.now() + 3_600_000),
        });
        Assert(snoozeOn.Success, `IT262: opt-in snooze failed: ${snoozeOn.ErrorMessage ?? ''}`);
        AssertEqual(readFolder(inboundProviderId), INBOX_SNOOZE_MIRROR_FOLDER_NAME, 'opt-in snooze moves inbound to MJ Snoozed');
        AssertEqual(readFolder(outboundProviderId), 'Sent', 'opt-in snooze keeps outbound in Sent');
        const mirrorMeta = ParseMessageSnoozeMirror((await loadInboundMsg()).MetadataJSON);
        Assert(mirrorMeta !== null, 'opt-in snooze records snoozeMirror metadata');
        AssertEqual(mirrorMeta!.OriginalFolderID, 'VIP Sponsors', 'original folder recorded');
        AssertEqual(mirrorMeta!.State, 'mirrored', 'finalized state is mirrored');

        // 3. Manual unsnooze restores inbound to VIP Sponsors and NEVER moves outbound out of Sent (H1)
        const unsnooze = await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, { Status: 'Open' });
        Assert(unsnooze.Success, `IT262: manual unsnooze failed: ${unsnooze.ErrorMessage ?? ''}`);
        AssertEqual(readFolder(inboundProviderId), 'VIP Sponsors', 'manual unsnooze restores original folder');
        AssertEqual(readFolder(outboundProviderId), 'Sent', 'manual unsnooze leaves outbound in Sent');
        AssertEqual(ParseMessageSnoozeMirror((await loadInboundMsg()).MetadataJSON), null, 'mirror metadata cleared');

        // 4. Account-scoped timer expiry (backdating ONLY the fixture thread, NEVER waking unrelated accounts — H9)
        await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, {
            Status: 'Snoozed',
            SnoozedUntil: new Date(Date.now() + 3_600_000),
        });
        AssertEqual(readFolder(inboundProviderId), INBOX_SNOOZE_MIRROR_FOLDER_NAME, 're-snoozed into MJ Snoozed');
        // Disable preference afterward — active mirror must STILL restore on wake-up
        await setMirrorSnoozePreference(ctx, owner, false);

        const threadRec = await ctx.Provider.GetEntityObject<MJInboxThreadEntity>('MJ: Inbox Threads', sysUser);
        Assert(await threadRec.Load(threadId), 'IT262: load thread for backdating');
        threadRec.SnoozedUntil = new Date(Date.now() - 60_000);
        Assert(
            await RunInInboxServerWriteScope(sysUser.ID, ['MJ: Inbox Threads'], () => threadRec.Save()),
            threadRec.LatestResult?.CompleteMessage ?? 'IT262: backdate SnoozedUntil failed',
        );

        const wakeRes = await service.WakeExpiredSnoozedThreads(ctx.Provider, sysUser, new Date(), {
            AccountID: accountId,
        });
        AssertEqual(wakeRes.WokeCount, 1, 'Account-scoped WakeExpiredSnoozedThreads wakes exactly 1 fixture thread');
        AssertEqual(readFolder(inboundProviderId), 'VIP Sponsors', 'timer wake-up restores original folder');
        AssertEqual(readFolder(outboundProviderId), 'Sent', 'timer wake-up leaves outbound in Sent');
        AssertEqual(ParseMessageSnoozeMirror((await loadInboundMsg()).MetadataJSON), null, 'mirror cleared on wake');

        // 5. New inbound reply (even if already read on another device — M7) wakes Snoozed thread and restores folder
        await setMirrorSnoozePreference(ctx, owner, true);
        await service.UpdateAccessibleThread(ctx.Provider, owner, threadId, {
            Status: 'Snoozed',
            SnoozedUntil: new Date(Date.now() + 7_200_000),
        });
        AssertEqual(readFolder(inboundProviderId), INBOX_SNOOZE_MIRROR_FOLDER_NAME, 'snoozed before inbound reply');

        const diskState = JSON.parse(fs.readFileSync(fixturePath, 'utf-8')) as {
            Mailbox: string;
            Folders: string[];
            Messages: Array<Record<string, unknown>>;
        };
        diskState.Messages.push({
            ID: `it262-msg-reply-${suffix}`,
            ThreadID: `it262-th-1-${suffix}`,
            Direction: 'Inbound',
            From: 'henri.moreau@fromagerie-saint-clair.fr',
            FromName: 'Henri Moreau',
            To: mailbox,
            Subject: 'Re: IT262 Lyon Pavilion Snooze Mirror Proof',
            Body: 'New reply read on mobile waking up the snoozed thread.',
            Folder: 'Inbox',
            IsRead: true,
            CreatedAt: '2026-12-29T12:00:00.000Z',
            ReceivedAt: '2026-12-29T12:00:00.000Z',
        });
        fs.writeFileSync(fixturePath, JSON.stringify(diskState), 'utf-8');
        localDriver.ResetOverlays();

        const sync2 = await service.SyncAccount(ctx.Provider, owner, accountId, true);
        Assert(sync2.Success, `IT262: reply sync failed: ${sync2.ErrorMessage ?? ''}`);
        AssertEqual(readFolder(inboundProviderId), 'VIP Sponsors', 'inbound reply wake-up restores original folder');
        AssertEqual(ParseMessageSnoozeMirror((await loadInboundMsg()).MetadataJSON), null, 'mirror cleared on reply wake');
    } finally {
        try {
            if (accountId) {
                await DeleteInboxDataForAccount(ctx, accountId, owner.ID);
                const acctToDel = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', sysUser);
                if (await acctToDel.Load(accountId)) {
                    await acctToDel.Delete();
                }
            }
        } finally {
            try {
                await cleanupUser();
            } finally {
                try {
                    if (localChannelType && !prevChannelActive) {
                        localChannelType.IsActive = false;
                        await localChannelType.Save();
                    }
                } finally {
                    if (prevMockDir === undefined) {
                        delete process.env['MJ_MOCK_COMM_DIR'];
                    } else {
                        process.env['MJ_MOCK_COMM_DIR'] = prevMockDir;
                    }
                    if (tmpDir) {
                        fs.rmSync(tmpDir, { recursive: true, force: true });
                    }
                }
            }
        }
    }
}

export const InboxSnoozeMirrorChecks: NamedCheck[] = [
    {
        Id: 'inbox-snooze-mirror.ISM1',
        Name: 'ISM1 — Channel Types seed SupportsSnoozeFolderMirror & Inbox.MirrorSnoozeToFolder defaults false',
        Fn: ism1CapabilitiesAndDefaultOptOut,
    },
    {
        Id: 'inbox-snooze-mirror.ISM2',
        Name: 'ISM2 — Opt-in MJ Snoozed mirror & restore across manual unsnooze, account-scoped timer expiry, and inbound reply',
        Fn: ism2EndToEndMirrorAndRestoreLifecycle,
    },
];

for (const check of InboxSnoozeMirrorChecks) IntegrationCheckRegistry.Instance.Register(check);
