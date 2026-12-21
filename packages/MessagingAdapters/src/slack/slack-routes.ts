/**
 * @module @memberjunction/messaging-adapters
 * @description Slack webhook signature verification and route utilities.
 *
 * Slack sends a signature with every webhook request. This module provides
 * HMAC-SHA256 verification with replay attack protection.
 *
 * @see https://api.slack.com/authentication/verifying-requests-from-slack
 */

import { Request } from 'express';
import crypto from 'crypto';
import { RequestWithRawBody } from '../base/types.js';

/** Maximum age of a valid Slack request (5 minutes in seconds). */
const MAX_REQUEST_AGE_SECONDS = 300;

/** A Slack signature header: `v0=` and the 64 hex characters of an HMAC-SHA256 digest. */
const SLACK_SIGNATURE_PATTERN = /^v0=[0-9a-f]{64}$/;

/**
 * Verify that a Slack webhook request is authentic using HMAC-SHA256.
 *
 * Performs two checks:
 * 1. **Timestamp freshness**: Rejects requests older than 5 minutes to prevent replay attacks
 * 2. **Signature verification**: Computes HMAC-SHA256 of `v0:{timestamp}:{body}` and compares
 *    with the signature header using `crypto.timingSafeEqual` to prevent timing attacks
 *
 * @param req - Express request object. Must have `x-slack-request-timestamp` and
 *              `x-slack-signature` headers, and a parsed `req.body`.
 * @param signingSecret - Slack app signing secret from the app configuration page.
 * @returns `true` if the request is authentic, `false` otherwise.
 *
 * @example
 * ```typescript
 * app.post('/webhook/slack', (req, res) => {
 *     if (!verifySlackSignature(req, process.env.SLACK_SIGNING_SECRET)) {
 *         return res.status(401).send('Invalid signature');
 *     }
 *     // Process the request...
 * });
 * ```
 */
export function VerifySlackSignature(req: Request, signingSecret: string): boolean {
    const timestamp = req.headers['x-slack-request-timestamp'] as string | undefined;
    const signature = req.headers['x-slack-signature'] as string | undefined;

    if (!timestamp || !signature) {
        return false;
    }

    // Prevent replay attacks: reject requests older than 5 minutes
    if (isRequestTooOld(timestamp)) {
        return false;
    }

    // Compute expected signature, preferring rawBody if available
    const rawBody = (req as RequestWithRawBody).rawBody;
    const expectedSignature = computeSignature(req.body, timestamp, signingSecret, rawBody);

    // Use timing-safe comparison to prevent timing attacks
    return safeCompare(expectedSignature, signature);
}

/** @deprecated Use {@link VerifySlackSignature}. */
export function verifySlackSignature(req: Request, signingSecret: string): boolean {
    return VerifySlackSignature(req, signingSecret);
}

/**
 * Check if a Slack request timestamp is more than 5 minutes from now, in the past or the future.
 *
 * @param timestamp - Unix timestamp string from `x-slack-request-timestamp` header.
 * @returns `true` if the timestamp is more than 5 minutes from now.
 */
function isRequestTooOld(timestamp: string): boolean {
    const requestTime = parseInt(timestamp, 10);
    if (isNaN(requestTime)) {
        return true;
    }
    const currentTime = Math.floor(Date.now() / 1000);
    return Math.abs(currentTime - requestTime) > MAX_REQUEST_AGE_SECONDS;
}

/**
 * True when the request has Slack signature headers of the right form (`v0=` and a SHA-256 hex
 * digest, and a numeric timestamp) and the timestamp is within 5 minutes of now. It does not check
 * the signature itself.
 */
export function IsWellFormedSlackRequest(req: Request): boolean {
    const timestamp = req.headers['x-slack-request-timestamp'];
    const signature = req.headers['x-slack-signature'];
    if (typeof timestamp !== 'string' || typeof signature !== 'string') {
        return false;
    }
    return /^\d+$/.test(timestamp) && SLACK_SIGNATURE_PATTERN.test(signature) && !isRequestTooOld(timestamp);
}

/**
 * Compute the HMAC-SHA256 signature for a Slack request.
 *
 * @param body - Parsed request body (will be JSON.stringified).
 * @param timestamp - Unix timestamp string.
 * @param signingSecret - Slack app signing secret.
 * @returns Signature string in format `v0={hex_hash}`.
 */
function computeSignature(body: unknown, timestamp: string, signingSecret: string, rawBody?: string): string {
    const bodyStr = rawBody ?? (typeof body === 'string' ? body : JSON.stringify(body));
    const sigBasestring = `v0:${timestamp}:${bodyStr}`;
    const hmac = crypto
        .createHmac('sha256', signingSecret)
        .update(sigBasestring)
        .digest('hex');
    return `v0=${hmac}`;
}

/**
 * Timing-safe string comparison to prevent timing attacks.
 *
 * @param expected - Expected signature.
 * @param actual - Actual signature from the request header.
 * @returns `true` if the signatures match.
 */
function safeCompare(expected: string, actual: string): boolean {
    const expectedBytes = new Uint8Array(Buffer.from(expected));
    const actualBytes = new Uint8Array(Buffer.from(actual));

    if (expectedBytes.length !== actualBytes.length) {
        return false;
    }

    return crypto.timingSafeEqual(expectedBytes, actualBytes);
}
