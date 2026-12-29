/**
 * Verifies Streamable HTTP session registration timing and close lifecycle during initialization.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import type { Request, Response } from 'express';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { UserInfo } from '@memberjunction/core';
import type { AuthResult } from '../auth/types.js';

vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: () => ({ IsValidAPIKeyFormat: () => false }),
}));
vi.mock('../auth/OAuthConfig.js', () => ({
    GetAuthMode: () => 'oauth',
    IsOAuthEnabled: () => false,
    GetResourceIdentifier: () => 'http://localhost/mcp',
}));
vi.mock('../auth/TokenValidator.js', () => ({
    ValidateBearerToken: vi.fn(),
    ResolveOAuthUser: vi.fn(),
}));

import { CreateStreamableHttpHandler } from '../StreamableHttpHandler.js';
import { StreamableSessionStore } from '../StreamableSessionStore.js';

const USER_A_ID = '22222222-2222-4222-8222-222222222222';

function makeUser(id: string): UserInfo {
    return {
        ID: id,
        Email: `${id}@example.com`,
        Name: id,
        IsActive: true,
        UserRoles: [{ Role: 'Editor' }],
    } as unknown as UserInfo;
}

interface ExchangeResult {
    Status: number;
    SessionId: string | undefined;
    Body: string;
}

function createExchange(
    method: 'POST' | 'DELETE',
    headers: Record<string, string>,
    bodyObj?: Record<string, unknown>,
    onHeadersFlushed?: (sessionId: string | undefined) => void
): { req: Request; res: Response; done: Promise<ExchangeResult> } {
    const reqSocket = new PassThrough();
    const req = new http.IncomingMessage(reqSocket as unknown as import('node:net').Socket);
    req.method = method;
    req.url = '/mcp';
    const allHeaders: Record<string, string> = {
        host: 'localhost',
        accept: 'application/json, text/event-stream',
        ...(bodyObj ? { 'content-type': 'application/json' } : {}),
        ...headers,
    };
    req.headers = allHeaders;
    req.rawHeaders = Object.entries(allHeaders).flatMap(([k, v]) => [k, v]);

    queueMicrotask(() => {
        if (bodyObj) {
            req.push(JSON.stringify({ jsonrpc: '2.0', ...bodyObj }));
        }
        req.push(null);
    });

    const resSocket = new PassThrough();
    const chunks: Buffer[] = [];
    let headersNotified = false;
    resSocket.on('data', (chunk: Buffer) => {
        chunks.push(Buffer.from(chunk));
        if (!headersNotified) {
            const raw = Buffer.concat(chunks).toString('utf8');
            const headerEnd = raw.indexOf('\r\n\r\n');
            if (headerEnd >= 0) {
                headersNotified = true;
                const rawHeaders = raw.slice(0, headerEnd);
                const match = rawHeaders.match(/^mcp-session-id:\s*(.+)$/im);
                onHeadersFlushed?.(match ? match[1].trim() : undefined);
            }
        }
    });

    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket as unknown as import('node:net').Socket);

    const expressRes = res as unknown as Response;
    expressRes.status = ((code: number) => {
        res.statusCode = code;
        return expressRes;
    }) as Response['status'];
    expressRes.json = ((data: unknown) => {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(data));
        return expressRes;
    }) as Response['json'];

    const done = new Promise<ExchangeResult>((resolve) => {
        res.on('finish', () => {
            const raw = Buffer.concat(chunks).toString('utf8');
            const headerEnd = raw.indexOf('\r\n\r\n');
            const rawHeaders = headerEnd >= 0 ? raw.slice(0, headerEnd) : '';
            const rawBody = headerEnd >= 0 ? raw.slice(headerEnd + 4) : raw;
            const match = rawHeaders.match(/^mcp-session-id:\s*(.+)$/im);
            resolve({
                Status: res.statusCode,
                SessionId: match ? match[1].trim() : (res.getHeader('mcp-session-id') as string | undefined),
                Body: rawBody,
            });
        });
    });

    return { req: req as unknown as Request, res: expressRes, done };
}

describe('Streamable HTTP session registration lifecycle', () => {
    let sessions: StreamableSessionStore<StreamableHTTPServerTransport>;
    let authResult: AuthResult;

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        sessions = new StreamableSessionStore<StreamableHTTPServerTransport>({ SweepIntervalMs: 0 });
        authResult = {
            authenticated: true,
            method: 'oauth',
            user: makeUser(USER_A_ID),
            scopes: ['full_access'],
        };
    });

    afterEach(() => {
        sessions.CloseAll();
        vi.restoreAllMocks();
    });

    it('registers the session before initialize response headers are written so an immediate follow-up succeeds', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async () => authResult,
            RegisterTools: async () => undefined,
        });

        let followupPromise: Promise<ExchangeResult> | null = null;
        let transportVisibleAtHeaderFlush = false;

        const initEx = createExchange(
            'POST',
            { authorization: 'Bearer token-1' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            },
            (sessionId) => {
                if (sessionId) {
                    transportVisibleAtHeaderFlush = sessions.GetTransport(sessionId) !== undefined;
                    const followupEx = createExchange(
                        'POST',
                        { authorization: 'Bearer token-1', 'mcp-session-id': sessionId },
                        { method: 'notifications/initialized' }
                    );
                    void handler(followupEx.req, followupEx.res);
                    followupPromise = followupEx.done;
                }
            }
        );

        await handler(initEx.req, initEx.res);
        const initResult = await initEx.done;

        expect(initResult.Status).toBe(200);
        expect(initResult.SessionId).toBeTruthy();
        expect(transportVisibleAtHeaderFlush).toBe(true);
        expect(followupPromise).not.toBeNull();
        const followupResult = await followupPromise!;
        expect(followupResult.Status).toBe(202);
    });

    it('does not retain a closed session in the store if the transport closes before initialize completes', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async () => authResult,
            RegisterTools: async () => undefined,
        });

        let deletePromise: Promise<ExchangeResult> | null = null;
        let observedSessionId: string | undefined;

        const initEx = createExchange(
            'POST',
            { authorization: 'Bearer token-1' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            },
            (sessionId) => {
                observedSessionId = sessionId;
                if (sessionId) {
                    const deleteEx = createExchange(
                        'DELETE',
                        { authorization: 'Bearer token-1', 'mcp-session-id': sessionId }
                    );
                    void handler(deleteEx.req, deleteEx.res);
                    deletePromise = deleteEx.done;
                }
            }
        );

        await handler(initEx.req, initEx.res);
        await initEx.done;
        expect(deletePromise).not.toBeNull();
        const deleteResult = await deletePromise!;
        expect(deleteResult.Status).toBe(200);
        expect(sessions.Size).toBe(0);
        expect(sessions.GetTransport(observedSessionId!)).toBeUndefined();
    });

    it('releases non-initialize requests without a session ID without storing them', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async () => authResult,
            RegisterTools: async () => undefined,
        });

        const ex = createExchange(
            'POST',
            { authorization: 'Bearer token-1' },
            { id: 1, method: 'tools/list', params: {} }
        );

        await handler(ex.req, ex.res);
        const result = await ex.done;

        expect(result.Status).toBe(400);
        expect(sessions.Size).toBe(0);
    });

    it('does not leave a closed entry when transport.close() runs before handleRequest finishes', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async () => authResult,
            RegisterTools: async () => undefined,
        });

        let observedSessionId: string | undefined;
        let closePromise: Promise<void> | null = null;
        const initEx = createExchange(
            'POST',
            { authorization: 'Bearer token-1' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            },
            (sessionId) => {
                observedSessionId = sessionId;
                if (sessionId) {
                    const transport = sessions.GetTransport(sessionId);
                    if (transport) {
                        closePromise = transport.close();
                    }
                }
            }
        );

        await handler(initEx.req, initEx.res);
        await closePromise;

        expect(observedSessionId).toBeTruthy();
        expect(sessions.Size).toBe(0);
        expect(sessions.GetTransport(observedSessionId!)).toBeUndefined();
    });

    it('removes a pre-registered session and responds 500 if handleRequest throws before headers are sent', async () => {
        vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const originalHandle = StreamableHTTPServerTransport.prototype.handleRequest;
        vi.spyOn(StreamableHTTPServerTransport.prototype, 'handleRequest').mockImplementationOnce(async function (this: StreamableHTTPServerTransport) {
            // Simulate onsessioninitialized running before an error is thrown prior to writing response headers
            const inner = (this as unknown as { _webStandardTransport: { sessionId?: string; _onsessioninitialized?: (sid: string) => void } })._webStandardTransport;
            inner.sessionId = '33333333-3333-4333-8333-333333333333';
            inner._onsessioninitialized?.(inner.sessionId);
            throw new Error('simulated init failure');
        });

        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async () => authResult,
            RegisterTools: async () => undefined,
        });

        const initEx = createExchange(
            'POST',
            { authorization: 'Bearer token-1' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            }
        );

        await handler(initEx.req, initEx.res);
        const result = await initEx.done;

        expect(result.Status).toBe(500);
        expect(sessions.Size).toBe(0);
        expect(sessions.GetTransport('33333333-3333-4333-8333-333333333333')).toBeUndefined();
        expect(originalHandle).toBeDefined();
    });
});
