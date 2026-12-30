/**
 * @fileoverview Access rules applied to every request on an MCP session.
 *
 * A session ID is not a credential. Each request on a session is authenticated again and must
 * come from the user the session was opened for; what the session knows about that user is then
 * replaced with what the request just proved. A deactivated user, a changed role, a revoked API
 * key or an expired token therefore takes effect on the next request, not when the session ends.
 *
 * @module @memberjunction/ai-mcp-server/SessionAccess
 */

import type { Response } from 'express';
import { UUIDsEqual } from '@memberjunction/global';
import type { MCPSessionContext } from './auth/types.js';

/** JSON-RPC error code the MCP SDK uses for a session the server does not have. */
const SESSION_NOT_FOUND_CODE = -32001;

/**
 * Lets an authenticated caller use a session, when the session was opened for the same user.
 *
 * On success the session's context is overwritten with the caller's: tools read the session's
 * user and scopes when they run, so they then act as the user's current record (its current
 * roles) and within the scopes of the credential presented on this request.
 *
 * @param sessionContext - The context the session's tools were registered with; updated in place
 * @param caller - The context the current request's credentials authenticate as
 * @returns false when the caller is a different user, and the session must be reported as not found
 */
export function AdmitToSession(sessionContext: MCPSessionContext, caller: MCPSessionContext): boolean {
    if (!UUIDsEqual(sessionContext.user.ID, caller.user.ID)) {
        return false;
    }
    // Every field is named so that one the caller's credential lacks is cleared, not kept.
    Object.assign(sessionContext, {
        user: caller.user,
        authMethod: caller.authMethod,
        scopes: caller.scopes,
        apiKey: caller.apiKey,
        apiKeyId: caller.apiKeyId,
        apiKeyHash: caller.apiKeyHash,
        oauth: caller.oauth,
    });
    return true;
}

/**
 * Answers a request for a session this server does not have with HTTP 404. The server restarted,
 * the session idled out, or it belongs to another user. The MCP Streamable HTTP transport defines
 * 404 as the signal for a client to start a new session with a fresh `initialize` request.
 */
export function SendSessionNotFound(res: Response): void {
    res.status(404).json({
        jsonrpc: '2.0',
        error: { code: SESSION_NOT_FOUND_CODE, message: 'Session not found' },
        id: null,
    });
}

/** Configuration for a {@link UserCacheFreshness}. */
export interface UserCacheFreshnessOptions {
    /** The oldest the user cache may be when a request is authenticated (ms). `0` turns the check off. */
    MaxAgeMs: number;
    /** Compares the user cache with the database and reloads it when they differ. */
    Refresh: () => Promise<boolean>;
    /** The clock, for tests. Defaults to `Date.now`. */
    Now?: () => number;
}

/**
 * Keeps the server's cached users and roles no older than a set age at the moment a request is
 * authenticated.
 *
 * The MCP server runs beside MJAPI as its own process. Users are deactivated and roles reassigned
 * in MJAPI, and nothing tells this process: its user cache only hears writes made here. So before
 * a request is authenticated, {@link EnsureFresh} compares the cache with the database unless it
 * did so within {@link UserCacheFreshnessOptions.MaxAgeMs}.
 *
 * The check runs on demand and not on a timer, so an idle server sends no queries and a
 * serverless database stays free to pause.
 */
export class UserCacheFreshness {
    public static readonly DEFAULT_MAX_AGE_MS = 60_000; // 1m fallback when mcpServerSettings.userCacheMaxAgeSeconds is unset
    /** Six hours, as MJAPI's `userCacheReconcileIntervalSeconds`; used when `mcpServerSettings.userCacheReconcileIntervalSeconds` is unset. */
    public static readonly DEFAULT_RECONCILE_INTERVAL_SECONDS = 21_600;

    private readonly maxAgeMs: number;
    private readonly refresh: () => Promise<boolean>;
    private readonly now: () => number;
    private lastCheckedAtMs: number;
    private checkInFlight: Promise<void> | null = null;

    constructor(options: UserCacheFreshnessOptions) {
        this.maxAgeMs = options.MaxAgeMs;
        this.refresh = options.Refresh;
        this.now = options.Now ?? Date.now;
        // The cache was loaded moments ago, when the server started.
        this.lastCheckedAtMs = this.now();
    }

    /**
     * Resolves once the user cache is known to be no older than the configured age. Concurrent
     * callers share one database check. Never rejects: a check that fails is logged and the
     * request goes on with the cache as it is.
     */
    public async EnsureFresh(): Promise<void> {
        if (this.maxAgeMs <= 0) {
            return;
        }
        if (this.checkInFlight) {
            return this.checkInFlight;
        }
        if (this.now() - this.lastCheckedAtMs < this.maxAgeMs) {
            return;
        }
        this.checkInFlight = this.check();
        try {
            await this.checkInFlight;
        } finally {
            this.checkInFlight = null;
        }
    }

    private async check(): Promise<void> {
        try {
            await this.refresh();
        } catch (err) {
            console.error('[MCP] Could not check the user cache against the database:', err);
        }
        this.lastCheckedAtMs = this.now();
    }
}
