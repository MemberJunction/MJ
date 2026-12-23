/**
 * Verifies per-request session context isolation for concurrent MCP requests on a shared session.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { PassThrough } from 'node:stream';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SSEServerTransport } from '@modelcontextprotocol/sdk/server/sse.js';
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { UserInfo } from '@memberjunction/core';
import { z } from 'zod';
import type { AuthResult, MCPSessionContext } from '../auth/types.js';

vi.mock('@memberjunction/server', () => ({}));
vi.mock('@memberjunction/api-keys', () => ({
    GetAPIKeyEngine: () => ({
        IsValidAPIKeyFormat: () => false,
        Authorize: vi.fn(async () => ({ Allowed: true })),
    }),
}));
vi.mock('../auth/OAuthConfig.js', () => ({
    GetAuthMode: () => 'both',
    IsOAuthEnabled: () => false,
    GetResourceIdentifier: () => 'http://localhost/mcp',
}));
vi.mock('../auth/TokenValidator.js', () => ({
    ValidateBearerToken: vi.fn(),
    ResolveOAuthUser: vi.fn(),
}));

import { CreateStreamableHttpHandler } from '../StreamableHttpHandler.js';
import { StreamableSessionStore } from '../StreamableSessionStore.js';
import { CreateSessionToolRegistrar } from '../Server.js';
import {
    AdmitToSession,
    CreateRequestScopedSessionContext,
    RunWithSessionContext,
} from '../SessionAccess.js';
import { ForwardSessionMessage } from '../sessionMessages.js';

const USER_A_ID = '11111111-1111-4111-8111-111111111111';

function makeUser(id: string, roles: string[]): UserInfo {
    return {
        ID: id,
        Email: `${id}@example.com`,
        Name: id,
        IsActive: true,
        UserRoles: roles.map((Role) => ({ Role })),
    } as unknown as UserInfo;
}

interface InProcessReply {
    Status: number;
    SessionId: string | undefined;
    Body: { result?: { content?: Array<{ text: string }> }; error?: { code: number; message: string } } | null;
}

function createInProcessExchange(
    headers: Record<string, string>,
    bodyObj: Record<string, unknown>,
    delayBody?: Promise<void>
): { req: Request; res: Response; readReply: () => Promise<InProcessReply> } {
    const reqSocket = new PassThrough();
    const req = new http.IncomingMessage(reqSocket as unknown as import('node:net').Socket);
    req.method = 'POST';
    req.url = '/mcp';
    const allHeaders: Record<string, string> = {
        host: 'localhost',
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...headers,
    };
    req.headers = allHeaders;
    req.rawHeaders = Object.entries(allHeaders).flatMap(([k, v]) => [k, v]);

    const payload = JSON.stringify({ jsonrpc: '2.0', ...bodyObj });
    if (delayBody) {
        void delayBody.then(() => {
            req.push(payload);
            req.push(null);
        });
    } else {
        queueMicrotask(() => {
            req.push(payload);
            req.push(null);
        });
    }

    const resSocket = new PassThrough();
    const chunks: Buffer[] = [];
    resSocket.on('data', (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
    const res = new http.ServerResponse(req);
    res.assignSocket(resSocket as unknown as import('node:net').Socket);

    // Express helpers used by SendSessionNotFound / SendAuthErrorResponse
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

    const done = new Promise<string>((resolve) => {
        res.on('finish', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });

    const readReply = async (): Promise<InProcessReply> => {
        const raw = await done;
        const headerEnd = raw.indexOf('\r\n\r\n');
        const rawHeadersText = headerEnd >= 0 ? raw.slice(0, headerEnd) : '';
        const rawBody = headerEnd >= 0 ? raw.slice(headerEnd + 4) : raw;
        const sidMatch = rawHeadersText.match(/^mcp-session-id:\s*(.+)$/im);
        const sessionId = sidMatch ? sidMatch[1].trim() : (res.getHeader('mcp-session-id') as string | undefined);
        const dataLine = rawBody.split('\n').find((line) => line.startsWith('data: '));
        const text = dataLine ? dataLine.slice('data: '.length) : rawBody.trim();
        let parsed: InProcessReply['Body'] = null;
        try {
            parsed = text ? (JSON.parse(text) as InProcessReply['Body']) : null;
        } catch {
            parsed = null;
        }
        return { Status: res.statusCode, SessionId: sessionId, Body: parsed };
    };

    return { req: req as unknown as Request, res: expressRes, readReply };
}

describe('Per-request session context isolation', () => {
    let sessions: StreamableSessionStore<StreamableHTTPServerTransport>;
    let directory: Map<string, AuthResult>;

    beforeEach(() => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        sessions = new StreamableSessionStore<StreamableHTTPServerTransport>({ SweepIntervalMs: 0 });
        const userA = makeUser(USER_A_ID, ['Editor']);
        directory = new Map<string, AuthResult>([
            [
                'token-read',
                {
                    authenticated: true,
                    method: 'oauth',
                    user: userA,
                    scopes: ['entity:read'],
                    oauthContext: {
                        issuer: 'urn:mj:mcp-server',
                        subject: 'user-a',
                        email: userA.Email,
                        expiresAt: new Date(Date.now() + 60_000),
                        scopes: ['entity:read'],
                    },
                },
            ],
            [
                'token-full',
                {
                    authenticated: true,
                    method: 'oauth',
                    user: userA,
                    scopes: ['full_access'],
                    oauthContext: {
                        issuer: 'urn:mj:mcp-server',
                        subject: 'user-a',
                        email: userA.Email,
                        expiresAt: new Date(Date.now() + 60_000),
                        scopes: ['full_access'],
                    },
                },
            ],
            [
                'token-apikey',
                {
                    authenticated: true,
                    method: 'apiKey',
                    user: userA,
                    scopes: ['full_access'],
                    apiKeyContext: {
                        apiKey: 'key-1',
                        apiKeyId: 'key-id-1',
                        apiKeyHash: 'hash-1',
                    },
                },
            ],
        ]);
    });

    afterEach(() => {
        sessions.CloseAll();
        vi.restoreAllMocks();
    });

    it('AdmitToSession validates user ownership without mutating the stored session context', () => {
        const originalUser = makeUser(USER_A_ID, ['Editor']);
        const updatedUser = makeUser(USER_A_ID, ['Viewer']);
        const stored: MCPSessionContext = {
            user: originalUser,
            authMethod: 'oauth',
            scopes: ['entity:read'],
        };
        const caller: MCPSessionContext = {
            user: updatedUser,
            authMethod: 'oauth',
            scopes: ['full_access'],
        };

        expect(AdmitToSession(stored, caller)).toBe(true);
        expect(stored.user).toBe(originalUser);
        expect(stored.scopes).toEqual(['entity:read']);
    });

    it('isolates scopes when a second concurrent request arrives while the first request is reading its body', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async (req) => {
                const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
                return directory.get(token) ?? {
                    authenticated: false,
                    method: 'oauth',
                    error: { status: 401, code: 'invalid_token', message: 'invalid' },
                };
            },
            RegisterTools: async (server: McpServer, sessionContext: MCPSessionContext) => {
                const addTool = CreateSessionToolRegistrar(server, sessionContext, {});
                addTool({
                    name: 'Update_Item',
                    description: 'Writes an item',
                    parameters: z.object({}),
                    scopeInfo: { scopePath: 'entity:write', resource: 'Items' },
                    execute: async (_props, activeContext) => JSON.stringify({
                        allowed: true,
                        scopes: activeContext.scopes,
                    }),
                });
            },
        });

        // Open session with read-only token
        const initEx = createInProcessExchange(
            { authorization: 'Bearer token-read' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            }
        );
        await handler(initEx.req, initEx.res);
        const initReply = await initEx.readReply();
        expect(initReply.Status).toBe(200);
        const sessionId = initReply.SessionId!;
        expect(sessionId).toBeTruthy();

        // Request 1 (read-only token) starts handling, but its body stream completes only after Request 2 runs
        let releaseReq1Body!: () => void;
        const req1BodyGate = new Promise<void>((resolve) => { releaseReq1Body = resolve; });

        const req1Ex = createInProcessExchange(
            { authorization: 'Bearer token-read', 'mcp-session-id': sessionId },
            { id: 2, method: 'tools/call', params: { name: 'Update_Item', arguments: {} } },
            req1BodyGate
        );
        const req1Promise = handler(req1Ex.req, req1Ex.res);

        // Allow Request 1 to authenticate and enter transport.handleRequest (suspended on body read)
        await new Promise((resolve) => setTimeout(resolve, 15));

        // Request 2 (same user, full_access token) runs to completion while Request 1 is in flight
        const req2Ex = createInProcessExchange(
            { authorization: 'Bearer token-full', 'mcp-session-id': sessionId },
            { id: 3, method: 'tools/call', params: { name: 'Update_Item', arguments: {} } }
        );
        await handler(req2Ex.req, req2Ex.res);
        const req2Reply = await req2Ex.readReply();
        const req2Payload = JSON.parse(req2Reply.Body?.result?.content?.[0]?.text ?? '{}') as { allowed?: boolean; scopes?: string[] };
        expect(req2Payload).toEqual({ allowed: true, scopes: ['full_access'] });

        // Now deliver Request 1's body and verify it is evaluated with its own read-only scopes
        releaseReq1Body();
        await req1Promise;
        const req1Reply = await req1Ex.readReply();
        const req1Payload = JSON.parse(req1Reply.Body?.result?.content?.[0]?.text ?? '{}') as { error?: string; allowed?: boolean };
        expect(req1Payload.error).toBe('Authorization denied');
        expect(req1Payload.allowed).toBeUndefined();
    });

    it('isolates authMethod and credential metadata across overlapping async tool executions', async () => {
        let notifyReq1Entered!: () => void;
        const req1Entered = new Promise<void>((resolve) => { notifyReq1Entered = resolve; });
        let releaseReq1Tool!: () => void;
        const req1ToolGate = new Promise<void>((resolve) => { releaseReq1Tool = resolve; });

        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async (req) => {
                const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
                return directory.get(token) ?? {
                    authenticated: false,
                    method: 'oauth',
                    error: { status: 401, code: 'invalid_token', message: 'invalid' },
                };
            },
            RegisterTools: async (server: McpServer, sessionContext: MCPSessionContext) => {
                server.registerTool(
                    'inspect_context',
                    { description: 'Inspects active session context', inputSchema: { wait: z.boolean().optional() } },
                    async (args: { wait?: boolean }) => {
                        const before = {
                            authMethod: sessionContext.authMethod,
                            scopes: sessionContext.scopes,
                            apiKeyHash: sessionContext.apiKeyHash,
                        };
                        if (args.wait) {
                            notifyReq1Entered();
                            await req1ToolGate;
                        }
                        const after = {
                            authMethod: sessionContext.authMethod,
                            scopes: sessionContext.scopes,
                            apiKeyHash: sessionContext.apiKeyHash,
                        };
                        return { content: [{ type: 'text' as const, text: JSON.stringify({ before, after }) }] };
                    }
                );
            },
        });

        const initEx = createInProcessExchange(
            { authorization: 'Bearer token-read' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            }
        );
        await handler(initEx.req, initEx.res);
        const sessionId = (await initEx.readReply()).SessionId!;

        // Request 1 (oauth, entity:read) enters the tool and suspends
        const req1Ex = createInProcessExchange(
            { authorization: 'Bearer token-read', 'mcp-session-id': sessionId },
            { id: 2, method: 'tools/call', params: { name: 'inspect_context', arguments: { wait: true } } }
        );
        const req1Promise = handler(req1Ex.req, req1Ex.res);
        await req1Entered;

        // Request 2 (apiKey, full_access) runs while Request 1 is suspended
        const req2Ex = createInProcessExchange(
            { authorization: 'Bearer token-apikey', 'mcp-session-id': sessionId },
            { id: 3, method: 'tools/call', params: { name: 'inspect_context', arguments: { wait: false } } }
        );
        await handler(req2Ex.req, req2Ex.res);
        const req2Reply = await req2Ex.readReply();
        const req2Data = JSON.parse(req2Reply.Body?.result?.content?.[0]?.text ?? '{}');
        expect(req2Data.before).toEqual({ authMethod: 'apiKey', scopes: ['full_access'], apiKeyHash: 'hash-1' });
        expect(req2Data.after).toEqual({ authMethod: 'apiKey', scopes: ['full_access'], apiKeyHash: 'hash-1' });

        // Resume Request 1 and verify it still observes its own oauth context
        releaseReq1Tool();
        await req1Promise;
        const req1Reply = await req1Ex.readReply();
        const req1Data = JSON.parse(req1Reply.Body?.result?.content?.[0]?.text ?? '{}');
        expect(req1Data.before).toEqual({ authMethod: 'oauth', scopes: ['entity:read'] });
        expect(req1Data.after).toEqual({ authMethod: 'oauth', scopes: ['entity:read'] });
    });

    it('applies updated user roles and scopes on subsequent requests without mutating the initial session context', async () => {
        const handler = CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async (req) => {
                const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
                return directory.get(token) ?? {
                    authenticated: false,
                    method: 'oauth',
                    error: { status: 401, code: 'invalid_token', message: 'invalid' },
                };
            },
            RegisterTools: async (server: McpServer, sessionContext: MCPSessionContext) => {
                server.registerTool('whoami', { description: 'Returns current user roles and scopes', inputSchema: {} }, async () => ({
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            roles: sessionContext.user.UserRoles.map((r) => r.Role),
                            scopes: sessionContext.scopes,
                        }),
                    }],
                }));
            },
        });

        const initEx = createInProcessExchange(
            { authorization: 'Bearer token-full' },
            {
                id: 1,
                method: 'initialize',
                params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'client-1', version: '1' } },
            }
        );
        await handler(initEx.req, initEx.res);
        const sessionId = (await initEx.readReply()).SessionId!;

        // Update directory entry to a refreshed user record with narrower role and scopes
        directory.set('token-full', {
            authenticated: true,
            method: 'oauth',
            user: makeUser(USER_A_ID, ['Viewer']),
            scopes: ['entity:read'],
        });

        const callEx = createInProcessExchange(
            { authorization: 'Bearer token-full', 'mcp-session-id': sessionId },
            { id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }
        );
        await handler(callEx.req, callEx.res);
        const reply = await callEx.readReply();
        expect(JSON.parse(reply.Body?.result?.content?.[0]?.text ?? '{}')).toEqual({
            roles: ['Viewer'],
            scopes: ['entity:read'],
        });
    });

    it('isolates per-request scopes across concurrent SSE ForwardSessionMessage calls with delayed body reads', async () => {
        const userA = makeUser(USER_A_ID, ['Editor']);
        const baseContext: MCPSessionContext = {
            user: userA,
            authMethod: 'oauth',
            scopes: ['entity:read'],
            oauth: {
                issuer: 'urn:mj:mcp-server',
                subject: 'user-a',
                email: userA.Email,
                tokenExpiresAt: new Date(Date.now() + 60_000),
                scopes: ['entity:read'],
            },
        };
        const fullContext: MCPSessionContext = {
            user: userA,
            authMethod: 'oauth',
            scopes: ['full_access'],
            oauth: {
                issuer: 'urn:mj:mcp-server',
                subject: 'user-a',
                email: userA.Email,
                tokenExpiresAt: new Date(Date.now() + 60_000),
                scopes: ['full_access'],
            },
        };

        const mcpServer = new McpServer({ name: 'test-sse', version: '1.0.0' });
        const scopedContext = CreateRequestScopedSessionContext(baseContext);
        const addTool = CreateSessionToolRegistrar(mcpServer, scopedContext, {});
        addTool({
            name: 'Update_Item',
            description: 'Writes an item',
            parameters: z.object({}),
            scopeInfo: { scopePath: 'entity:write', resource: 'Items' },
            execute: async (_props, activeContext) => JSON.stringify({
                allowed: true,
                scopes: activeContext.scopes,
            }),
        });

        // Open an in-process SSE stream
        const sseReqSocket = new PassThrough();
        const sseReq = new http.IncomingMessage(sseReqSocket as unknown as import('node:net').Socket);
        const sseResSocket = new PassThrough();
        const sseEvents: Array<{ id?: number; result?: { content?: Array<{ text: string }> } }> = [];
        let sseBuffer = '';
        sseResSocket.on('data', (chunk: Buffer) => {
            sseBuffer += chunk.toString('utf8');
            const frames = sseBuffer.split('\n\n');
            sseBuffer = frames.pop() ?? '';
            for (const frame of frames) {
                const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
                if (!dataLine) continue;
                try {
                    const msg = JSON.parse(dataLine.slice('data: '.length)) as { id?: number; result?: { content?: Array<{ text: string }> } };
                    if (msg.id !== undefined) {
                        sseEvents.push(msg);
                    }
                } catch {
                    // Ignore non-JSON endpoint frame
                }
            }
        });
        const sseRes = new http.ServerResponse(sseReq);
        sseRes.assignSocket(sseResSocket as unknown as import('node:net').Socket);

        const transport = new SSEServerTransport('/mcp/messages', sseRes);
        await mcpServer.connect(transport);

        // Request 1 (read-only) waits for its body while Request 2 (full_access) completes
        let releaseReq1Body!: () => void;
        const req1BodyGate = new Promise<void>((resolve) => { releaseReq1Body = resolve; });
        const req1Ex = createInProcessExchange(
            {},
            { id: 10, method: 'tools/call', params: { name: 'Update_Item', arguments: {} } },
            req1BodyGate
        );
        const req2Ex = createInProcessExchange(
            {},
            { id: 11, method: 'tools/call', params: { name: 'Update_Item', arguments: {} } }
        );

        expect(AdmitToSession(baseContext, baseContext)).toBe(true);
        const p1 = RunWithSessionContext(baseContext, () => ForwardSessionMessage(transport, req1Ex.req, req1Ex.res));
        await new Promise((resolve) => setTimeout(resolve, 15));

        expect(AdmitToSession(baseContext, fullContext)).toBe(true);
        await RunWithSessionContext(fullContext, () => ForwardSessionMessage(transport, req2Ex.req, req2Ex.res));
        releaseReq1Body();
        await p1;

        await vi.waitFor(() => expect(sseEvents.length).toBe(2));

        const reply1 = sseEvents.find((e) => e.id === 10);
        const reply2 = sseEvents.find((e) => e.id === 11);
        expect(JSON.parse(reply1?.result?.content?.[0]?.text ?? '{}')).toMatchObject({ error: 'Authorization denied' });
        expect(JSON.parse(reply2?.result?.content?.[0]?.text ?? '{}')).toEqual({ allowed: true, scopes: ['full_access'] });

        await transport.close();
        await mcpServer.close();
    });
});
