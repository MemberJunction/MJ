import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import crypto from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogError: vi.fn(), LogStatus: vi.fn(), LogWarning: vi.fn() };
});

const webClients = vi.hoisted(() => ({ tokens: [] as string[] }));
vi.mock('@slack/web-api', () => ({
    WebClient: class MockWebClient {
        auth = { test: vi.fn().mockResolvedValue({ user_id: 'UBOT' }) };
        chat = { postMessage: vi.fn().mockResolvedValue({ ts: '1.1' }), update: vi.fn() };
        constructor(token: string) { webClients.tokens.push(token); }
    },
}));

import { SlackAdapter } from '../slack/SlackAdapter.js';
import { SlackAppHost, SLACK_SIGNATURE_FAILURE, type SlackSlashReply } from '../slack/SlackAppHost.js';
import type { MessagingAdapterSettings, IncomingMessage } from '../base/types.js';
import { FakeMessagingAppSource, FakeSocketClient, SLACK_MAIN_ID, SLACK_SAGE_ID, SlackMainRecord, SlackSageRecord } from './fakes/slack-app-fakes.js';

const baseSettings: MessagingAdapterSettings = { DefaultAgentName: 'Default Agent', ContextUserEmail: 'bot@company.com', BotToken: '', SlashCommands: { '/x': 'X' } };

function sign(secret: string, body: string): Record<string, string> {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = 'v0=' + crypto.createHmac('sha256', secret).update(`v0:${timestamp}:${body}`).digest('hex');
    return { 'x-slack-request-timestamp': timestamp, 'x-slack-signature': signature };
}

const EVENT_BODY = JSON.stringify({ type: 'event_callback', event: { type: 'message', text: 'hi', user: 'U1', channel: 'D1', channel_type: 'im', ts: '1.2' } });

