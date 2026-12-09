import { describe, expect, it, vi } from 'vitest';
import { ReadSlackAppLogin, type FetchFunction } from '../custom/MessagingBots/slack-login';

function fakeFetch(responses: Record<string, unknown>): FetchFunction & { mock: { calls: unknown[][] } } {
    return vi.fn(async (url: string) => {
        const key = Object.keys(responses).find((prefix) => url.startsWith(prefix));
        if (!key) throw new Error(`unexpected URL ${url}`);
        return { json: async () => responses[key] };
    });
}

describe('ReadSlackAppLogin', () => {
    it('ReadSlackAppLogin returns the app_id from bots.info', async () => {
        const fetchFn = fakeFetch({
            'https://slack.com/api/auth.test': { ok: true, bot_id: 'B1', team: 'T' },
            'https://slack.com/api/bots.info': { ok: true, bot: { app_id: 'A1' } },
        });
        const result = await ReadSlackAppLogin('xoxb-secret', fetchFn);
        expect(result).toEqual({ Success: true, AppID: 'A1', TeamName: 'T' });
        const calls = fetchFn.mock.calls as Array<[string, { method: string; headers: Record<string, string> }]>;
        expect(calls[0][0]).toBe('https://slack.com/api/auth.test');
        expect(calls[0][1].method).toBe('POST');
        expect(calls[0][1].headers.Authorization).toBe('Bearer xoxb-secret');
        expect(calls[1][0]).toBe('https://slack.com/api/bots.info?bot=B1');
        expect(calls[1][1].method).toBe('GET');
    });

    it('ReadSlackAppLogin returns Slack error code on auth failure', async () => {
        const fetchFn = fakeFetch({ 'https://slack.com/api/auth.test': { ok: false, error: 'invalid_auth' } });
        expect(await ReadSlackAppLogin('xoxb-bad', fetchFn)).toEqual({ Success: false, Message: 'invalid_auth' });
    });

    it('returns the bots.info error code', async () => {
        const fetchFn = fakeFetch({
            'https://slack.com/api/auth.test': { ok: true, bot_id: 'B1', team: 'T' },
            'https://slack.com/api/bots.info': { ok: false, error: 'missing_scope' },
        });
        expect(await ReadSlackAppLogin('xoxb', fetchFn)).toEqual({ Success: false, Message: 'missing_scope' });
    });

    it('refuses a token that has no bot ID', async () => {
        const fetchFn = fakeFetch({ 'https://slack.com/api/auth.test': { ok: true, team: 'T' } });
        expect(await ReadSlackAppLogin('xoxp-user', fetchFn)).toEqual({ Success: false, Message: 'The token is not a Bot User OAuth Token.' });
    });

    it('says when Slack returns no App ID', async () => {
        const fetchFn = fakeFetch({
            'https://slack.com/api/auth.test': { ok: true, bot_id: 'B1', team: 'T' },
            'https://slack.com/api/bots.info': { ok: true, bot: {} },
        });
        expect(await ReadSlackAppLogin('xoxb', fetchFn)).toEqual({ Success: false, Message: 'Slack did not return an App ID for the token.' });
    });

    it('uses app words when Slack returns no error code', async () => {
        const authFails = fakeFetch({ 'https://slack.com/api/auth.test': { ok: false } });
        expect(await ReadSlackAppLogin('xoxb', authFails)).toEqual({ Success: false, Message: 'Slack did not accept the Bot User OAuth Token.' });
        const infoFails = fakeFetch({
            'https://slack.com/api/auth.test': { ok: true, bot_id: 'B1', team: 'T' },
            'https://slack.com/api/bots.info': { ok: false },
        });
        expect(await ReadSlackAppLogin('xoxb', infoFails)).toEqual({ Success: false, Message: 'Slack did not return the app information.' });
    });

    it('returns a message without the token when the request throws', async () => {
        const fetchFn: FetchFunction = async () => { throw new Error('network down'); };
        const result = await ReadSlackAppLogin('xoxb-secret', fetchFn);
        expect(result.Success).toBe(false);
        expect(JSON.stringify(result)).not.toContain('xoxb-secret');
    });
});
