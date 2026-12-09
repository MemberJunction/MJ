import { describe, expect, it, vi, beforeEach } from 'vitest';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const orig = await importOriginal<typeof import('@memberjunction/core')>();
    return { ...orig, LogStatus: vi.fn(), LogWarning: vi.fn(), LogError: vi.fn() };
});

import { LogError } from '@memberjunction/core';
import type { FetchFunction } from '@memberjunction/core-entities';
import type { MessagingAdapterSettings } from '../base/types.js';
import { ImportMainSlackAppOnce } from '../slack/slack-app-import.js';
import { FakeSlackAppSources, SlackMainRecord, SlackSageRecord } from './fakes/slack-app-fakes.js';

const settings: MessagingAdapterSettings = { DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: 'xoxb-env', SigningSecret: 'env-signing' };

function slackFetch(appID: string | null, error?: string): FetchFunction {
    return vi.fn(async (url: string) => ({
        json: async () => url.includes('auth.test')
            ? (error ? { ok: false, error } : { ok: true, bot_id: 'B1', team: 'T' })
            : { ok: true, bot: { app_id: appID } },
    }));
}

describe('ImportMainSlackAppOnce', () => {
    beforeEach(() => vi.mocked(LogError).mockClear());

    it('imports once with the App ID from ReadSlackAppLogin', async () => {
        const sources = new FakeSlackAppSources();
        sources.Records = [SlackSageRecord()];

        await ImportMainSlackAppOnce(settings, {}, sources, slackFetch('A0IMPORT'));

        expect(sources.SaveImportedMainApp).toHaveBeenCalledWith({ AppID: 'A0IMPORT', BotToken: 'xoxb-env', SigningSecret: 'env-signing', AppToken: null, SocketMode: false });
    });

    it('reads the environment and sets SocketMode with ConnectionMode socket', async () => {
        const sources = new FakeSlackAppSources();
        const socket: MessagingAdapterSettings = { DefaultAgentName: 'Sage', ContextUserEmail: 'bot@company.com', BotToken: '', ConnectionMode: 'socket' };

        await ImportMainSlackAppOnce(socket, { SLACK_BOT_TOKEN: 'xoxb-e', SLACK_SIGNING_SECRET: 's-e', SLACK_APP_TOKEN: 'xapp-e' }, sources, slackFetch('A0E'));

        expect(sources.SaveImportedMainApp).toHaveBeenCalledWith({ AppID: 'A0E', BotToken: 'xoxb-e', SigningSecret: 's-e', AppToken: 'xapp-e', SocketMode: true });
    });

    it('does not import with ConnectionMode socket and no app token, and logs an error with no secret', async () => {
        const sources = new FakeSlackAppSources();
        const socket: MessagingAdapterSettings = { ...settings, ConnectionMode: 'socket' };
        const fetchFn = slackFetch('A0S');

        await ImportMainSlackAppOnce(socket, {}, sources, fetchFn);

        expect(sources.SaveImportedMainApp).not.toHaveBeenCalled();
        expect(fetchFn).not.toHaveBeenCalled();
        expect(LogError).toHaveBeenCalledTimes(1);
        const message = String(vi.mocked(LogError).mock.calls[0][0]);
        expect(message).toContain('app-level token');
        expect(message).not.toMatch(/xoxb-env|env-signing/);
    });

    it('does not run when a main row exists', async () => {
        const sources = new FakeSlackAppSources();
        sources.Records = [SlackMainRecord({ Status: 'Disabled' })];
        const fetchFn = slackFetch('A0X');

        await ImportMainSlackAppOnce(settings, {}, sources, fetchFn);

        expect(fetchFn).not.toHaveBeenCalled();
        expect(sources.SaveImportedMainApp).not.toHaveBeenCalled();
    });

    it('a failed ReadSlackAppLogin logs an error with no secret and makes no app', async () => {
        const sources = new FakeSlackAppSources();

        await ImportMainSlackAppOnce(settings, {}, sources, slackFetch(null, 'invalid_auth'));

        expect(sources.SaveImportedMainApp).not.toHaveBeenCalled();
        const error = String(vi.mocked(LogError).mock.calls[0][0]);
        expect(error).toContain('invalid_auth');
        expect(error).not.toContain('xoxb-env');
    });

    it('a failed save logs an error with no secret and makes no app', async () => {
        const sources = new FakeSlackAppSources();
        sources.SaveImportedMainApp.mockRejectedValueOnce(new Error('No encryption key'));

        await ImportMainSlackAppOnce(settings, {}, sources, slackFetch('A0IMPORT'));

        expect(sources.Records).toEqual([]);
        const error = String(vi.mocked(LogError).mock.calls[0][0]);
        expect(error).toContain('No encryption key');
        expect(error).not.toContain('env-signing');
    });
});