describe('SlackAppHost', () => {
    let server: Server | null = null;
    let baseURL = '';
    let handled: SlackAdapter[] = [];

    beforeEach(() => {
        handled = [];
        webClients.tokens.length = 0;
        vi.spyOn(SlackAdapter.prototype, 'Initialize').mockResolvedValue(undefined);
        vi.spyOn(SlackAdapter.prototype, 'MapSlackEvent').mockReturnValue({ Text: 'hi' } as IncomingMessage);
        vi.spyOn(SlackAdapter.prototype, 'HandleMessage').mockImplementation(async function (this: SlackAdapter) {
            handled.push(this);
        });
    });

    afterEach(async () => {
        vi.restoreAllMocks();
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
        server = null;
    });

    async function startHost(source: FakeMessagingAppSource, extra: Partial<ConstructorParameters<typeof SlackAppHost>[0]> = {}): Promise<SlackAppHost> {
        const host = new SlackAppHost({ BaseSettings: baseSettings, Source: source, ...extra });
        await host.Start();
        const app = express();
        app.use('/webhook/slack', host.CreateRouter());
        server = await new Promise<Server>((resolve) => {
            const listening = app.listen(0, () => resolve(listening));
        });
        baseURL = `http://127.0.0.1:${(server.address() as AddressInfo).port}/webhook/slack`;
        return host;
    }

    function post(path: string, body: string, headers: Record<string, string> = {}, type = 'application/json'): Promise<Response> {
        return fetch(baseURL + path, { method: 'POST', body, headers: { 'content-type': type, ...headers } });
    }

    it('routes a path to its own app and checks that app\'s signing secret', async () => {
        const host = await startHost(new FakeMessagingAppSource().WithSlackMainAndSage());

        const ok = await post('/apps/sage', EVENT_BODY, sign('sage-secret', EVENT_BODY));
        expect(ok.status).toBe(200);
        await vi.waitFor(() => expect(handled).toHaveLength(1));
        expect(handled[0]).toBe(host.Find('sage')?.Adapter);

        const wrong = await post('/apps/sage', EVENT_BODY, sign('main-secret', EVENT_BODY));
        expect(wrong.status).toBe(401);

        const main = await post('', EVENT_BODY, sign('main-secret', EVENT_BODY));
        expect(main.status).toBe(200);
        await vi.waitFor(() => expect(handled).toHaveLength(2));
        expect(handled[1]).toBe(host.Find(null)?.Adapter);
    });

    it('checks the signature of interaction requests', async () => {
        await startHost(new FakeMessagingAppSource().WithSlackMainAndSage());
        const body = 'payload=%7B%7D';
        const res = await post('/apps/sage/interact', body, sign('main-secret', body), 'application/x-www-form-urlencoded');
        expect(res.status).toBe(401);
    });

    it('returns 401 for a well-formed request with a bad signature without marking the app Failed', async () => {
        const host = await startHost(new FakeMessagingAppSource().WithSlackMainAndSage());

        const bad = await post('/apps/sage', EVENT_BODY, sign('wrong', EVENT_BODY));
        expect(bad.status).toBe(401);
        expect(host.Status.find((app) => app.Name === 'Sage')).toMatchObject({ State: 'Running' });
        expect(host.Find('sage')).toBeDefined();

        const good = await post('/apps/sage', EVENT_BODY, sign('sage-secret', EVENT_BODY));
        expect(good.status).toBe(200);
        expect(host.Status.find((app) => app.Name === 'Sage')).toMatchObject({ State: 'Running' });
        expect(SLACK_SIGNATURE_FAILURE).toBe('Slack requests fail the signature check. Check the signing secret.');
    });

    it('a request without well-formed Slack headers gets 401 and does not mark the app Failed', async () => {
        const host = await startHost(new FakeMessagingAppSource().WithSlackMainAndSage());

        const none = await post('/apps/sage', EVENT_BODY);
        expect(none.status).toBe(401);
        const badSignature = await post('/apps/sage', EVENT_BODY, { 'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000)), 'x-slack-signature': 'nope' });
        expect(badSignature.status).toBe(401);
        const oldRequest = { ...sign('wrong', EVENT_BODY), 'x-slack-request-timestamp': String(Math.floor(Date.now() / 1000) - 3600) };
        expect((await post('/apps/sage', EVENT_BODY, oldRequest)).status).toBe(401);

        expect(host.Status.find((app) => app.Name === 'Sage')).toMatchObject({ State: 'Running' });
    });

    it('answers url_verification for a path with no app, and 404 for other requests', async () => {
        await startHost(new FakeMessagingAppSource().WithSlackMainAndSage());

        const challenge = await post('/apps/new-app', JSON.stringify({ type: 'url_verification', challenge: 'c-1' }));
        expect(challenge.status).toBe(200);
        expect(await challenge.json()).toEqual({ challenge: 'c-1' });

        const other = await post('/apps/new-app', EVENT_BODY, sign('sage-secret', EVENT_BODY));
        expect(other.status).toBe(404);
        const interact = await post('/apps/new-app/interact', 'payload=%7B%7D', {}, 'application/x-www-form-urlencoded');
        expect(interact.status).toBe(404);
    });

    it('a record change rebuilds only that app; Off removes it', async () => {
        const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
        const host = await startHost(sources);
        const mainBefore = host.Find(null);
        const sageBefore = host.Find('sage');

        sources.Records[1] = SlackSageRecord({ Name: 'Sage 2' });
        sources.Changes.next({ Kind: 'apps' });
        await host.WhenIdle();
        expect(host.Find(null)).toBe(mainBefore);
        expect(host.Find('sage')).not.toBe(sageBefore);

        sources.Records[1] = SlackSageRecord({ Status: 'Disabled' });
        sources.Changes.next({ Kind: 'apps' });
        await host.WhenIdle();
        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((app) => app.Name === 'Sage')?.State).toBe('Disabled');
    });

    it('a Socket Mode app connects a SocketModeClient and has no route', async () => {
        const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
        sources.Records[1] = SlackSageRecord({ ConfigurationObject: { SocketMode: true } });
        sources.Credentials.Set(SLACK_SAGE_ID, { botToken: 'xoxb-sage', signingSecret: 'sage-secret', appToken: 'xapp-sage' });
        const clients: FakeSocketClient[] = [];
        const factory = vi.fn((appToken: string) => {
            void appToken;
            const client = new FakeSocketClient();
            clients.push(client);
            return client;
        });
        const host = await startHost(sources, { CreateSocketClient: factory });

        expect(factory).toHaveBeenCalledTimes(1);
        expect(factory).toHaveBeenCalledWith('xapp-sage');
        expect(clients[0].start).toHaveBeenCalled();
        expect([...clients[0].Listeners.keys()].sort()).toEqual(['app_mention', 'interactive', 'message']);

        const ack = vi.fn(async () => undefined);
        await clients[0].Listeners.get('message')!({ event: { type: 'message', user: 'U1', text: 'hi', ts: '1.3' }, ack });
        expect(ack).toHaveBeenCalled();
        expect(handled[0]).toBe(host.Find('sage')?.Adapter);

        const res = await post('/apps/sage', EVENT_BODY, sign('sage-secret', EVENT_BODY));
        expect(res.status).toBe(404);

        sources.Records[1] = SlackSageRecord({ Status: 'Disabled' });
        sources.Changes.next({ Kind: 'apps' });
        await host.WhenIdle();
        expect(clients[0].disconnect).toHaveBeenCalled();
    });

    it('an agent app is locked to its agent and gets no slash commands', async () => {
        const onSlash = vi.fn(async (_entry: unknown, _fields: Record<string, string>, reply: (message: SlackSlashReply) => Promise<void>) => {
            await reply({ response_type: 'ephemeral', text: 'ok' });
        });
        const host = await startHost(new FakeMessagingAppSource().WithSlackMainAndSage(), { OnSlashCommand: onSlash });

        const settings = host.Find("sage")!.Settings;
        expect(settings.LockToDefaultAgent).toBe(true);
        expect(settings.DefaultAgentName).toBe('Sage');
        expect(settings.SlashCommands).toBeUndefined();
        expect(settings.BotToken).toBe('xoxb-sage');
        expect(host.Find('sage')!.Adapter.SendsAgentIdentity).toBe(false);
        expect(host.Find(null)!.Adapter.SendsAgentIdentity).toBe(true);
        expect(host.Find(null)!.Settings.SlashCommands).toEqual({ '/x': 'X' });

        const body = 'command=%2Fx&text=hi';
        const agentSlash = await post('/apps/sage/slash', body, sign('sage-secret', body), 'application/x-www-form-urlencoded');
        expect(agentSlash.status).toBe(404);
        const mainSlash = await post('/slash', body, sign('main-secret', body), 'application/x-www-form-urlencoded');
        expect(mainSlash.status).toBe(200);
        expect(onSlash).toHaveBeenCalledTimes(1);
        expect(onSlash.mock.calls[0][1]).toMatchObject({ command: '/x', text: 'hi' });
    });

    it('a Socket Mode All agents app sends slash commands to the slash handler and acks with its reply', async () => {
        const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
        sources.Records[0] = SlackMainRecord({ ConfigurationObject: { SocketMode: true } });
        sources.Credentials.Set(SLACK_MAIN_ID, { botToken: 'xoxb-main', signingSecret: 'main-secret', appToken: 'xapp-main' });
        const client = new FakeSocketClient();
        const onSlash = vi.fn(async (_entry: unknown, _fields: Record<string, string>, reply: (message: SlackSlashReply) => Promise<void>) => {
            await reply({ response_type: 'ephemeral', text: 'Working' });
        });
        const host = await startHost(sources, { CreateSocketClient: () => client, OnSlashCommand: onSlash });

        expect([...client.Listeners.keys()].sort()).toEqual(['app_mention', 'interactive', 'message', 'slash_commands']);
        const ack = vi.fn(async () => undefined);
        await client.Listeners.get('slash_commands')!({ body: { command: '/x', text: 'hi', user_id: 'U1', channel_id: 'C1' }, ack });

        expect(onSlash).toHaveBeenCalledTimes(1);
        expect(onSlash.mock.calls[0][0]).toBe(host.Find(null));
        expect({ ...onSlash.mock.calls[0][1] }).toEqual({ command: '/x', text: 'hi', user_id: 'U1', channel_id: 'C1' });
        expect(ack).toHaveBeenCalledTimes(1);
        expect(ack).toHaveBeenCalledWith({ response_type: 'ephemeral', text: 'Working' });
    });

    it('Shutdown waits for updates, disconnects the clients and removes the apps', async () => {
        const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
        sources.Records[1] = SlackSageRecord({ ConfigurationObject: { SocketMode: true } });
        sources.Credentials.Set(SLACK_SAGE_ID, { botToken: 'xoxb-sage', signingSecret: 'sage-secret', appToken: 'xapp-sage' });
        const client = new FakeSocketClient();
        const host = await startHost(sources, { CreateSocketClient: () => client });

        await host.Shutdown();

        expect(client.disconnect).toHaveBeenCalledTimes(1);
        expect(host.Apps).toEqual([]);
        expect(host.Find(null)).toBeUndefined();
        expect((await post('', EVENT_BODY, sign('main-secret', EVENT_BODY))).status).toBe(404);
    });

    it('starts the other apps when one login fails, and reports the failure', async () => {
        const sources = new FakeMessagingAppSource().WithSlackMainAndSage();
        sources.Credentials.Set(SLACK_SAGE_ID, new Error('The credential has no botToken'));
        const host = await startHost(sources);

        expect(host.Find(null)).toBeDefined();
        expect(host.Find('sage')).toBeUndefined();
        expect(host.Status.find((app) => app.Name === 'Sage')).toMatchObject({ AppID: SLACK_SAGE_ID, WebhookPath: 'sage', State: 'Failed', Reason: expect.stringContaining('botToken') });
    });
});
