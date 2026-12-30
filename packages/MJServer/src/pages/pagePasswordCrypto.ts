/**
 * @fileoverview Signed HttpOnly unlock cookies, stateless CSRF tokens, and per-IP + per-page
 * brute-force rate limiting for MJ Pages per-page password protection.
 *
 * Salted `scrypt` password hashing, verification, and memorable password generation live in
 * `@memberjunction/encryption` (`HashPassword`, `VerifyPassword`, `GenerateMemorablePassword`).
 * @module @memberjunction/server/pages
 */
import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { GetGlobalObjectStore, NormalizeUUID, UUIDsEqual } from '@memberjunction/global';
import { LogStatus } from '@memberjunction/core';

/** Maximum accepted password hint length (matches NVARCHAR(255) schema column). */
export const MAX_PAGE_PASSWORD_HINT_LENGTH = 255; // Matches [__mj].[Page].[PasswordHint] NVARCHAR(255)
/** Default unlock cookie lifetime in seconds (24 hours). */
export const DEFAULT_PAGE_UNLOCK_COOKIE_TTL_SECONDS = 24 * 60 * 60; // 24h default unlock session TTL
/** Default CSRF token lifetime in seconds (2 hours). */
export const DEFAULT_PAGE_UNLOCK_CSRF_TTL_SECONDS = 2 * 60 * 60; // 2h window for a visitor to type a passcode on an open unlock tab
/** Default brute-force rate limit: max failed attempts within the sliding window. */
export const DEFAULT_PAGE_PASSWORD_MAX_ATTEMPTS = 10; // 10 failed attempts per IP+page before 429 lockout
/** Default brute-force rate-limit window in milliseconds (15 minutes). */
export const DEFAULT_PAGE_PASSWORD_WINDOW_MS = 15 * 60 * 1000; // 15-minute lockout window after repeated failed passcodes
/** Number of hex characters from the page-ID SHA-256 digest used to namespace the unlock cookie. */
const UNLOCK_COOKIE_HASH_PREFIX_LEN = 12; // 48 bits of SHA-256 hex avoids cookie name collisions across pages
/** Minimum byte length for an explicit HMAC secret before HKDF derivation. */
const MIN_SECRET_BYTES = 16; // Require at least 128 bits of key material for HMAC signing
/** Derived HKDF key size in bytes (256-bit HMAC-SHA256 key). */
const DERIVED_KEY_BYTES = 32; // 256-bit key matching SHA-256 output size

const EPHEMERAL_SECRET_STORE_KEY = '___MJ_PAGES_EPHEMERAL_PASSWORD_COOKIE_SECRET___';
const EPHEMERAL_WARN_STORE_KEY = '___MJ_PAGES_EPHEMERAL_PASSWORD_COOKIE_SECRET_WARNED___';

/** Cookie payload verified by {@link VerifyPageUnlockCookie}. */
export interface PageUnlockCookiePayload {
    Version: 1;
    PageID: string;
    PasswordUpdatedAt: string;
    ExpiresAtEpochSeconds: number;
}

/** Configuration for {@link PagePasswordRateLimiter}. */
export interface PagePasswordRateLimitConfig {
    MaxAttempts: number;
    WindowMs: number;
}

/** Result of checking or recording a password attempt against {@link PagePasswordRateLimiter}. */
export interface PagePasswordRateLimitCheck {
    Allowed: boolean;
    Remaining: number;
    RetryAfterSeconds: number;
}

/** Deterministic per-page unlock cookie name (`mj_page_unlock_<12-hex-sha256>`). */
export function PageUnlockCookieName(pageID: string): string {
    const digest = createHash('sha256').update(NormalizeUUID(pageID)).digest('hex').slice(0, UNLOCK_COOKIE_HASH_PREFIX_LEN);
    return `mj_page_unlock_${digest}`;
}

