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
import { AdmitToSession, SendSessionNotFound } from './SessionAccess.js';

/** The largest request body read while deciding whether a request opens a session; the MCP SDK's own limit. */
const MAX_BODY_BYTES = 4 * 1024 * 1024;

/** The context each open session's tools were registered with, by transport. Entries go when the transport does. */
type SessionContexts = WeakMap<StreamableHTTPServerTransport, MCPSessionContext>;

/** What the `/mcp` handler needs from the server it runs in. */
export interface StreamableHttpHandlerOptions {
    /** This endpoint's open sessions, by session ID. */
    Sessions: Map<string, StreamableHTTPServerTransport>;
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

        const transport = options.Sessions.get(sessionId);
        const sessionContext = transport ? sessionContexts.get(transport) : undefined;
        if (transport && sessionContext) {
            if (!AdmitToSession(sessionContext, caller)) {
                SendSessionNotFound(res);
                return;
            }
            await forwardToSession(transport, sessionId, req, res);
            return;
        }

        // A session ID this process does not have: the server restarted or the session ended.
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
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of req) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string);
        size += buffer.length;
        if (size > MAX_BODY_BYTES) {
            return undefined;
        }
        chunks.push(new Uint8Array(buffer));
    }
    try {
        return JSON.parse(Buffer.concat(chunks).toString('utf8'));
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
    try {
        // Create a new MCP server for this session
        const mcpServer = new McpServer({
            name: "MemberJunction",
            version: "1.0.0"
        });

        // Register all tools with user-scoped context
        await options.RegisterTools(mcpServer, sessionContext);

        // Create Streamable HTTP transport with session ID generation
        const transport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID()
        });

        // Drop the session from the map when its transport closes. Set before connect(): the MCP
        // SDK chains an existing onclose handler on connect(), while assigning one afterwards
        // replaces the SDK's own handler, so the server would never learn its transport closed.
        transport.onclose = () => {
            const sid = transport.sessionId;
            if (sid) {
                options.Sessions.delete(sid);
            }
        };

        // Connect the server to the transport
        await mcpServer.connect(transport);

        // Handle the current request
        // Pass the parsed body to help the SDK recognize the initialize request
        await transport.handleRequest(req, res, body);

        // Store the transport after successful request handling
        const newSessionId = transport.sessionId;
        if (newSessionId) {
            options.Sessions.set(newSessionId, transport);
            sessionContexts.set(transport, sessionContext);
            console.log(`[StreamableHTTP] New session for ${sessionContext.user.Email}: ${newSessionId}`);
        } else {
            console.warn(`[StreamableHTTP] WARNING: No session ID assigned after handleRequest`);
        }
    } catch (error) {
        console.error('[StreamableHTTP] Connection error:', error);
        if (!res.headersSent) {
            res.status(500).json({
                error: 'internal_error',
                message: ResolvePublicOperationError({ Operation: 'Other', Error: error instanceof Error ? error : undefined }).Message
            });
        }
    }
}
