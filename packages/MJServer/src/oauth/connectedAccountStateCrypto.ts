import crypto from 'node:crypto';
import { LogError } from '@memberjunction/core';
import { ValidateConnectedAccountOAuthUrl } from '@memberjunction/core-entities';
import { SafeJSONParse, TrimTrailingSlashes, UUIDsEqual } from '@memberjunction/global';
import type { ConnectedAccountTypeDescriptor, PendingPkceEntry } from './connectedAccountCatalog.js';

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
/** Maximum character length for an OAuth authorize redirect URL including sealed state & PKCE params. */
const MAX_BUILT_AUTHORIZE_URL_LENGTH = 4096;
// ResourceGuard: Per-user active pending flow cap preventing single-user state flood without evicting other users.
export const MAX_PENDING_FLOWS_PER_USER = 10;
// ResourceGuard: Global in-memory pending state ceiling preventing heap exhaustion under distributed floods.
export const MAX_PENDING_OAUTH_FLOWS = 10_000;
/** 12-byte (96-bit) nonce size required by NIST SP 800-38D for AES-256-GCM. */
const AES_GCM_IV_BYTE_LENGTH = 12;
/** Full 16-byte (128-bit) GCM authentication tag size; reject Node's shorter default tags. */
const AES_GCM_TAG_BYTE_LENGTH = 16;
// ProtocolLimit: Minimum 256-bit (32-char) HMAC secret length for OAuth state signing.
export const MIN_HMAC_SECRET_LENGTH = 32;
// ProtocolLimit: 32-byte (256-bit) HKDF output length for HMAC-SHA256 signing and AES-256-GCM keys.
const DERIVED_KEY_LENGTH = 32;
const STATE_SIGNING_HKDF_INFO = 'mj-connected-account-state-v1';
const PKCE_BOX_HKDF_INFO = 'mj-connected-account-pkce-box-v1';
const SCOPE_BOX_HKDF_INFO = 'mj-connected-account-scope-box-v1';
const LAUNCH_BOX_HKDF_INFO = 'mj-connected-account-launch-box-v1';
const LAUNCH_TICKET_BOX_AAD = Buffer.from('mj-connected-account-launch-ticket-v2', 'utf8');
const COOKIE_BINDING_HKDF_INFO = 'mj-connected-account-cbb-v1';
const COOKIE_BINDING_BOX_AAD = Buffer.from('mj-connected-account-cb-box-v1', 'utf8');

const NO_PKCE_SEALED_SENTINEL = '__NO_PKCE__';

