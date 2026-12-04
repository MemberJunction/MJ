import { describe, expect, it, vi } from 'vitest';
import { MAX_LOGO_BYTES, ReadAgentLogo } from '../agent-logo.js';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function fakeFetch(response: Response): typeof fetch {
    return vi.fn(async () => response);
}

function pngResponse(): Response {
    return new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } });
}

function redirectTo(location: string): Response {
    return new Response(null, { status: 302, headers: { location } });
}

describe('ReadAgentLogo', () => {
    it('reads a base64 data URL', async () => {
        const result = await ReadAgentLogo(`data:image/png;base64,${Buffer.from(PNG_BYTES).toString('base64')}`);
        expect(result).toEqual({ Ok: true, Logo: { Type: 'image/png', Bytes: PNG_BYTES } });
    });

    it('reads an SVG data URL that is not base64', async () => {
        const result = await ReadAgentLogo(`data:image/svg+xml,${encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg"/>')}`);
        expect(result.Ok && new TextDecoder().decode(result.Logo.Bytes)).toBe('<svg xmlns="http://www.w3.org/2000/svg"/>');
    });

    it('refuses a data URL of another type', async () => {
        const result = await ReadAgentLogo('data:text/html;base64,PGI+');
        expect(result.Ok).toBe(false);
    });

    it('downloads an https logo', async () => {
        const fetchFn = fakeFetch(new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }));
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn });
        expect(result).toEqual({ Ok: true, Logo: { Type: 'image/png', Bytes: PNG_BYTES } });
    });

    it('refuses an http URL without a request', async () => {
        const fetchFn = vi.fn();
        const result = await ReadAgentLogo('http://cdn.example.org/sage.png', { FetchFn: fetchFn });
        expect(result.Ok).toBe(false);
        expect(fetchFn).not.toHaveBeenCalled();
    });

    it('refuses a redirect to http without requesting it', async () => {
        const fetchFn = vi.fn(async () => redirectTo('http://cdn.example.org/sage.png'));
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn as typeof fetch });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('https') });
        expect(fetchFn).toHaveBeenCalledTimes(1);
        expect(fetchFn).toHaveBeenCalledWith('https://cdn.example.org/sage.png', expect.objectContaining({ redirect: 'manual' }));
    });

    it('follows a redirect to another https URL', async () => {
        const fetchFn = vi.fn()
            .mockResolvedValueOnce(redirectTo('https://img.example.org/sage.png'))
            .mockResolvedValueOnce(pngResponse());
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn as typeof fetch });
        expect(result).toEqual({ Ok: true, Logo: { Type: 'image/png', Bytes: PNG_BYTES } });
        expect(fetchFn.mock.calls.map((call) => call[0])).toEqual(['https://cdn.example.org/sage.png', 'https://img.example.org/sage.png']);
    });

    it('resolves a relative redirect against the current URL', async () => {
        const fetchFn = vi.fn()
            .mockResolvedValueOnce(redirectTo('/img/sage.png'))
            .mockResolvedValueOnce(pngResponse());
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn as typeof fetch });
        expect(result.Ok).toBe(true);
        expect(fetchFn.mock.calls[1][0]).toBe('https://cdn.example.org/img/sage.png');
    });

    it('refuses more than 3 redirects', async () => {
        const fetchFn = vi.fn(async () => redirectTo('https://cdn.example.org/loop.png'));
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fetchFn as typeof fetch });
        expect(result).toEqual({ Ok: false, Reason: 'The logo URL redirected more than 3 times.' });
        expect(fetchFn).toHaveBeenCalledTimes(4);
    });

    it('treats a redirect without a location as a failed download', async () => {
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fakeFetch(new Response(null, { status: 302 })) });
        expect(result).toEqual({ Ok: false, Reason: 'The logo host answered 302.' });
    });

    it('returns a reason, and does not throw, when the redirect location cannot be parsed', async () => {
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fakeFetch(redirectTo('https://')) });
        expect(result.Ok).toBe(false);
    });

    it('refuses a wrong content type', async () => {
        const result = await ReadAgentLogo('https://cdn.example.org/page', { FetchFn: fakeFetch(new Response('<html>', { headers: { 'content-type': 'text/html' } })) });
        expect(result.Ok).toBe(false);
    });

    it('refuses a logo larger than the limit', async () => {
        const big = new Uint8Array(MAX_LOGO_BYTES + 1);
        const result = await ReadAgentLogo('https://cdn.example.org/big.png', { FetchFn: fakeFetch(new Response(big, { headers: { 'content-type': 'image/png' } })) });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('2 MB') });
    });

    it('stops a slow download', async () => {
        const fetchFn = vi.fn((_url: string | URL | Request, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }));
        const result = await ReadAgentLogo('https://cdn.example.org/slow.png', { FetchFn: fetchFn as typeof fetch, TimeoutMs: 10 });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('seconds') });
    });
});
