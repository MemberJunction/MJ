import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Application, Request, Response } from 'express';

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

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...orig,
        RunView: class MockRunView {
            RunView = vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'agent-guid-123', Name: 'Default Agent' }] });
        },
        LogError: vi.fn(),
        LogStatus: vi.fn(),
    };
});

vi.mock('@memberjunction/generic-database-provider', () => {
    const users = [{ ID: 'fallback', Email: 'bot@company.com', Name: 'Service Account' }];
    const store: { instance?: MockUserCache } = {};
    class MockUserCache {
        _users = users;
        get Users() { return this._users; }
        UserByEmail(email: string) { return this._users.find((u) => u.Email.toLowerCase() === email.trim().toLowerCase()); }
        GetSystemUser = vi.fn(() => ({ ID: 'system-user', Email: 'system@company.com' }));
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
    return { ...orig, AIEngineBase: { get Instance() { return mockInstance; } } };
});

const notificationEngine = vi.hoisted(() => ({
    RegisterMessagingSender: vi.fn(),
    UnregisterMessagingSender: vi.fn(),
}));
vi.mock('@memberjunction/notifications', () => ({
    NotificationEngine: { get Instance() { return notificationEngine; } },
}));

import { TeamsMessagingExtension } from '../teams/TeamsMessagingExtension.js';
import { ReadTeamsAppLogin } from '../teams/teams-app-settings.js';
import type { TeamsAppHost } from '../teams/TeamsAppHost.js';
import type { MessagingAppSource } from '../base/messaging-app-source.js';
import type { ServerExtensionConfig } from '@memberjunction/server-extensions-core';
import type { UserInfo } from '@memberjunction/core';
import { FakeMessagingAppSource, TEAMS_MAIN_APP_ID, TEAMS_MAIN_ID, TEAMS_SAGE_ID, TEAMS_TENANT_ID, TeamsMainRecord, TeamsSageRecord } from './fakes/slack-app-fakes.js';

class TestTeamsExtension extends TeamsMessagingExtension {
    constructor(private readonly source: FakeMessagingAppSource) {
        super();
    }

    protected override async CreateTeamsAppSource(_contextUser: UserInfo): Promise<MessagingAppSource> {
        return this.source;
    }

    public get Host(): TeamsAppHost {
        return (this as unknown as { host: TeamsAppHost }).host;
    }
}

function createMockApp() {
    const routes: Array<{ path: string; handler: (req: Request, res: Response) => Promise<void> }> = [];
    const app = {
        post: vi.fn((path: string, ...handlers: Array<(req: Request, res: Response) => Promise<void>>) => {
            routes.push({ path, handler: handlers[handlers.length - 1] });
        }),
    } as unknown as Application;
    return { app, routes };
}

function createConfig(overrides: Record<string, unknown> = {}): ServerExtensionConfig {
    return {
        Enabled: true,
        DriverClass: 'TeamsMessagingExtension',
        RootPath: '/webhook/teams',
        Settings: {
            DefaultAgentName: 'Default Agent',
            ContextUserEmail: 'bot@company.com',
            ...overrides,
        },
    } as ServerExtensionConfig;
}

describe('TeamsMessagingExtension', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.authConfigs.length = 0;
        mocks.cloudAdapterProcess.mockResolvedValue(undefined);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('initializes Teams apps, registers webhook routes and NotificationEngine sender, and reports health', async () => {
        const { app } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        const ext = new TestTeamsExtension(source);

        const result = await ext.Initialize(app, createConfig());
        expect(result.Success).toBe(true);
        expect(result.RegisteredRoutes).toEqual(['POST /webhook/teams', 'POST /webhook/teams/:app']);
        expect(notificationEngine.RegisterMessagingSender).toHaveBeenCalledTimes(1);

        const health = await ext.HealthCheck();
        expect(health.Healthy).toBe(true);
        expect(health.Details).toEqual({
            apps: [
                { AppID: TEAMS_MAIN_ID, Name: 'MJ', WebhookPath: null, State: 'Running' },
                { AppID: TEAMS_SAGE_ID, Name: 'Sage', WebhookPath: 'sage', State: 'Running' },
            ],
            tenantConfigured: true,
        });

        await ext.Shutdown();
        expect(notificationEngine.UnregisterMessagingSender).toHaveBeenCalledWith('Microsoft Teams');
    });

    it('imports default Teams app from startup settings when none exists yet', async () => {
        const { app } = createMockApp();
        const source = new FakeMessagingAppSource();
        const ext = new TestTeamsExtension(source);

        const result = await ext.Initialize(
            app,
            createConfig({
                MicrosoftAppId: TEAMS_MAIN_APP_ID,
                MicrosoftAppPassword: 'env-secret',
                MicrosoftAppTenantId: TEAMS_TENANT_ID,
            }),
        );

        expect(result.Success).toBe(true);
        expect(source.SaveImportedDefaultApp).toHaveBeenCalledTimes(1);
    });

    it('routes /webhook/teams/:app to the matching app and returns 404 for unknown paths', async () => {
        const { app, routes } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        const ext = new TestTeamsExtension(source);
        await ext.Initialize(app, createConfig());

        const agentRoute = routes.find((r) => r.path === '/webhook/teams/:app')!;
        const resOk = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;
        await agentRoute.handler({ params: { app: 'sage' } } as unknown as Request, resOk);
        expect(mocks.cloudAdapterProcess).toHaveBeenCalledTimes(1);

        const resMissing = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;
        await agentRoute.handler({ params: { app: 'unknown' } } as unknown as Request, resMissing);
        expect(resMissing.status).toHaveBeenCalledWith(404);
    });

    it('reports Details.tenantConfigured accurately in HealthCheck', async () => {
        const origTenantEnv = process.env.MICROSOFT_APP_TENANT_ID;
        delete process.env.MICROSOFT_APP_TENANT_ID;
        try {
            const { app: app1 } = createMockApp();
            const source1 = new FakeMessagingAppSource();
            const ext1 = new TestTeamsExtension(source1);
            await ext1.Initialize(app1, createConfig({ MicrosoftAppTenantId: undefined, AllowedTenantIDs: undefined }));
            const unconfiguredHealth = await ext1.HealthCheck();
            expect(unconfiguredHealth.Healthy).toBe(true);
            expect(unconfiguredHealth.Details!.tenantConfigured).toBe(false);
            await ext1.Shutdown();

            const { app: app2 } = createMockApp();
            const source2 = new FakeMessagingAppSource().WithTeamsMainAndSage();
            const ext2 = new TestTeamsExtension(source2);
            await ext2.Initialize(app2, createConfig({ MicrosoftAppTenantId: 'tenant-guid-1234' }));
            const configuredHealth = await ext2.HealthCheck();
            expect(configuredHealth.Healthy).toBe(true);
            expect(configuredHealth.Details!.tenantConfigured).toBe(true);
            await ext2.Shutdown();
        } finally {
            if (origTenantEnv !== undefined) {
                process.env.MICROSOFT_APP_TENANT_ID = origTenantEnv;
            }
        }
    });

    it('skips when ContextUserEmail is the placeholder', async () => {
        const { app } = createMockApp();
        const ext = new TestTeamsExtension(new FakeMessagingAppSource());
        const result = await ext.Initialize(app, createConfig({ ContextUserEmail: 'your-service-account@company.com' }));
        expect(result.Success).toBe(false);
        expect(result.Skipped).toBe(true);
    });

    it('rebuilds newly added apps on RefreshApps', async () => {
        const { app } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        source.Records = [source.Records[0]];
        const ext = new TestTeamsExtension(source);
        await ext.Initialize(app, createConfig());

        source.Records.push(TeamsSageRecord());
        await ext.RefreshApps();
        const health = await ext.HealthCheck();
        expect((health.Details as { apps: unknown[] }).apps).toHaveLength(2);
    });

    it('keeps the configured tenant allowed when importing a MultiTenant Teams bot with a tenant ID', async () => {
        vi.stubEnv('MICROSOFT_APP_TENANT_ID', TEAMS_TENANT_ID);
        const { app } = createMockApp();
        const source = new FakeMessagingAppSource();
        source.SaveImportedDefaultApp.mockImplementationOnce(async (imported) => {
            const record = TeamsMainRecord({ ExternalAppID: imported.ExternalAppID });
            source.Records.push(record);
            const creds: Record<string, string> = {};
            for (const [k, v] of Object.entries(imported.Login)) {
                if (typeof v === 'string') creds[k] = v;
            }
            source.Credentials.Set(record.ID, creds);
        });
        const ext = new TestTeamsExtension(source);

        const result = await ext.Initialize(
            app,
            createConfig({
                MicrosoftAppId: TEAMS_MAIN_APP_ID,
                MicrosoftAppPassword: 'env-secret',
                MicrosoftAppType: 'MultiTenant',
            }),
        );

        expect(result.Success).toBe(true);
        const mainAdapter = ext.Host.MainApp!.Adapter;
        expect(mainAdapter.HasConfiguredTenants).toBe(true);
        expect(mainAdapter.IsFromRefusedTenant({ channelId: 'msteams', conversation: { tenantId: TEAMS_TENANT_ID } as never })).toBe(false);
        expect(mainAdapter.IsFromRefusedTenant({ channelId: 'msteams', conversation: { tenantId: '99999999-9999-9999-9999-999999999999' } as never })).toBe(true);
    });

    it('keeps MicrosoftAppTenantId from config allowed for a MultiTenant Teams bot with no env var', async () => {
        vi.stubEnv('MICROSOFT_APP_TENANT_ID', '');
        const { app } = createMockApp();
        const source = new FakeMessagingAppSource();
        source.SaveImportedDefaultApp.mockImplementationOnce(async (imported) => {
            const record = TeamsMainRecord({ ExternalAppID: imported.ExternalAppID });
            source.Records.push(record);
            const creds: Record<string, string> = {};
            for (const [k, v] of Object.entries(imported.Login)) {
                if (typeof v === 'string') creds[k] = v;
            }
            source.Credentials.Set(record.ID, creds);
        });
        const ext = new TestTeamsExtension(source);

        const result = await ext.Initialize(
            app,
            createConfig({
                MicrosoftAppId: TEAMS_MAIN_APP_ID,
                MicrosoftAppPassword: 'env-secret',
                MicrosoftAppType: 'MultiTenant',
                MicrosoftAppTenantId: TEAMS_TENANT_ID,
            }),
        );

        expect(result.Success).toBe(true);
        const mainAdapter = ext.Host.MainApp!.Adapter;
        expect(mainAdapter.HasConfiguredTenants).toBe(true);
        expect(mainAdapter.IsFromRefusedTenant({ channelId: 'msteams', conversation: { tenantId: TEAMS_TENANT_ID } as never })).toBe(false);
        expect(mainAdapter.IsFromRefusedTenant({ channelId: 'msteams', conversation: { tenantId: '99999999-9999-9999-9999-999999999999' } as never })).toBe(true);
    });

    it('continues starting existing agent apps when default app import fails', async () => {
        const { app, routes } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        source.Records = [source.Records[1]];
        source.SaveImportedDefaultApp.mockRejectedValueOnce(new Error('DB write failed'));
        const ext = new TestTeamsExtension(source);

        const result = await ext.Initialize(
            app,
            createConfig({
                MicrosoftAppId: TEAMS_MAIN_APP_ID,
                MicrosoftAppPassword: 'env-secret',
                MicrosoftAppTenantId: TEAMS_TENANT_ID,
            }),
        );

        expect(result.Success).toBe(true);
        expect(ext.Host.Apps).toHaveLength(1);
        const agentRoute = routes.find((r) => r.path === '/webhook/teams/:app')!;
        const res = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;
        await agentRoute.handler({ params: { app: 'sage' } } as unknown as Request, res);
        expect(mocks.cloudAdapterProcess).toHaveBeenCalledTimes(1);
    });

    it('refuses msteams turn activities from an untrusted tenant without calling HandleMessage', async () => {
        const { app, routes } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        const ext = new TestTeamsExtension(source);
        await ext.Initialize(app, createConfig());

        const handleMessageSpy = vi.spyOn(ext.Host.MainApp!.Adapter, 'HandleMessage').mockResolvedValue(undefined);
        mocks.cloudAdapterProcess.mockImplementationOnce(async (_req: unknown, _res: unknown, logic: (ctx: unknown) => Promise<void>) => {
            await logic({
                activity: {
                    type: 'message',
                    channelId: 'msteams',
                    text: 'hello',
                    conversation: { id: 'conv-1', tenantId: '99999999-9999-9999-9999-999999999999' },
                },
            });
        });

        const mainRoute = routes.find((r) => r.path === '/webhook/teams')!;
        const res = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;
        await mainRoute.handler({ params: {} } as unknown as Request, res);

        expect(handleMessageSpy).not.toHaveBeenCalled();
    });

    it('rejects a Teams credential whose clientId does not match ExternalAppID', () => {
        expect(() =>
            ReadTeamsAppLogin(TEAMS_MAIN_APP_ID, {
                tenantId: TEAMS_TENANT_ID,
                clientId: '99999999-9999-9999-9999-999999999999',
                clientSecret: 'secret',
            }),
        ).toThrow(/clientId does not match ExternalAppID/);
    });

    it('ignores fileConsent/invoke activities from non-Teams channels', async () => {
        const { app, routes } = createMockApp();
        const source = new FakeMessagingAppSource().WithTeamsMainAndSage();
        const ext = new TestTeamsExtension(source);
        await ext.Initialize(app, createConfig());

        const handleConsentSpy = vi.spyOn(ext.Host.MainApp!.Adapter, 'HandleFileConsent').mockResolvedValue(undefined);
        const sendActivity = vi.fn().mockResolvedValue(undefined);
        mocks.cloudAdapterProcess.mockImplementationOnce(async (_req: unknown, _res: unknown, logic: (ctx: unknown) => Promise<void>) => {
            await logic({
                activity: {
                    type: 'invoke',
                    name: 'fileConsent/invoke',
                    channelId: 'webchat',
                    value: { action: 'accept', context: { mjFileId: 'file-1' } },
                    conversation: { id: 'conv-1' },
                },
                sendActivity,
            });
        });

        const mainRoute = routes.find((r) => r.path === '/webhook/teams')!;
        const res = { status: vi.fn().mockReturnThis(), send: vi.fn() } as unknown as Response;
        await mainRoute.handler({ params: {} } as unknown as Request, res);

        expect(handleConsentSpy).not.toHaveBeenCalled();
    });
});
