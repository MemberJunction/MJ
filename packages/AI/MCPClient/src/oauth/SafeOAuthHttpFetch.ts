/**
 * @fileoverview SSRF-safe OAuth HTTP fetch, redirect URL validation, log redaction,
 * and PKCE CodeVerifier AEAD sealing utilities for MCP OAuth 2.1 flows.
 *
 * Mirrors the hardened Connected Accounts OAuth defenses (`packages/MJCoreEntitiesServer/src/custom/safeOAuthFetch.ts`
 * and `packages/MJServer/src/oauth/connectedAccountStateCrypto.ts`) for `@memberjunction/ai-mcp-client`.
 *
 * @module @memberjunction/ai-mcp-client/oauth/SafeOAuthHttpFetch
 */

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import http from 'node:http';
import https from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { LogError, Metadata, WellKnownUserSource, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import { IsPrivateOrLoopbackIpAddress, ValidateConnectedAccountOAuthUrl } from '@memberjunction/core-entities';

/** Maximum wall-clock timeout in milliseconds for outbound MCP OAuth HTTP requests. */
const DEFAULT_OAUTH_FETCH_TIMEOUT_MS = 15_000; // 15s cap matching Connected Accounts SafeOAuthHttpsFetch
/** Maximum OAuth JSON response payload size in bytes (1 MiB) to prevent memory exhaustion. */
const MAX_OAUTH_RESPONSE_BYTES = 1024 * 1024; // 1 MiB cap matching SafeOAuthHttpsFetch
/** Standard HTTPS port enforced for public OAuth endpoints. */
const HTTPS_DEFAULT_PORT = 443; // Standard TLS port enforced by ValidateConnectedAccountOAuthUrl
/** Standard HTTP port used only when explicit localhost dev opt-in is enabled. */
const HTTP_DEFAULT_PORT = 80; // Standard HTTP fallback port for localhost dev opt-in
/** 12-byte (96-bit) IV length required by NIST SP 800-38D for AES-256-GCM. */
const AES_GCM_IV_BYTE_LENGTH = 12; // NIST SP 800-38D recommended GCM nonce size
/** Full 16-byte (128-bit) authentication tag length for AES-256-GCM. */
const AES_GCM_TAG_BYTE_LENGTH = 16; // Full 128-bit GCM auth tag
/** 32-byte (256-bit) key length for AES-256-GCM derived via HKDF-SHA256. */
const DERIVED_KEY_LENGTH = 32; // 256-bit AES key length
/** Minimum secret length (32 chars / 256 bits) for configured OAuth state HMAC secret. */
const MIN_SECRET_LENGTH = 32; // 256-bit minimum key entropy requirement
/** Maximum allowed length for a sealed or plaintext PKCE verifier persisted in nvarchar(128). */
const MAX_STORED_PKCE_LENGTH = 128; // Matches MJOAuthAuthorizationState.CodeVerifier nvarchar(128) column
/** Prefix marking an AES-256-GCM sealed PKCE CodeVerifier stored in MJOAuthAuthorizationState. */
const SEALED_PKCE_PREFIX = 'enc1:';
/** Sentinel written into CodeVerifier after single-use consumption so no verifier lingers in the DB. */
export const CONSUMED_PKCE_VERIFIER_SENTINEL = '[CONSUMED]';
/** StateParameter prefix marking flows initiated via `POST /oauth/initiate` that carry a browser-binding cookie. */
export const MCP_OAUTH_COOKIE_BOUND_STATE_PREFIX = 'cb1.';
/** HKDF domain separation info string for sealing MCP OAuth PKCE code verifiers. */
const PKCE_SEALING_HKDF_INFO = 'mj-mcp-oauth-pkce-verifier-v1';

/**
 * Resolves the server-side System user for internal CRUD against System-only OAuth tables
 * (`MJ: O Auth Authorization States`, `MJ: O Auth Tokens`, `MJ: O Auth Client Registrations`,
 * `MJ: O Auth Auth Server Metadata Cache`). Falls back to `actingUser` ONLY when no System
 * user source is registered (e.g. isolated unit tests).
 *
 * Callers MUST still enforce explicit ownership checks against `actingUser.ID` and record
 * `actingUser.ID` as owner/audit actor — never rely on `storageUser` for ownership checks.
 */
export async function ResolveOAuthStorageUser(
    provider: IMetadataProvider | undefined,
    actingUser: UserInfo
): Promise<UserInfo> {
    try {
        const md = provider ?? Metadata.Provider;
        const systemUser = md ? await WellKnownUserSource.Instance.GetSystemUser(md) : null;
        if (systemUser) {
            return systemUser;
        }
    } catch {
        // Fall back to actingUser only when WellKnownUserSource is unavailable (unit tests)
    }
    return actingUser;
}

const LOOPBACK_HOSTS = new Set<string>(['localhost', '127.0.0.1', '::1', '[::1]']);

let ephemeralDevSecret: string | null = null;

/** Single resolved DNS address returned by {@link DnsLookupAllFn}. */
export interface ResolvedMCPOAuthDnsRecord {
    readonly address: string;
    readonly family: 4 | 6;
}

/** Injectable DNS lookup function for SSRF / DNS-rebinding unit testing. */
export type MCPOAuthDnsLookupAllFn = (hostname: string) => Promise<ReadonlyArray<ResolvedMCPOAuthDnsRecord>>;

/** Options controlling {@link SafeOAuthHttpFetch}. */
export interface SafeMCPOAuthFetchOptions {
    /** Optional fetch seam for tests; when omitted, executes via DNS-pinned node:https (or node:http in loopback dev opt-in). */
    readonly FetchFn?: typeof fetch;
    /** Optional DNS lookup seam for testing DNS-rebinding protection without live DNS. */
    readonly DnsLookupFn?: MCPOAuthDnsLookupAllFn;
    /** Wall-clock request timeout in milliseconds (defaults to 15s). */
    readonly TimeoutMs?: number;
    /**
     * Explicit opt-in allowing loopback (`localhost`, `127.0.0.1`, `[::1]`) OAuth endpoints in local development.
     * Defaults to `NODE_ENV !== 'production' && MJ_MCP_OAUTH_ALLOW_LOCALHOST === 'true'`.
     */
    readonly AllowLocalhostDev?: boolean;
}

/** AAD context binding a sealed PKCE CodeVerifier to a single user, connection, and state parameter. */
export interface PKCEVerifierAadContext {
    readonly UserId: string;
    readonly ConnectionId: string;
    readonly StateParameter: string;
}

function isLocalhostDevOptInEnabled(override?: boolean): boolean {
    if (override !== undefined) {
        return override;
    }
    return (
        process.env['NODE_ENV']?.trim().toLowerCase() !== 'production' &&
        process.env['MJ_MCP_OAUTH_ALLOW_LOCALHOST']?.trim().toLowerCase() === 'true'
    );
}

function isStrictLoopbackHost(hostname: string): boolean {
    const clean = hostname.trim().toLowerCase();
    return LOOPBACK_HOSTS.has(clean);
}

/**
 * Validates an outbound MCP OAuth endpoint URL (discovery, DCR, authorization, token, refresh).
 * Enforces HTTPS port 443 and blocks private, loopback, link-local, IMDS, CGNAT, and internal hosts
 * via {@link ValidateConnectedAccountOAuthUrl}, unless explicit non-production localhost dev opt-in
 * (`MJ_MCP_OAUTH_ALLOW_LOCALHOST=true`) is active and the target host is strictly loopback.
 */
export function ValidateMCPOAuthEndpointUrl(
    rawUrl: string,
    fieldName: string,
    options?: { AllowLocalhostDev?: boolean }
): string | null {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed) {
        return `${fieldName} is required.`;
    }
    if (/^https?:\/\/[^/?#]*@/i.test(trimmed) || trimmed.includes('\\')) {
        return `${fieldName} must not contain embedded URL credentials or backslashes.`;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return `${fieldName} must be a valid URL.`;
    }
    if (parsed.username || parsed.password) {
        return `${fieldName} must not contain embedded URL credentials.`;
    }
    if (
        isLocalhostDevOptInEnabled(options?.AllowLocalhostDev) &&
        (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
        isStrictLoopbackHost(parsed.hostname)
    ) {
        return null;
    }
    return ValidateConnectedAccountOAuthUrl(trimmed, fieldName);
}

/**
 * Strictly validates a caller-supplied `FrontendCallbackUrl`, `frontendReturnUrl`, or `redirect_uri`:
 * - Only `http:` or `https:` schemes (never `javascript:`, `data:`, `vbscript:`, etc.)
 * - Never permits embedded URL credentials (`user:pass@`)
 * - Never treats `'*'` in `allowedOrigins` as a wildcard permitting arbitrary origins
 * - When `allowedOrigins` is supplied, requires an exact case-insensitive origin match against a non-wildcard
 *   entry (or an `http:` loopback origin ONLY when `options?.AllowAnyLoopbackOrigin === true`).
 */
export function IsAllowedMCPOAuthRedirectUrl(
    rawUrl: string,
    allowedOrigins?: readonly string[],
    options?: { AllowAnyLoopbackOrigin?: boolean }
): boolean {
    if (typeof rawUrl !== 'string') {
        return false;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return false;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return false;
    }
    if (
        (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
        parsed.username !== '' ||
        parsed.password !== ''
    ) {
        return false;
    }
    if (!allowedOrigins) {
        return true;
    }
    const normalizedOrigin = parsed.origin.toLowerCase();
    if (
        options?.AllowAnyLoopbackOrigin === true &&
        parsed.protocol === 'http:' &&
        isStrictLoopbackHost(parsed.hostname)
    ) {
        return true;
    }
    return allowedOrigins.some((entry) => {
        const cleaned = typeof entry === 'string' ? entry.trim() : '';
        if (!cleaned || cleaned === '*') {
            return false;
        }
        try {
            const allowedParsed = new URL(cleaned);
            return (
                (allowedParsed.protocol === 'http:' || allowedParsed.protocol === 'https:') &&
                allowedParsed.origin.toLowerCase() === normalizedOrigin
            );
        } catch {
            return false;
        }
    });
}

/**
 * Strips query parameters, fragments, and embedded credentials from an OAuth URL before writing to logs,
 * ensuring `code`, `state`, `client_secret`, or access tokens never appear in log files.
 */
export function RedactOAuthUrlForLog(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl, 'http://localhost');
        return `${parsed.origin}${parsed.pathname}`;
    } catch {
        const qIdx = rawUrl.indexOf('?');
        const hIdx = rawUrl.indexOf('#');
        const cut = Math.min(qIdx === -1 ? rawUrl.length : qIdx, hIdx === -1 ? rawUrl.length : hIdx);
        return rawUrl.slice(0, cut);
    }
}

function resolveSealingSecret(secretOverride?: string): string {
    const override = secretOverride?.trim();
    if (override && override.length >= MIN_SECRET_LENGTH) {
        return override;
    }
    const envSecret = process.env['MJ_OAUTH_STATE_HMAC_SECRET']?.trim();
    if (envSecret && envSecret.length >= MIN_SECRET_LENGTH) {
        return envSecret;
    }
    if (!ephemeralDevSecret) {
        ephemeralDevSecret = crypto.randomBytes(DERIVED_KEY_LENGTH).toString('hex');
    }
    return ephemeralDevSecret;
}

function derivePkceSealingKey(secretOverride?: string): Buffer {
    const master = resolveSealingSecret(secretOverride);
    return Buffer.from(crypto.hkdfSync('sha256', master, Buffer.alloc(0), PKCE_SEALING_HKDF_INFO, DERIVED_KEY_LENGTH));
}

function buildPkceAad(ctx: PKCEVerifierAadContext): Buffer {
    return Buffer.from(
        `${ctx.UserId.trim().toLowerCase()}|${ctx.ConnectionId.trim().toLowerCase()}|${ctx.StateParameter}`,
        'utf8'
    );
}

/**
 * Seals a PKCE `code_verifier` with AES-256-GCM (HKDF-derived key, AAD bound to userId + connectionId + state)
 * so the persisted `MJOAuthAuthorizationState.CodeVerifier` column never holds plaintext PKCE secrets.
 */
export function SealPKCECodeVerifier(
    codeVerifier: string,
    aadContext: PKCEVerifierAadContext,
    secretOverride?: string
): string {
    const key = derivePkceSealingKey(secretOverride);
    const iv = crypto.randomBytes(AES_GCM_IV_BYTE_LENGTH);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(buildPkceAad(aadContext));
    const ciphertext = Buffer.concat([cipher.update(codeVerifier, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    const packed = Buffer.concat([iv, tag, ciphertext]).toString('base64url');
    const sealed = `${SEALED_PKCE_PREFIX}${packed}`;
    if (sealed.length > MAX_STORED_PKCE_LENGTH) {
        throw new Error('Sealed PKCE code verifier exceeds maximum column length.');
    }
    return sealed;
}

function verifyVerifierMatchesChallenge(codeVerifier: string, expectedChallenge: string): boolean {
    const actualChallenge = crypto.createHash('sha256').update(codeVerifier, 'utf8').digest('base64url');
    const actualBuf = Buffer.from(actualChallenge, 'utf8');
    const expectedBuf = Buffer.from(expectedChallenge, 'utf8');
    return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Unseals a persisted PKCE `CodeVerifier` and verifies in constant time that its S256 hash matches
 * `expectedChallenge`. Rejects consumed sentinels, tampered ciphertexts, and AAD mismatches.
 */
export function UnsealPKCECodeVerifier(
    storedValue: string | null | undefined,
    expectedChallenge: string,
    aadContext: PKCEVerifierAadContext,
    secretOverride?: string
): string | null {
    if (!storedValue || storedValue === CONSUMED_PKCE_VERIFIER_SENTINEL || !expectedChallenge) {
        return null;
    }

    let plaintext: string;
    if (storedValue.startsWith(SEALED_PKCE_PREFIX)) {
        try {
            const packed = Buffer.from(storedValue.slice(SEALED_PKCE_PREFIX.length), 'base64url');
            const minLength = AES_GCM_IV_BYTE_LENGTH + AES_GCM_TAG_BYTE_LENGTH + 1;
            if (packed.length < minLength) {
                return null;
            }
            const iv = packed.subarray(0, AES_GCM_IV_BYTE_LENGTH);
            const tag = packed.subarray(AES_GCM_IV_BYTE_LENGTH, AES_GCM_IV_BYTE_LENGTH + AES_GCM_TAG_BYTE_LENGTH);
            const ciphertext = packed.subarray(AES_GCM_IV_BYTE_LENGTH + AES_GCM_TAG_BYTE_LENGTH);
            const key = derivePkceSealingKey(secretOverride);
            const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
                authTagLength: AES_GCM_TAG_BYTE_LENGTH,
            });
            decipher.setAAD(buildPkceAad(aadContext));
            decipher.setAuthTag(tag);
            plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
        } catch {
            return null;
        }
    } else {
        // Legacy in-flight plaintext verifier created prior to sealing upgrade — still bound by S256 challenge check.
        plaintext = storedValue;
    }

    return verifyVerifierMatchesChallenge(plaintext, expectedChallenge) ? plaintext : null;
}

async function defaultDnsLookup(hostname: string): Promise<ReadonlyArray<ResolvedMCPOAuthDnsRecord>> {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    return records.map((r) => ({
        address: r.address,
        family: r.family === 6 ? 6 : 4,
    }));
}

function buildWebHeaders(nodeHeaders: IncomingHttpHeaders): Headers {
    const headers = new Headers();
    for (const [key, val] of Object.entries(nodeHeaders)) {
        if (val === undefined) {
            continue;
        }
        if (Array.isArray(val)) {
            for (const item of val) {
                headers.append(key, item);
            }
        } else {
            headers.set(key, val);
        }
    }
    return headers;
}

function normalizeRequestHeaders(initHeaders: RequestInit['headers']): Record<string, string> {
    const out: Record<string, string> = {};
    if (!initHeaders) {
        return out;
    }
    if (initHeaders instanceof Headers) {
        initHeaders.forEach((value, key) => {
            out[key] = value;
        });
        return out;
    }
    if (Array.isArray(initHeaders)) {
        for (const [key, value] of initHeaders) {
            out[key] = value;
        }
        return out;
    }
    for (const [key, value] of Object.entries(initHeaders)) {
        if (typeof value === 'string') {
            out[key] = value;
        }
    }
    return out;
}

function isMockedGlobalFetch(): boolean {
    return typeof globalThis.fetch === 'function' && 'mock' in globalThis.fetch;
}

function normalizeRequestBody(
    body: RequestInit['body'],
    headers: Record<string, string>
): Buffer | string | undefined {
    if (body === null || body === undefined) {
        return undefined;
    }
    if (typeof body === 'string') {
        return body;
    }
    if (body instanceof URLSearchParams) {
        const hasContentType = Object.keys(headers).some((k) => k.toLowerCase() === 'content-type');
        if (!hasContentType) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded;charset=UTF-8';
        }
        return body.toString();
    }
    if (Buffer.isBuffer(body)) {
        return body;
    }
    if (body instanceof Uint8Array) {
        return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    }
    if (body instanceof ArrayBuffer) {
        return Buffer.from(body);
    }
    throw new Error('Unsupported OAuth HTTP request body type.');
}

function executePinnedNodeRequest(
    parsed: URL,
    cleanHost: string,
    resolved: ReadonlyArray<ResolvedMCPOAuthDnsRecord>,
    init: RequestInit,
    timeoutMs: number
): Promise<Response> {
    const headers = normalizeRequestHeaders(init.headers);
    const bodyPayload = normalizeRequestBody(init.body, headers);
    const method = (init.method ?? 'GET').toUpperCase();
    const isHttps = parsed.protocol === 'https:';
    const port = parsed.port ? Number(parsed.port) : isHttps ? HTTPS_DEFAULT_PORT : HTTP_DEFAULT_PORT;

    return new Promise<Response>((resolve, reject) => {
        let settled = false;
        let activeRes: http.IncomingMessage | null = null;
        let wallClockTimer: ReturnType<typeof setTimeout> | null = null;
        const clearWallClock = () => {
            if (wallClockTimer !== null) {
                clearTimeout(wallClockTimer);
                wallClockTimer = null;
            }
        };
        const fail = (err: Error) => {
            if (!settled) {
                settled = true;
                clearWallClock();
                reject(err);
            }
        };

        if (init.signal?.aborted) {
            fail(init.signal.reason instanceof Error ? init.signal.reason : new Error('OAuth HTTP request aborted.'));
            return;
        }

        const pinnedLookup: http.RequestOptions['lookup'] = (_hostname, lookupOpts, callback) => {
            if (typeof lookupOpts === 'object' && lookupOpts !== null && 'all' in lookupOpts && lookupOpts.all) {
                callback(
                    null,
                    resolved.map((r) => ({ address: r.address, family: r.family }))
                );
                return;
            }
            callback(null, resolved[0].address, resolved[0].family);
        };

        const requestOptions: http.RequestOptions = {
            protocol: parsed.protocol,
            hostname: cleanHost,
            port,
            path: `${parsed.pathname}${parsed.search}`,
            method,
            headers,
            lookup: pinnedLookup,
        };

        const handleResponse = (res: http.IncomingMessage) => {
            activeRes = res;
            const status = res.statusCode ?? 0;
            if (status >= 300 && status < 400) {
                res.destroy();
                req.destroy();
                fail(new Error(`OAuth HTTP redirects are blocked for security (received HTTP ${status}).`));
                return;
            }

            const chunks: Buffer[] = [];
            let totalBytes = 0;
            res.on('data', (chunk: Buffer) => {
                totalBytes += chunk.length;
                if (totalBytes > MAX_OAUTH_RESPONSE_BYTES) {
                    res.destroy();
                    req.destroy();
                    fail(new Error('OAuth response body exceeded maximum permitted size (1 MiB).'));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                if (settled) {
                    return;
                }
                settled = true;
                clearWallClock();
                const nullBodyStatus = status === 204 || status === 205 || status === 304;
                const bodyBuffer = Buffer.concat(chunks);
                resolve(
                    new Response(nullBodyStatus ? null : bodyBuffer, {
                        status,
                        headers: buildWebHeaders(res.headers),
                    })
                );
            });
            res.on('error', (err) => fail(err));
        };

        const req = isHttps
            ? https.request({ ...requestOptions, rejectUnauthorized: true }, handleResponse)
            : http.request(requestOptions, handleResponse);

        const onAbort = () => {
            activeRes?.destroy();
            req.destroy();
            fail(init.signal?.reason instanceof Error ? init.signal.reason : new Error('OAuth HTTP request aborted.'));
        };
        init.signal?.addEventListener('abort', onAbort, { once: true });

        // Wall-clock timeout bounds total request + response transfer duration (mitigates slow-trickle stalls).
        wallClockTimer = setTimeout(() => {
            activeRes?.destroy();
            req.destroy();
            fail(new Error(`OAuth HTTPS request timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        wallClockTimer.unref?.();

        req.setTimeout(timeoutMs, () => {
            activeRes?.destroy();
            req.destroy();
            fail(new Error(`OAuth HTTPS request timed out after ${timeoutMs}ms.`));
        });
        req.on('error', (err) => fail(err));
        req.on('close', () => {
            clearWallClock();
            init.signal?.removeEventListener('abort', onAbort);
        });

        if (bodyPayload !== undefined) {
            req.end(bodyPayload);
        } else {
            req.end();
        }
    });
}

/**
 * Executes an outbound MCP OAuth HTTP(S) request (discovery, DCR, code exchange, token refresh)
 * with layered SSRF defenses:
 * 1. Validates the URL via {@link ValidateMCPOAuthEndpointUrl} (HTTPS port 443 only unless explicit non-prod localhost opt-in).
 * 2. Resolves DNS up front, blocks private/loopback/link-local/IMDS/CGNAT/reserved IPs, and pins the socket
 *    to the verified IP(s) to eliminate TOCTOU DNS rebinding.
 * 3. Blocks all HTTP 3xx redirects so client secrets or tokens can never be forwarded across redirects.
 */
export async function SafeOAuthHttpFetch(
    rawUrl: string,
    init: RequestInit = {},
    options?: SafeMCPOAuthFetchOptions
): Promise<Response> {
    const allowLocalhostDev = isLocalhostDevOptInEnabled(options?.AllowLocalhostDev);
    const urlError = ValidateMCPOAuthEndpointUrl(rawUrl, 'MCP OAuth endpoint URL', {
        AllowLocalhostDev: allowLocalhostDev,
    });
    if (urlError) {
        LogError(`[OAuth] Blocked unsafe OAuth endpoint URL (${RedactOAuthUrlForLog(rawUrl)}): ${urlError}`);
        throw new Error(`Blocked unsafe OAuth endpoint URL: ${urlError}`);
    }

    const parsed = new URL(rawUrl);
    const cleanHost =
        parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
            ? parsed.hostname.slice(1, -1)
            : parsed.hostname;
    const isAllowedLoopbackTarget = allowLocalhostDev && isStrictLoopbackHost(cleanHost);
    const delegatedFetch = options?.FetchFn ?? (isMockedGlobalFetch() ? globalThis.fetch : undefined);
    const shouldVerifyDns = Boolean(options?.DnsLookupFn) || !delegatedFetch;

    let resolved: ReadonlyArray<ResolvedMCPOAuthDnsRecord> = [];
    if (shouldVerifyDns) {
        const lookupFn = options?.DnsLookupFn ?? defaultDnsLookup;
        resolved = await lookupFn(cleanHost);
        if (!resolved || resolved.length === 0) {
            throw new Error(`OAuth endpoint DNS lookup for '${parsed.hostname}' returned no addresses.`);
        }
        if (!isAllowedLoopbackTarget) {
            for (const entry of resolved) {
                if (IsPrivateOrLoopbackIpAddress(entry.address)) {
                    throw new Error(
                        `Blocked OAuth request to '${parsed.hostname}' because DNS resolved to private or loopback address '${entry.address}'.`
                    );
                }
            }
        }
    }

    const timeoutMs = options?.TimeoutMs ?? DEFAULT_OAUTH_FETCH_TIMEOUT_MS;
    if (delegatedFetch) {
        const timeoutController = new AbortController();
        const wallClockTimer = setTimeout(() => {
            timeoutController.abort(new Error(`OAuth HTTPS request timed out after ${timeoutMs}ms.`));
        }, timeoutMs);
        wallClockTimer.unref?.();
        const signal = init.signal
            ? AbortSignal.any([init.signal, timeoutController.signal])
            : timeoutController.signal;
        try {
            const response = await delegatedFetch(rawUrl, {
                ...init,
                signal,
                redirect: 'manual',
            });
            if (response.status >= 300 && response.status < 400) {
                throw new Error(`OAuth HTTP redirects are blocked for security (received HTTP ${response.status}).`);
            }
            return response;
        } finally {
            clearTimeout(wallClockTimer);
        }
    }

    return executePinnedNodeRequest(
        parsed,
        cleanHost,
        resolved,
        init,
        timeoutMs
    );
}
