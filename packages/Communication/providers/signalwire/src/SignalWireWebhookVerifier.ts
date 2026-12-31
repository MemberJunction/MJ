/**
 * @fileoverview Pure, timing-safe verification of SignalWire webhook signatures, using Node's built-in `node:crypto`.
 *
 * SignalWire signs Compatibility (cXML/LaML) webhooks the way Twilio does, keyed with the space's **Signing Key**
 * (Dashboard > API > Signing Key) and sent in `X-SignalWire-Signature` (Compatibility deliveries also carry
 * `X-Twilio-Signature` with the same value):
 *
 * - **form-encoded body** (`application/x-www-form-urlencoded`, the Compatibility default):
 *   `base64(HMAC-SHA1(key, fullUrl + Σ sorted(name + value)))`;
 * - **JSON body**: `hex(HMAC-SHA1(key, fullUrl + rawBody))`, and when SignalWire also sends
 *   `X-SignalWire-SHA256-Signature`, `hex(HMAC-SHA256(key, fullUrl + rawBody))`.
 *
 * The URL must be the exact public URL SignalWire called (scheme, host, port, path and query). Behind a reverse proxy,
 * pass the public URL (MJ's `MJAPI_PUBLIC_URL`-based route), not the internal one. Default ports (`:443`, `:80`) are
 * tried both present and absent, matching what the vendor validators do.
 *
 * **Not live-verified.** The JSON/SHA-256 variants are written from SignalWire's documentation and SDK behaviour;
 * confirm against a real space before relying on them in production (form-encoded verification follows the
 * long-stable Twilio-compatible scheme).
 *
 * @module @memberjunction/communication-signalwire
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

/** Lower-cased header names SignalWire uses for webhook signing. */
export const SIGNALWIRE_SIGNATURE_HEADER = 'x-signalwire-signature';
export const SIGNALWIRE_SHA256_SIGNATURE_HEADER = 'x-signalwire-sha256-signature';
/** Compatibility API deliveries also carry the Twilio-named header; accepted as a fallback. */
export const SIGNALWIRE_COMPAT_SIGNATURE_HEADER = 'x-twilio-signature';

/** Why a signature check failed (never includes key material). */
export type SignalWireSignatureFailureReason = 'missing-signing-key' | 'missing-signature' | 'missing-url' | 'signature-mismatch';

/** Outcome of {@link VerifySignalWireWebhookSignature}. */
export interface SignalWireSignatureVerification {
    Valid: boolean;
    Reason?: SignalWireSignatureFailureReason;
    /** Which scheme matched, when valid. */
    Scheme?: 'form-sha1' | 'json-sha1' | 'json-sha256';
}

/** Inputs to {@link VerifySignalWireWebhookSignature}. */
export interface SignalWireSignatureInput {
    /** The exact raw request body. */
    RawBody: string;
    /** Lower-cased request headers. */
    Headers: Record<string, string>;
    /** The full public URL SignalWire posted to. */
    RequestUrl: string | null | undefined;
    /** The space's webhook Signing Key. */
    SigningKey: string | null | undefined;
}

/** Verifies a SignalWire webhook. Pure and total: never throws, never logs. */
export function VerifySignalWireWebhookSignature(input: SignalWireSignatureInput): SignalWireSignatureVerification {
    const key = (input.SigningKey ?? '').trim();
    if (!key) {
        return { Valid: false, Reason: 'missing-signing-key' };
    }
    const sha1Header = (input.Headers[SIGNALWIRE_SIGNATURE_HEADER] ?? input.Headers[SIGNALWIRE_COMPAT_SIGNATURE_HEADER] ?? '').trim();
    const sha256Header = (input.Headers[SIGNALWIRE_SHA256_SIGNATURE_HEADER] ?? '').trim();
    if (!sha1Header && !sha256Header) {
        return { Valid: false, Reason: 'missing-signature' };
    }
    const url = (input.RequestUrl ?? '').trim();
    if (!url) {
        return { Valid: false, Reason: 'missing-url' };
    }
    const isJson = IsJsonContentType(input.Headers['content-type']);
    for (const candidateUrl of UrlVariants(url)) {
        const scheme = matchScheme(key, candidateUrl, input.RawBody ?? '', isJson, sha1Header, sha256Header);
        if (scheme) {
            return { Valid: true, Scheme: scheme };
        }
    }
    return { Valid: false, Reason: 'signature-mismatch' };
}

