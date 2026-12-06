import crypto from 'node:crypto';
import { LogError } from '@memberjunction/core';
import { SafeJSONParse } from '@memberjunction/global';
import type {
    ConnectedAccountProviderName,
    ConnectedAccountProviderSlug,
} from './UserConnectedAccountOAuthStore.js';

/** 10-minute authorization code flow lifetime per RFC 6749 best practices. */
export const FLOW_EXPIRATION_WINDOW_MS = 10 * 60 * 1000;
/** 600-second browser binding cookie lifetime aligned with {@link FLOW_EXPIRATION_WINDOW_MS}. */
export const COOKIE_EXPIRATION_SECONDS = 10 * 60;
/** 60-second lifetime for single-use popup launch-redirect tickets (M-1 cross-site SameSite=Lax cookie binding). */
export const LAUNCH_TICKET_TTL_MS = 60 * 1000;
/** 32 bytes (256 bits) of CSPRNG entropy for RFC 7636 PKCE `code_verifier`. */
export const PKCE_VERIFIER_BYTE_LENGTH = 32;
/** 24 bytes (192 bits) of CSPRNG entropy for single-use state nonces. */
export const STATE_NONCE_BYTE_LENGTH = 24;
/** 24 bytes (192 bits) of CSPRNG entropy for browser-binding cookies. */
export const BROWSER_BINDING_BYTE_LENGTH = 24;
/** 12-byte (96-bit) nonce size required by NIST SP 800-38D for AES-256-GCM. */
const AES_GCM_IV_BYTE_LENGTH = 12;
// ProtocolLimit: Minimum 256-bit (32-char) HMAC secret length for OAuth state signing.
export const MIN_HMAC_SECRET_LENGTH = 32;
// ProtocolLimit: 32-byte (256-bit) HKDF output length for HMAC-SHA256 signing and AES-256-GCM keys.
const DERIVED_KEY_LENGTH = 32;
const STATE_SIGNING_HKDF_INFO = 'mj-connected-account-state-v1';
const PKCE_BOX_HKDF_INFO = 'mj-connected-account-pkce-box-v1';
const LAUNCH_SIGNING_HKDF_INFO = 'mj-connected-account-launch-sig-v1';
const LAUNCH_BOX_HKDF_INFO = 'mj-connected-account-launch-box-v1';
const COOKIE_BINDING_HKDF_INFO = 'mj-connected-account-cbb-v1';
const COOKIE_BINDING_BOX_AAD = Buffer.from('mj-connected-account-cb-box-v1', 'utf8');

/** Maps each OAuth slug to its fixed HTTPS authorize origin and required path pattern. */
export function BuildSanitizedProviderAuthorizeRedirectUrl(
    slug: ConnectedAccountProviderSlug,
    rawUrl: string
): string | null {
    let literalOrigin: string;
    let requiredPathPattern: RegExp;
    switch (slug) {
        case 'microsoft365':
            literalOrigin = 'https://login.microsoftonline.com';
            requiredPathPattern = /^\/[a-zA-Z0-9._-]+\/oauth2\/v2\.0\/authorize$/;
            break;
        case 'google':
            literalOrigin = 'https://accounts.google.com';
            requiredPathPattern = /^\/o\/oauth2\/(?:v2\/auth|auth)$/;
            break;
        case 'slack':
            literalOrigin = 'https://slack.com';
            requiredPathPattern = /^\/oauth\/(?:v2\/)?authorize$/;
            break;
        case 'zoom':
            literalOrigin = 'https://zoom.us';
            requiredPathPattern = /^\/oauth\/authorize$/;
            break;
        default:
            return null;
    }
    try {
        const parsed = new URL(rawUrl);
        const expected = new URL(literalOrigin);
        if (
            parsed.protocol !== 'https:' ||
            parsed.username !== '' ||
            parsed.password !== '' ||
            (parsed.port !== '' && parsed.port !== '443') ||
            parsed.hostname.toLowerCase() !== expected.hostname ||
            !requiredPathPattern.test(parsed.pathname)
        ) {
            return null;
        }
        return `${literalOrigin}${parsed.pathname}${parsed.search}`;
    } catch {
        return null;
    }
}

/** Returns `true` when `rawUrl` parses to a non-loopback host (requiring a persistent HMAC secret, SF-4). */
export function IsNonLoopbackPublicUrl(rawUrl?: string | null): boolean {
    const candidate = (rawUrl ?? '').trim();
    if (!candidate) {
        return false;
    }
    try {
        const parsed = new URL(candidate);
        const host = parsed.hostname.toLowerCase();
        if (
            host === 'localhost' ||
            host === '127.0.0.1' ||
            host === '::1' ||
            host === '[::1]' ||
            host === '0.0.0.0' ||
            host.endsWith('.localhost')
        ) {
            return false;
        }
        return true;
    } catch {
        return true;
    }
}

