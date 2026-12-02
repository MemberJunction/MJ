/**
 * extractCredentials decides where the MCP server will read an API key from. The key it finds can
 * be the system key, so a key must never be taken from the URL: a URL is kept in access logs,
 * proxy logs, browser history and Referer headers.
 */
import { describe, it, expect, vi } from 'vitest';
import type { Request } from 'express';

vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: () => ({ IsValidAPIKeyFormat: (token: string) => token.startsWith('mj_sk_') }),
}));
vi.mock('@memberjunction/core', () => ({ RunView: class RunView {} }));
vi.mock('../auth/OAuthConfig.js', () => ({ getAuthMode: vi.fn(), isOAuthEnabled: vi.fn() }));
vi.mock('../auth/TokenValidator.js', () => ({ validateBearerToken: vi.fn(), resolveOAuthUser: vi.fn() }));
vi.mock('../auth/WWWAuthenticate.js', () => ({
    send401Response: vi.fn(), send403Response: vi.fn(), send503Response: vi.fn(),
}));

import { extractCredentials } from '../auth/AuthGate';

function request(url: string, headers: Record<string, string> = {}): Request {
    return { url, headers: { host: 'mcp.example.com', ...headers } } as unknown as Request;
}

describe('extractCredentials', () => {
    it.each([
        ['/mcp?apiKey=mj_sk_fromquery'],
        ['/mcp?api_key=mj_sk_fromquery'],
        ['/sse?apiKey=mj_sk_fromquery&api_key=mj_sk_other'],
    ])('does not read an API key from the query string of %s', (url) => {
        const credentials = extractCredentials(request(url));

        expect(credentials.apiKey).toBeUndefined();
        expect(credentials.apiKeySource).toBeUndefined();
    });

    it('reads the key from x-api-key, then x-mj-api-key', () => {
        expect(extractCredentials(request('/mcp', { 'x-api-key': 'mj_sk_a', 'x-mj-api-key': 'mj_sk_b' })))
            .toMatchObject({ apiKey: 'mj_sk_a', apiKeySource: 'x-api-key' });
        expect(extractCredentials(request('/mcp', { 'x-mj-api-key': 'mj_sk_b' })))
            .toMatchObject({ apiKey: 'mj_sk_b', apiKeySource: 'x-mj-api-key' });
    });

    it('reads an MJ API key sent as a Bearer token', () => {
        expect(extractCredentials(request('/mcp', { authorization: 'Bearer mj_sk_c' })))
            .toMatchObject({ apiKey: 'mj_sk_c', apiKeySource: 'authorization' });
    });

    it('keeps a header key when the URL also carries one', () => {
        const credentials = extractCredentials(request('/mcp?apiKey=mj_sk_fromquery', { 'x-mj-api-key': 'mj_sk_header' }));

        expect(credentials.apiKey).toBe('mj_sk_header');
    });

    it('treats any other Bearer token as an OAuth token, not an API key', () => {
        const credentials = extractCredentials(request('/mcp', { authorization: 'Bearer eyJhbGciOi.payload.sig' }));

        expect(credentials.bearerToken).toBe('eyJhbGciOi.payload.sig');
        expect(credentials.apiKey).toBeUndefined();
    });
});
