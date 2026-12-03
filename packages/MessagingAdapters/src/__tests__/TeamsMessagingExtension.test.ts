/**
 * Unit tests for TeamsMessagingExtension.
 *
 * Tests extension initialization, shutdown, health check, route registration,
 * and webhook handling via CloudAdapter.process().
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Application } from 'express';

// ─── Mock botbuilder ─────────────────────────────────────────────────────────

const mocks = vi.hoisted(() => {
    const cloudAdapterProcess = vi.fn();
    return { cloudAdapterProcess };
});

vi.mock('botbuilder', () => {
    return {
        CloudAdapter: class MockCloudAdapter {
            process = mocks.cloudAdapterProcess;
            onTurnError: ((context: unknown, error: Error) => Promise<void>) | null = null;
        },
        ConfigurationBotFrameworkAuthentication: class MockAuth {
            constructor(_config: Record<string, unknown>) {}
        },
        TurnContext: { getConversationReference: vi.fn().mockReturnValue({}) },
        ActivityTypes: { Typing: 'typing', Message: 'message', Invoke: 'invoke', InvokeResponse: 'invokeResponse', InstallationUpdate: 'installationUpdate' },
    };
});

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

// ─── Import after mocks ─────────────────────────────────────────────────────

import { TeamsMessagingExtension } from '../teams/TeamsMessagingExtension.js';
import { TeamsAdapter } from '../teams/TeamsAdapter.js';
import { TeamsJobAlerts } from '../teams/TeamsJobAlerts.js';
import { ServerExtensionConfig } from '@memberjunction/server-extensions-core';

// ─── Test helpers ────────────────────────────────────────────────────────────

function createMockApp(): Application {
    const registeredRoutes: { method: string; path: string; handler: Function }[] = [];
    return {
        post: vi.fn((path: string, ...handlers: Function[]) => {
            registeredRoutes.push({ method: 'POST', path, handler: handlers[handlers.length - 1] });
        }),
        use: vi.fn(),
        _registeredRoutes: registeredRoutes,
    } as unknown as Application;
}

function createConfig(overrides: Partial<ServerExtensionConfig['Settings']> = {}): ServerExtensionConfig {
    return {
        Enabled: true,
        DriverClass: 'TeamsMessagingExtension',
        RootPath: '/webhook/teams',
        Settings: {
            DefaultAgentName: 'Sage',
            ContextUserEmail: 'bot@company.com',
            BotToken: '',
            MicrosoftAppId: 'ms-app-id',
            MicrosoftAppPassword: 'ms-app-password',
            ...overrides,
        }
    } as ServerExtensionConfig;
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('TeamsMessagingExtension', () => {
    let extension: TeamsMessagingExtension;

    beforeEach(async () => {
        mocks.cloudAdapterProcess.mockReset();

        const { RunView } = await import('@memberjunction/core');
        vi.mocked(RunView).mockImplementation(() => ({
            RunView: vi.fn().mockResolvedValue({
                Success: true,
                Results: [{ ID: 'agent-guid-123', Name: 'Default Agent' }]
            })
        }) as ReturnType<typeof vi.fn>);

        extension = new TeamsMessagingExtension();
    });

    describe('Initialize', () => {
        it('should initialize successfully with valid config', async () => {
            const app = createMockApp();
            const config = createConfig();

            const result = await extension.Initialize(app, config);

            expect(result.Success).toBe(true);
            expect(result.Message).toContain('Teams messaging extension loaded');
            expect(result.RegisteredRoutes).toEqual(['POST /webhook/teams']);
        });

        it('should register a POST route on the configured path', async () => {
            const app = createMockApp();
            const config = createConfig();

            await extension.Initialize(app, config);

            expect(app.post).toHaveBeenCalledWith(
                '/webhook/teams',
                expect.any(Function), // express.json()
                expect.any(Function)  // route handler
            );
        });

        it('should return failure when adapter initialization throws', async () => {
            const { RunView } = await import('@memberjunction/core');
            vi.mocked(RunView).mockImplementation(() => ({
                RunView: vi.fn().mockResolvedValue({ Success: false, Results: [] })
            }) as ReturnType<typeof vi.fn>);

            const app = createMockApp();
            const config = createConfig();

            const result = await extension.Initialize(app, config);

            expect(result.Success).toBe(false);
            expect(result.Message).toContain('Failed to initialize Teams extension');
        });

        it('should use env variables when settings not provided', async () => {
            const origId = process.env.MICROSOFT_APP_ID;
            const origPw = process.env.MICROSOFT_APP_PASSWORD;
            process.env.MICROSOFT_APP_ID = 'env-id';
            process.env.MICROSOFT_APP_PASSWORD = 'env-pw';

            const app = createMockApp();
            const config = createConfig({ MicrosoftAppId: undefined, MicrosoftAppPassword: undefined });

            const result = await extension.Initialize(app, config);
            expect(result.Success).toBe(true);

            process.env.MICROSOFT_APP_ID = origId;
            process.env.MICROSOFT_APP_PASSWORD = origPw;
        });
    });

    describe('Initialize — silent skip when not configured', () => {
        it('should skip (not fail) when ContextUserEmail is the placeholder default', async () => {
            const app = createMockApp();
            const config = createConfig({ ContextUserEmail: 'your-service-account@company.com' });

            const result = await extension.Initialize(app, config);

            expect(result.Success).toBe(false);
            expect(result.Skipped).toBe(true);
            expect(result.Message).toContain('ContextUserEmail');
        });

        it('should skip when MicrosoftAppId is missing (no env fallback)', async () => {
            const origId = process.env.MICROSOFT_APP_ID;
            delete process.env.MICROSOFT_APP_ID;

            const app = createMockApp();
            const config = createConfig({ MicrosoftAppId: undefined });

            const result = await extension.Initialize(app, config);

            expect(result.Skipped).toBe(true);
            expect(result.Message).toContain('MicrosoftAppId');

            if (origId !== undefined) process.env.MICROSOFT_APP_ID = origId;
        });

        it('should skip when MicrosoftAppPassword is missing (no env fallback)', async () => {
            const origPw = process.env.MICROSOFT_APP_PASSWORD;
            delete process.env.MICROSOFT_APP_PASSWORD;

            const app = createMockApp();
            const config = createConfig({ MicrosoftAppPassword: undefined });

            const result = await extension.Initialize(app, config);

            expect(result.Skipped).toBe(true);
            expect(result.Message).toContain('MicrosoftAppPassword');

            if (origPw !== undefined) process.env.MICROSOFT_APP_PASSWORD = origPw;
        });
    });

    describe('Shutdown', () => {
        it('should clean up adapter and cloud adapter references', async () => {
            const app = createMockApp();
            await extension.Initialize(app, createConfig());

            await extension.Shutdown();

            const health = await extension.HealthCheck();
            expect(health.Healthy).toBe(false);
            expect(health.Details!.adapterInitialized).toBe(false);
            expect(health.Details!.cloudAdapterInitialized).toBe(false);
        });

        it('should not throw when called before initialization', async () => {
            await expect(extension.Shutdown()).resolves.not.toThrow();
        });
    });

    describe('job alerts', () => {
        it('watches for failed job runs when an alert channel is set, and stops on shutdown', async () => {
            const start = vi.spyOn(TeamsJobAlerts.prototype, 'Start').mockImplementation(() => undefined);
            const stop = vi.spyOn(TeamsJobAlerts.prototype, 'Stop').mockImplementation(() => undefined);

            await extension.Initialize(createMockApp(), createConfig({ JobAlertChannelID: '19:alerts@thread.tacv2' }));
            expect(start).toHaveBeenCalledTimes(1);

            await extension.Shutdown();
            expect(stop).toHaveBeenCalledTimes(1);
        });

        it('watches for failed job runs when no default alert channel is set, so a job can name its own channel', async () => {
            const start = vi.spyOn(TeamsJobAlerts.prototype, 'Start').mockImplementation(() => undefined);

            await extension.Initialize(createMockApp(), createConfig());

            expect(start).toHaveBeenCalledTimes(1);
        });
    });

    describe('notifications', () => {
        it('adds Teams as a chat app of the Messaging notification channel, and removes it on shutdown', async () => {
            await extension.Initialize(createMockApp(), createConfig());
            expect(notificationEngine.RegisterMessagingSender).toHaveBeenCalledWith(expect.objectContaining({ PlatformName: 'Teams' }));

            await extension.Shutdown();
            expect(notificationEngine.UnregisterMessagingSender).toHaveBeenCalledWith('Teams');
        });
    });

    describe('HealthCheck', () => {
        it('should report healthy after successful initialization', async () => {
            const app = createMockApp();
            await extension.Initialize(app, createConfig());

            const health = await extension.HealthCheck();

            expect(health.Healthy).toBe(true);
            expect(health.Name).toBe('TeamsMessagingExtension');
            expect(health.Details!.adapterInitialized).toBe(true);
            expect(health.Details!.cloudAdapterInitialized).toBe(true);
        });

        it('should report unhealthy before initialization', async () => {
            const health = await extension.HealthCheck();

            expect(health.Healthy).toBe(false);
            expect(health.Details!.adapterInitialized).toBe(false);
            expect(health.Details!.cloudAdapterInitialized).toBe(false);
        });

        it('should report unhealthy after shutdown', async () => {
            const app = createMockApp();
            await extension.Initialize(app, createConfig());
            await extension.Shutdown();

            const health = await extension.HealthCheck();
            expect(health.Healthy).toBe(false);
        });
    });

    describe('webhook handler', () => {
        it('should delegate to CloudAdapter.process for incoming requests', async () => {
            const app = createMockApp();
            await extension.Initialize(app, createConfig());

            // Get the registered route handler
            const postCall = vi.mocked(app.post).mock.calls[0];
            const handler = postCall[postCall.length - 1] as Function;

            const mockReq = { body: {} };
            const mockRes = {
                status: vi.fn().mockReturnThis(),
                send: vi.fn(),
                headersSent: false,
            };

            await handler(mockReq, mockRes);

            expect(mocks.cloudAdapterProcess).toHaveBeenCalled();
        });

        it('should return 500 when CloudAdapter.process throws', async () => {
            mocks.cloudAdapterProcess.mockRejectedValueOnce(new Error('Bot Framework error'));

            const app = createMockApp();
            await extension.Initialize(app, createConfig());

            const postCall = vi.mocked(app.post).mock.calls[0];
            const handler = postCall[postCall.length - 1] as Function;

            const mockReq = { body: {} };
            const mockRes = {
                status: vi.fn().mockReturnThis(),
                send: vi.fn(),
                headersSent: false,
            };

            await handler(mockReq, mockRes);

            expect(mockRes.status).toHaveBeenCalledWith(500);
            expect(mockRes.send).toHaveBeenCalledWith('Internal Server Error');
        });

        it('should not send response if headers already sent', async () => {
            mocks.cloudAdapterProcess.mockRejectedValueOnce(new Error('error'));

            const app = createMockApp();
            await extension.Initialize(app, createConfig());

            const postCall = vi.mocked(app.post).mock.calls[0];
            const handler = postCall[postCall.length - 1] as Function;

            const mockReq = { body: {} };
            const mockRes = {
                status: vi.fn().mockReturnThis(),
                send: vi.fn(),
                headersSent: true,
            };

            await handler(mockReq, mockRes);

            expect(mockRes.status).not.toHaveBeenCalled();
        });

        /** Runs one activity through the registered webhook route. */
        async function deliverActivity(
            activity: Record<string, unknown>,
            settings: Partial<ServerExtensionConfig['Settings']> = {}
        ): Promise<Record<string, unknown>> {
            const turnContext = { activity, sendActivity: vi.fn() };
            mocks.cloudAdapterProcess.mockImplementationOnce(
                async (_req: unknown, _res: unknown, logic: (context: unknown) => Promise<void>) => logic(turnContext)
            );
            const app = createMockApp();
            await extension.Initialize(app, createConfig(settings));
            const postCall = vi.mocked(app.post).mock.calls[0];
            const handler = postCall[postCall.length - 1] as Function;
            await handler({ body: activity }, { status: vi.fn().mockReturnThis(), send: vi.fn(), headersSent: false });
            return turnContext;
        }

        /** A Teams DM message whose conversation belongs to `tenantId`. */
        function teamsMessageFrom(tenantId: string): Record<string, unknown> {
            return {
                type: 'message',
                text: 'hello',
                channelId: 'msteams',
                channelData: { tenant: { id: tenantId } },
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal', tenantId },
            };
        }

        it('accepts Teams activities only from the bot tenant and the tenants in AllowedTenantIDs', async () => {
            const handle = vi.spyOn(TeamsAdapter.prototype, 'HandleMessage').mockResolvedValue(undefined);
            vi.spyOn(TeamsAdapter.prototype, 'RememberConversation').mockResolvedValue(undefined);
            const settings = { MicrosoftAppTenantId: 'tenant-home', AllowedTenantIDs: ['tenant-partner'] };

            await deliverActivity(teamsMessageFrom('tenant-home'), settings);
            await deliverActivity(teamsMessageFrom('tenant-partner'), settings);
            await deliverActivity(teamsMessageFrom('tenant-other'), settings);

            expect(handle).toHaveBeenCalledTimes(2);
        });

        it('refuses every Teams activity when no tenant is configured', async () => {
            vi.stubEnv('MICROSOFT_APP_TENANT_ID', '');
            try {
                const handle = vi.spyOn(TeamsAdapter.prototype, 'HandleMessage').mockResolvedValue(undefined);
                const remember = vi.spyOn(TeamsAdapter.prototype, 'RememberConversation').mockResolvedValue(undefined);

                await deliverActivity(teamsMessageFrom('tenant-any'));

                expect(handle).not.toHaveBeenCalled();
                expect(remember).not.toHaveBeenCalled();
            } finally {
                vi.unstubAllEnvs();
            }
        });

        it('saves the DM conversation when a user sends the bot a message', async () => {
            const remember = vi.spyOn(TeamsAdapter.prototype, 'RememberConversation').mockResolvedValue(undefined);
            vi.spyOn(TeamsAdapter.prototype, 'HandleMessage').mockResolvedValue(undefined);

            const turnContext = await deliverActivity({
                type: 'message',
                text: 'hello',
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal' },
            });

            expect(remember).toHaveBeenCalledWith(turnContext);
        });

        it('saves the DM conversation when a user installs the app', async () => {
            const remember = vi.spyOn(TeamsAdapter.prototype, 'RememberConversation').mockResolvedValue(undefined);

            const turnContext = await deliverActivity({
                type: 'installationUpdate',
                action: 'add',
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal' },
            });

            expect(remember).toHaveBeenCalledWith(turnContext);
        });

        it('passes a click on a file consent card to the adapter and answers the invoke', async () => {
            const consent = vi.spyOn(TeamsAdapter.prototype, 'HandleFileConsent').mockResolvedValue(undefined);
            const handle = vi.spyOn(TeamsAdapter.prototype, 'HandleMessage').mockResolvedValue(undefined);

            const turnContext = await deliverActivity({
                type: 'invoke',
                name: 'fileConsent/invoke',
                value: { type: 'fileUpload', action: 'accept', context: { mjFileId: 'file-1' } },
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal' },
            });

            expect(consent).toHaveBeenCalledWith(turnContext);
            expect(handle).not.toHaveBeenCalled();
            expect(turnContext.sendActivity).toHaveBeenCalledWith({ type: 'invokeResponse', value: { status: 200 } });
        });

        it('passes a click on a file question card to the adapter, not to the agent', async () => {
            const offer = vi.spyOn(TeamsAdapter.prototype, 'HandleFileOfferClick').mockResolvedValue(undefined);
            const handle = vi.spyOn(TeamsAdapter.prototype, 'HandleMessage').mockResolvedValue(undefined);

            const turnContext = await deliverActivity({
                type: 'message',
                value: { action: 'mj:file_offer', mj_artifact: 'art-1', mj_file: 'csv' },
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal' },
            });

            expect(offer).toHaveBeenCalledWith(turnContext);
            expect(handle).not.toHaveBeenCalled();
        });

        it('deletes the DM conversation when a user removes the app', async () => {
            const forget = vi.spyOn(TeamsAdapter.prototype, 'ForgetConversation').mockResolvedValue(undefined);

            const turnContext = await deliverActivity({
                type: 'installationUpdate',
                action: 'remove',
                from: { id: '29:alice', name: 'Alice' },
                conversation: { id: 'a:dm-alice', conversationType: 'personal' },
            });

            expect(forget).toHaveBeenCalledWith(turnContext);
        });
    });
});
