import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock external MJ dependencies
vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, RunView: vi.fn(), LogError: vi.fn(), LogStatus: vi.fn() };
});

vi.mock('@memberjunction/generic-database-provider', () => {
    // Models the real UserCache: BaseSingleton's constructor returns the shared instance, and
    // `Instance` is the only supported accessor (see BaseMessagingAdapter.test.ts for the full
    // note — `new UserCache()` wipes the shared cache and is why this mock must expose Instance).
    const users = [{ ID: 'fallback', Email: 'bot@company.com', Name: 'Service Account' }];
    const store: { instance?: MockUserCache } = {};
    class MockUserCache {
        _users = users;
        get Users() { return this._users; }
        UserByEmail(email: string) {
            return this._users.find((u) => u.Email.toLowerCase() === email.trim().toLowerCase());
        }
        static get Instance(): MockUserCache {
            if (!store.instance) store.instance = new MockUserCache();
            return store.instance;
        }
    }
    return { UserCache: MockUserCache };
});

vi.mock('@memberjunction/ai-engine-base', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/ai-engine-base')>();
    const mockInstance = {
        Config: vi.fn().mockResolvedValue(undefined),
        Agents: [{ ID: 'agent-guid-123', Name: 'Default Agent', Status: 'Active', InvocationMode: 'Top-Level', ParentID: null }],
        AgentPermissions: [],
    };
    return {
        ...orig,
        AIEngineBase: {
            get Instance() { return mockInstance; },
        },
    };
});

vi.mock('@memberjunction/ai-agents', () => ({
    AgentRunner: vi.fn().mockImplementation(() => ({
        RunAgent: vi.fn().mockResolvedValue({ success: true, payload: 'ok', agentRun: { Steps: [] } })
    }))
}));

vi.mock('@slack/web-api', () => ({
    WebClient: vi.fn()
}));

const notificationEngine = vi.hoisted(() => ({
    RegisterMessagingSender: vi.fn(),
    UnregisterMessagingSender: vi.fn(),
}));

vi.mock('@memberjunction/notifications', () => ({
    NotificationEngine: { get Instance() { return notificationEngine; } },
}));

const mocks = vi.hoisted(() => ({ cloudAdapterProcess: vi.fn(), authConfigs: [] as Record<string, unknown>[] }));
vi.mock('botbuilder', () => ({
    CloudAdapter: class MockCloudAdapter {
        process = mocks.cloudAdapterProcess;
        onTurnError: unknown = null;
        constructor(public readonly Auth: unknown) {}
    },
    ConfigurationBotFrameworkAuthentication: class MockAuth {
        constructor(public readonly Config: Record<string, unknown>) {
            mocks.authConfigs.push(Config);
        }
    },
    TurnContext: { getConversationReference: vi.fn().mockReturnValue({}) },
    ActivityTypes: { Typing: 'typing', Message: 'message', Invoke: 'invoke', InvokeResponse: 'invokeResponse', InstallationUpdate: 'installationUpdate' },
}));

import { TeamsAdapter } from '../teams/TeamsAdapter.js';
import { ENV_MAIN_BOT_ID, TeamsBotHost } from '../teams/TeamsBotHost.js';
import type { MessagingAdapterSettings } from '../base/types.js';
import { FakeTeamsBotSources, MAIN_APP_ID, MAIN_BOT_ID, MainBotRecord, SAGE_APP_ID, SAGE_BOT_ID, SageBotRecord, TENANT_ID } from './fakes/teams-bot-fakes.js';

const baseSettings: MessagingAdapterSettings = { DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: '' };

function newHost(sources: FakeTeamsBotSources, onMainBotChanged = vi.fn()) {
    return new TeamsBotHost({ BaseSettings: baseSettings, Sources: sources, OnMainBotChanged: onMainBotChanged });
}

