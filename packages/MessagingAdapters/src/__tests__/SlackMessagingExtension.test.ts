/**
 * Unit tests for SlackMessagingExtension.
 *
 * Tests extension start, the import of the All agents app, routes, Socket Mode apps,
 * slash commands, event processing, shutdown, and health checks.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import express, { Application } from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

// ─── Mock Slack SDKs ─────────────────────────────────────────────────────────

const socketMocks = vi.hoisted(() => {
    const start = vi.fn().mockResolvedValue(undefined);
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const on = vi.fn();
    return { start, disconnect, on };
});

vi.mock('@slack/socket-mode', () => ({
    SocketModeClient: class MockSocketModeClient {
        start = socketMocks.start;
        disconnect = socketMocks.disconnect;
        on = socketMocks.on;
    }
}));

vi.mock('@slack/web-api', () => ({
    WebClient: class MockWebClient {
        auth = { test: vi.fn().mockResolvedValue({ user_id: 'UBOTID' }) };
        chat = {
            postMessage: vi.fn().mockResolvedValue({ ts: 'msg-ts' }),
            update: vi.fn().mockResolvedValue({ ok: true }),
        };
        conversations = { replies: vi.fn().mockResolvedValue({ messages: [] }) };
        users = { info: vi.fn().mockResolvedValue({ user: { profile: { email: 'test@example.com' } } }) };
    }
}));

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
        GetSystemUser() { return this._users[0]; }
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

// Mock signature verification
vi.mock('../slack/slack-routes.js', () => ({
    VerifySlackSignature: vi.fn().mockReturnValue(true),
    IsWellFormedSlackRequest: vi.fn().mockReturnValue(false),
    get verifySlackSignature() { return this.VerifySlackSignature; }
}));

// Mock the interaction handler so the Socket Mode routing test observes the call without
// exercising Slack's modal API.
vi.mock('../slack/slack-interactivity.js', () => ({
    HandleSlackInteraction: vi.fn().mockResolvedValue(undefined),
    get handleSlackInteraction() { return this.HandleSlackInteraction; }
}));

vi.mock('@memberjunction/notifications', () => ({
    NotificationEngine: {
        Instance: {
            RegisterMessagingSender: vi.fn(),
            UnregisterMessagingSender: vi.fn(),
        },
    },
}));

// ─── Import after mocks ─────────────────────────────────────────────────────

import { SlackMessagingExtension } from '../slack/SlackMessagingExtension.js';
import { ProcessSlackEvent, type SlackAppEntry, type SlackAppHost, type SlackSlashReply } from '../slack/SlackAppHost.js';
import type { MessagingAppSource } from '../base/messaging-app-source.js';
import { ServerExtensionConfig, ServerExtensionInitContext } from '@memberjunction/server-extensions-core';
import type { FetchFunction } from '@memberjunction/core-entities';
import type { UserInfo } from '@memberjunction/core';
import { SlackAdapter } from '../slack/SlackAdapter.js';
import { FakeMessagingAppSource, SLACK_SAGE_ID, SlackMainRecord, SlackSageRecord } from './fakes/slack-app-fakes.js';

// ─── Test helpers ────────────────────────────────────────────────────────────

/** The extension with in-memory app records and a fake Slack Web API. */
class TestSlackExtension extends SlackMessagingExtension {
    constructor(private readonly sources: FakeMessagingAppSource, fetchFn?: FetchFunction) {
        super();
        if (fetchFn) {
            this.SlackFetch = fetchFn;
        }
    }

    protected override async CreateSlackAppSource(_contextUser: UserInfo): Promise<MessagingAppSource> {
        return this.sources;
    }

    public get Host(): SlackAppHost {
        return (this as unknown as { host: SlackAppHost }).host;
    }
}

function createMockApp(): Application {
    return { post: vi.fn(), use: vi.fn() } as unknown as Application;
}

