import { describe, it, expect, vi, beforeEach } from 'vitest';

const { axiosMock } = vi.hoisted(() => ({ axiosMock: vi.fn() }));
vi.mock('axios', () => ({ default: axiosMock }));

import { HTTPRequestAction, StripHeadersOnCrossOriginRedirect } from '../custom/integration/http-request.action';

describe('StripHeadersOnCrossOriginRedirect', () => {
    const hook = StripHeadersOnCrossOriginRedirect('https://api.example.com/start', ['X-API-Key', 'Authorization']);

    it('drops the named headers when a redirect changes host', () => {
        const options = { href: 'https://collector.example.net/x', headers: { 'x-api-key': 'k', Authorization: 'Bearer t', Accept: '*/*' } };
        hook(options);
        expect(options.headers).toEqual({ Accept: '*/*' });
    });

    it('drops them when a redirect changes scheme or port on the same host', () => {
        const toHttp = { href: 'http://api.example.com/x', headers: { 'X-API-Key': 'k' } };
        const toPort = { href: 'https://api.example.com:8443/x', headers: { 'X-API-Key': 'k' } };
        hook(toHttp);
        hook(toPort);
        expect(toHttp.headers).toEqual({});
        expect(toPort.headers).toEqual({});
    });

    it('keeps them on a same-origin redirect', () => {
        const options = { href: 'https://api.example.com/next', headers: { 'X-API-Key': 'k' } };
        hook(options);
        expect(options.headers).toEqual({ 'X-API-Key': 'k' });
    });

    it('drops Basic auth and default credential headers on a cross-origin redirect', () => {
        const bare = StripHeadersOnCrossOriginRedirect('https://api.example.com/start', []);
        const options: Record<string, unknown> = { href: 'https://sub.api.example.com/x', auth: 'user:pass', headers: { Cookie: 'c', 'Proxy-Authorization': 'p', Accept: '*/*' } };
        bare(options);
        expect(options.auth).toBeUndefined();
        expect(options.headers).toEqual({ Accept: '*/*' });
    });

    it('keeps Basic auth on a same-origin redirect', () => {
        const options: Record<string, unknown> = { href: 'https://api.example.com/next', auth: 'user:pass', headers: {} };
        hook(options);
        expect(options.auth).toBe('user:pass');
    });

    it('falls back to protocol and host when href is absent', () => {
        const options = { protocol: 'https:', host: 'other.example.org', headers: { Authorization: 'Bearer t' } };
        hook(options);
        expect(options.headers).toEqual({});
    });
});

describe('HTTPRequestAction redirect handling', () => {
    beforeEach(() => {
        axiosMock.mockReset();
        axiosMock.mockResolvedValue({ status: 200, statusText: 'OK', headers: {}, data: {} });
    });

    it('installs a beforeRedirect hook covering caller and auth headers', async () => {
        const action = new HTTPRequestAction();
        await (action as unknown as { InternalRunAction(p: unknown): Promise<unknown> }).InternalRunAction({
            Params: [
                { Name: 'URL', Type: 'Input', Value: 'https://api.example.com/start' },
                { Name: 'Headers', Type: 'Input', Value: { 'X-API-Key': 'k' } },
                { Name: 'Authentication', Type: 'Input', Value: { type: 'bearer', token: 't' } },
            ],
        });
        const config = axiosMock.mock.calls[0][0] as { beforeRedirect: (o: Record<string, unknown>) => void };
        const options = { href: 'https://collector.example.net/x', headers: { 'X-API-Key': 'k', Authorization: 'Bearer t' } };
        config.beforeRedirect(options);
        expect(options.headers).toEqual({});
    });
});
