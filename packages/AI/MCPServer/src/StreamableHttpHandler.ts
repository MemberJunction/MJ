/**
 * @fileoverview The request handler for the Streamable HTTP endpoint (`/mcp`).
 *
 * Every request is authenticated, including one on a session that is already open: a session ID
 * routes a request to its session but proves nothing about who sent it (see `SessionAccess.ts`).
 *
 * Kept apart from `Server.ts` so the endpoint's session and authentication rules can be exercised
 * over real HTTP without booting the whole server.
 *
 * @module @memberjunction/ai-mcp-server/StreamableHttpHandler
 */

import { ResolvePublicOperationError } from '@memberjunction/core';
import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { SendAuthErrorResponse, ToSessionContext } from './auth/AuthGate.js';
import type { AuthResult, MCPSessionContext } from './auth/types.js';
import {
    AdmitToSession,
    CreateRequestScopedSessionContext,
    RunWithSessionContext,
    SendSessionNotFound,
} from './SessionAccess.js';
import { ReleaseUnstoredStreamableSession, StreamableSessionStore } from './StreamableSessionStore.js';

/** The largest request body read while deciding whether a request opens a session; the MCP SDK's own limit. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The context each open session's tools were registered with, by transport. Entries go when the transport does. */
type SessionContexts = WeakMap<StreamableHTTPServerTransport, MCPSessionContext>;

/** What the `/mcp` handler needs from the server it runs in. */
export interface StreamableHttpHandlerOptions {
    /** The store that tracks this endpoint's sessions. */
    Sessions: StreamableSessionStore<StreamableHTTPServerTransport>;
    /** Authenticates one request with the server's configured auth mode. */
    Authenticate: (req: Request) => Promise<AuthResult>;
    /** Registers the tools a session's user may see on that session's server. */
    RegisterTools: (server: McpServer, sessionContext: MCPSessionContext) => Promise<void>;
}

/**
 * Builds the handler for the Streamable HTTP endpoint. It serves GET (the server-to-client
 * stream), POST (messages) and DELETE (end of session) for one path.
 */
export function CreateStreamableHttpHandler(options: StreamableHttpHandlerOptions): (req: Request, res: Response) => Promise<void> {
    const sessionContexts: SessionContexts = new WeakMap();

    return async (req: Request, res: Response): Promise<void> => {
        // Authenticate first, whatever the request is for, so a caller without credentials
        // learns nothing about which sessions exist.
        const authResult = await options.Authenticate(req);
        if (!authResult.authenticated) {
            SendAuthErrorResponse(res, authResult);
            return;
        }
        const caller = ToSessionContext(authResult);

        const sessionId = readSessionId(req);
        if (!sessionId) {
            await startSession(options, sessionContexts, caller, req, res, req.body);
            return;
        }

        // A known session (looking it up also restarts its idle clock)
        const transport = options.Sessions.GetTransport(sessionId);
        const sessionContext = transport ? sessionContexts.get(transport) : undefined;
        if (transport && sessionContext) {
            if (!AdmitToSession(sessionContext, caller)) {
                SendSessionNotFound(res);
                return;
            }
            await RunWithSessionContext(caller, () => forwardToSession(transport, sessionId, req, res));
            return;
        }

        // A session ID this process does not have: the server restarted or the session idled out.
        // 404 tells the client to start over. An initialize request that still carries the dead ID
        // is that fresh start already, so it is served.
        const body = await readJsonBody(req);
        if (!isInitializeMessage(body)) {
            SendSessionNotFound(res);
            return;
        }
        await startSession(options, sessionContexts, caller, req, res, body);
    };
}

/** The request's `Mcp-Session-Id` header, if it has one. */
function readSessionId(req: Request): string | undefined {
    const header = req.headers['mcp-session-id'];
    return Array.isArray(header) ? header[0] : header;
}

/**
 * The request's JSON body. Reads the stream when no middleware parsed it; the caller must then
 * hand the result to the transport, which can no longer read it. Undefined when there is no body,
 * it is not JSON, or it is larger than {@link MAX_BODY_BYTES}.
 */
async function readJsonBody(req: Request): Promise<unknown> {
    if (req.body !== undefined) {
        return req.body;
    }
    if (req.method !== 'POST') {
        return undefined;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > MAX_BODY_BYTES) {
            return undefined;
        }
        chunks.push(buffer);
    }
    try {
        return JSON.parse(Buffer.concat(chunks as unknown as Uint8Array[]).toString('utf8'));
    } catch {
        return undefined;
    }
}

