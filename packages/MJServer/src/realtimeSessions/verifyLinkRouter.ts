/**
 * @fileoverview Config-free Express router factory for public verify-link endpoints.
 *
 * Mounted BEFORE the unified auth middleware (the person opening a verification link — often on
 * another device — holds no MJ token; the single-use token IS the capability).
 *
 * | Route | Effect |
 * |---|---|
 * | `GET  /:token` | Renders a one-button confirmation page. **No side effects.** |
 * | `POST /` (form field `token`) | Redeems the token; renders "You're verified" or the uniform failure page. |
 *
 * ## Why redemption is a POST
 *
 * Mail scanners, SMS link previewers, and browser prefetchers issue GET requests for every URL in
 * a message. A GET that consumed the single-use token would burn it before the human clicks. The
 * human's click submits the confirmation form.
 *
 * ## Security posture
 *
 * Every non-fault refusal (malformed, unknown, expired, used, voided) renders the exact same page
 * with HTTP 410 so the endpoint cannot be used to probe sessions or challenges. Every response
 * sets `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`,
 * `X-Frame-Options: DENY`, and a strict CSP (`form-action 'self'`, `frame-ancestors 'none'`).
 *
 * @module @memberjunction/server/realtime-sessions
 */

import { Router, urlencoded, type NextFunction, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { LogError } from '@memberjunction/core';
import {
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    BuildVerifyFailureHtml,
    BuildVerifySuccessHtml,
    type VerifyPageChannel,
} from './verificationPages.js';
import { IsWellFormedOpaqueVerificationToken } from './verificationCore.js';
import type { VerificationOperationResult } from './verificationWorkflow.js';

/** Default per-IP rate-limit window (1 minute) matching `realtime.identityVerification.rateLimits.redeemWindowMs`. */
const DEFAULT_VERIFY_RATE_LIMIT_WINDOW_MS = 60_000;
/**
 * Maximum per-IP rate-limit window accepted (2^31 - 1 ms, ~24.8 days): Node.js clamps larger
 * `setTimeout` delays to 1 ms, which would collapse the rate-limit window in `express-rate-limit`.
 */
const MAX_VERIFY_RATE_LIMIT_WINDOW_MS = 2_147_483_647;
/** Default per-IP request cap per window matching `realtime.identityVerification.rateLimits.redeemPerIp` (allows mail scanners plus retries without opening DB load). */
const DEFAULT_VERIFY_RATE_LIMIT_MAX_REQUESTS = 30;
const HTTP_STATUS_OK = 200;
const HTTP_STATUS_BAD_REQUEST = 400;
const HTTP_STATUS_CLIENT_ERROR_MIN = 400;
const HTTP_STATUS_CLIENT_ERROR_MAX = 499;
const HTTP_STATUS_NOT_FOUND = 404;
const HTTP_STATUS_GONE = 410;
const HTTP_STATUS_PAYLOAD_TOO_LARGE = 413;
const HTTP_STATUS_TOO_MANY_REQUESTS = 429;
const HTTP_STATUS_INTERNAL_SERVER_ERROR = 500;

/** Minimal redemption result required by {@link CreateVerifyLinkRouter}. */
export type VerifyLinkRedeemResult = Pick<VerificationOperationResult, 'Success' | 'ErrorCode'>;

/** Optional HTML page builders for {@link CreateVerifyLinkRouter}. */
export interface VerifyLinkRouterPages {
    /**
     * Renders the side-effect-free confirmation page for `GET /:token`.
     *
     * Both `token` (URL-decoded directly from the untrusted request path) and `actionPath` are raw,
     * unescaped strings. Custom implementations MUST HTML-escape both values before interpolating
     * them into HTML (for example with `EscapeHtml` from `@memberjunction/server/realtime-sessions`).
     */
    BuildConfirmHtml?: (token: string, actionPath: string, channel?: VerifyPageChannel) => string;
    BuildSuccessHtml?: () => string;
    BuildFailureHtml?: () => string;
    BuildErrorHtml?: (channel?: VerifyPageChannel) => string;
}

/** Options for {@link CreateVerifyLinkRouter}. */
export interface VerifyLinkRouterOptions {
    /**
     * Redeems a raw link token (and optional client IP).
     *
     * Returning `{ Success: true }` answers `200`; returning `{ Success: false, ErrorCode: 'persist_failed' }`
     * (the sole retryable server-fault code) answers `500`; every other non-success result answers `410`.
     */
    RedeemLink: (token: string, clientIp?: string) => Promise<VerifyLinkRedeemResult>;
    /** Externally-mounted same-origin POST action path embedded in the confirmation form (e.g. `'/realtime/verify'`). */
    ActionPath: string;
    /** Per-IP rate-limit window in milliseconds (positive integer `<= 2_147_483_647`; default `60_000`). */
    RateLimitWindowMs?: number;
    /** Per-IP request cap per window (positive integer `>= 1`; default `30`). */
    RateLimitMaxRequests?: number;
    /** Optional HTML page builder overrides; defaults to MJ's leak-free verify pages. */
    Pages?: VerifyLinkRouterPages;
    /** Optional prefix for server-side error logs (default `'VerifyLinkRouter'`). */
    LogPrefix?: string;
}

/** Validates a positive integer rate-limit option (with optional upper bound), falling back when omitted. */
function resolvePositiveIntegerOption(
    value: number | undefined,
    fallback: number,
    optionName: string,
    maxValue?: number,
): number {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
        throw new RangeError(`${optionName} must be a positive integer (got ${String(value)})`);
    }
    if (maxValue !== undefined && value > maxValue) {
        throw new RangeError(`${optionName} must be at most ${maxValue} (got ${String(value)})`);
    }
    return value;
}

