/**
 * messaging-bots.checks.ts: the 'messaging-bots' bundle (MB1–MB4, MB-Slack). Runs the MessagingBots remote
 * operations against the live database: Save checks, Save → BuildAppPackage → Delete, the
 * entity permission refusal, and Save → Delete for a Slack app. Deterministic, no model calls, server transport.
 *
 * Every bot is named 'mj-it-mb-…'. Setup removes leftovers of an interrupted run; Teardown removes
 * them again and puts the Teams publisher details back.
 */
import { randomUUID } from 'node:crypto';
import { RunView, UserInfo, type RemoteOpResult } from '@memberjunction/core';
import {
    ApplicationSettingEngine,
    MessagingBotEngine,
    MessagingBotsBuildAppPackageOperation,
    MessagingBotsDeleteOperation,
    MessagingBotsSaveOperation,
    TEAMS_PUBLISHER_DETAILS_SETTING,
    type MJCredentialEntity,
    type MJMessagingBotEntityExtended,
} from '@memberjunction/core-entities';
import { AIAgentPermissionHelper, AIEngineBase } from '@memberjunction/ai-engine-base';
import { EscapeSQLString } from '@memberjunction/global';
import { LoadMessagingBotOperations } from '@memberjunction/server/messaging-bot-operations';
import { Assert, AssertEqual, IntegrationCheckRegistry, SkipCheck } from '@memberjunction/testing-integration';
import type { IntegrationCheckContext, NamedCheck } from '@memberjunction/testing-integration';
import { EncryptionUnavailableReason, MUTATION_TIER_OFF_REASON, MutationTierOn } from './fixture-gates';

LoadMessagingBotOperations();

const BUNDLE = 'messaging-bots';
const PREFIX = 'mj-it-mb-';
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
    /** The publisher details value before Setup, to put back in Teardown. Undefined when there was none. */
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

/** MB1: Save refuses bad values with a message for each field and writes nothing. */
async function checkMb1SaveChecks(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const result = output(
        await new MessagingBotsSaveOperation().Execute(
            { AgentID: f.AgentID, Name: `${PREFIX}bad`, AppID: 'not-a-guid', TenantID: 'contoso.com', ClientSecret: TEST_SECRET },
            { provider: ctx.Provider, user: ctx.User },
        ),
        'MessagingBots.Save',
    );
    AssertEqual(result.Success, false, 'MB1: Save must refuse the values');
    AssertEqual(result.Errors.map((error) => error.Field).join(','), 'AppID,TenantID', 'MB1: one message for AppID and one for TenantID');
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView({ EntityName: 'MJ: Messaging Bots', ExtraFilter: `Name='${PREFIX}bad'`, ResultType: 'simple' }, ctx.User);
    AssertEqual(rows.Results.length, 0, 'MB1: no bot row is saved');
}