function escapeRegexLiteral(raw: string): string {
    return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Reconstructs a safe HTTPS authorization redirect target strictly from trusted origin/path metadata
 * (compile-time switch for built-in providers; server-DB `OAuthConfig.authorizeUrl` template for custom
 * metadata-driven account types), rejecting any host, scheme, userinfo, non-443 port, or path mismatch.
 */
export function BuildSanitizedProviderAuthorizeRedirectUrl(
    slugOrCode: string,
    rawUrl: string,
    expectedAuthorizeTemplate?: string | null
): string | null {
    const normalizedCode = slugOrCode.trim().toLowerCase();
    let trustedOrigin: string;
    let requiredPathPattern: RegExp;

    switch (normalizedCode) {
        case 'microsoft365':
            trustedOrigin = 'https://login.microsoftonline.com';
            requiredPathPattern = /^\/[a-zA-Z0-9._-]+\/oauth2\/v2\.0\/authorize$/;
            break;
        case 'google':
            trustedOrigin = 'https://accounts.google.com';
            requiredPathPattern = /^\/o\/oauth2\/(?:v2\/auth|auth)$/;
            break;
        case 'slack':
            trustedOrigin = 'https://slack.com';
            requiredPathPattern = /^\/oauth\/(?:v2\/)?authorize$/;
            break;
        case 'zoom':
            trustedOrigin = 'https://zoom.us';
            requiredPathPattern = /^\/oauth\/authorize$/;
            break;
        default: {
            const template = expectedAuthorizeTemplate?.trim();
            if (!template || ValidateConnectedAccountOAuthUrl(template, 'authorizeUrl') !== null) {
                return null;
            }
            let expectedParsed: URL;
            try {
                expectedParsed = new URL(template.replace(/\{tenantId\}/g, 'tenant-placeholder'));
            } catch {
                return null;
            }
            if (ValidateConnectedAccountOAuthUrl(expectedParsed.toString(), 'authorizeUrl') !== null) {
                return null;
            }
            trustedOrigin = expectedParsed.origin;
            const pathSegments = template.replace(expectedParsed.origin, '').split('?')[0] ?? '/';
            const patternSource = `^${pathSegments
                .split(/(\{tenantId\})/g)
                .map((part) => (part === '{tenantId}' ? '[a-zA-Z0-9._-]+' : escapeRegexLiteral(part)))
                .join('')}$`;
            requiredPathPattern = new RegExp(patternSource);
            break;
        }
    }

    try {
        const parsed = new URL(rawUrl);
        const expected = new URL(trustedOrigin);
        if (
            rawUrl.length > MAX_BUILT_AUTHORIZE_URL_LENGTH ||
            parsed.protocol !== 'https:' ||
            parsed.username !== '' ||
            parsed.password !== '' ||
            (parsed.port !== '' && parsed.port !== '443') ||
            parsed.hostname.toLowerCase() !== expected.hostname.toLowerCase() ||
            !requiredPathPattern.test(parsed.pathname) ||
            ValidateConnectedAccountOAuthUrl(`${trustedOrigin}${parsed.pathname}`, 'authorizeUrl') !== null
        ) {
            return null;
        }
        return `${trustedOrigin}${parsed.pathname}${parsed.search}`;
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
    slug: string;
    nonce: string;
    exp: number;
    authUrl: string;
    cb: string;
}

export interface VerifiedLaunchTicketPayload {
    readonly Ok: boolean;
    readonly UserId?: string;
    readonly Slug?: string;
    readonly Nonce?: string;
    readonly ExpiresAtMs?: number;
    readonly AuthorizeUrl?: string;
    readonly BrowserBindingValue?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

interface SignedStatePayload {
    userId: string;
    typeId?: string | null;
    provider: string;
    slug: string;
    nonce: string;
    exp: number;
    origin: string | null;
    label?: string | null;
    accountId?: string | null;
    /** Presence marker binding a companion AES-256-GCM scope box segment so it cannot be stripped or injected. */
    sc?: boolean;
    /** When true, caller explicitly selected the full scope set (replace GrantedScopes instead of merging old ones). */
    sr?: boolean;
    pkceChallenge: string | null;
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
    return encryptAesGcmBox(masterKey, PKCE_BOX_HKDF_INFO, pkceValue, aad);
}

function decryptAndVerifyPkceBox(
    masterKey: string,
    box: string,
    expectedChallenge: string | null,
    aad: Buffer
): { Ok: boolean; CodeVerifier: string | null } {
    const pkcePlain = decryptAesGcmBox(masterKey, PKCE_BOX_HKDF_INFO, box, aad);
    if (!pkcePlain) {
        return { Ok: false, CodeVerifier: null };
    }
    if (expectedChallenge === null) {
        return pkcePlain === NO_PKCE_SEALED_SENTINEL ? { Ok: true, CodeVerifier: null } : { Ok: false, CodeVerifier: null };
    }
    const actualChallenge = crypto.createHash('sha256').update(pkcePlain, 'utf8').digest('base64url');
    const actualBuf = Buffer.from(actualChallenge, 'utf8');
    const expectedBuf = Buffer.from(expectedChallenge, 'utf8');
    if (actualBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(actualBuf, expectedBuf)) {
        return { Ok: false, CodeVerifier: null };
    }
    return { Ok: true, CodeVerifier: pkcePlain };
}

/** Seals PKCE verifier with AES-256-GCM inside an HKDF/HMAC-SHA256 signed state token. */
export function SealSignedOAuthState(params: {
    HmacSecretOverride?: string;
    UserId: string;
    TypeId?: string | null;
    Provider: string;
    Slug: string;
    Nonce: string;
    ExpiresAtMs: number;
    Origin: string | null;
    Label?: string | null;
    AccountId?: string | null;
    RequestedScopes?: string | null;
    ExplicitScopeReplace?: boolean;
    PkceValue: string | null;
    PkceChallenge: string | null;
    BrowserBindingHash: string;
}): string {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const aad = buildPkceAad(params.UserId, params.Provider, params.Nonce, params.BrowserBindingHash);
    const sealedSecret = params.PkceValue ?? NO_PKCE_SEALED_SENTINEL;
    const pkceBox = encryptPkceBox(masterKey, sealedSecret, aad);
    const hasSealedScopes = typeof params.RequestedScopes === 'string' && params.RequestedScopes.length > 0;
    const payload: SignedStatePayload = {
        userId: params.UserId,
        ...(params.TypeId !== undefined ? { typeId: params.TypeId } : {}),
        provider: params.Provider,
        slug: params.Slug,
        nonce: params.Nonce,
        exp: params.ExpiresAtMs,
        origin: params.Origin,
        ...(params.Label !== undefined ? { label: params.Label } : {}),
        ...(params.AccountId !== undefined ? { accountId: params.AccountId } : {}),
        ...(hasSealedScopes ? { sc: true } : {}),
        ...(params.ExplicitScopeReplace ? { sr: true } : {}),
        pkceChallenge: params.PkceChallenge,
        pkceBox,
        cbh: params.BrowserBindingHash,
    };
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const signingKey = deriveHkdfKey(masterKey, STATE_SIGNING_HKDF_INFO);
    const mac = crypto.createHmac('sha256', signingKey).update(encoded, 'utf8').digest('base64url');
    if (!hasSealedScopes || !params.RequestedScopes) {
        return `${encoded}.${mac}`;
    }
    const scopeAad = Buffer.from(
        `${params.UserId}|${params.Provider}|${params.Nonce}|${params.BrowserBindingHash}|${mac}`,
        'utf8'
    );
    const scopeBox = encryptAesGcmBox(masterKey, SCOPE_BOX_HKDF_INFO, params.RequestedScopes, scopeAad);
    const encodedScopeBox = Buffer.from(scopeBox, 'utf8').toString('base64url');
    return `${encoded}.${mac}.${encodedScopeBox}`;
}

export interface VerifiedStatePayload {
    readonly Ok: boolean;
    readonly UserId?: string;
    readonly TypeId?: string | null;
    readonly Provider?: string;
    readonly Slug?: string;
    readonly Nonce?: string;
    readonly ExpiresAtMs?: number;
    readonly Origin: string | null;
    readonly Label?: string | null;
    readonly AccountId?: string | null;
    readonly RequestedScopes?: string | null;
    readonly ExplicitScopeReplace?: boolean;
    readonly PkceChallenge?: string | null;
    readonly CodeVerifier?: string | null;
    readonly BrowserBindingHash?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Verifies HMAC signature, provider/type binding, expiration, and opens the AES-256-GCM PKCE box statelessly. */
export function OpenAndVerifySignedOAuthState(params: {
    HmacSecretOverride?: string;
    RawState: string;
    ExpectedTypeId?: string | null;
    ExpectedProvider: string;
    ExpectedSlug: string;
    NowMs: number;
}): VerifiedStatePayload {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const parts = (params.RawState ?? '').split('.');
    if (
        (parts.length !== 2 && parts.length !== 3) ||
        !parts[0] ||
        !parts[1] ||
        (parts.length === 3 && !parts[2])
    ) {
        return {
            Ok: false,
            Origin: null,
            ErrorCode: 'invalid_state',
            ErrorMessage: 'Malformed OAuth state parameter.',
        };
    }

    const encoded = parts[0];
    const providedSig = parts[1];
    const encodedScopeBox = parts.length === 3 ? parts[2] : null;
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
        payload.pkceChallenge === undefined ||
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

    const typeIdMismatch = Boolean(
        params.ExpectedTypeId && payload.typeId && !UUIDsEqual(payload.typeId, params.ExpectedTypeId)
    );
    if (
        typeIdMismatch ||
        payload.provider !== params.ExpectedProvider ||
        payload.slug.toLowerCase() !== params.ExpectedSlug.toLowerCase()
    ) {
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
    const verifiedBox = decryptAndVerifyPkceBox(masterKey, payload.pkceBox, payload.pkceChallenge, aad);
    if (!verifiedBox.Ok) {
        return {
            Ok: false,
            Origin: payload.origin ?? null,
            Nonce: payload.nonce,
            ErrorCode: 'invalid_state_signature',
            ErrorMessage: 'OAuth PKCE state verification failed.',
        };
    }

    const expectScopeBox = payload.sc === true;
    if (expectScopeBox !== Boolean(encodedScopeBox)) {
        return {
            Ok: false,
            Origin: payload.origin ?? null,
            Nonce: payload.nonce,
            ErrorCode: 'invalid_state_signature',
            ErrorMessage: 'OAuth scope state binding mismatch.',
        };
    }

    let decryptedRequestedScopes: string | null = null;
    if (encodedScopeBox) {
        const rawScopeBox = Buffer.from(encodedScopeBox, 'base64url').toString('utf8');
        const scopeAad = Buffer.from(
            `${payload.userId}|${payload.provider}|${payload.nonce}|${payload.cbh}|${providedSig}`,
            'utf8'
        );
        const openedScopes = decryptAesGcmBox(masterKey, SCOPE_BOX_HKDF_INFO, rawScopeBox, scopeAad);
        if (!openedScopes) {
            return {
                Ok: false,
                Origin: payload.origin ?? null,
                Nonce: payload.nonce,
                ErrorCode: 'invalid_state_signature',
                ErrorMessage: 'OAuth scope state verification failed.',
            };
        }
        decryptedRequestedScopes = openedScopes;
    }

    return {
        Ok: true,
        UserId: payload.userId,
        TypeId: payload.typeId ?? null,
        Provider: payload.provider,
        Slug: payload.slug,
        Nonce: payload.nonce,
        ExpiresAtMs: payload.exp,
        Origin: payload.origin ?? null,
        Label: payload.label ?? null,
        AccountId: payload.accountId ?? null,
        RequestedScopes: decryptedRequestedScopes,
        ExplicitScopeReplace: payload.sr === true,
        PkceChallenge: payload.pkceChallenge,
        CodeVerifier: verifiedBox.CodeVerifier,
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
        if (iv.length !== AES_GCM_IV_BYTE_LENGTH || tag.length !== AES_GCM_TAG_BYTE_LENGTH) {
            return null;
        }
        const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv, {
            authTagLength: AES_GCM_TAG_BYTE_LENGTH,
        });
        decipher.setAAD(aad);
        decipher.setAuthTag(tag);
        return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
    } catch {
        return null;
    }
}

/** Seals a short-lived single-use top-level navigation ticket in an HKDF/AES-256-GCM AEAD box (`M-1`). */
export function SealSignedLaunchTicket(params: {
    HmacSecretOverride?: string;
    UserId: string;
    Slug: string;
    Nonce: string;
    ExpiresAtMs: number;
    AuthorizeUrl: string;
    ExpectedAuthorizeTemplate?: string | null;
    BrowserBindingValue: string;
}): string {
    const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(
        params.Slug,
        params.AuthorizeUrl,
        params.ExpectedAuthorizeTemplate
    );
    if (!sanitizedAuthorizeUrl) {
        throw new Error('Unsafe OAuth authorization target URL for launch ticket.');
    }
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const payload: SignedLaunchTicketPayload = {
        userId: params.UserId,
        slug: params.Slug,
        nonce: params.Nonce,
        exp: params.ExpiresAtMs,
        authUrl: sanitizedAuthorizeUrl,
        cb: params.BrowserBindingValue,
    };
    return encryptAesGcmBox(masterKey, LAUNCH_BOX_HKDF_INFO, JSON.stringify(payload), LAUNCH_TICKET_BOX_AAD);
}

/** Verifies AES-256-GCM integrity/16-byte tag, expiration, slug, and allowed OAuth host on launch ticket (`M-1`). */
export function OpenAndVerifySignedLaunchTicket(params: {
    HmacSecretOverride?: string;
    RawTicket: string;
    ExpectedSlug: string;
    ExpectedAuthorizeTemplate?: string | null;
    NowMs: number;
}): VerifiedLaunchTicketPayload {
    const masterKey = ResolveStateHmacSecret(params.HmacSecretOverride);
    const decoded = decryptAesGcmBox(masterKey, LAUNCH_BOX_HKDF_INFO, (params.RawTicket ?? '').trim(), LAUNCH_TICKET_BOX_AAD);
    if (!decoded) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Invalid OAuth launch ticket signature.' };
    }

    const payload = SafeJSONParse<SignedLaunchTicketPayload>(decoded);
    if (!payload || !payload.userId || !payload.slug || !payload.nonce || !payload.authUrl || !payload.cb) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Invalid OAuth launch ticket payload.' };
    }
    if (payload.slug.toLowerCase() !== params.ExpectedSlug.toLowerCase()) {
        return { Ok: false, ErrorCode: 'provider_mismatch', ErrorMessage: 'OAuth launch ticket provider mismatch.' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= params.NowMs) {
        return { Ok: false, ErrorCode: 'ticket_expired', ErrorMessage: 'OAuth launch ticket expired. Please try connecting again.' };
    }
    const sanitizedAuthorizeUrl = BuildSanitizedProviderAuthorizeRedirectUrl(
        params.ExpectedSlug,
        payload.authUrl,
        params.ExpectedAuthorizeTemplate
    );
    if (!sanitizedAuthorizeUrl) {
        return { Ok: false, ErrorCode: 'invalid_ticket', ErrorMessage: 'Untrusted OAuth launch target host.' };
    }
    return {
        Ok: true,
        UserId: payload.userId,
        Slug: payload.slug,
        Nonce: payload.nonce,
        ExpiresAtMs: payload.exp,
        AuthorizeUrl: sanitizedAuthorizeUrl,
        BrowserBindingValue: payload.cb,
    };
}

/** Constructs the first-party `/start-redirect?ticket=...` launch URL derived from the callback redirect URI. */
export function BuildStartRedirectUrl(callbackRedirectUri: string, ticket: string): string {
    const url = new URL(callbackRedirectUri);
    const replaced = url.pathname.replace(/\/callback\/?$/i, '/start-redirect');
    url.pathname = replaced === url.pathname ? `${TrimTrailingSlashes(url.pathname)}/start-redirect` : replaced;
    url.search = '';
    url.hash = '';
    url.searchParams.set('ticket', ticket);
    return url.toString();
}

/** Evicts expired entries across pending flows, consumed state nonces, and consumed launch tickets. */
export function EvictExpiredOAuthEntries(
    nowMs: number,
    pendingFlows: Map<string, PendingPkceEntry>,
    consumedNonces: Map<string, number>,
    consumedLaunchTickets: Map<string, number>
): void {
    for (const [nonce, entry] of pendingFlows.entries()) {
        if (entry.ExpiresAtMs <= nowMs) {
            pendingFlows.delete(nonce);
        }
    }
    for (const [nonce, expMs] of consumedNonces.entries()) {
        if (expMs <= nowMs) {
            consumedNonces.delete(nonce);
        }
    }
    for (const [ticketNonce, expMs] of consumedLaunchTickets.entries()) {
        if (expMs <= nowMs) {
            consumedLaunchTickets.delete(ticketNonce);
        }
    }
}

/** Stores a pending flow while enforcing per-user eviction and global memory capacity ceiling. */
export function StoreBoundedPendingFlow(
    pendingFlows: Map<string, PendingPkceEntry>,
    nonce: string,
    entry: PendingPkceEntry,
    onCapacityExceeded: () => never
): void {
    const userEntries: string[] = [];
    for (const [existingNonce, existing] of pendingFlows.entries()) {
        if (UUIDsEqual(existing.UserId, entry.UserId)) {
            userEntries.push(existingNonce);
        }
    }
    while (userEntries.length >= MAX_PENDING_FLOWS_PER_USER) {
        const oldestForUser = userEntries.shift();
        if (oldestForUser) {
            pendingFlows.delete(oldestForUser);
        }
    }
    if (pendingFlows.size >= MAX_PENDING_OAUTH_FLOWS) {
        onCapacityExceeded();
    }
    pendingFlows.set(nonce, entry);
}

/** Inspects and verifies signed OAuth state against replay caches and optional local pending flow context. */
export function InspectPendingOAuthState(params: {
    HmacSecretOverride?: string;
    RawState: string;
    ExpectedType: ConnectedAccountTypeDescriptor;
    NowMs: number;
    PendingFlows: Map<string, PendingPkceEntry>;
    ConsumedNonces: Map<string, number>;
}): {
    Ok: boolean;
    Nonce?: string;
    UserId?: string;
    Label?: string | null;
    AccountId?: string | null;
    RequestedScopes?: string | null;
    ExplicitScopeReplace?: boolean;
    CodeVerifier?: string | null;
    ExpiresAtMs?: number;
    BrowserBindingHash?: string;
    Origin: string | null;
    ErrorCode?: string;
    ErrorMessage?: string;
} {
    const verified = OpenAndVerifySignedOAuthState({
        HmacSecretOverride: params.HmacSecretOverride,
        RawState: params.RawState,
        ExpectedTypeId: params.ExpectedType.ID,
        ExpectedProvider: params.ExpectedType.Name,
        ExpectedSlug: params.ExpectedType.Code,
        NowMs: params.NowMs,
    });
    if (!verified.Ok || !verified.Nonce || !verified.UserId || !verified.BrowserBindingHash) {
        if (verified.Nonce && verified.ErrorCode === 'state_expired') {
            params.PendingFlows.delete(verified.Nonce);
        }
        return {
            Ok: false,
            Origin: verified.Origin,
            ErrorCode: verified.ErrorCode,
            ErrorMessage: verified.ErrorMessage,
        };
    }

    if (params.ConsumedNonces.has(verified.Nonce)) {
        return {
            Ok: false,
            Origin: verified.Origin,
            ErrorCode: 'state_replayed_or_unknown',
            ErrorMessage: 'OAuth authorization state was already used or is unknown.',
        };
    }

    const localPending = params.PendingFlows.get(verified.Nonce);
    if (localPending) {
        const chalMatch =
            localPending.CodeChallenge === null && verified.PkceChallenge === null
                ? true
                : typeof localPending.CodeChallenge === 'string' &&
                  typeof verified.PkceChallenge === 'string' &&
                  Buffer.byteLength(localPending.CodeChallenge, 'utf8') ===
                      Buffer.byteLength(verified.PkceChallenge, 'utf8') &&
                  crypto.timingSafeEqual(
                      Buffer.from(localPending.CodeChallenge, 'utf8'),
                      Buffer.from(verified.PkceChallenge, 'utf8')
                  );
        if (
            localPending.ExpiresAtMs <= params.NowMs ||
            !UUIDsEqual(localPending.UserId, verified.UserId) ||
            !UUIDsEqual(localPending.TypeId, params.ExpectedType.ID) ||
            localPending.Origin !== verified.Origin ||
            !chalMatch
        ) {
            return {
                Ok: false,
                Origin: localPending.Origin,
                ErrorCode: 'state_context_mismatch',
                ErrorMessage: 'OAuth state context mismatch.',
            };
        }
    }

    return {
        Ok: true,
        Nonce: verified.Nonce,
        UserId: verified.UserId,
        Label: verified.Label ?? localPending?.Label ?? null,
        AccountId: verified.AccountId ?? localPending?.AccountId ?? null,
        RequestedScopes: verified.RequestedScopes ?? localPending?.RequestedScopes ?? null,
        ExplicitScopeReplace: Boolean(verified.ExplicitScopeReplace ?? localPending?.ExplicitScopeReplace),
        CodeVerifier: verified.CodeVerifier ?? null,
        ExpiresAtMs: verified.ExpiresAtMs,
        BrowserBindingHash: verified.BrowserBindingHash,
        Origin: verified.Origin,
    };
}