function matchScheme(
    key: string,
    url: string,
    rawBody: string,
    isJson: boolean,
    sha1Header: string,
    sha256Header: string,
): SignalWireSignatureVerification['Scheme'] | null {
    if (isJson) {
        if (sha256Header && SafeEqual(sha256Header.toLowerCase(), hmac('sha256', key, url + rawBody).toString('hex'))) {
            return 'json-sha256';
        }
        if (sha1Header && SafeEqual(sha1Header.toLowerCase(), hmac('sha1', key, url + rawBody).toString('hex'))) {
            return 'json-sha1';
        }
        return null;
    }
    if (sha1Header && SafeEqual(sha1Header, hmac('sha1', key, url + FormSignatureData(rawBody)).toString('base64'))) {
        return 'form-sha1';
    }
    return null;
}

function hmac(algorithm: 'sha1' | 'sha256', key: string, data: string): Buffer {
    return createHmac(algorithm, key).update(Buffer.from(data, 'utf8')).digest();
}

/** Twilio-compatible form data: every `name + value` pair, sorted by name (then value), concatenated. */
export function FormSignatureData(rawBody: string): string {
    const pairs = [...new URLSearchParams(rawBody).entries()];
    pairs.sort(([aName, aValue], [bName, bValue]) => (aName === bName ? compare(aValue, bValue) : compare(aName, bName)));
    return pairs.map(([name, value]) => `${name}${value}`).join('');
}

function compare(a: string, b: string): number {
    if (a < b) return -1;
    return a > b ? 1 : 0;
}

/**
 * The URL as given, plus the same URL with its default port added or removed. Only the authority's host:port is
 * rewritten — never the scheme, userinfo, path, query or fragment — and the original spelling (host casing included) is
 * kept, so the variant differs from what the sender signed only by the port.
 */
export function UrlVariants(url: string): string[] {
    let parsed: URL;
    try {
        parsed = new URL(url);
    } catch {
        return [url];
    }
    const defaultPort = parsed.protocol === 'https:' ? '443' : parsed.protocol === 'http:' ? '80' : '';
    const schemePrefix = `${parsed.protocol}//`;
    if (!defaultPort || parsed.port !== '' || url.slice(0, schemePrefix.length).toLowerCase() !== schemePrefix) {
        return [url]; // unknown scheme, an explicit non-default port (the URL parser drops a default one), or an odd spelling
    }
    const afterScheme = url.slice(schemePrefix.length);
    const authorityEnd = firstIndexOfAny(afterScheme, ['/', '?', '#']);
    const authority = afterScheme.slice(0, authorityEnd);
    const rest = afterScheme.slice(authorityEnd);
    const hostStart = authority.lastIndexOf('@') + 1;
    const userInfo = authority.slice(0, hostStart);
    const hostPort = authority.slice(hostStart);
    const portSuffix = `:${defaultPort}`;
    const variantHostPort = hostPort.endsWith(portSuffix) ? hostPort.slice(0, -portSuffix.length) : `${hostPort}${portSuffix}`;
    const variant = `${schemePrefix}${userInfo}${variantHostPort}${rest}`;
    return variant === url ? [url] : [url, variant];
}

/** Index of the first of `chars` in `value`, or `value.length` when none occurs. */
function firstIndexOfAny(value: string, chars: readonly string[]): number {
    let end = value.length;
    for (const ch of chars) {
        const at = value.indexOf(ch);
        if (at >= 0 && at < end) {
            end = at;
        }
    }
    return end;
}

/** True for `application/json` (any parameters). */
export function IsJsonContentType(contentType: string | null | undefined): boolean {
    return /^application\/([\w.+-]+\+)?json\b/i.test((contentType ?? '').trim());
}

/** Constant-time string comparison; unequal lengths fail without leaking where they differ. */
export function SafeEqual(a: string, b: string): boolean {
    const left = Buffer.from(a, 'utf8');
    const right = Buffer.from(b, 'utf8');
    if (left.length !== right.length) {
        timingSafeEqual(right, right); // keep the work comparable on a length mismatch
        return false;
    }
    return timingSafeEqual(left, right);
}
