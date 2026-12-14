/**
 * The Streamable HTTP endpoint over real HTTP, with the real MCP SDK server and transport and a
 * stand-in for authentication.
 *
 * A session ID is not a credential. Every request on a session is authenticated again, so a
 * deactivated user, a changed role, a revoked key or an expired token takes effect on the next
 * request instead of when the session ends. A session ID this process does not know (the server
 * restarted, or the session ended) gets the 404 that tells an MCP client to start a new one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { Server as HttpServer } from 'http';
import type { AddressInfo } from 'net';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { UserInfo } from '@memberjunction/core';
import type { AuthResult, MCPSessionContext } from '../auth/types.js';

vi.mock('@memberjunction/api-keys', () => ({ GetAPIKeyEngine: () => ({ IsValidAPIKeyFormat: () => false }) }));
vi.mock('../auth/OAuthConfig.js', () => ({
    getAuthMode: () => 'oauth',
    isOAuthEnabled: () => false,
    getResourceIdentifier: () => 'http://localhost/mcp',
}));
vi.mock('../auth/TokenValidator.js', () => ({ validateBearerToken: vi.fn(), resolveOAuthUser: vi.fn() }));

import { CreateStreamableHttpHandler } from '../StreamableHttpHandler.js';

const ALICE_ID = 'A11CE000-0000-4000-8000-000000000001';
const BOB_ID = 'B0B00000-0000-4000-8000-000000000002';

function user(id: string, email: string, roles: string[]): UserInfo {
    return { ID: id, Email: email, Name: email, IsActive: true, UserRoles: roles.map((Role) => ({ Role })) } as unknown as UserInfo;
}

function signedIn(who: UserInfo): AuthResult {
    return { authenticated: true, method: 'oauth', user: who, scopes: ['full_access'] };
}

function refused(status: 401 | 403): AuthResult {
    return { authenticated: false, method: 'oauth', error: { status, code: status === 401 ? 'invalid_token' : 'access_denied', message: 'refused' } };
}

interface RpcReply {
    Status: number;
    Body: { result?: { content?: Array<{ text: string }> }; error?: { code: number; message: string } } | null;
    SessionId: string | null;
}

describe('Streamable HTTP endpoint', () => {
    /** What the stand-in authenticator answers for each bearer token. Tests edit it to change a user's standing. */
    let directory: Map<string, AuthResult>;
    let sessions: Map<string, StreamableHTTPServerTransport>;
    /** Each MCP server the handler built, in the order the sessions opened. */
    let servers: McpServer[];
    let http: HttpServer;
    let url: string;

    beforeEach(async () => {
        vi.spyOn(console, 'log').mockImplementation(() => undefined);
        directory = new Map<string, AuthResult>([
            ['alice-token', signedIn(user(ALICE_ID, 'alice@test.com', ['Editor']))],
            ['bob-token', signedIn(user(BOB_ID, 'bob@test.com', ['Viewer']))],
        ]);
        sessions = new Map<string, StreamableHTTPServerTransport>();
        servers = [];

        const app = express();
        app.all('/mcp', CreateStreamableHttpHandler({
            Sessions: sessions,
            Authenticate: async (req) => {
                const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
                return directory.get(token) ?? refused(401);
            },
            RegisterTools: async (server: McpServer, sessionContext: MCPSessionContext) => {
                servers.push(server);
                // Like the real registrar, the tool reads the session's user when it is CALLED.
                server.registerTool('whoami', { description: 'Reports the session user', inputSchema: {} }, async () => ({
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({ ID: sessionContext.user.ID, Roles: sessionContext.user.UserRoles.map((r) => r.Role) }),
                    }],
                }));
            },
        }));
        await new Promise<void>((resolve) => { http = app.listen(0, '127.0.0.1', resolve); });
        url = `http://127.0.0.1:${(http.address() as AddressInfo).port}/mcp`;
    });

    afterEach(async () => {
        await Promise.all([...sessions.values()].map((transport) => transport.close()));
        http.closeAllConnections();
        await new Promise<void>((resolve) => http.close(() => resolve()));
        vi.restoreAllMocks();
    });

    /** Sends one JSON-RPC message and reads the reply, whether it comes back as JSON or as an SSE event. */
    async function send(message: Record<string, unknown>, token: string | null, sessionId?: string): Promise<RpcReply> {
        const headers: Record<string, string> = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
        if (token) {
            headers.authorization = `Bearer ${token}`;
        }
        if (sessionId) {
            headers['mcp-session-id'] = sessionId;
        }
        const response = await fetch(url, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', ...message }) });
        const text = await response.text();
        const payload = text.split('\n').find((line) => line.startsWith('data: '))?.slice('data: '.length) ?? text;
        let body: RpcReply['Body'] = null;
        try {
            body = payload ? JSON.parse(payload) : null;
        } catch {
            body = null;
        }
        return { Status: response.status, Body: body, SessionId: response.headers.get('mcp-session-id') };
    }

    function initialize(token: string | null, sessionId?: string): Promise<RpcReply> {
        return send({
            id: 1,
            method: 'initialize',
            params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'test', version: '1' } },
        }, token, sessionId);
    }

    /** Opens a session for a token and completes the MCP handshake. */
    async function openSession(token: string): Promise<string> {
        const opened = await initialize(token);
        expect(opened.Status).toBe(200);
        expect(opened.SessionId).toBeTruthy();
        const sessionId = opened.SessionId as string;
        const ready = await send({ method: 'notifications/initialized' }, token, sessionId);
        expect(ready.Status).toBe(202);
        return sessionId;
    }

    function whoAmI(token: string | null, sessionId: string): Promise<RpcReply> {
        return send({ id: 2, method: 'tools/call', params: { name: 'whoami', arguments: {} } }, token, sessionId);
    }

    function toolAnswer(reply: RpcReply): { ID: string; Roles: string[] } {
        return JSON.parse(reply.Body?.result?.content?.[0]?.text ?? '{}');
    }

    it('tells the MCP server and the session list when a session closes', async () => {
        const sessionId = await openSession('alice-token');
        const serverClosed = vi.fn();
        servers[0].server.onclose = serverClosed;

        await sessions.get(sessionId)?.close();

        expect(serverClosed).toHaveBeenCalledTimes(1);
        expect(sessions.has(sessionId)).toBe(false);
    });

    it('opens a session on initialize and serves a tool call on it', async () => {
        const sessionId = await openSession('alice-token');

        const reply = await whoAmI('alice-token', sessionId);

        expect(reply.Status).toBe(200);
        expect(toolAnswer(reply)).toEqual({ ID: ALICE_ID, Roles: ['Editor'] });
    });

    it('refuses to open a session without valid credentials', async () => {
        const reply = await initialize(null);

        expect(reply.Status).toBe(401);
        expect(sessions.size).toBe(0);
    });

    it('requires credentials on every request on an open session', async () => {
        const sessionId = await openSession('alice-token');

        const reply = await whoAmI(null, sessionId);

        expect(reply.Status).toBe(401);
        expect(reply.Body?.result).toBeUndefined();
    });

    it('applies a change in the user\'s standing on the next request', async () => {
        const sessionId = await openSession('alice-token');
        directory.set('alice-token', refused(403)); // what the auth gate answers for an inactive user

        const reply = await whoAmI('alice-token', sessionId);

        expect(reply.Status).toBe(403);
        expect(reply.Body?.result).toBeUndefined();
    });

    it("reports another user's session as not found", async () => {
        const aliceSession = await openSession('alice-token');

        const reply = await whoAmI('bob-token', aliceSession);

        // Reported as an unknown session, so Bob's client simply starts its own.
        expect(reply.Status).toBe(404);
        expect(reply.Body?.result).toBeUndefined();
    });

    it("runs a tool call as the user's current record", async () => {
        const sessionId = await openSession('alice-token');
        // The user cache reloaded: same user, a new record without the Editor role.
        directory.set('alice-token', signedIn(user(ALICE_ID, 'alice@test.com', ['Viewer'])));

        const reply = await whoAmI('alice-token', sessionId);

        expect(reply.Status).toBe(200);
        expect(toolAnswer(reply)).toEqual({ ID: ALICE_ID, Roles: ['Viewer'] });
    });

    it('keeps the session usable when valid credentials follow a refused request (an expired token, then its replacement)', async () => {
        const sessionId = await openSession('alice-token');
        expect((await whoAmI('expired-token', sessionId)).Status).toBe(401);
        directory.set('fresh-token', directory.get('alice-token') as AuthResult);

        const reply = await whoAmI('fresh-token', sessionId);

        expect(reply.Status).toBe(200);
        expect(toolAnswer(reply).ID).toBe(ALICE_ID);
    });

    it('answers an unknown session ID with 404, the signal to start a new session', async () => {
        // What a client sees after the server restarted: its session is gone, its token still works.
        const reply = await whoAmI('alice-token', '11111111-2222-4333-8444-555555555555');

        expect(reply.Status).toBe(404);
        expect(reply.Body?.error?.message).toMatch(/session not found/i);
        expect(sessions.size).toBe(0);
    });

    it('answers a caller without credentials the same for known and unknown sessions', async () => {
        const sessionId = await openSession('alice-token');

        const known = await whoAmI(null, sessionId);
        const unknown = await whoAmI(null, '11111111-2222-4333-8444-555555555555');

        expect(known.Status).toBe(401);
        expect(unknown.Status).toBe(401);
    });

    it('opens a new session for an initialize request that still carries a dead session ID', async () => {
        const reply = await initialize('alice-token', '11111111-2222-4333-8444-555555555555');

        expect(reply.Status).toBe(200);
        expect(reply.SessionId).toBeTruthy();
        expect(reply.SessionId).not.toBe('11111111-2222-4333-8444-555555555555');
    });
});