/** MB2: Save → BuildAppPackage → Delete, with the credential saved and removed with the bot. */
async function checkMb2SavePackageDelete(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}${Date.now()}`;
    const saveResult = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: name, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingBots.Save');
    try {
        Assert(saved.Success && !!saved.BotID && !!saved.Path, `MB2: Save must succeed: ${JSON.stringify(saved.Errors)}`);
        Assert(!JSON.stringify(saveResult).includes(TEST_SECRET), 'MB2: the Save result must not hold the secret');

        const bot = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
        Assert(await bot.Load(saved.BotID!), 'MB2: the saved bot loads');
        const credential = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        Assert(await credential.Load(bot.CredentialID), 'MB2: the bot credential loads');
        AssertEqual(credential.Name, `Teams app: ${name}`, 'MB2: the credential name');

        const appPackage = output(await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: bot.ID }, options), 'MessagingBots.BuildAppPackage');
        AssertEqual(appPackage.AppVersion, '1.0.1', 'MB2: the first package raises 1.0.0 to 1.0.1');
        Assert(Buffer.from(appPackage.ZipBase64, 'base64').subarray(0, 2).toString('latin1') === 'PK', 'MB2: the package is a zip');
        Assert(await bot.Load(bot.ID), 'MB2: the bot loads again');
        AssertEqual(bot.AppVersion, '1.0.1', 'MB2: the version is saved on the bot');

        const deleted = output(await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, options), 'MessagingBots.Delete');
        AssertEqual(deleted.Deleted, true, 'MB2: Delete reports the delete');
        const botAfter = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
        AssertEqual(await botAfter.Load(bot.ID), false, 'MB2: the bot row is gone');
        const credentialAfter = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        AssertEqual(await credentialAfter.Load(bot.CredentialID), false, 'MB2: the credential row is gone');
    } finally {
        await deleteBotIfPresent(saved.BotID, ctx);
    }
}

/** Deletes the bot when its row still loads, so a failed check leaves no bot. Ignores the result. */
async function deleteBotIfPresent(botID: string | null | undefined, ctx: IntegrationCheckContext): Promise<void> {
    if (!botID) {
        return;
    }
    const bot = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
    if (await bot.Load(botID)) {
        await new MessagingBotsDeleteOperation().Execute({ BotID: botID }, { provider: ctx.Provider, user: ctx.User });
    }
}

/** MB-Slack: Save → Delete for a Slack agent app, with the Slack App credential saved and removed with the app. */
async function checkMbSlackSaveDelete(ctx: IntegrationCheckContext): Promise<void> {
    fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const name = `${PREFIX}slack-${Date.now()}`;
    const saveResult = await new MessagingBotsSaveOperation().Execute(
        {
            Platform: 'Slack', AgentID: slackAgentID(), Name: name, AppID: TEST_SLACK_APP_ID, Path: name,
            BotToken: TEST_SLACK_BOT_TOKEN, SigningSecret: TEST_SLACK_SIGNING_SECRET,
        },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingBots.Save');
    try {
        Assert(saved.Success && !!saved.BotID, `MB-Slack: Save must succeed: ${JSON.stringify(saved.Errors)}`);
        AssertEqual(saved.Path, name, 'MB-Slack: the app keeps the path from the input');
        Assert(!JSON.stringify(saveResult).includes(TEST_SLACK_BOT_TOKEN), 'MB-Slack: the Save result must not hold the token');
        const bot = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
        Assert(await bot.Load(saved.BotID!), 'MB-Slack: the saved app loads');
        AssertEqual(bot.Platform, 'Slack', 'MB-Slack: the platform');
        const credential = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        Assert(await credential.Load(bot.CredentialID), 'MB-Slack: the app credential loads');
        AssertEqual(credential.Name, `Slack app: ${name}`, 'MB-Slack: the credential name');

        const deleted = output(await new MessagingBotsDeleteOperation().Execute({ BotID: bot.ID }, options), 'MessagingBots.Delete');
        AssertEqual(deleted.Deleted, true, 'MB-Slack: Delete reports the delete');
        const botAfter = await ctx.Provider.GetEntityObject<MJMessagingBotEntityExtended>('MJ: Messaging Bots', ctx.User);
        AssertEqual(await botAfter.Load(bot.ID), false, 'MB-Slack: the app row is gone');
        const credentialAfter = await ctx.Provider.GetEntityObject<MJCredentialEntity>('MJ: Credentials', ctx.User);
        AssertEqual(await credentialAfter.Load(bot.CredentialID), false, 'MB-Slack: the credential row is gone');
    } finally {
        await deleteBotIfPresent(saved.BotID, ctx);
    }
}

/** An active, directly runnable agent without a Slack app. */
function slackAgentID(): string {
    const agent = AIEngineBase.Instance.Agents.find((candidate) =>
        candidate.Status === 'Active'
        && AIAgentPermissionHelper.IsDirectlyDiscoverable(candidate)
        && !MessagingBotEngine.Instance.BotForAgent(candidate.ID, 'Slack'));
    Assert(!!agent, 'MB-Slack: no active, directly runnable agent without a Slack app');
    return agent!.ID;
}

/** The check user with only the named role, so the operations check that role's entity permissions. */
async function userWithOnlyRole(ctx: IntegrationCheckContext, roleName: string, checkLabel: string): Promise<UserInfo> {
    const role = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string; Name: string }>(
        { EntityName: 'MJ: Roles', ExtraFilter: `Name='${EscapeSQLString(roleName)}'`, Fields: ['ID', 'Name'], ResultType: 'simple' },
        ctx.User,
    );
    Assert(role.Success && role.Results.length === 1, `${checkLabel}: the ${roleName} role exists`);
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

/** MB3: a UI-role user can read bots but cannot save, package or delete them. */
async function checkMb3UiRoleRefused(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const uiUser = await userWithOnlyRole(ctx, 'UI', 'MB3');
    const options = { provider: ctx.Provider, user: uiUser };
    const save = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: `${PREFIX}ui`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    AssertEqual(save.ResultCode, 'FORBIDDEN', 'MB3: Save is refused for the UI role');
    const build = await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: randomUUID() }, options);
    AssertEqual(build.ResultCode, 'FORBIDDEN', 'MB3: BuildAppPackage is refused for the UI role');
    const remove = await new MessagingBotsDeleteOperation().Execute({ BotID: randomUUID() }, options);
    AssertEqual(remove.ResultCode, 'FORBIDDEN', 'MB3: Delete is refused for the UI role');
}

/** MB5: an Integration-role user can save, package and delete an app. */
async function checkMb5IntegrationRoleChanges(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const integrationUser = await userWithOnlyRole(ctx, 'Integration', 'MB5');
    const options = { provider: ctx.Provider, user: integrationUser };
    const saveResult = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: `${PREFIX}integration-${Date.now()}`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    const unavailable = !saveResult.Success ? EncryptionUnavailableReason(saveResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const saved = output(saveResult, 'MessagingBots.Save');
    try {
        Assert(saved.Success && !!saved.BotID, `MB5: Save must succeed for the Integration role: ${JSON.stringify(saved.Errors)}`);
        output(await new MessagingBotsBuildAppPackageOperation().Execute({ BotID: saved.BotID! }, options), 'MessagingBots.BuildAppPackage');
        const deleted = output(await new MessagingBotsDeleteOperation().Execute({ BotID: saved.BotID! }, options), 'MessagingBots.Delete');
        AssertEqual(deleted.Deleted, true, 'MB5: Delete reports the delete for the Integration role');
    } finally {
        await deleteBotIfPresent(saved.BotID, ctx);
    }
}

/** MB4: a second bot for the same agent is refused. */
async function checkMb4OneBotPerAgent(ctx: IntegrationCheckContext): Promise<void> {
    const f = fx();
    const options = { provider: ctx.Provider, user: ctx.User };
    const firstResult = await new MessagingBotsSaveOperation().Execute(
        { AgentID: f.AgentID, Name: `${PREFIX}first-${Date.now()}`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
        options,
    );
    const unavailable = !firstResult.Success ? EncryptionUnavailableReason(firstResult.ErrorMessage ?? '') : undefined;
    if (unavailable) {
        SkipCheck(unavailable);
    }
    const first = output(firstResult, 'MessagingBots.Save');
    Assert(first.Success, `MB4: the first bot saves: ${JSON.stringify(first.Errors)}`);
    try {
        const second = output(await new MessagingBotsSaveOperation().Execute(
            { AgentID: f.AgentID, Name: `${PREFIX}second`, AppID: randomUUID().toUpperCase(), TenantID: 'botframework.com', ClientSecret: TEST_SECRET },
            options,
        ), 'MessagingBots.Save');
        AssertEqual(second.Success, false, 'MB4: a second bot for the agent is refused');
        AssertEqual(second.Errors[0]?.Field, 'AgentID', 'MB4: the refusal names AgentID');
    } finally {
        output(await new MessagingBotsDeleteOperation().Execute({ BotID: first.BotID! }, options), 'MessagingBots.Delete');
    }
}

IntegrationCheckRegistry.Instance.RegisterLifecycle(BUNDLE, {
    Setup: async (ctx: IntegrationCheckContext) => {
        if (!MutationTierOn(ctx)) {
            skipReason = MUTATION_TIER_OFF_REASON;
            return;
        }
        skipReason = undefined;
        await MessagingBotEngine.Instance.Config(true, ctx.User, ctx.Provider);
        await AIEngineBase.Instance.Config(false, ctx.User, ctx.Provider);
        await removeLeftovers(ctx);
        const agent = AIEngineBase.Instance.Agents.find((candidate) =>
            candidate.Status === 'Active'
            && AIAgentPermissionHelper.IsDirectlyDiscoverable(candidate)
            && !MessagingBotEngine.Instance.BotForAgent(candidate.ID, 'Teams'));
        Assert(!!agent, `${BUNDLE} Setup: no active, directly runnable agent without a Teams bot`);
        const oldValue = ApplicationSettingEngine.Instance.GetSetting(TEAMS_PUBLISHER_DETAILS_SETTING);
        const publisherSave = await MessagingBotEngine.Instance.SaveTeamsPublisherDetails(TEST_PUBLISHER, ctx.User);
        Assert(publisherSave.Success, `${BUNDLE} Setup: could not save the Teams publisher details: ${publisherSave.ErrorMessage ?? ''}`);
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

/** Deletes every 'mj-it-mb-' bot and its credential through the Delete operation. */
async function removeLeftovers(ctx: IntegrationCheckContext): Promise<void> {
    const rows = await RunView.FromMetadataProvider(ctx.Provider).RunView<{ ID: string }>(
        { EntityName: 'MJ: Messaging Bots', ExtraFilter: `Name LIKE '${EscapeSQLString(PREFIX)}%'`, Fields: ['ID'], ResultType: 'simple' },
        ctx.User,
    );
    for (const row of rows.Results ?? []) {
        await new MessagingBotsDeleteOperation().Execute({ BotID: row.ID }, { provider: ctx.Provider, user: ctx.User }).catch(() => undefined);
    }
}

export const MessagingBotsChecks: NamedCheck[] = [
    { Id: `${BUNDLE}.MB1`, Name: 'MB1: Save refuses bad values with field messages and writes nothing', Fn: checkMb1SaveChecks, RequiresMutation: true },
    { Id: `${BUNDLE}.MB2`, Name: 'MB2: Save → BuildAppPackage → Delete keeps the bot and credential together', Fn: checkMb2SavePackageDelete, RequiresMutation: true },
    { Id: `${BUNDLE}.MB3`, Name: 'MB3: the UI role cannot save, package or delete bots', Fn: checkMb3UiRoleRefused, RequiresMutation: true },
    { Id: `${BUNDLE}.MB4`, Name: 'MB4: one bot per agent', Fn: checkMb4OneBotPerAgent, RequiresMutation: true },
    { Id: `${BUNDLE}.MB5`, Name: 'MB5: the Integration role can save, package and delete apps', Fn: checkMb5IntegrationRoleChanges, RequiresMutation: true },
    { Id: `${BUNDLE}.MB-Slack`, Name: 'MB-Slack: Save → Delete keeps the Slack app and its credential together', Fn: checkMbSlackSaveDelete, RequiresMutation: true },
];

for (const check of MessagingBotsChecks) {
    IntegrationCheckRegistry.Instance.Register(check);
}
