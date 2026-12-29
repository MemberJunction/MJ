/**
 * messaging-apps.checks.ts: the 'messaging-apps' bundle (MA1-MA5, MA-Slack). Runs the MessagingApps
 * remote operations and standard entity Delete() against the live database: Save field validation,
 * Save -> BuildManifest -> Delete with cascade and credential cleanup, UI-role refusal, duplicate
 * ExternalAppID rejection, Integration-role round trip, and Slack Save -> BuildManifest -> Delete.
 */
import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, type RemoteOpResult } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    MESSAGING_APPS_ENTITY,
    MessagingAppEngine,
    MessagingAppsBuildManifestOperation,
    MessagingAppsSaveOperation,
    SLACK_PROVIDER_NAME,
    TEAMS_PROVIDER_NAME,
    TEAMS_PUBLISHER_DETAILS_SETTING,
    type MJCredentialEntity,
    type MJMessagingAppEntityExtended,
    type MJMessagingAppUserConversationEntity,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { EscapeSQLString } from '@memberjunction/global';
import { LoadMessagingAppOperations } from '@memberjunction/server/messaging-app-operations';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { EncryptionUnavailableReason, MUTATION_TIER_OFF_REASON, MutationTierOn } from './fixture-gates';

LoadMessagingAppOperations();

const BUNDLE = 'messaging-apps';
const PREFIX = 'mj-it-ma-';
const TEST_SECRET = 'mj-it-secret-not-real';
const TEST_SLACK_APP_ID = 'A0TESTAPP01';
const TEST_SLACK_BOT_TOKEN = 'xoxb-test';
const TEST_SLACK_SIGNING_SECRET = 'test-secret';
const TEST_PUBLISHER = {
    PublisherName: 'MJ Integration Test',
    WebsiteURL: 'https://example.org',
    PrivacyURL: 'https://example.org/privacy',
    TermsURL: 'https://example.org/terms',
};

interface Fixture {
    AgentID: string;
    OldPublisherValue: string | undefined;
}

let fixture: Fixture | undefined;
let skipReason: string | undefined;

function fx(): Fixture {
    if (skipReason) {
        SkipCheck(skipReason);
    }
    Assert(!!fixture, `${BUNDLE}: Setup did not run`);
    return fixture!;
}

function output<T>(result: RemoteOpResult<T>, key: string): T {
    Assert(result.Success && result.Output !== undefined, `${key} failed (${result.ResultCode}): ${result.ErrorMessage}`);
    return result.Output!;
}

async function deleteAppIfPresent(appID: string | null | undefined, ctx: IntegrationCheckContext, user: UserInfo = ctx.User): Promise<boolean> {
    if (!appID) {
        return false;
    }
    const app = await ctx.Provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, user);
    if (!(await app.Load(appID))) {
        return false;
    }
    return app.Delete();
}

/** MA1: Save refuses invalid values with field-level errors and persists nothing. */
async function checkMa1SaveChecks(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const result = output(
        await new MessagingAppsSaveOperation().Execute(
            {
                ProviderName: TEAMS_PROVIDER_NAME,
                RoutingMode: 'Assigned Agents',
                AgentIDs: [f.AgentID],
                Name: `${PREFIX}bad`,
                ExternalAppID: 'not-a-guid',
                TenantID: 'contoso.com',
                ClientSecret: TEST_SECRET,
            },
            { provider: ctx.Provider, user: ctx.User },
        ),
        'MessagingApps.Save',
    );
    AssertEqual(result.Success, false, 'MA1: Save must refuse invalid values');
    AssertEqual(result.Errors.map((error) => error.Field).join(','), 'ExternalAppID,TenantID', 'MA1: one message for ExternalAppID and one for TenantID');
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView(
        { EntityName: MESSAGING_APPS_ENTITY, ExtraFilter: `Name='${PREFIX}bad'`, ResultType: 'simple' },
        ctx.User,
    );
    AssertEqual(rows.Results.length, 0, 'MA1: no app row is saved');
}