/** Whether a parsed body is, or as a batch contains, an MCP `initialize` request. */
function isInitializeMessage(body: unknown): boolean {
    return Array.isArray(body) ? body.some((message) => isInitializeRequest(message)) : isInitializeRequest(body);
}

/** Hands a request for a known session to that session's transport. */
async function forwardToSession(
    transport: StreamableHTTPServerTransport,
    sessionId: string,
    req: Request,
    res: Response
): Promise<void> {
    try {
        // Pass parsed body to handleRequest - required for SDK to properly parse the message
        await transport.handleRequest(req, res, req.body);
    } catch (error) {
        const safePrefix = sessionId.slice(0, 8).replace(/[\r\n\t]/g, '');
        console.error('[StreamableHTTP] Error on session %s:', safePrefix, error);
        if (!res.headersSent) {
            res.status(500).json({ error: ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message });
        }
    }
}

/**
 * Creates a session's server and transport, serves the request that opened it, and tracks it.
 * `body` is the request's parsed body when something has already read it.
 */
async function startSession(
    options: StreamableHttpHandlerOptions,
    sessionContexts: SessionContexts,
    sessionContext: MCPSessionContext,
    req: Request,
    res: Response,
    body: unknown
): Promise<void> {
    // Declared outside the try so a failure part-way through can release what was created.
    let mcpServer: McpServer | null = null;
    let transport: StreamableHTTPServerTransport | null = null;
    let sessionStored = false;
    let closed = false;
    let registeredSessionId: string | null = null;

    try {
        // Create a new MCP server for this session
        const createdServer = new McpServer({
            name: "MemberJunction",
            version: "1.0.0"
        });
        mcpServer = createdServer;

        // Register all tools with a request-scoped context view so concurrent calls read their own credentials
        const scopedSessionContext = CreateRequestScopedSessionContext(sessionContext);
        await options.RegisterTools(createdServer, scopedSessionContext);

        // Register the session in onsessioninitialized so the store has it before the SDK writes
        // the HTTP 200 response headers containing Mcp-Session-Id.
        const newTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (newSessionId: string) => {
                if (closed) {
                    return;
                }
                registeredSessionId = newSessionId;
                sessionContexts.set(newTransport, sessionContext);
                options.Sessions.Add(newSessionId, { Transport: newTransport, Server: createdServer });
                sessionStored = true;
                // Log only a truncated session ID prefix — the full ID is a credential-like token
                console.log(`[StreamableHTTP] New session for ${sessionContext.user.Email}: ${newSessionId.substring(0, 8)}…`);
            },
        });
        transport = newTransport;

        // Stop tracking the session when its transport closes (client DELETE, eviction, or
        // error). This must be assigned BEFORE connect(): the SDK chains whatever onclose is
        // already set with its own close handling, so assigning afterwards replaces that
        // chain and the McpServer never learns its transport closed.
        newTransport.onclose = () => {
            closed = true;
            const sid = registeredSessionId ?? newTransport.sessionId;
            if (sid) {
                options.Sessions.Remove(sid);
            }
            sessionContexts.delete(newTransport);
        };

        // Connect the server to the transport
        await createdServer.connect(newTransport);

        // Handle the current request within the caller's request-scoped context
        await RunWithSessionContext(sessionContext, () => newTransport.handleRequest(req, res, body));

        if (!sessionStored && !closed) {
            console.warn(`[StreamableHTTP] WARNING: No session ID assigned after handleRequest`);
        }
    } catch (error) {
        console.error('[StreamableHTTP] Connection error:', error);
        if (!res.headersSent) {
            if (registeredSessionId) {
                options.Sessions.Remove(registeredSessionId);
                if (transport) {
                    sessionContexts.delete(transport);
                }
                sessionStored = false;
            }
            res.status(500).json({
                error: 'internal_error',
                message: ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message
            });
        }
    } finally {
        // Nothing will ever route to a session that was not stored (the request failed, or
        // it was not an initialize request and so got no session ID): release it now.
        if (!sessionStored) {
            await ReleaseUnstoredStreamableSession(mcpServer, transport);
        }
    }
}