describe('TeamsBotHost', () => {
    beforeEach(() => {
        mocks.authConfigs.length = 0;
        vi.spyOn(TeamsAdapter.prototype, 'Initialize').mockResolvedValue(undefined);
    });

    it('builds one adapter for each active bot, each with its own app ID and tenant', async () => {
        const host = newHost(new FakeTeamsBotSources().WithMainAndSage());
        await host.Start();

        expect(host.Find(null)?.BotID).toBe(MAIN_BOT_ID);
        expect(host.Find('sage')?.BotID).toBe(SAGE_BOT_ID);
        expect(host.Find('SAGE')?.BotID).toBe(SAGE_BOT_ID);
        expect(host.Find('nope')).toBeUndefined();
        expect(mocks.authConfigs).toEqual([
            { MicrosoftAppId: MAIN_APP_ID, MicrosoftAppPassword: 'main-secret', MicrosoftAppType: 'SingleTenant', MicrosoftAppTenantId: TENANT_ID },
            { MicrosoftAppId: SAGE_APP_ID, MicrosoftAppPassword: 'sage-secret', MicrosoftAppType: 'MultiTenant', MicrosoftAppTenantId: '' },
        ]);
    });

    it('does not run a disabled bot', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records[1] = SageBotRecord({ Status: 'Disabled' });
        const host = newHost(sources);
        await host.Start();

        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((bot) => bot.Name === 'Sage')?.State).toBe('Disabled');
    });

    it('starts the other bots when one login fails, and reports the failure', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Logins.Set(SAGE_BOT_ID, new Error('The credential clientId is not the bot AppID'));
        const host = newHost(sources);
        await host.Start();

        expect(host.Find(null)).toBeDefined();
        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((bot) => bot.Name === 'Sage')).toMatchObject({ State: 'Failed', Reason: expect.stringContaining('clientId') });
    });

    it('rebuilds only the bot whose record changed', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();
        const mainBefore = host.Find(null);
        const sageBefore = host.Find('sage');

        sources.Records[1] = SageBotRecord({ Name: 'Sage 2' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find(null)).toBe(mainBefore);
        expect(host.Find('sage')).not.toBe(sageBefore);
        expect(host.Find('sage')?.Name).toBe('Sage 2');
    });

    it('rebuilds a bot when its artifact file switch changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();
        const sageBefore = host.Find('sage');

        sources.Records[1] = SageBotRecord({ AppSettingsObject: { SendArtifactFiles: true } });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find('sage')).not.toBe(sageBefore);
    });

    it('removes a bot that is disabled while running', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();

        sources.Records[1] = SageBotRecord({ Status: 'Disabled' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find('sage')).toBeUndefined();
    });

    it('rebuilds a bot when its credential changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const host = newHost(sources);
        await host.Start();
        const mainBefore = host.Find(null);
        const sageBefore = host.Find('sage');

        sources.Changes.next({ Kind: 'credential', CredentialID: SageBotRecord().CredentialID });
        await host.WhenIdle();

        expect(host.Find(null)).toBe(mainBefore);
        expect(host.Find('sage')).not.toBe(sageBefore);
    });

    it('tells the extension when the main bot starts and when it changes', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        const onMainBotChanged = vi.fn();
        const host = newHost(sources, onMainBotChanged);
        await host.Start();
        expect(onMainBotChanged).toHaveBeenCalledTimes(1);
        expect(onMainBotChanged.mock.calls[0][0]?.BotID).toBe(MAIN_BOT_ID);

        sources.Records[0] = MainBotRecord({ Name: 'MJ Bot 2' });
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(onMainBotChanged).toHaveBeenCalledTimes(2);
        expect(onMainBotChanged.mock.calls[1][0]?.Name).toBe('MJ Bot 2');
    });

    it('builds a bot added after start when Refresh is called, with no change event', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records = [MainBotRecord()];
        const host = newHost(sources);
        await host.Start();

        sources.Records.push(SageBotRecord());
        await host.Refresh();

        expect(host.Find('sage')?.BotID).toBe(SAGE_BOT_ID);
        expect(host.Status.find((bot) => bot.Name === 'Sage')?.State).toBe('Running');
    });

    it('runs the main bot from the environment login until a main bot record exists', async () => {
        const sources = new FakeTeamsBotSources().WithMainAndSage();
        sources.Records = [SageBotRecord()];
        const host = new TeamsBotHost({
            BaseSettings: baseSettings,
            Sources: sources,
            FallbackMainLogin: { AppID: MAIN_APP_ID, Secret: 'env-secret', TenantID: TENANT_ID },
            OnMainBotChanged: vi.fn(),
        });
        await host.Start();
        expect(host.Find(null)?.BotID).toBe(ENV_MAIN_BOT_ID);

        sources.Records.push(MainBotRecord());
        sources.Changes.next({ Kind: 'bots' });
        await host.WhenIdle();

        expect(host.Find(null)?.BotID).toBe(MAIN_BOT_ID);
    });
});