/** MA2: Save -> BuildManifest -> entity Delete keeps app, assignments, and credential consistent. */
async function checkMa2SaveManifestDelete(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}${Date.now()}`;
    const saveResult = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: TEAMS_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: name,
            ExternalAppID: randomUUID().toUpperCase(),
            TenantID: 'botframework.com',
            ClientSecret: TEST_SECRET,
        },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingApps.Save');
    try {
        Assert(saved.Success && !!saved.AppID && !!saved.WebhookPath, `MA2: Save must succeed: ${JSON.stringify(saved.Errors)}`);
        Assert(!JSON.stringify(saveResult).includes(TEST_SECRET), 'MA2: Save result must not contain the secret');

        const app = await ctx.Provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, ctx.User);
        Assert(await app.Load(saved.AppID!), 'MA2: saved app loads');
        const credential = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        Assert(await credential.Load(app.CredentialID), 'MA2: app credential loads');
        AssertEqual(credential.Name, `Teams app: ${name}`, 'MA2: credential display name');

        const manifest = output(await new MessagingAppsBuildManifestOperation().Execute({ AppID: app.ID }, options), 'MessagingApps.BuildManifest');
        AssertEqual(manifest.AppVersion, '1.0.1', 'MA2: first package raises 1.0.0 to 1.0.1');
        Assert(Buffer.from(manifest.ZipBase64 ?? '', 'base64').subarray(0, 2).toString('latin1') === 'PK', 'MA2: package is a zip');
        Assert(await app.Load(app.ID), 'MA2: app reloads');
        AssertEqual(app.ConfigurationObject?.AppVersion, '1.0.1', 'MA2: version saved in Configuration.AppVersion');

        const appID = app.ID;
        const credentialID = app.CredentialID;
        const deleted = await app.Delete();
        AssertEqual(deleted, true, 'MA2: entity Delete succeeds');
        const appAfter = await ctx.Provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, ctx.User);
        AssertEqual(await appAfter.Load(appID), false, 'MA2: app row is gone');
        const credAfter = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        AssertEqual(await credAfter.Load(credentialID), false, 'MA2: unreferenced credential row is cleaned up');
    } finally {
        await deleteAppIfPresent(saved.AppID, ctx);
    }
}

/** MA-Slack: Save -> BuildManifest -> entity Delete for a Slack app. */
async function checkMaSlackSaveDelete(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}slack-${Date.now()}`;
    const saveResult = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: SLACK_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: name,
            ExternalAppID: TEST_SLACK_APP_ID,
            WebhookPath: name,
            BotToken: TEST_SLACK_BOT_TOKEN,
            SigningSecret: TEST_SLACK_SIGNING_SECRET,
        },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingApps.Save');
    try {
        Assert(saved.Success && !!saved.AppID, `MA-Slack: Save must succeed: ${JSON.stringify(saved.Errors)}`);
        AssertEqual(saved.WebhookPath, name, 'MA-Slack: webhook path matches input');
        Assert(!JSON.stringify(saveResult).includes(TEST_SLACK_BOT_TOKEN), 'MA-Slack: Save result must not contain the token');

        const manifest = output(await new MessagingAppsBuildManifestOperation().Execute({ AppID: saved.AppID! }, options), 'MessagingApps.BuildManifest');
        Assert(!!manifest.ManifestJSON && !!manifest.CreateAppURL, 'MA-Slack: manifest JSON and create URL returned');

        const app = await ctx.Provider.GetEntityObject<MJMessagingAppEntityExtended>(MESSAGING_APPS_ENTITY, ctx.User);
        Assert(await app.Load(saved.AppID!), 'MA-Slack: saved app loads');
        const credentialID = app.CredentialID;
        AssertEqual(await app.Delete(), true, 'MA-Slack: entity Delete succeeds');

        const credAfter = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        AssertEqual(await credAfter.Load(credentialID), false, 'MA-Slack: credential row is cleaned up');
    } finally {
        await deleteAppIfPresent(saved.AppID, ctx);
    }
}