/** Resolves the base secret material for unlock cookies and CSRF tokens. */
export function ResolvePagePasswordSecret(explicitSecret?: string | null): Buffer {
    const candidates = [
        explicitSecret,
        process.env['MJ_PAGES_PASSWORD_COOKIE_SECRET'],
        process.env['MJ_FROZEN_BLOCK_HMAC_SECRET'],
        process.env['JWT_SECRET'],
    ];
    for (const candidate of candidates) {
        if (typeof candidate === 'string' && Buffer.byteLength(candidate.trim(), 'utf8') >= MIN_SECRET_BYTES) {
            return Buffer.from(candidate.trim(), 'utf8');
        }
    }
    const store = GetGlobalObjectStore();
    let ephemeral = store[EPHEMERAL_SECRET_STORE_KEY] as Buffer | undefined;
    if (!Buffer.isBuffer(ephemeral) || ephemeral.length < DERIVED_KEY_BYTES) {
        ephemeral = randomBytes(DERIVED_KEY_BYTES);
        store[EPHEMERAL_SECRET_STORE_KEY] = ephemeral;
    }
    if (!store[EPHEMERAL_WARN_STORE_KEY]) {
        store[EPHEMERAL_WARN_STORE_KEY] = true;
        LogStatus(
            '[Pages] MJ_PAGES_PASSWORD_COOKIE_SECRET is not configured; using an ephemeral process key for page unlock cookies. Set MJ_PAGES_PASSWORD_COOKIE_SECRET in multi-instance deployments.',
        );
    }
    return ephemeral;
}

function derivePurposeKey(masterSecret: Buffer, purpose: string): Buffer {
    return Buffer.from(hkdfSync('sha256', masterSecret, 'mj-pages-password-gate-v1', purpose, DERIVED_KEY_BYTES));
}

function hmacSignBase64Url(key: Buffer, data: string): string {
    return createHmac('sha256', key).update(data, 'utf8').digest('base64url');
}

function timingSafeEqualStrings(a: string, b: string): boolean {
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return timingSafeEqual(bufA, bufB);
}

