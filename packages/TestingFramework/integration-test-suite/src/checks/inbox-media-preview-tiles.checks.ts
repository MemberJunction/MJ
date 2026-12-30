/**
 * @fileoverview Integration check bundle `'inbox-media-preview-tiles'` — Real-database
 * deterministic verification across SQL Server and PostgreSQL of:
 * - Authenticated image thumbnail (`Variant: 'thumbnail'`), video (`video/mp4`), and audio (`audio/mpeg`)
 *   attachment proxy via `InboxService.GetAttachmentContent` + `LocalJsonMultiSourceInboxProvider`
 * - Strict raster magic-byte verification (rejects SVG and spoofed SVG masquerading as `image/png`)
 * - Strict cross-user RLS/ownership denial (`Bob` denied `Alice`'s image/video/audio attachments on
 *   both `'thumbnail'` and `'full'` variants, with zero per-user thumbnail cache leakage)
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
    MJUserEntity,
    MJUserRoleEntity,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import {
    InboxService,
    LoadInboxServer,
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

const BUNDLE_NAME = 'inbox-media-preview-tiles';
const IMT_HMAC_SECRET = 'imt-media-preview-tiles-deterministic-hmac-secret';
const TINY_PNG_BASE64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FAKE_MP4_BASE64 = Buffer.from('000000186674797069736f6d', 'hex').toString('base64');
const FAKE_MP3_BASE64 = Buffer.from('49443303000000000000', 'hex').toString('base64');
const SPOOFED_SVG_BASE64 = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    'utf8',
).toString('base64');

async function resolveSystemUser(ctx: IntegrationCheckContext): Promise<UserInfo> {
    const sys =
        (await WellKnownUserSource.Instance.GetSystemUser(ctx.Provider)) ??
        UserCache.Instance.GetSystemUser();
    Assert(sys != null, 'IMT: system user must be available');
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
    Assert(rows.length > 0, `IMT: standard role '${roleName}' must exist in database`);
    return rows[0]!.ID;
}

async function cleanupFixtureUserRows(ctx: IntegrationCheckContext, userId: string): Promise<void> {
    const safeUserId = EscapeSQLString(userId);
    const runSubquery = `SELECT ${QuoteIdent(ctx, 'ID')} FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`;
    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIAgentRunStep')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtStartSourceStepID')} = NULL, ${QuoteIdent(ctx, 'PayloadAtEndSourceStepID')} = NULL WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRunStep')} WHERE ${QuoteIdent(ctx, 'AgentRunID')} IN (${runSubquery})`);
    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIAgentRun')} SET ${QuoteIdent(ctx, 'ParentRunID')} = NULL, ${QuoteIdent(ctx, 'LastRunID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIAgentRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `UPDATE ${QuoteTable(ctx, 'AIPromptRun')} SET ${QuoteIdent(ctx, 'ParentID')} = NULL, ${QuoteIdent(ctx, 'RerunFromPromptRunID')} = NULL, ${QuoteIdent(ctx, 'ChildPromptID')} = NULL WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AIPromptRun')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'ActionExecutionLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserSetting')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'AuditLog')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'UserRole')} WHERE ${QuoteIdent(ctx, 'UserID')} = '${safeUserId}'`);
    await DeleteRecordChangesForUser(ctx, userId);
    await DeleteRecordChangesForEntityRecord(ctx, 'MJ: Users', userId);
    await ExecDialectSQL(ctx, `DELETE FROM ${QuoteTable(ctx, 'User')} WHERE ${QuoteIdent(ctx, 'ID')} = '${safeUserId}'`);
    await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
}

async function createIsolatedFixtureUser(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    label: string,
    suffix: string,
): Promise<{ User: UserInfo; Cleanup: () => Promise<void> }> {
    const userRec = await ctx.Provider.GetEntityObject<MJUserEntity>('MJ: Users', sysUser);
    userRec.NewRecord();
    userRec.Name = `imt-${label}-${suffix}`.slice(0, 100);
    userRec.FirstName = label;
    userRec.LastName = `IMT-${suffix}`;
    userRec.Email = `${label}.imt.${suffix}@icf-demo.example`;
    userRec.Type = 'User';
    userRec.IsActive = true;
    Assert(await userRec.Save(), `IMT: failed creating fixture user '${label}': ${userRec.LatestResult?.CompleteMessage ?? ''}`);

    const cleanup = () => cleanupFixtureUserRows(ctx, userRec.ID);
    try {
        const roleId = await lookupRoleIdByName(ctx, 'UI');
        const ur = await ctx.Provider.GetEntityObject<MJUserRoleEntity>('MJ: User Roles', sysUser);
        ur.NewRecord();
        ur.UserID = userRec.ID;
        ur.RoleID = roleId;
        Assert(await ur.Save(), `IMT: failed assigning UI role: ${ur.LatestResult?.CompleteMessage ?? ''}`);
        await UserCache.Instance.Refresh(ctx.Provider as DatabaseProviderBase);
        const loaded = UserCache.Instance.Users.find((u) => UUIDsEqual(u.ID, userRec.ID));
        Assert(loaded != null, `IMT: fixture user '${label}' missing from UserCache`);
        return { User: loaded!, Cleanup: cleanup };
    } catch (err) {
        await cleanup().catch(() => undefined);
        throw err;
    }
}

async function seedMediaLocalMailbox(
    ctx: IntegrationCheckContext,
    sysUser: UserInfo,
    owner: UserInfo,
    service: InboxService,
    suffix: string,
): Promise<{ AccountID: string; MessageID: string; Cleanup: () => Promise<void> }> {
    const rv = RunView.FromMetadataProvider(ctx.Provider);
    const ctRes = await rv.RunView<MJInboxChannelTypeEntity>(
        {
            EntityName: 'MJ: Inbox Channel Types',
            ExtraFilter: `Name = 'LocalJsonMultiSource'`,
            MaxRows: 1,
            BypassCache: true,
            ResultType: 'entity_object',
        },
        sysUser,
    );
    Assert(ctRes.Success && ctRes.Results.length === 1, 'IMT: LocalJsonMultiSource channel type must exist');
    const localChannelType = ctRes.Results[0]!;
    const prevChannelActive = Boolean(localChannelType.IsActive);

    const prevMockDir = process.env['MJ_MOCK_COMM_DIR'];
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `mj-imt-${suffix}-`));
    const mailbox = `claire.imt.${suffix}@icf-demo.example`;
    let accountId = '';

    const cleanup = async (): Promise<void> => {
        try {
            try {
                if (accountId) {
                    await DeleteInboxDataForAccount(ctx, accountId, owner.ID);
                }
            } finally {
                if (!prevChannelActive) {
                    localChannelType.IsActive = false;
                    const restored = await localChannelType.Save();
                    Assert(restored, 'IMT: failed restoring LocalJsonMultiSource IsActive=false');
                }
            }
        } finally {
            if (prevMockDir === undefined) {
                delete process.env['MJ_MOCK_COMM_DIR'];
            } else {
                process.env['MJ_MOCK_COMM_DIR'] = prevMockDir;
            }
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    };

    try {
        if (!prevChannelActive) {
            localChannelType.IsActive = true;
            Assert(await localChannelType.Save(), 'IMT: failed activating LocalJsonMultiSource');
        }
        process.env['MJ_MOCK_COMM_DIR'] = tmpDir;
        const fixturePath = path.join(tmpDir, `${mailbox}.json`);
        fs.writeFileSync(
            fixturePath,
            JSON.stringify({
                Mailbox: mailbox,
                Messages: [
                    {
                        ID: `imt-msg-${suffix}`,
                        ThreadID: `imt-thr-${suffix}`,
                        Folder: 'Inbox',
                        Direction: 'Inbound',
                        From: 'marcus@icf-demo.example',
                        FromName: 'Marcus Chen',
                        To: mailbox,
                        ToRecipients: [mailbox],
                        CCRecipients: [],
                        BCCRecipients: [],
                        Subject: 'ICF Media Attachments Proof',
                        Body: 'PNG, MP4, MP3, SVG, and spoofed PNG attached.',
                        IsRead: false,
                        CreatedAt: '2026-12-29T18:00:00.000Z',
                        Attachments: [
                            { ID: 'att-img', FileName: 'teams-image-1.png', ContentType: 'application/octet-stream', SizeBytes: 68, ContentBase64: TINY_PNG_BASE64 },
                            { ID: 'att-vid', FileName: 'cellar-tour.mp4', ContentType: 'application/octet-stream', SizeBytes: 12, ContentBase64: FAKE_MP4_BASE64 },
                            { ID: 'att-aud', FileName: 'tasting-note.mp3', ContentType: 'application/octet-stream', SizeBytes: 10, ContentBase64: FAKE_MP3_BASE64 },
                            { ID: 'att-svg', FileName: 'crest.svg', ContentType: 'image/svg+xml', SizeBytes: 75, ContentBase64: SPOOFED_SVG_BASE64 },
                            { ID: 'att-spoof', FileName: 'spoof.png', ContentType: 'image/png', SizeBytes: 75, ContentBase64: SPOOFED_SVG_BASE64 },
                        ],
                    },
                ],
                Events: [],
                SlackChannels: [],
                SlackMessages: [],
                TeamsChats: [],
                TeamsMessages: [],
            }),
            'utf8',
        );

        const acct = await ctx.Provider.GetEntityObject<MJInboxAccountEntity>('MJ: Inbox Accounts', owner);
        acct.NewRecord();
        acct.OwnerUserID = owner.ID;
        acct.ChannelTypeID = localChannelType.ID;
        acct.DisplayLabel = `IMT Media ${suffix}`;
        acct.AddressOrHandle = mailbox;
        acct.AccountScope = 'Personal';
        acct.IsActive = true;
        acct.SyncPolicyJSON = JSON.stringify({ PersistWrites: false, EnabledSources: ['Email'] });
        Assert(await acct.Save(), `IMT: save account failed: ${acct.LatestResult?.CompleteMessage ?? ''}`);
        accountId = acct.ID;

        const syncRes = await service.SyncAccount(ctx.Provider, owner, accountId, true);
        Assert(syncRes.Success, `IMT: SyncAccount failed: ${syncRes.ErrorMessage ?? ''}`);

        const msgRes = await rv.RunView<MJInboxMessageEntity>(
            {
                EntityName: 'MJ: Inbox Messages',
                ExtraFilter: `AccountID = '${EscapeSQLString(accountId)}'`,
                MaxRows: 5,
                BypassCache: true,
                ResultType: 'entity_object',
            },
            sysUser,
        );
        Assert(msgRes.Success && msgRes.Results.length === 1, 'IMT: expected 1 synced message');
        return { AccountID: accountId, MessageID: msgRes.Results[0]!.ID, Cleanup: cleanup };
    } catch (err) {
        await cleanup().catch(() => undefined);
        throw err;
    }
}

async function imt1AuthenticatedMediaProxyAndMimeSafety(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const service = new InboxService({ HmacSecret: IMT_HMAC_SECRET });
    const alice = await createIsolatedFixtureUser(ctx, sysUser, 'alice', suffix);

    try {
        const seeded = await seedMediaLocalMailbox(ctx, sysUser, alice.User, service, suffix);
        try {
            // 1. Raster PNG thumbnail passes & sniffs image/png even from application/octet-stream
            const imgThumb = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-img', 'thumbnail');
            Assert(imgThumb.Success === true, `IMT1: expected PNG thumbnail success, got ${imgThumb.ErrorMessage ?? ''}`);
            AssertEqual(imgThumb.ContentType, 'image/png', 'IMT1: PNG thumbnail MIME must resolve to image/png');
            AssertEqual(imgThumb.Base64Content, TINY_PNG_BASE64, 'IMT1: PNG thumbnail bytes must match');

            // 2. Full video & audio proxy return inferred safe playback MIME types + exact bytes
            const vidRes = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-vid', 'full');
            Assert(vidRes.Success === true, `IMT1: expected video content success, got ${vidRes.ErrorMessage ?? ''}`);
            AssertEqual(vidRes.ContentType, 'video/mp4', 'IMT1: video MIME inferred cleanly');
            AssertEqual(vidRes.Base64Content, FAKE_MP4_BASE64, 'IMT1: video bytes must match');

            const audRes = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-aud', 'full');
            Assert(audRes.Success === true, `IMT1: expected audio content success, got ${audRes.ErrorMessage ?? ''}`);
            AssertEqual(audRes.ContentType, 'audio/mpeg', 'IMT1: audio MIME inferred cleanly');
            AssertEqual(audRes.Base64Content, FAKE_MP3_BASE64, 'IMT1: audio bytes must match');

            // 3. SVG & spoofed SVG-as-PNG thumbnails MUST be strictly rejected
            const svgThumb = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-svg', 'thumbnail');
            Assert(svgThumb.Success === false, 'IMT1: SVG thumbnail MUST be rejected');

            const spoofThumb = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-spoof', 'thumbnail');
            Assert(spoofThumb.Success === false, 'IMT1: spoofed SVG masquerading as image/png MUST be rejected');
        } finally {
            await seeded.Cleanup();
        }
    } finally {
        await alice.Cleanup();
    }
}

async function imt2CrossUserRlsDenialAndCacheIsolation(ctx: IntegrationCheckContext): Promise<void> {
    LoadInboxServer();
    const sysUser = await resolveSystemUser(ctx);
    const suffix = randomUUID().slice(0, 8);
    const service = new InboxService({ HmacSecret: IMT_HMAC_SECRET });
    const alice = await createIsolatedFixtureUser(ctx, sysUser, 'alice', `${suffix}a`);
    try {
        const bob = await createIsolatedFixtureUser(ctx, sysUser, 'bob', `${suffix}b`);
        try {
            const seeded = await seedMediaLocalMailbox(ctx, sysUser, alice.User, service, suffix);
            try {
                // Prime Alice's thumbnail cache first
                const aliceThumb = await service.GetAttachmentContent(ctx.Provider, alice.User, seeded.MessageID, 'att-img', 'thumbnail');
                Assert(aliceThumb.Success === true, 'IMT2: Alice must access her own thumbnail');

                // Bob MUST be denied on thumbnail (even with Alice's cache warm!) and on full video/audio
                const bobThumb = await service.GetAttachmentContent(ctx.Provider, bob.User, seeded.MessageID, 'att-img', 'thumbnail');
                Assert(bobThumb.Success === false, 'IMT2: Bob MUST be denied Alice thumbnail');
                Assert(!bobThumb.Base64Content, 'IMT2: Bob MUST receive zero bytes for Alice thumbnail');

                const bobVid = await service.GetAttachmentContent(ctx.Provider, bob.User, seeded.MessageID, 'att-vid', 'full');
                Assert(bobVid.Success === false, 'IMT2: Bob MUST be denied Alice video attachment');
                Assert(!bobVid.Base64Content, 'IMT2: Bob MUST receive zero bytes for Alice video');

                const bobAud = await service.GetAttachmentContent(ctx.Provider, bob.User, seeded.MessageID, 'att-aud', 'full');
                Assert(bobAud.Success === false, 'IMT2: Bob MUST be denied Alice audio attachment');
                Assert(!bobAud.Base64Content, 'IMT2: Bob MUST receive zero bytes for Alice audio');
            } finally {
                await seeded.Cleanup();
            }
        } finally {
            await bob.Cleanup();
        }
    } finally {
        await alice.Cleanup();
    }
}

export const InboxMediaPreviewTilesChecks: NamedCheck[] = [
    {
        Id: `${BUNDLE_NAME}.IMT1`,
        Name: 'IMT1 — Authenticated image thumbnail + video/audio attachment proxy and strict raster MIME safety',
        Fn: imt1AuthenticatedMediaProxyAndMimeSafety,
    },
    {
        Id: `${BUNDLE_NAME}.IMT2`,
        Name: 'IMT2 — Cross-user RLS denial and per-user thumbnail cache isolation across image, video, and audio',
        Fn: imt2CrossUserRlsDenialAndCacheIsolation,
    },
];

for (const check of InboxMediaPreviewTilesChecks) IntegrationCheckRegistry.Instance.Register(check);