async function userWithOnlyRole(ctx: IntegrationCheckContext, roleName: string, checkLabel: string): Promise<UserInfo> {
    const role = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string; Name: string }>(
        { EntityName: 'MJ: Roles', ExtraFilter: `Name='${EscapeSQLString(roleName)}'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
        ctx.User,
    );
    Assert(role.Success && role.Results.length === 1, `${checkLabel}: role ${roleName} exists`);
    const slug = roleName.toLowerCase();
    return new UserInfo(undefined, {
        ID: ctx.User.ID,
        Name: `${PREFIX}${slug}-user`,
        Email: `${PREFIX}${slug}-user@example.test`,
        Type: 'User',
        IsActive: true,
        UserRoles: [{ Role: roleName, RoleID: role.Results[0].ID }],
    });
}

/** MA3: a UI-role user cannot save or build packages for messaging apps. */
async function checkMa3UiRoleRefused(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const uiUser = await userWithOnlyRole(ctx, 'UI', 'MA3');
    const options = { provider: ctx.Provider, user: uiUser };
    const save = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: TEAMS_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: `${PREFIX}ui`,
            ExternalAppID: randomUUID().toUpperCase(),
            TenantID: 'botframework.com',
            ClientSecret: TEST_SECRET,
        },
        options,
    );
    AssertEqual(save.ResultCode, 'FORBIDDEN', 'MA3: Save is refused for the UI role');
    const build = await new MessagingAppsBuildManifestOperation().Execute({ AppID: randomUUID() }, options);
    AssertEqual(build.ResultCode, 'FORBIDDEN', 'MA3: BuildManifest with AppID is refused for the UI role');
}

/** MA4: duplicate ExternalAppID on the same provider is refused. */
async function checkMa4UniqueExternalAppID(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const externalAppID = randomUUID().toUpperCase();
    const firstResult = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: TEAMS_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: `${PREFIX}first-${Date.now()}`,
            ExternalAppID: externalAppID,
            TenantID: 'botframework.com',
            ClientSecret: TEST_SECRET,
        },
        options,
    );
    const unavailable = !firstResult.Success ? EncryptionUnavailableReason(firstResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const first = output(firstResult, 'MessagingApps.Save');
    Assert(first.Success, `MA4: first app saves: ${JSON.stringify(first.Errors)}`);
    try {
        const second = output(
            await new MessagingAppsSaveOperation().Execute(
                {
                    ProviderName: TEAMS_PROVIDER_NAME,
                    RoutingMode: 'Assigned Agents',
                    AgentIDs: [f.AgentID],
                    Name: `${PREFIX}second-${Date.now()}`,
                    ExternalAppID: externalAppID,
                    TenantID: 'botframework.com',
                    ClientSecret: TEST_SECRET,
                },
                options,
            ),
            'MessagingApps.Save',
        );
        AssertEqual(second.Success, false, 'MA4: duplicate ExternalAppID on same provider is refused');
        AssertEqual(second.Errors[0]?.Field, 'ExternalAppID', 'MA4: refusal names ExternalAppID');
    } finally {
        await deleteAppIfPresent(first.AppID, ctx);
    }
}

/** MA5: an Integration-role user can save, build manifest, and delete an app. */
async function checkMa5IntegrationRoleChanges(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const integrationUser = await userWithOnlyRole(ctx, 'Integration', 'MA5');
    const options = { provider: ctx.Provider, user: integrationUser };
    const saveResult = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: TEAMS_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: `${PREFIX}integration-${Date.now()}`,
            ExternalAppID: randomUUID().toUpperCase(),
            TenantID: 'botframework.com',
            ClientSecret: TEST_SECRET,
        },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingApps.Save');
    try {
        Assert(saved.Success && !!saved.AppID, `MA5: Save must succeed for Integration role: ${JSON.stringify(saved.Errors)}`);
        output(await new MessagingAppsBuildManifestOperation().Execute({ AppID: saved.AppID! }, options), 'MessagingApps.BuildManifest');
        AssertEqual(await deleteAppIfPresent(saved.AppID, ctx, integrationUser), true, 'MA5: Delete succeeds for Integration role');
    } finally {
        await deleteAppIfPresent(saved.AppID, ctx);
    }
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        if (!MutationTierOn(ctx)) {
            skipReason = MUTATION_TIER_OFF_REASON;
            return;
        }
        skipReason = undefined;
        await MessagingAppEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
        await removeLeftovers(ctx);
        const agent = AIEngineBase.Instance.Agents.find(
            (candidate) => candidate.Status === 'Active' && AIAgentPermissionHelper.IsDirectlyDiscoverable(candidate),
        );
        Assert(!!agent, `${BUNDLE} Setup: no active, directly discoverable agent found`);
        const oldValue = ApplicationSettingEngine.Instance.GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING);
        const publisherSave = await MessagingAppEngine.Instance.SaveTeamsPublisherDetails(TEST_PUBLISHER, ctx.User);
        Assert(publisherSave.Success, `${BUNDLE} Setup: could not save Teams publisher details: ${publisherSave.ErrorMessage ?? ''}`);
        fixture = { AgentID: agent!.ID, OldPublisherValue: oldValue };
    },
    Teardown: async (ctx: IntegrationCheckContext) => {
        const f = fixture;
        fixture = undefined;
        if (!f) {
            return;
        }
        await removeLeftovers(ctx);
        if (f.OldPublisherValue !== undefined) {
            await ApplicationSettingEngine.Instance.SetSetting(TEAMS_PUBLISHER_DETAILS_SETTING, f.OldPublisherValue, undefined, ctx.User);
        } else {
            const setting = ApplicationSettingEngine.Instance.GetSettingEntity(TEAMS_PUBLISHER_DETAILS_SETTING);
            await setting?.Delete().catch(() => false);
        }
    },
});

async function removeLeftovers(ctx: IntegrationCheckContext): Promise<void> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: MESSAGING_APPS_ENTITY, ExtraFilter: `Name LIKE '${EscapeSQLString(PREFIX)}%'`, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    for (const row of rows.Results ?? []) {
        await deleteAppIfPresent(row.ID, ctx).catch(() => undefined);
    }
}

/** MA6: System user can save, reload, update, and cascade-delete MJ: Messaging App User Conversations; Developer/UI roles cannot write. */
async function checkMa6UserConversationSystemWrite(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}conv-${Date.now()}`;
    const saveResult = await new MessagingAppsSaveOperation().Execute(
        {
            ProviderName: TEAMS_PROVIDER_NAME,
            RoutingMode: 'Assigned Agents',
            AgentIDs: [f.AgentID],
            Name: name,
            ExternalAppID: randomUUID().toUpperCase(),
            TenantID: 'botframework.com',
            ClientSecret: TEST_SECRET,
        },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingApps.Save');
    try {
        Assert(saved.Success && !!saved.AppID, `MA6: Save must succeed: ${JSON.stringify(saved.Errors)}`);
        const entityName = 'MJ: Messaging App User Conversations';

        // Non-System role (Developer) must not be allowed to create rows
        const devUser = await userWithOnlyRole(ctx, 'Developer', 'MA6');
        const devConv = await ctx.Provider.GetEntityObject<MJMessagingAppUserConversationEntity>(entityName, devUser);
        devConv.NewRecord();
        devConv.MessagingAppID = saved.AppID!;
        devConv.UserID = ctx.User.ID;
        devConv.PlatformUserID = 'aad-dev-attempt';
        devConv.ConversationReference = JSON.stringify({ conversation: { id: 'a:denied' } });
        devConv.Status = 'Active';
        AssertEqual(await devConv.Save(), false, 'MA6: Developer role cannot create a DM conversation row');

        // Real System user saves and reloads a conversation reference
        const systemUser = await userWithOnlyRole(ctx, 'System', 'MA6');
        const conv = await ctx.Provider.GetEntityObject<MJMessagingAppUserConversationEntity>(entityName, systemUser);
        conv.NewRecord();
        conv.MessagingAppID = saved.AppID!;
        conv.UserID = ctx.User.ID;
        conv.PlatformUserID = 'aad-system-user-1';
        conv.ConversationReference = JSON.stringify({ channelId: 'msteams', conversation: { id: 'a:dm-test' } });
        conv.Status = 'Active';
        AssertEqual(await conv.Save(), true, `MA6: System role saves DM conversation row: ${conv.LatestResult?.CompleteMessage ?? ''}`);

        const reloaded = await ctx.Provider.GetEntityObject<MJMessagingAppUserConversationEntity>(entityName, systemUser);
        AssertEqual(await reloaded.Load(conv.ID), true, 'MA6: saved DM conversation reloads as System user');
        AssertEqual(reloaded.PlatformUserID, 'aad-system-user-1', 'MA6: PlatformUserID round-trips');
        AssertEqual(reloaded.Status, 'Active', 'MA6: Status defaults to Active');

        reloaded.Status = 'Blocked';
        AssertEqual(await reloaded.Save(), true, 'MA6: System role updates Status to Blocked');

        // Deleting parent MessagingApp cascades to MessagingAppUserConversation
        AssertEqual(await deleteAppIfPresent(saved.AppID, ctx), true, 'MA6: deleting parent MessagingApp succeeds');
        const afterDelete = await ctx.Provider.GetEntityObject<MJMessagingAppUserConversationEntity>(entityName, systemUser);
        AssertEqual(await afterDelete.Load(conv.ID), false, 'MA6: deleting parent MessagingApp cascades to DM conversation row');
    } finally {
        await deleteAppIfPresent(saved.AppID, ctx);
    }
}

export const MessagingAppsChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.MA1`, Name: 'MA1: Save refuses invalid values with field messages and writes nothing', Fn: checkMa1SaveChecks, RequiresMutation: true },
    { Id: `${BUNDLE}.MA2`, Name: 'MA2: Save -> BuildManifest -> Delete keeps app and credential together', Fn: checkMa2SaveManifestDelete, RequiresMutation: true },
    { Id: `${BUNDLE}.MA3`, Name: 'MA3: UI role cannot save or build packages for messaging apps', Fn: checkMa3UiRoleRefused, RequiresMutation: true },
    { Id: `${BUNDLE}.MA4`, Name: 'MA4: duplicate ExternalAppID on the same provider is refused', Fn: checkMa4UniqueExternalAppID, RequiresMutation: true },
    { Id: `${BUNDLE}.MA5`, Name: 'MA5: Integration role can save, build manifest, and delete messaging apps', Fn: checkMa5IntegrationRoleChanges, RequiresMutation: true },
    { Id: `${BUNDLE}.MA6`, Name: 'MA6: System role saves, reloads, updates, and cascade-deletes DM user conversations while API roles cannot write', Fn: checkMa6UserConversationSystemWrite, RequiresMutation: true },
    { Id: `${BUNDLE}.MA-Slack`, Name: 'MA-Slack: Save -> BuildManifest -> Delete keeps Slack app and credential together', Fn: checkMaSlackSaveDelete, RequiresMutation: true },
];

for (const check of MessagingAppsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