/** Normalizes a page's `PasswordUpdatedAt` Date/string into a canonical UTC ISO string, or null. */
export function NormalizePasswordUpdatedAt(value: Date | string | null | undefined): string | null {
    if (value === null || value === undefined) return null;
    const date = value instanceof Date ? value : new Date(value);
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/**
 * Signs an HttpOnly unlock cookie value binding `{ pageId, passwordUpdatedAt, exp }`.
 * Any password rotation or removal changes `passwordUpdatedAt`, immediately invalidating the cookie.
 */
export function SignPageUnlockCookie(input: {
    PageID: string;
    PasswordUpdatedAt: Date | string;
    TtlSeconds?: number;
    Now?: Date;
    Secret?: string | null;
}): string {
    const pwdAt = NormalizePasswordUpdatedAt(input.PasswordUpdatedAt);
    if (!pwdAt) {
        throw new Error('PasswordUpdatedAt is required to sign a page unlock cookie.');
    }
    const nowSeconds = Math.floor((input.Now ?? new Date()).getTime() / 1000);
    const ttl = Math.max(1, Math.floor(input.TtlSeconds ?? DEFAULT_PAGE_UNLOCK_COOKIE_TTL_SECONDS));
    const payload = {
        v: 1,
        pageId: NormalizeUUID(input.PageID),
        pwdAt,
        exp: nowSeconds + ttl,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const key = derivePurposeKey(ResolvePagePasswordSecret(input.Secret), 'unlock-cookie');
    const sig = hmacSignBase64Url(key, encoded);
    return `${encoded}.${sig}`;
}

/**
 * Verifies a signed unlock cookie against the page's current `ID` and `PasswordUpdatedAt`.
 * Fails closed (`null`) if tampered, expired, malformed, for another page, or stale after password rotation.
 */
export function VerifyPageUnlockCookie(input: {
    Token: string | null | undefined;
    ExpectedPageID: string;
    ExpectedPasswordUpdatedAt: Date | string | null | undefined;
    Now?: Date;
    Secret?: string | null;
}): PageUnlockCookiePayload | null {
    if (typeof input.Token !== 'string' || input.Token.length === 0) {
        return null;
    }
    const expectedPwdAt = NormalizePasswordUpdatedAt(input.ExpectedPasswordUpdatedAt);
    if (!expectedPwdAt) {
        return null;
    }
    const dotIndex = input.Token.indexOf('.');
    if (dotIndex <= 0 || dotIndex !== input.Token.lastIndexOf('.')) {
        return null;
    }
    const encoded = input.Token.slice(0, dotIndex);
    const sig = input.Token.slice(dotIndex + 1);
    if (!encoded || !sig) {
        return null;
    }
    const key = derivePurposeKey(ResolvePagePasswordSecret(input.Secret), 'unlock-cookie');
    const expectedSig = hmacSignBase64Url(key, encoded);
    if (!timingSafeEqualStrings(sig, expectedSig)) {
        return null;
    }
    try {
        const parsed = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8')) as Record<string, unknown>;
        if (parsed['v'] !== 1) return null;
        if (typeof parsed['pageId'] !== 'string' || !UUIDsEqual(parsed['pageId'], input.ExpectedPageID)) return null;
        if (typeof parsed['pwdAt'] !== 'string' || !timingSafeEqualStrings(parsed['pwdAt'], expectedPwdAt)) return null;
        if (typeof parsed['exp'] !== 'number' || !Number.isFinite(parsed['exp'])) return null;
        const nowSeconds = Math.floor((input.Now ?? new Date()).getTime() / 1000);
        if (nowSeconds >= parsed['exp']) return null;
        return {
            Version: 1,
            PageID: parsed['pageId'],
            PasswordUpdatedAt: parsed['pwdAt'],
            ExpiresAtEpochSeconds: parsed['exp'],
        };
    } catch {
        return null;
    }
}

/** Issues a stateless HMAC-signed CSRF token bound to `pageID` and an issuance timestamp. */
export function CreatePageUnlockCsrfToken(input: { PageID: string; Now?: Date; Secret?: string | null }): string {
    const issuedAt = Math.floor((input.Now ?? new Date()).getTime() / 1000);
    const nonce = randomBytes(12).toString('base64url');
    const body = `${NormalizeUUID(input.PageID)}.${issuedAt}.${nonce}`;
    const key = derivePurposeKey(ResolvePagePasswordSecret(input.Secret), 'unlock-csrf');
    const sig = hmacSignBase64Url(key, body);
    return `${body}.${sig}`;
}

/** Verifies a stateless CSRF token from `POST <pagePath>/_unlock`. */
export function VerifyPageUnlockCsrfToken(input: {
    Token: string | null | undefined;
    ExpectedPageID: string;
    TtlSeconds?: number;
    Now?: Date;
    Secret?: string | null;
}): boolean {
    if (typeof input.Token !== 'string') return false;
    const parts = input.Token.split('.');
    if (parts.length !== 4) return false;
    const [pageId, issuedAtRaw, nonce, sig] = parts;
    if (!pageId || !issuedAtRaw || !nonce || !sig || !/^\d+$/.test(issuedAtRaw)) return false;
    if (!UUIDsEqual(pageId, input.ExpectedPageID)) return false;
    const body = `${pageId}.${issuedAtRaw}.${nonce}`;
    const key = derivePurposeKey(ResolvePagePasswordSecret(input.Secret), 'unlock-csrf');
    const expectedSig = hmacSignBase64Url(key, body);
    if (!timingSafeEqualStrings(sig, expectedSig)) return false;
    const issuedAt = Number(issuedAtRaw);
    const nowSeconds = Math.floor((input.Now ?? new Date()).getTime() / 1000);
    const ttl = Math.max(1, Math.floor(input.TtlSeconds ?? DEFAULT_PAGE_UNLOCK_CSRF_TTL_SECONDS));
    // Reject expired tokens and tokens stamped implausibly far in the future (60s clock skew tolerance).
    return nowSeconds >= issuedAt - 60 && nowSeconds - issuedAt <= ttl;
}

/**
 * Sliding-window brute-force rate limiter keyed by `(clientIP, pageID)`.
 * Buckets expire purely by TTL (no arbitrary eviction cap).
 */
export class PagePasswordRateLimiter {
    private readonly maxAttempts: number;
    private readonly windowMs: number;
    private readonly attemptsByKey = new Map<string, number[]>();

    constructor(config?: Partial<PagePasswordRateLimitConfig>) {
        this.maxAttempts = Math.max(1, Math.floor(config?.MaxAttempts ?? DEFAULT_PAGE_PASSWORD_MAX_ATTEMPTS));
        this.windowMs = Math.max(1_000, Math.floor(config?.WindowMs ?? DEFAULT_PAGE_PASSWORD_WINDOW_MS));
    }

    /**
     * Atomically checks budget and consumes one attempt slot synchronously BEFORE running the
     * async scrypt verification, closing the concurrent burst race where parallel requests all pass
     * a pre-check before any failure is recorded. Call {@link Refund} if verification succeeds.
     */
    public TryConsume(clientIP: string, pageID: string, nowMs: number = Date.now()): PagePasswordRateLimitCheck {
        this.pruneExpired(nowMs);
        const key = this.bucketKey(clientIP, pageID);
        const recent = this.activeTimestamps(key, nowMs);
        if (recent.length >= this.maxAttempts) {
            const oldest = recent[0];
            const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
            return { Allowed: false, Remaining: 0, RetryAfterSeconds: retryAfterSeconds };
        }
        recent.push(nowMs);
        this.attemptsByKey.set(key, recent);
        const remaining = this.maxAttempts - recent.length;
        const retryAfterSeconds =
            remaining === 0 ? Math.max(1, Math.ceil((recent[0] + this.windowMs - nowMs) / 1000)) : 0;
        return { Allowed: true, Remaining: remaining, RetryAfterSeconds: retryAfterSeconds };
    }

    /**
     * Refunds a single consumed slot after a valid unlock without clearing prior failures from
     * other clients that may share a NAT/proxy IP.
     */
    public Refund(clientIP: string, pageID: string, nowMs: number = Date.now()): void {
        const key = this.bucketKey(clientIP, pageID);
        const recent = this.activeTimestamps(key, nowMs);
        if (recent.length === 0) {
            return;
        }
        recent.pop();
        if (recent.length === 0) {
            this.attemptsByKey.delete(key);
        } else {
            this.attemptsByKey.set(key, recent);
        }
    }

    /** Checks whether `(clientIP, pageID)` is currently allowed to attempt unlocking. */
    public Check(clientIP: string, pageID: string, nowMs: number = Date.now()): PagePasswordRateLimitCheck {
        this.pruneExpired(nowMs);
        const key = this.bucketKey(clientIP, pageID);
        const recent = this.activeTimestamps(key, nowMs);
        if (recent.length >= this.maxAttempts) {
            const oldest = recent[0];
            const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
            return { Allowed: false, Remaining: 0, RetryAfterSeconds: retryAfterSeconds };
        }
        return { Allowed: true, Remaining: this.maxAttempts - recent.length, RetryAfterSeconds: 0 };
    }

    /** Records a failed unlock attempt and returns the updated budget. */
    public RecordFailure(clientIP: string, pageID: string, nowMs: number = Date.now()): PagePasswordRateLimitCheck {
        this.pruneExpired(nowMs);
        const key = this.bucketKey(clientIP, pageID);
        const recent = this.activeTimestamps(key, nowMs);
        recent.push(nowMs);
        this.attemptsByKey.set(key, recent);
        if (recent.length >= this.maxAttempts) {
            const oldest = recent[0];
            const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
            return { Allowed: false, Remaining: 0, RetryAfterSeconds: retryAfterSeconds };
        }
        return { Allowed: true, Remaining: this.maxAttempts - recent.length, RetryAfterSeconds: 0 };
    }

    /** Clears recorded failures after a successful unlock. */
    public Reset(clientIP: string, pageID: string): void {
        this.attemptsByKey.delete(this.bucketKey(clientIP, pageID));
    }

    private bucketKey(clientIP: string, pageID: string): string {
        return `${clientIP.trim().toLowerCase()}|${NormalizeUUID(pageID)}`;
    }

    private activeTimestamps(key: string, nowMs: number): number[] {
        const cutoff = nowMs - this.windowMs;
        const existing = this.attemptsByKey.get(key);
        if (!existing) return [];
        const active = existing.filter((ts) => ts > cutoff);
        if (active.length === 0) {
            this.attemptsByKey.delete(key);
            return [];
        }
        if (active.length !== existing.length) {
            this.attemptsByKey.set(key, active);
        }
        return active;
    }

    private pruneExpired(nowMs: number): void {
        const cutoff = nowMs - this.windowMs;
        for (const [key, timestamps] of this.attemptsByKey.entries()) {
            const latest = timestamps[timestamps.length - 1];
            if (latest === undefined || latest <= cutoff) {
                this.attemptsByKey.delete(key);
            }
        }
    }
}