/** Returns `true` when `NODE_ENV=production`, `MJ_MULTI_INSTANCE=true`, or `MJAPI_PUBLIC_URL` / `publicUrlOverride` is non-loopback. */
export function RequiresConfiguredOAuthStateSecret(publicUrlOverride?: string): boolean {
    if (process.env['NODE_ENV']?.trim().toLowerCase() === 'production') {
        return true;
    }
    if (process.env['MJ_MULTI_INSTANCE']?.trim().toLowerCase() === 'true') {
        return true;
    }
    const candidateUrl = (publicUrlOverride ?? process.env['MJAPI_PUBLIC_URL'] ?? '').trim();
    return IsNonLoopbackPublicUrl(candidateUrl);
}

interface SignedLaunchTicketPayload {
    userId: string;
    slug: ConnectedAccountProviderSlug;
    nonce: string;
    exp: number;
    authUrl: string;
    cbBox: string;
}

export interface VerifiedLaunchTicketPayload {
    readonly Ok: boolean;
    readonly UserId?: string;
    readonly Slug?: ConnectedAccountProviderSlug;
    readonly Nonce?: string;
    readonly ExpiresAtMs?: number;
    readonly AuthorizeUrl?: string;
    readonly BrowserBindingValue?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

interface SignedStatePayload {
    userId: string;
    provider: ConnectedAccountProviderName;
    slug: ConnectedAccountProviderSlug;
    nonce: string;
    exp: number;
    origin: string | null;
    pkceChallenge: string;
    pkceBox: string;
    cbh: string;
}

let ephemeralFallbackSecret: string | null = null;
let warnedEphemeralSecret = false;

/** Generates a cryptographic RFC 7636 PKCE `S256` verifier/challenge pair. */
export function GeneratePkcePair(): { CodeVerifier: string; CodeChallenge: string } {
    const pkceValue = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(pkceValue, 'utf8').digest('base64url');
    return { CodeVerifier: pkceValue, CodeChallenge: codeChallenge };
}

/** Generates a high-entropy CSPRNG browser-binding cookie value and its HKDF/AES-256-GCM sealed box (`cbh`). */
export function GenerateBrowserBindingNonce(
    hmacSecretOverride?: string,
    publicUrlOverride?: string
): { Nonce: string; Digest: string } {
    const rawValue = crypto.randomBytes(BROWSER_BINDING_BYTE_LENGTH).toString('base64url');
    const masterKey = ResolveStateHmacSecret(hmacSecretOverride, publicUrlOverride);
    const sealedBox = encryptAesGcmBox(masterKey, COOKIE_BINDING_HKDF_INFO, rawValue, COOKIE_BINDING_BOX_AAD);
    return { Nonce: rawValue, Digest: sealedBox };
}

/** Constant-time verification comparing `rawCookieValue` against the unsealed HKDF/AES-256-GCM browser-binding nonce. */
export function VerifyBrowserBindingNonce(
    rawCookieValue: string | null | undefined,
    expectedDigest: string,
    hmacSecretOverride?: string,
    publicUrlOverride?: string
): boolean {
    const trimmed = rawCookieValue?.trim() ?? '';
    if (!trimmed || !expectedDigest) {
        return false;
    }
    const masterKey = ResolveStateHmacSecret(hmacSecretOverride, publicUrlOverride);
    const unsealedNonce = decryptAesGcmBox(masterKey, COOKIE_BINDING_HKDF_INFO, expectedDigest, COOKIE_BINDING_BOX_AAD);
    if (!unsealedNonce) {
        return false;
    }
    const actualBuf = Buffer.from(trimmed, 'utf8');
    const expectedBuf = Buffer.from(unsealedNonce, 'utf8');
    return actualBuf.length === expectedBuf.length && crypto.timingSafeEqual(actualBuf, expectedBuf);
}

/**
 * Validates at startup/mount time that `MJ_OAUTH_STATE_HMAC_SECRET` is configured and meets
 * the minimum 256-bit length requirement whenever running in production, multi-instance mode,
 * or behind a non-loopback `MJAPI_PUBLIC_URL` (`SF-4`). Never shares `MJ_COMMS_HMAC_SECRET`.
 */
export function AssertOAuthStateSecretConfigured(publicUrlOverride?: string): void {
    const configured = process.env['MJ_OAUTH_STATE_HMAC_SECRET']?.trim();
    if (configured) {
        if (configured.length < MIN_HMAC_SECRET_LENGTH) {
            throw new Error(
                `MJ_OAUTH_STATE_HMAC_SECRET must be at least ${MIN_HMAC_SECRET_LENGTH} characters long.`
            );
        }
        return;
    }
    if (RequiresConfiguredOAuthStateSecret(publicUrlOverride)) {
        throw new Error(
            'MJ_OAUTH_STATE_HMAC_SECRET is required in production or non-localhost deployments for connected-account OAuth state signing.'
        );
    }
}

/** Resolves the OAuth state master key (strictly dedicated `MJ_OAUTH_STATE_HMAC_SECRET`, never shared). */
export function ResolveStateHmacSecret(overrideSecret?: string, publicUrlOverride?: string): string {
    const override = overrideSecret?.trim();
    if (override) {
        if (override.length < MIN_HMAC_SECRET_LENGTH) {
            throw new Error(
                `OAuth state HMAC secret must be at least ${MIN_HMAC_SECRET_LENGTH} characters long.`
            );
        }
        return override;
    }
    const configured = process.env['MJ_OAUTH_STATE_HMAC_SECRET']?.trim();
    if (configured) {
        if (configured.length < MIN_HMAC_SECRET_LENGTH) {
            throw new Error(
                `OAuth state HMAC secret must be at least ${MIN_HMAC_SECRET_LENGTH} characters long.`
            );
        }
        return configured;
    }
    if (RequiresConfiguredOAuthStateSecret(publicUrlOverride)) {
        throw new Error(
            'MJ_OAUTH_STATE_HMAC_SECRET is required in production or non-localhost deployments for OAuth state signing.'
        );
    }
    if (!ephemeralFallbackSecret) {
        ephemeralFallbackSecret = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('hex');
    }
    if (!warnedEphemeralSecret) {
        warnedEphemeralSecret = true;
        LogError(
            '[UserConnectedAccountOAuth] MJ_OAUTH_STATE_HMAC_SECRET is not set; using an ephemeral per-process fallback secret in localhost dev mode (single-instance dev only). Configure MJ_OAUTH_STATE_HMAC_SECRET in production.'
        );
    }
    return ephemeralFallbackSecret;
}

function deriveHkdfKey(masterKey: string, info: string): Buffer {
    return Buffer.from(crypto.hkdfSync('sha256', masterKey, Buffer.alloc(0), info, DERIVED_KEY_LENGTH));
}

function buildPkceAad(userId: string, provider: string, nonce: string, cbh: string): Buffer {
    return Buffer.from(`${userId}|${provider}|${nonce}|${cbh}`, 'utf8');
}

function encryptPkceBox(
    masterKey: string,
    pkceValue: string,
    aad: Buffer
): string {
    const key = deriveHkdfKey(masterKey, PKCE_BOX_HKDF_INFO);
    const iv = crypto.randomBytes(AES_GCM_IV_BYTE_LENGTH);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(pkceValue, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptAndVerifyPkceBox(
    masterKey: string,
    box: string,
    expectedChallenge: string,
    aad: Buffer
): string | null {
    const parts = box.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        return null;
    }
    try {
        const key = deriveHkdfKey(masterKey, PKCE_BOX_HKDF_INFO);
        const iv = Buffer.from(parts[0], 'base64url');
        const tag = Buffer.from(parts[1], 'base64url');
        const ciphertext = Buffer.from(parts[2], 'base64url');
        if (iv.length !== AES_GCM_IV_BYTE_LENGTH) {
            return null;
        }
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        const pkcePlain = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
        const actualChallenge = crypto.createHash('sha256').update(pkcePlain, 'utf8').digest('base64url');
        const actualBuf = Buffer.from(actualChallenge, 'utf8');
        const expectedBuf = Buffer.from(expectedChallenge, 'utf8');
        if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
            return null;
        }
        return pkcePlain;
    } catch {
        return null;
    }
}

/** Seals PKCE verifier with AES-256-GCM inside an HKDF/HMAC-SHA256 signed state token. */
export function SealSignedOAuthState(params: {
    HmacSecretOverride?: string;
    UserId: string;
    Provider: ConnectedAccountProviderName;
    Slug: ConnectedAccountProviderSlug;
    Nonce: string;
    ExpiresAtMs: number;
    Origin: string | null;
    PkceValue: string;
    PkceChallenge: string;
    BrowserBindingHash: string;
}): string {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const aad = buildPkceAad(params.UserId, params.Provider, params.Nonce, params.BrowserBindingHash);
    const pkceBox = encryptPkceBox(masterKey, params.PkceValue, aad);
    const payload: SignedStatePayload = {
        userId: params.UserId,
        provider: params.Provider,
        slug: params.Slug,
        nonce: params.Nonce,
        exp: params.ExpiresAtMs,
        origin: params.Origin,
        pkceChallenge: params.PkceChallenge,
        pkceBox,
        cbh: params.BrowserBindingHash,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signingKey = deriveHkdfKey(masterKey, STATE_SIGNING_HKDF_INFO);
    const mac = crypto.createHmac('sha256', signingKey).update(encoded, 'utf8').digest('base64url');
    return `${encoded}.${mac}`;
}

export interface VerifiedStatePayload {
    readonly Ok: boolean;
    readonly UserId?: string;
    readonly Provider?: ConnectedAccountProviderName;
    readonly Slug?: ConnectedAccountProviderSlug;
    readonly Nonce?: string;
    readonly ExpiresAtMs?: number;
    readonly Origin: string | null;
    readonly PkceChallenge?: string;
    readonly CodeVerifier?: string;
    readonly BrowserBindingHash?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Verifies HMAC signature, provider binding, expiration, and opens the AES-256-GCM PKCE box statelessly. */
export function OpenAndVerifySignedOAuthState(params: {
    HmacSecretOverride?: string;
    RawState: string;
    ExpectedProvider: ConnectedAccountProviderName;
    ExpectedSlug: ConnectedAccountProviderSlug;
    NowMs: number;
}): VerifiedStatePayload {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const parts = (params.RawState ?? '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return {
            Ok: false,
            Origin: null,
            ErrorCode: 'invalid_state',
            ErrorMessage: 'Malformed OAuth state parameter.',
        };
    }

    const [encoded, providedSig] = parts;
    const signingKey = deriveHkdfKey(masterKey, STATE_SIGNING_HKDF_INFO);
    const expectedSig = crypto.createHmac('sha256', signingKey).update(encoded, 'utf8').digest('base64url');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        return {
            Ok: false,
            Origin: null,
            ErrorCode: 'invalid_state_signature',
            ErrorMessage: 'OAuth state signature verification failed.',
        };
    }

    const decodedJson = Buffer.from(encoded, 'base64url').toString('utf8');
    const payload = SafeJSONParse<SignedStatePayload>(decodedJson);
    if (
        !payload ||
        !payload.nonce ||
        !payload.userId ||
        !payload.provider ||
        !payload.pkceChallenge ||
        !payload.pkceBox ||
        !payload.cbh
    ) {
        return {
            Ok: false,
            Origin: null,
            ErrorCode: 'invalid_state_payload',
            ErrorMessage: 'OAuth state payload is invalid.',
        };
    }

    if (payload.provider !== params.ExpectedProvider || payload.slug !== params.ExpectedSlug) {
        return {
            Ok: false,
            Origin: payload.origin ?? null,
            Nonce: payload.nonce,
            ErrorCode: 'provider_mismatch',
            ErrorMessage: 'OAuth state provider does not match callback route.',
        };
    }

    if (typeof payload.exp !== 'number' || payload.exp <= params.NowMs) {
        return {
            Ok: false,
            Origin: payload.origin ?? null,
            Nonce: payload.nonce,
            ErrorCode: 'state_expired',
            ErrorMessage: 'OAuth authorization session has expired. Please try connecting again.',
        };
    }

    const aad = buildPkceAad(payload.userId, payload.provider, payload.nonce, payload.cbh);
    const verifier = decryptAndVerifyPkceBox(masterKey, payload.pkceBox, payload.pkceChallenge, aad);
    if (!verifier) {
        return {
            Ok: false,
            Origin: payload.origin ?? null,
            Nonce: payload.nonce,
            ErrorCode: 'invalid_state_signature',
            ErrorMessage: 'OAuth PKCE state verification failed.',
        };
    }

    return {
        Ok: true,
        UserId: payload.userId,
        Provider: payload.provider,
        Slug: payload.slug,
        Nonce: payload.nonce,
        ExpiresAtMs: payload.exp,
        Origin: payload.origin ?? null,
        PkceChallenge: payload.pkceChallenge,
        CodeVerifier: verifier,
        BrowserBindingHash: payload.cbh,
    };
}

function encryptAesGcmBox(masterKey: string, info: string, plaintext: string, aad: Buffer): string {
    const key = deriveHkdfKey(masterKey, info);
    const iv = crypto.randomBytes(AES_GCM_IV_BYTE_LENGTH);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

function decryptAesGcmBox(masterKey: string, info: string, box: string, aad: Buffer): string | null {
    const parts = box.split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        return null;
    }
    try {
        const key = deriveHkdfKey(masterKey, info);
        const iv = Buffer.from(parts[0], 'base64url');
        const tag = Buffer.from(parts[1], 'base64url');
        const ciphertext = Buffer.from(parts[2], 'base64url');
        if (iv.length !== AES_GCM_IV_BYTE_LENGTH) {
            return null;
        }
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
}

/** Seals a short-lived single-use top-level navigation ticket carrying the encrypted `mj_oauth_cb` value (`M-1`). */
export function SealSignedLaunchTicket(params: {
    HmacSecretOverride?: string;
    UserId: string;
    Slug: ConnectedAccountProviderSlug;
    Nonce: string;
    ExpiresAtMs: number;
    AuthorizeUrl: string;
    BrowserBindingValue: string;
}): string {
    const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(params.Slug, params.AuthorizeUrl);
    if (!sanitizedAuthorizeUrl) {
        throw new Error('Unsafe OAuth authorization target URL for launch ticket.');
    }
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const aad = Buffer.from(`${params.UserId}|${params.Slug}|${params.Nonce}|${sanitizedAuthorizeUrl}`, 'utf8');
    const cbBox = encryptAesGcmBox(masterKey, LAUNCH_BOX_HKDF_INFO, params.BrowserBindingValue, aad);
    const payload: SignedLaunchTicketPayload = {
        userId: params.UserId,
        slug: params.Slug,
        nonce: params.Nonce,
        exp: params.ExpiresAtMs,
        authUrl: sanitizedAuthorizeUrl,
        cbBox,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signingKey = deriveHkdfKey(masterKey, LAUNCH_SIGNING_HKDF_INFO);
    const mac = crypto.createHmac('sha256', signingKey).update(encoded, 'utf8').digest('base64url');
    return `${encoded}.${mac}`;
}

/** Verifies HMAC signature, expiration, slug, allowed OAuth host, and decrypts the AES-256-GCM cookie binding box (`M-1`). */
export function OpenAndVerifySignedLaunchTicket(params: {
    HmacSecretOverride?: string;
    RawTicket: string;
    ExpectedSlug: ConnectedAccountProviderSlug;
    NowMs: number;
}): VerifiedLaunchTicketPayload {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const parts = (params.RawTicket ?? '').split('.');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Malformed OAuth launch ticket.' };
    }
    const [encoded, providedSig] = parts;
    const signingKey = deriveHkdfKey(masterKey, LAUNCH_SIGNING_HKDF_INFO);
    const expectedSig = crypto.createHmac('sha256', signingKey).update(encoded, 'utf8').digest('base64url');
    const providedBuf = Buffer.from(providedSig, 'utf8');
    const expectedBuf = Buffer.from(expectedSig, 'utf8');
    if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Invalid OAuth launch ticket signature.' };
    }

    const decoded = Buffer.from(encoded, 'base64url').toString('utf8');
    const payload = SafeJSONParse<SignedLaunchTicketPayload>(decoded);
    if (!payload || !payload.userId || !payload.slug || !payload.nonce || !payload.authUrl || !payload.cbBox) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Invalid OAuth launch ticket payload.' };
    }
    if (payload.slug !== params.ExpectedSlug) {
        return { Ok: false, ErrorCode: 'provider_mismatch', ErrorMessage: 'OAuth launch ticket provider mismatch.' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= params.NowMs) {
        return { Ok: false, ErrorCode: 'ticket_expired', ErrorMessage: 'OAuth launch ticket expired. Please try connecting again.' };
    }
    const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(params.ExpectedSlug, payload.authUrl);
    if (!sanitizedAuthorizeUrl) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Untrusted OAuth launch target host.' };
    }
    const aad = Buffer.from(`${payload.userId}|${payload.slug}|${payload.nonce}|${sanitizedAuthorizeUrl}`, 'utf8');
    const cbValue = decryptAesGcmBox(masterKey, LAUNCH_BOX_HKDF_INFO, payload.cbBox, aad);
    if (!cbValue) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Failed to decrypt OAuth launch ticket.' };
    }
    return {
        Ok: true,
        UserId: payload.userId,
        Slug: payload.slug,
        Nonce: payload.nonce,
        ExpiresAtMs: payload.exp,
        AuthorizeUrl: sanitizedAuthorizeUrl,
        BrowserBindingValue: cbValue,
    };
}
