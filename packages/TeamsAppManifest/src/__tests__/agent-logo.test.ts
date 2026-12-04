import { describe, expect, it, vi } from 'vitest';
import { MAX_LOGO_BYTES, ReadAgentLogo } from '../agent-logo.js';

const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

function fakeFetch(response: Response): typeof fetch {
    return vi.fn(async () => response);
}

function withURL(response: Response, url: string): Response {
    Object.defineProperty(response, 'url', { value: url });
    return response;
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

    it('refuses a redirect to http', async () => {
        const response = withURL(new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }), 'http://cdn.example.org/sage.png');
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fakeFetch(response) });
        expect(result).toMatchObject({ Ok: false, Reason: expect.stringContaining('https') });
    });

    it('returns a reason, and does not throw, when the response URL cannot be parsed', async () => {
        const response = withURL(new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }), 'not a url');
        const result = await ReadAgentLogo('https://cdn.example.org/sage.png', { FetchFn: fakeFetch(response) });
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
