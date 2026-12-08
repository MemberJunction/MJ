/**
 * @fileoverview The request handler for the Streamable HTTP endpoint (`/mcp`).
 *
 * Kept apart from `Server.ts` so the endpoint's session and authentication rules can be exercised
 * over real HTTP without booting the whole server.
 *
 * @module @memberjunction/ai-mcp-server/StreamableHttpHandler
 */

import { randomUUID } from 'crypto';
import type { Request, Response } from 'express';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { SendAuthErrorResponse, ToSessionContext } from './auth/AuthGate.js';
import type { AuthResult, MCPSessionContext } from './auth/types.js';
import { ReleaseUnstoredStreamableSession, StreamableSessionStore } from './StreamableSessionStore.js';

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
    return async (req: Request, res: Response): Promise<void> => {
        // Get or validate session ID from header
        const sessionId = req.headers['mcp-session-id'] as string | undefined;

        // For existing sessions, route to the existing transport (this also restarts its idle clock)
        const existingTransport = sessionId ? options.Sessions.GetTransport(sessionId) : undefined;
        if (sessionId && existingTransport) {
            await forwardToSession(existingTransport, sessionId, req, res);
            return;
        }

        // For new sessions (no session ID or unknown session ID with initialization request)
        // We need to authenticate and create a new transport
        const authResult = await options.Authenticate(req);
        if (!authResult.authenticated) {
            SendAuthErrorResponse(res, authResult);
            return;
        }

        await startSession(options, ToSessionContext(authResult), req, res);
    };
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
        console.error(`[StreamableHTTP] Error on session ${sessionId}:`, error);
        if (!res.headersSent) {
            res.status(500).json({ error: 'Internal server error' });
        }
    }
}

/** Creates a session's server and transport, serves the request that opened it, and tracks it. */
async function startSession(
    options: StreamableHttpHandlerOptions,
    sessionContext: MCPSessionContext,
    req: Request,
    res: Response
): Promise<void> {
    // Declared outside the try so a failure part-way through can release what was created.
    let mcpServer: McpServer | null = null;
    let transport: StreamableHTTPServerTransport | null = null;
    let sessionStored = false;

    try {
        // Create a new MCP server for this session
        mcpServer = new McpServer({
            name: "MemberJunction",
            version: "1.0.0"
        });

        // Register all tools with user-scoped context
        await options.RegisterTools(mcpServer, sessionContext);

        // Create Streamable HTTP transport with session ID generation
        const newTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID()
        });
        transport = newTransport;

        // Stop tracking the session when its transport closes (client DELETE, eviction, or
        // error). This must be assigned BEFORE connect(): the SDK chains whatever onclose is
        // already set with its own close handling, so assigning afterwards replaces that
        // chain and the McpServer never learns its transport closed.
        newTransport.onclose = () => {
            const sid = newTransport.sessionId;
            if (sid) {
                options.Sessions.Remove(sid);
            }
        };

        // Connect the server to the transport
        await mcpServer.connect(newTransport);

        // Handle the current request
        // Pass the parsed body to help the SDK recognize the initialize request
        await newTransport.handleRequest(req, res, req.body);

        // Store the session after successful request handling
        const newSessionId = newTransport.sessionId;
        if (newSessionId) {
            options.Sessions.Add(newSessionId, { Transport: newTransport, Server: mcpServer });
            sessionStored = true;
            // Log only a truncated session ID prefix — the full ID is a credential-like token
            console.log(`[StreamableHTTP] New session for ${sessionContext.user.Email}: ${newSessionId.substring(0, 8)}…`);
        } else {
            console.warn(`[StreamableHTTP] WARNING: No session ID assigned after handleRequest`);
        }
    } catch (error) {
        console.error('[StreamableHTTP] Connection error:', error);
        if (!res.headersSent) {
            res.status(500).json({
                error: 'internal_error',
                message: error instanceof Error ? error.message : 'Connection failed'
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
