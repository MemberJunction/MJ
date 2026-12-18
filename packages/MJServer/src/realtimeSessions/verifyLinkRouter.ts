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

import { Router, urlencoded, type Request, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { LogError } from '@memberjunction/core';
import {
    BuildVerifyConfirmHtml,
    BuildVerifyErrorHtml,
    BuildVerifyFailureHtml,
    BuildVerifySuccessHtml,
} from './verificationPages.js';
import type { VerificationOperationResult } from './verificationWorkflow.js';

/** Minimal redemption result required by {@link CreateVerifyLinkRouter}. */
export type VerifyLinkRedeemResult = Pick<VerificationOperationResult, 'Success' | 'ErrorCode'>;

/** Optional HTML page builders for {@link CreateVerifyLinkRouter}. */
export interface VerifyLinkRouterPages {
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
    /** Per-IP rate-limit window in milliseconds (default `60_000`). */
    RateLimitWindowMs?: number;
    /** Per-IP request cap per window (default `30`). */
    RateLimitMaxRequests?: number;
    /** Optional HTML page builder overrides; defaults to MJ's leak-free verify pages. */
    Pages?: VerifyLinkRouterPages;
    /** Optional prefix for server-side error logs (default `'VerifyLinkRouter'`). */
    LogPrefix?: string;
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

/**
 * Builds a config-free public verify-link Express router (`GET /:token` confirm + `POST /` redeem).
 *
 * Mount BEFORE the auth middleware at the desired path (matching `options.ActionPath`).
 */
export function CreateVerifyLinkRouter(options: VerifyLinkRouterOptions): Router {
    const buildConfirmHtml = options.Pages?.BuildConfirmHtml ?? BuildVerifyConfirmHtml;
    const buildSuccessHtml = options.Pages?.BuildSuccessHtml ?? BuildVerifySuccessHtml;
    const buildFailureHtml = options.Pages?.BuildFailureHtml ?? BuildVerifyFailureHtml;
    const buildErrorHtml = options.Pages?.BuildErrorHtml ?? BuildVerifyErrorHtml;
    const logPrefix = options.LogPrefix ?? 'VerifyLinkRouter';

    // The route is public and a redemption does a database read + write, so it is throttled per IP — the
    // same posture as the magic-link redeem endpoint. The message is the failure page, not JSON: this
    // route talks to a browser.
    const limiter = rateLimit({
        windowMs: options.RateLimitWindowMs ?? 60_000,
        limit: options.RateLimitMaxRequests ?? 30,
        standardHeaders: 'draft-7',
        legacyHeaders: false,
        handler: (_req: Request, res: Response) => sendPage(res, 429, buildFailureHtml()),
    });

    const router = Router();

    // SAFE: renders the confirmation button. Never consumes the token (see the module header).
    router.get('/:token', limiter, (req: Request, res: Response) => {
        const token = typeof req.params.token === 'string' ? req.params.token : '';
        sendPage(res, 200, buildConfirmHtml(token, options.ActionPath));
    });

    // The side-effecting redemption, gated by a human gesture.
    router.post('/', limiter, urlencoded({ extended: false, limit: '4kb' }), async (req: Request, res: Response) => {
        const body = (req.body ?? {}) as { token?: unknown };
        const token = typeof body.token === 'string' ? body.token : '';
        try {
            const result = await options.RedeemLink(token, req.ip);
            if (result.Success) {
                sendPage(res, 200, buildSuccessHtml());
            } else if (result.ErrorCode === 'persist_failed') {
                // A server fault after a VALID token: the link is still redeemable, so say "try again".
                sendPage(res, 500, buildErrorHtml());
            } else {
                // 410 for every other refusal: the page and status are identical whether the token was unknown,
                // malformed, expired or used, so the route cannot be used to probe sessions.
                sendPage(res, 410, buildFailureHtml());
            }
        } catch (error) {
            LogError(`${logPrefix}: redemption threw: ${error instanceof Error ? error.message : String(error)}`);
            sendPage(res, 500, buildErrorHtml());
        }
    });

    return router;
}