function createConfig(overrides: Record<string, unknown> = {}): ServerExtensionConfig {
    return {
        Enabled: true,
        DriverClass: 'SlackMessagingExtension',
        RootPath: '/webhook/slack',
        Settings: {
            DefaultAgentName: 'Sage',
            ContextUserEmail: 'bot@company.com',
            ...overrides,
        }
    } as ServerExtensionConfig;
}

/** The context MJServer passes to `OnAllExtensionsMounted`. */
function createMountedContext(app: Application, config: ServerExtensionConfig, publicUrl: string): ServerExtensionInitContext {
    return { app, config, publicUrl, apiRootPath: '', services: {} as ServerExtensionInitContext['services'], phase: 'post-auth' };
}

// ─── Tests ───────────────────────────────────────────────────────────────────

describe('SlackMessagingExtension', () => {
    let server: Server | null = null;

    beforeEach(async () => {
        socketMocks.start.mockReset().mockResolvedValue(undefined);
        socketMocks.disconnect.mockReset().mockResolvedValue(undefined);
        socketMocks.on.mockReset();
        const { HandleSlackInteraction } = await import('../slack/slack-interactivity.js');
        vi.mocked(HandleSlackInteraction).mockReset().mockResolvedValue(undefined);

        const { RunView } = await import('@memberjunction/core');
        vi.mocked(RunView).mockImplementation(() => ({
            RunView: vi.fn().mockResolvedValue({ Success: true, Results: [{ ID: 'agent-guid-123', Name: 'Default Agent' }] })
        }) as ReturnType<typeof vi.fn>);
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
        server = null;
    });

    /** Starts the extension on a real Express app and returns its base URL. */
    async function listen(extension: SlackMessagingExtension, config = createConfig()): Promise<string> {
        const app = express();
        await extension.Initialize(app, config);
        server = await new Promise<Server>((resolve) => {
            const listening = app.listen(0, () => resolve(listening));
        });
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook/slack`;
    }

    describe('Initialize', () => {
        it('registers the All agents routes, the agent app routes and the icon route', async () => {
            const app = createMockApp();
            const result = await new TestSlackExtension(new FakeMessagingAppSource().WithSlackMainAndSage()).Initialize(app, createConfig());

            expect(result.Success).toBe(true);
            expect(result.RegisteredRoutes).toEqual([
                'POST /webhook/slack',
                'POST /webhook/slack/interact',
                'POST /webhook/slack/slash',
                'POST /webhook/slack/apps/:path',
                'POST /webhook/slack/apps/:path/interact',
                'GET /webhook/slack/agent-icons/:agentID.png',
            ]);
            expect(app.use).toHaveBeenCalledWith('/webhook/slack', expect.anything());
            expect(app.use).toHaveBeenCalledWith('/webhook/slack/agent-icons', expect.anything());
        });

        it('starts when there are no Slack apps, and both routes return 404', async () => {
            vi.stubEnv('SLACK_BOT_TOKEN', '');
            vi.stubEnv('SLACK_SIGNING_SECRET', '');
            const extension = new TestSlackExtension(new FakeMessagingAppSource());
            const url = await listen(extension);

            const main = await fetch(url, { method: 'POST', body: '{"type":"event_callback"}', headers: { 'content-type': 'application/json' } });
            const agent = await fetch(`${url}/apps/sage`, { method: 'POST', body: '{"type":"event_callback"}', headers: { 'content-type': 'application/json' } });

            expect(main.status).toBe(404);
            expect(agent.status).toBe(404);
            expect((await extension.HealthCheck()).Healthy).toBe(true);
        });

        it('the mounted routes answer 404 after Shutdown', async () => {
            const { VerifySlackSignature } = await import('../slack/slack-routes.js');
            vi.mocked(VerifySlackSignature).mockReturnValue(true);
            const extension = new TestSlackExtension(new FakeMessagingAppSource().WithSlackMainAndSage());
            const url = await listen(extension);
            const send = (path: string) => fetch(url + path, { method: 'POST', body: '{"type":"event_callback"}', headers: { 'content-type': 'application/json' } });
            expect((await send('')).status).toBe(200);

            await extension.Shutdown();

            expect((await send('')).status).toBe(404);
            expect((await send('/apps/sage')).status).toBe(404);
        });

        it('does not skip when BotToken and SigningSecret are missing', async () => {
            vi.stubEnv('SLACK_BOT_TOKEN', '');
            vi.stubEnv('SLACK_SIGNING_SECRET', '');
            const result = await new TestSlackExtension(new FakeMessagingAppSource()).Initialize(createMockApp(), createConfig());

            expect(result.Success).toBe(true);
            expect(result.Skipped).toBeUndefined();
        });

        it('skips (not fails) when ContextUserEmail is the placeholder default', async () => {
            const result = await new TestSlackExtension(new FakeMessagingAppSource()).Initialize(createMockApp(), createConfig({ ContextUserEmail: 'your-service-account@company.com' }));

            expect(result.Success).toBe(false);
            expect(result.Skipped).toBe(true);
            expect(result.Message).toContain('ContextUserEmail');
        });

        it('imports the All agents app from the settings once and runs it', async () => {
            const sources = new FakeMessagingAppSource();
            sources.SaveImportedDefaultApp.mockImplementationOnce(async (imported) => {
                sources.WithSlackMainAndSage();
                sources.Records = [sources.Records[0]];
                expect(imported).toEqual({ ExternalAppID: 'A0IMPORT', Login: { botToken: 'xoxb-env', signingSecret: 'env-signing' }, Configuration: null });
            });
            const fetchFn: FetchFunction = vi.fn(async (url: string) => ({
                json: async () => (url.includes('auth.test') ? { ok: true, bot_id: 'B1', team: 'T' } : { ok: true, bot: { app_id: 'A0IMPORT' } }),
            }));
            const extension = new TestSlackExtension(sources, fetchFn);

            await extension.Initialize(createMockApp(), createConfig({ BotToken: 'xoxb-env', SigningSecret: 'env-signing' }));

            expect(sources.SaveImportedDefaultApp).toHaveBeenCalledTimes(1);
            expect(extension.Host.MainApp).not.toBeNull();
        });

        it('imports and starts a Socket Mode app from settings without a signing secret', async () => {
            vi.stubEnv('SLACK_SIGNING_SECRET', '');
            const sources = new FakeMessagingAppSource();
            sources.SaveImportedDefaultApp.mockImplementationOnce(async (imported) => {
                const record = SlackMainRecord({ ExternalAppID: imported.ExternalAppID, ConfigurationObject: imported.Configuration ?? null });
                sources.Records.push(record);
                const creds: Record<string, string> = {};
                for (const [k, v] of Object.entries(imported.Login)) {
                    if (typeof v === 'string') creds[k] = v;
                }
                sources.Credentials.Set(record.ID, creds);
                expect(imported).toEqual({
                    ExternalAppID: 'A0SOCKET',
                    Login: { botToken: 'xoxb-socket', appToken: 'xapp-socket' },
                    Configuration: { SocketMode: true },
                });
            });
            const fetchFn: FetchFunction = vi.fn(async (url: string) => ({
                json: async () => (url.includes('auth.test') ? { ok: true, bot_id: 'B1', team: 'T' } : { ok: true, bot: { app_id: 'A0SOCKET' } }),
            }));
            const extension = new TestSlackExtension(sources, fetchFn);

            const result = await extension.Initialize(
                createMockApp(),
                createConfig({ ConnectionMode: 'socket', BotToken: 'xoxb-socket', AppToken: 'xapp-socket' }),
            );

            expect(result.Success).toBe(true);
            expect(sources.SaveImportedDefaultApp).toHaveBeenCalledTimes(1);
            expect(extension.Host.MainApp).toBeTruthy();
            expect(extension.Host.MainApp!.SocketClient).toBeTruthy();
        });

        it('does not enable Socket Mode for an HTTP app even when SLACK_APP_TOKEN is set in env', async () => {
            vi.stubEnv('SLACK_APP_TOKEN', 'xapp-unused-in-http');
            const sources = new FakeMessagingAppSource();
            sources.SaveImportedDefaultApp.mockImplementationOnce(async (imported) => {
                const record = SlackMainRecord({ ExternalAppID: imported.ExternalAppID, ConfigurationObject: imported.Configuration ?? null });
                sources.Records.push(record);
                const creds: Record<string, string> = {};
                for (const [k, v] of Object.entries(imported.Login)) {
                    if (typeof v === 'string') creds[k] = v;
                }
                sources.Credentials.Set(record.ID, creds);
                expect(imported).toEqual({
                    ExternalAppID: 'A0HTTP',
                    Login: { botToken: 'xoxb-http', signingSecret: 'http-signing' },
                    Configuration: null,
                });
            });
            const fetchFn: FetchFunction = vi.fn(async (url: string) => ({
                json: async () => (url.includes('auth.test') ? { ok: true, bot_id: 'B1', team: 'T' } : { ok: true, bot: { app_id: 'A0HTTP' } }),
            }));
            const extension = new TestSlackExtension(sources, fetchFn);

            const result = await extension.Initialize(
                createMockApp(),
                createConfig({ ConnectionMode: 'http', BotToken: 'xoxb-http', SigningSecret: 'http-signing' }),
            );

            expect(result.Success).toBe(true);
            expect(sources.SaveImportedDefaultApp).toHaveBeenCalledTimes(1);
            expect(extension.Host.MainApp).toBeTruthy();
            expect(extension.Host.MainApp!.SocketClient).toBeNull();
        });

        it('continues starting existing Slack agent apps when default app import throws', async () => {
            const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
            sources.Records = [sources.Records[1]];
            sources.SaveImportedDefaultApp.mockRejectedValueOnce(new Error('Credential store failed'));
            const fetchFn: FetchFunction = vi.fn(async (url: string) => ({
                json: async () => (url.includes('auth.test') ? { ok: true, bot_id: 'B1', team: 'T' } : { ok: true, bot: { app_id: 'A0FAIL' } }),
            }));
            const extension = new TestSlackExtension(sources, fetchFn);

            const result = await extension.Initialize(
                createMockApp(),
                createConfig({ BotToken: 'xoxb-env', SigningSecret: 'env-signing' }),
            );

            expect(result.Success).toBe(true);
            expect(extension.Host.Apps).toHaveLength(1);
            expect(extension.Host.Apps[0].Record.ID).toBe(SLACK_SAGE_ID);
        });
    });

    describe('agent icons', () => {
        it('uses the icon route when the public URL is https', async () => {
            const useRoute = vi.spyOn(SlackAdapter.prototype, 'UseAgentIconRoute').mockResolvedValue(undefined);
            const app = createMockApp();
            const config = createConfig();
            const extension = new TestSlackExtension(new FakeMessagingAppSource().WithSlackMainAndSage());
            await extension.Initialize(app, config);

            await extension.OnAllExtensionsMounted(createMountedContext(app, config, 'https://mj.example.org'));

            expect(useRoute).toHaveBeenCalledTimes(1);
            expect(useRoute).toHaveBeenCalledWith('https://mj.example.org/webhook/slack/agent-icons');
            expect(useRoute.mock.contexts[0]).toBe(extension.Host.MainApp?.Adapter);
            useRoute.mockRestore();
        });

        it('sends no route URL when the public URL is not https', async () => {
            const useRoute = vi.spyOn(SlackAdapter.prototype, 'UseAgentIconRoute').mockResolvedValue(undefined);
            const app = createMockApp();
            const config = createConfig();
            const extension = new TestSlackExtension(new FakeMessagingAppSource().WithSlackMainAndSage());
            await extension.Initialize(app, config);

            await extension.OnAllExtensionsMounted(createMountedContext(app, config, 'http://localhost:4001'));

            expect(useRoute).toHaveBeenCalledWith(null);
            useRoute.mockRestore();
        });
    });

    describe('Socket Mode apps', () => {
        function socketSources(): FakeMessagingAppSource {
            const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
            sources.Records[1] = SlackSageRecord({ ConfigurationObject: { SocketMode: true } });
            sources.Credentials.Set(SLACK_SAGE_ID, { botToken: 'xoxb-sage', signingSecret: 'sage-secret', appToken: 'xapp-sage' });
            return sources;
        }

        it('registers the message, app_mention and interactive listeners only', async () => {
            await new TestSlackExtension(socketSources()).Initialize(createMockApp(), createConfig());

            const eventNames = socketMocks.on.mock.calls.map((call: string[]) => call[0]);
            expect(eventNames.sort()).toEqual(['app_mention', 'interactive', 'message']);
            expect(socketMocks.start).toHaveBeenCalledTimes(1);
        });

        it('routes a Socket Mode interaction payload to the interaction handler', async () => {
            const { HandleSlackInteraction } = await import('../slack/slack-interactivity.js');
            await new TestSlackExtension(socketSources()).Initialize(createMockApp(), createConfig());

            const call = socketMocks.on.mock.calls.find((c: unknown[]) => c[0] === 'interactive');
            const handler = call![1] as (arg: { body: unknown; ack: () => Promise<void> }) => Promise<void>;
            const ack = vi.fn().mockResolvedValue(undefined);
            // Socket Mode delivers the payload as an OBJECT; the handler's contract is a string.
            const payload = { type: 'block_actions', actions: [{ action_id: 'mj:form_modal:open' }] };
            await handler({ body: { payload }, ack });

            expect(ack).toHaveBeenCalled();
            const raw = vi.mocked(HandleSlackInteraction).mock.calls[0][0];
            expect(JSON.parse(raw as string).actions[0].action_id).toBe('mj:form_modal:open');
        });

        it('disconnects the Socket Mode clients at shutdown', async () => {
            const extension = new TestSlackExtension(socketSources());
            await extension.Initialize(createMockApp(), createConfig());

            await extension.Shutdown();

            expect(socketMocks.disconnect).toHaveBeenCalled();
            expect((await extension.HealthCheck()).Healthy).toBe(false);
        });
    });

    describe('slash command replies', () => {
        async function mainApp(settings: Record<string, unknown> = {}): Promise<{ extension: TestSlackExtension; entry: SlackAppEntry }> {
            const extension = new TestSlackExtension(new FakeMessagingAppSource().WithSlackMainAndSage());
            await extension.Initialize(createMockApp(), createConfig(settings));
            return { extension, entry: extension.Host.MainApp! };
        }

        type SlashHandler = (entry: SlackAppEntry, fields: Record<string, string>, reply: (message: SlackSlashReply) => Promise<void>) => Promise<void>;

        function slashHandler(extension: SlackMessagingExtension): SlashHandler {
            return (extension as unknown as { handleSlashCommand: SlashHandler }).handleSlashCommand.bind(extension);
        }

        it('never names an agent before the sender is checked', async () => {
            const { extension, entry } = await mainApp({ SlashCommands: { '/audit': 'Secret Audit' } });
            const handleMessage = vi.spyOn(entry.Adapter, 'HandleMessage').mockResolvedValue(undefined);
            const postMessage = entry.InteractClient.chat.postMessage as unknown as ReturnType<typeof vi.fn>;
            const replies: string[] = [];
            const reply = vi.fn(async (message: SlackSlashReply) => { replies.push(message.text); });

            for (const command of ['/audit', '/nope']) {
                await slashHandler(extension)(entry, { command, text: 'hi', user_id: 'U1', user_name: 'bob', channel_id: 'C1' }, reply);
            }
            await vi.waitFor(() => expect(handleMessage).toHaveBeenCalled());

            expect(replies).toHaveLength(2);
            expect(replies.join('\n')).not.toMatch(/secret|audit/i);
            expect(JSON.stringify(postMessage.mock.calls)).not.toMatch(/secret/i);
        });

        it('logs a slash command whose text holds CR/LF as one line', async () => {
            const { LogStatus } = await import('@memberjunction/core');
            const { extension, entry } = await mainApp();
            vi.mocked(LogStatus).mockClear();
            const fields = { command: '/unknown', text: 'hi\r\n[ERROR] forged', user_id: 'U1', user_name: 'bob', channel_id: 'C1' };

            await slashHandler(extension)(entry, fields, vi.fn(async () => undefined));

            const lines = vi.mocked(LogStatus).mock.calls.map((c) => String(c[0]));
            expect(lines.some((l) => l.startsWith('Slack slash command:'))).toBe(true);
            expect(lines.some((l) => /[\r\n]/.test(l))).toBe(false);
        });
    });

    describe('ProcessSlackEvent', () => {
        function adapter(): SlackAdapter {
            const value = new SlackAdapter({ DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: 'xoxb' });
            vi.spyOn(value, 'HandleMessage').mockResolvedValue(undefined);
            return value;
        }

        it('sends message and app_mention events to the adapter', async () => {
            const target = adapter();
            await ProcessSlackEvent(target, { type: 'message', text: 'hello', user: 'U1', channel: 'D1', channel_type: 'im', ts: '1.1' });
            await ProcessSlackEvent(target, { type: 'app_mention', text: '<@UBOTID> hello', user: 'U1', channel: 'C1', ts: '1.2' });
            expect(target.HandleMessage).toHaveBeenCalledTimes(2);
        });

        it('ignores other event types, bot messages and edits', async () => {
            const { LogStatus } = await import('@memberjunction/core');
            const target = adapter();
            await ProcessSlackEvent(target, { type: 'reaction_added', user: 'U1', channel: 'C1' });
            await ProcessSlackEvent(target, { type: 'message', text: 'bot', bot_id: 'B123', channel: 'C1', ts: '1.3' });
            await ProcessSlackEvent(target, { type: 'message', subtype: 'message_changed', user: 'U1', channel: 'C1', ts: '1.4' });
            await ProcessSlackEvent(target, undefined);

            expect(target.HandleMessage).not.toHaveBeenCalled();
            const lines = vi.mocked(LogStatus).mock.calls.map((c) => String(c[0]));
            expect(lines).toContainEqual(expect.stringContaining("ignoring event type 'reaction_added'"));
            expect(lines).toContainEqual(expect.stringContaining('skipping bot/subtype message'));
            expect(lines).toContainEqual(expect.stringContaining('no event in payload'));
        });
    });

    describe('HealthCheck', () => {
        it('reports states and the slash command map in the health details', async () => {
            const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
            sources.Records.push(SlackSageRecord({ ID: 'B1000000-0000-0000-0000-000000000003', Name: 'Off', WebhookPath: 'off', Status: 'Disabled' }));
            const extension = new TestSlackExtension(sources);
            await extension.Initialize(createMockApp(), createConfig({ SlashCommands: { '/audit': 'Audit Agent' } }));

            const health = await extension.HealthCheck();

            expect(health.Healthy).toBe(true);
            expect(health.Name).toBe('SlackMessagingExtension');
            expect(health.Details).toEqual({
                apps: [
                    { AppID: sources.Records[0].ID, Name: 'MJ', WebhookPath: null, State: 'Running' },
                    { AppID: SLACK_SAGE_ID, Name: 'Sage', WebhookPath: 'sage', State: 'Running' },
                    { AppID: 'B1000000-0000-0000-0000-000000000003', Name: 'Off', WebhookPath: 'off', State: 'Disabled' },
                ],
                SlashCommands: [
                    { Command: '/default', AgentName: 'Default Agent' },
                    { Command: '/audit', AgentName: 'Audit Agent' },
                ],
            });
        });

        it('reports unhealthy before initialization', async () => {
            const health = await new SlackMessagingExtension().HealthCheck();

            expect(health.Healthy).toBe(false);
            expect(health.Details).toEqual({ apps: [], SlashCommands: [] });
        });
    });

    describe('RefreshApps', () => {
        it('builds an app added after start', async () => {
            const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
            sources.Records = [sources.Records[0]];
            const extension = new TestSlackExtension(sources);
            await extension.Initialize(createMockApp(), createConfig());

            sources.Records.push(SlackSageRecord());
            await extension.RefreshApps();

            expect(extension.Host.Find('sage')).toBeDefined();
        });
    });
});