/** Headers every verify response carries. */
function setSecurityHeaders(res: Response): void {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader(
        'Content-Security-Policy',
        "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    );
}

/** Sends an HTML page with the verify security headers. */
function sendPage(res: Response, status: number, html: string): void {
    setSecurityHeaders(res);
    res.status(status).type('html').send(html);
}

/** Extracts an Express middleware HTTP status or error type from an unknown error value. */
function getMiddlewareErrorInfo(error: unknown): { status?: number; type?: string } {
    if (typeof error !== 'object' || error === null) {
        return {};
    }
    const record = error as { status?: unknown; statusCode?: unknown; type?: unknown };
    const status =
        typeof record.status === 'number'
            ? record.status
            : typeof record.statusCode === 'number'
              ? record.statusCode
              : undefined;
    const type = typeof record.type === 'string' ? record.type : undefined;
    return { status, type };
}

type PageBuilderKind = 'confirm' | 'success' | 'failure' | 'error';

interface PageBuilderLogState {
    LastLoggedAtMs: number;
    SuppressedCount: number;
}

/**
 * Builds a config-free public verify-link Express router (`GET /:token` confirm + `POST /` redeem).
 *
 * Mount BEFORE the auth middleware at the desired path matching `options.ActionPath`.
 *
 * - Each call creates its own in-memory per-IP rate limiter.
 * - Owns every unmatched method and sub-path under its mount (throttled under the same per-IP
 *   limiter and answered `404` with the verify security headers); mount `cors()` ahead of this
 *   router if `OPTIONS` preflight should be handled by CORS.
 * - `'persist_failed'` is the single `ErrorCode` that answers `500` (all other non-success outcomes
 *   answer `410` with a uniform failure page).
 *
 * @throws {RangeError} when `RateLimitWindowMs` is not a positive integer `<= 2_147_483_647` or
 * `RateLimitMaxRequests` is not a positive integer `>= 1`.
 */
export function CreateVerifyLinkRouter(options: VerifyLinkRouterOptions): Router {
    const windowMs = resolvePositiveIntegerOption(
        options.RateLimitWindowMs,
        DEFAULT_VERIFY_RATE_LIMIT_WINDOW_MS,
        'RateLimitWindowMs',
        MAX_VERIFY_RATE_LIMIT_WINDOW_MS,
    );
    const maxRequests = resolvePositiveIntegerOption(
        options.RateLimitMaxRequests,
        DEFAULT_VERIFY_RATE_LIMIT_MAX_REQUESTS,
        'RateLimitMaxRequests',
    );

    const buildConfirmHtml = options.Pages?.BuildConfirmHtml ?? BuildVerifyConfirmHtml;
    const buildSuccessHtml = options.Pages?.BuildSuccessHtml ?? BuildVerifySuccessHtml;
    const buildFailureHtml = options.Pages?.BuildFailureHtml ?? BuildVerifyFailureHtml;
    const buildErrorHtml = options.Pages?.BuildErrorHtml ?? BuildVerifyErrorHtml;
    const logPrefix = options.LogPrefix ?? 'VerifyLinkRouter';

    // Log each custom page-builder failure at most once per rate-limit window per router instance,
    // reporting how many failures were suppressed since the previous log line so ongoing outages stay visible.
    const pageBuilderLogStates = new Map<PageBuilderKind, PageBuilderLogState>();
    const logPageBuilderFailure = (kind: PageBuilderKind, label: string, error: unknown): void => {
        const nowMs = Date.now();
        const existing = pageBuilderLogStates.get(kind);
        if (existing && nowMs - existing.LastLoggedAtMs < windowMs) {
            existing.SuppressedCount += 1;
            return;
        }
        const suppressed = existing?.SuppressedCount ?? 0;
        pageBuilderLogStates.set(kind, { LastLoggedAtMs: nowMs, SuppressedCount: 0 });
        const suppressedNote =
            suppressed > 0
                ? ` (${suppressed} additional failure${suppressed === 1 ? '' : 's'} suppressed since last log)`
                : '';
        LogError(`${logPrefix}: ${label}: ${error instanceof Error ? error.message : String(error)}${suppressedNote}`);
    };

    const safeBuildSuccessHtml = (): string => {
        try {
            return buildSuccessHtml();
        } catch (fallbackError) {
            logPageBuilderFailure('success', 'custom success page builder threw', fallbackError);
            return BuildVerifySuccessHtml();
        }
    };

    const safeBuildErrorHtml = (channel: VerifyPageChannel = 'email'): string => {
        try {
            return buildErrorHtml(channel);
        } catch (fallbackError) {
            logPageBuilderFailure('error', 'custom error page builder threw', fallbackError);
            return BuildVerifyErrorHtml(channel);
        }
    };

    const safeBuildFailureHtml = (): string => {
        try {
            return buildFailureHtml();
        } catch (fallbackError) {
            logPageBuilderFailure('failure', 'custom failure page builder threw', fallbackError);
            return BuildVerifyFailureHtml();
        }
    };

    // The route is public and a redemption does a database read + write, so it is throttled per IP — the
    // same posture as the magic-link redeem endpoint. The message is the failure page, not JSON: this
    // route talks to a browser.
    const limiter = rateLimit({
        windowMs,
        limit: maxRequests,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req: Request, res: Response) => sendPage(res, HTTP_STATUS_TOO_MANY_REQUESTS, safeBuildFailureHtml()),
    });

    const router = Router();

    // SAFE: renders the confirmation button. Never consumes the token (see the module header).
    router.get('/:token', limiter, (req: Request, res: Response) => {
        const token = typeof req.params.token === 'string' ? req.params.token : '';
        const channel: VerifyPageChannel = IsWellFormedOpaqueVerificationToken(token) ? 'neutral' : 'email';
        try {
            sendPage(res, HTTP_STATUS_OK, buildConfirmHtml(token, options.ActionPath, channel));
        } catch (error) {
            logPageBuilderFailure('confirm', 'confirm page render failed', error);
            sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml(channel));
        }
    });

    // The side-effecting redemption, gated by a human gesture.
    router.post('/', limiter, urlencoded({ extended: false, limit: '4kb' }), async (req: Request, res: Response) => {
        const body = (req.body ?? {}) as { token?: unknown };
        const token = typeof body.token === 'string' ? body.token : '';
        const channel: VerifyPageChannel = IsWellFormedOpaqueVerificationToken(token) ? 'neutral' : 'email';
        try {
            const result = await options.RedeemLink(token, req.ip);
            if (result.Success) {
                sendPage(res, HTTP_STATUS_OK, safeBuildSuccessHtml());
            } else if (result.ErrorCode === 'persist_failed') {
                // A server fault after a VALID token: the link is still redeemable, so say "try again".
                sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml(channel));
            } else {
                // 410 for every other refusal: the page and status are identical whether the token was unknown,
                // malformed, expired or used, so the route cannot be used to probe sessions.
                sendPage(res, HTTP_STATUS_GONE, safeBuildFailureHtml());
            }
        } catch (error) {
            LogError(`${logPrefix}: redemption threw: ${error instanceof Error ? error.message : String(error)}`);
            sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml(channel));
        }
    });

    // Catch-all for unmatched methods or sub-paths under this mount so every response carries the
    // verify security headers, shares the per-IP rate limit, and never falls through to downstream
    // middleware.
    router.use(limiter, (_req: Request, res: Response) => {
        sendPage(res, HTTP_STATUS_NOT_FOUND, safeBuildFailureHtml());
    });

    // Router-local error handler for middleware faults (e.g. oversized POST body 413, unsupported
    // charset/encoding 415, or malformed percent-encoding 400) so responses always carry the verify
    // security headers and never fall through to generic app error handlers.
    router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) {
            return;
        }
        const info = getMiddlewareErrorInfo(error);
        if (info.type === 'entity.too.large' || info.status === HTTP_STATUS_PAYLOAD_TOO_LARGE) {
            sendPage(res, HTTP_STATUS_PAYLOAD_TOO_LARGE, safeBuildFailureHtml());
            return;
        }
        if (
            typeof info.status === 'number' &&
            Number.isInteger(info.status) &&
            info.status >= HTTP_STATUS_CLIENT_ERROR_MIN &&
            info.status <= HTTP_STATUS_CLIENT_ERROR_MAX
        ) {
            sendPage(res, info.status, safeBuildFailureHtml());
            return;
        }
        if (error instanceof URIError) {
            sendPage(res, HTTP_STATUS_BAD_REQUEST, safeBuildFailureHtml());
            return;
        }
        LogError(`${logPrefix}: request middleware error: ${error instanceof Error ? error.message : String(error)}`);
        sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml());
    });

    return router;
}
