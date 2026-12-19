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
} from './verificationPages.js';
import type { VerificationOperationResult } from './verificationWorkflow.js';

/** Default per-IP rate-limit window (1 minute) matching `realtime.identityVerification.rateLimits.redeemWindowMs`. */
const DEFAULT_VERIFY_RATE_LIMIT_WINDOW_MS = 60_000;
/** Default per-IP request cap per window matching `realtime.identityVerification.rateLimits.redeemPerIp` (allows mail scanners plus retries without opening DB load). */
const DEFAULT_VERIFY_RATE_LIMIT_MAX_REQUESTS = 30;
const HTTP_STATUS_OK = 200;
const HTTP_STATUS_BAD_REQUEST = 400;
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
    BuildConfirmHtml?: (token: string, actionPath: string) => string;
    BuildSuccessHtml?: () => string;
    BuildFailureHtml?: () => string;
    BuildErrorHtml?: () => string;
}

/** Options for {@link CreateVerifyLinkRouter}. */
export interface VerifyLinkRouterOptions {
    /** Redeems a raw link token (and optional client IP). */
    RedeemLink: (token: string, clientIp?: string) => Promise<VerifyLinkRedeemResult>;
    /** Same-origin POST action path embedded in the confirmation form (e.g. `'/realtime/verify'`). */
    ActionPath: string;
    /** Per-IP rate-limit window in milliseconds (must be a finite positive number; default `60_000`). */
    RateLimitWindowMs?: number;
    /** Per-IP request cap per window (must be a finite positive number; default `30`). */
    RateLimitMaxRequests?: number;
    /** Optional HTML page builder overrides; defaults to MJ's leak-free verify pages. */
    Pages?: VerifyLinkRouterPages;
    /** Optional prefix for server-side error logs (default `'VerifyLinkRouter'`). */
    LogPrefix?: string;
}

/** Validates a positive finite rate-limit option, falling back when omitted. */
function resolvePositiveFiniteOption(value: number | undefined, fallback: number, optionName: string): number {
    if (value === undefined) {
        return fallback;
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
        throw new RangeError(`${optionName} must be a finite positive number (got ${String(value)})`);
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

/**
 * Builds a config-free public verify-link Express router (`GET /:token` confirm + `POST /` redeem).
 *
 * Mount BEFORE the auth middleware at the desired path (matching `options.ActionPath`).
 */
export function CreateVerifyLinkRouter(options: VerifyLinkRouterOptions): Router {
    const windowMs = resolvePositiveFiniteOption(
        options.RateLimitWindowMs,
        DEFAULT_VERIFY_RATE_LIMIT_WINDOW_MS,
        'RateLimitWindowMs',
    );
    const maxRequests = resolvePositiveFiniteOption(
        options.RateLimitMaxRequests,
        DEFAULT_VERIFY_RATE_LIMIT_MAX_REQUESTS,
        'RateLimitMaxRequests',
    );

    const buildConfirmHtml = options.Pages?.BuildConfirmHtml ?? BuildVerifyConfirmHtml;
    const buildSuccessHtml = options.Pages?.BuildSuccessHtml ?? BuildVerifySuccessHtml;
    const buildFailureHtml = options.Pages?.BuildFailureHtml ?? BuildVerifyFailureHtml;
    const buildErrorHtml = options.Pages?.BuildErrorHtml ?? BuildVerifyErrorHtml;
    const logPrefix = options.LogPrefix ?? 'VerifyLinkRouter';

    const safeBuildErrorHtml = (): string => {
        try {
            return buildErrorHtml();
        } catch (fallbackError) {
            LogError(
                `${logPrefix}: custom error page builder threw: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
            );
            return BuildVerifyErrorHtml();
        }
    };

    const safeBuildFailureHtml = (): string => {
        try {
            return buildFailureHtml();
        } catch (fallbackError) {
            LogError(
                `${logPrefix}: custom failure page builder threw: ${fallbackError instanceof Error ? fallbackError.message : String(fallbackError)}`,
            );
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
        try {
            sendPage(res, HTTP_STATUS_OK, buildConfirmHtml(token, options.ActionPath));
        } catch (error) {
            LogError(
                `${logPrefix}: confirm page render failed: ${error instanceof Error ? error.message : String(error)}`,
            );
            sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml());
        }
    });

    // The side-effecting redemption, gated by a human gesture.
    router.post('/', limiter, urlencoded({ extended: false, limit: '4kb' }), async (req: Request, res: Response) => {
        const body = (req.body ?? {}) as { token?: unknown };
        const token = typeof body.token === 'string' ? body.token : '';
        try {
            const result = await options.RedeemLink(token, req.ip);
            if (result.Success) {
                sendPage(res, HTTP_STATUS_OK, buildSuccessHtml());
            } else if (result.ErrorCode === 'persist_failed') {
                // A server fault after a VALID token: the link is still redeemable, so say "try again".
                sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml());
            } else {
                // 410 for every other refusal: the page and status are identical whether the token was unknown,
                // malformed, expired or used, so the route cannot be used to probe sessions.
                sendPage(res, HTTP_STATUS_GONE, safeBuildFailureHtml());
            }
        } catch (error) {
            LogError(`${logPrefix}: redemption threw: ${error instanceof Error ? error.message : String(error)}`);
            sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml());
        }
    });

    // Catch-all for unmatched methods or sub-paths under this mount so every response carries the
    // verify security headers and never falls through to downstream middleware.
    router.use((_req: Request, res: Response) => {
        sendPage(res, HTTP_STATUS_NOT_FOUND, safeBuildFailureHtml());
    });

    // Router-local error handler for middleware faults (e.g. oversized POST body 413 or malformed
    // percent-encoding 400) so responses always carry the verify security headers and never fall
    // through to generic app error handlers.
    router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
        if (res.headersSent) {
            return;
        }
        const info = getMiddlewareErrorInfo(error);
        if (info.type === 'entity.too.large' || info.status === HTTP_STATUS_PAYLOAD_TOO_LARGE) {
            sendPage(res, HTTP_STATUS_PAYLOAD_TOO_LARGE, safeBuildFailureHtml());
            return;
        }
        if (error instanceof URIError || info.status === HTTP_STATUS_BAD_REQUEST) {
            sendPage(res, HTTP_STATUS_BAD_REQUEST, safeBuildFailureHtml());
            return;
        }
        LogError(`${logPrefix}: request middleware error: ${error instanceof Error ? error.message : String(error)}`);
        sendPage(res, HTTP_STATUS_INTERNAL_SERVER_ERROR, safeBuildErrorHtml());
    });

    return router;
}
