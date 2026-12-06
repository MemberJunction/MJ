import crypto from 'node:crypto';
import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    FORBIDDEN_PROTOTYPE_KEYS,
    RESERVED_OAUTH_AUTHORIZE_PARAMS,
    ValidateConnectedAccountEnvPrefix,
    ValidateConnectedAccountOAuthUrl,
    ValidateConnectedAccountTenantId,
} from '@memberjunction/core-entities';
import type { VerifiedOAuthProfile } from './UserConnectedAccountOAuthStore.js';

/** 32 bytes (256 bits) of CSPRNG entropy for PKCE code_verifier per RFC 7636 §4.1. */
const PKCE_VERIFIER_BYTE_LENGTH = 32;
/** Maximum character length permitted for any single user-supplied API key / PAT form input field. */
const MAX_SECRET_FIELD_LENGTH = 4096;
/** Milliseconds per second for converting OAuth `expires_in` response values into timestamps. */
const MS_PER_SECOND = 1000;
/** Basic structural email check for user-supplied email fields in `FieldSchemaJSON`. */
const BASIC_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type OAuthJsonObject = Record<string, unknown>;

/** Typed HTTP error carrying explicit status & machine code so routes never match error-message substrings. */
export class ConnectedAccountOAuthError extends Error {
    public readonly HttpStatus: number;
    public readonly ErrorCode: string;

    constructor(httpStatus: number, errorCode: string, message: string) {
        super(message);
        this.name = 'ConnectedAccountOAuthError';
        this.HttpStatus = httpStatus;
        this.ErrorCode = errorCode;
    }
}

/** Generates a cryptographic RFC 7636 PKCE `S256` verifier/challenge pair. */
export function GeneratePkcePair(): { CodeVerifier: string; CodeChallenge: string } {
    const codeVerifier = crypto.randomBytes(PKCE_VERIFIER_BYTE_LENGTH).toString('base64url');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');
    return { CodeVerifier: codeVerifier, CodeChallenge: codeChallenge };
}

/** Returns true when the given account type uses an OAuth2 authorization-code flow. */
export function IsOAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'OAuth2 PKCE' || authFlow === 'OAuth2';
}

/** Returns true when the given account type collects user-supplied API keys or personal access tokens. */
export function IsSecretFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'API Key' || authFlow === 'Personal Access Token';
}

/** Reads a dotted (or `+`-concatenated) string path from a JSON response object without walking `Object.prototype`. */
export function ReadNestedString(source: OAuthJsonObject | null | undefined, dottedPath: string): string | null {
    if (!source || !dottedPath) {
        return null;
    }
    if (dottedPath.includes('+')) {
        const joined = dottedPath
            .split('+')
            .map((part) => ReadNestedString(source, part.trim()))
            .filter((val): val is string => Boolean(val))
            .join(' ')
            .trim();
        return joined || null;
    }
    let current: unknown = source;
    for (const segment of dottedPath.split('.')) {
        if (
            !segment ||
            FORBIDDEN_PROTOTYPE_KEYS.has(segment) ||
            !current ||
            typeof current !== 'object' ||
            Array.isArray(current) ||
            !Object.prototype.hasOwnProperty.call(current, segment)
        ) {
            return null;
        }
        current = (current as OAuthJsonObject)[segment];
    }
    if (typeof current === 'string') {
        const trimmed = current.trim();
        return trimmed.length > 0 ? trimmed : null;
    }
    if (typeof current === 'number' && Number.isFinite(current)) {
        return String(current);
    }
    return null;
}

/** Reads the first non-empty string value from an ordered candidate list across primary & secondary JSON objects. */
export function ReadFirstMappedValue(
    candidates: readonly string[] | undefined,
    primary: OAuthJsonObject | null,
    secondary: OAuthJsonObject | null
): string | null {
    if (!candidates || candidates.length === 0) {
        return null;
    }
    for (const path of candidates) {
        const fromPrimary = ReadNestedString(primary, path);
        if (fromPrimary) {
            return fromPrimary;
        }
        const fromSecondary = ReadNestedString(secondary, path);
        if (fromSecondary) {
            return fromSecondary;
        }
    }
    return null;
}

/**
 * Interpolates strictly validated `{tenantId}` placeholders inside an OAuth endpoint URL template
 * and re-validates the interpolated URL via {@link ValidateConnectedAccountOAuthUrl}.
 */
export function InterpolateTenantUrlTemplate(template: string, tenantId: string): string {
    const cleanTenant = tenantId.trim();
    if (template.includes('{tenantId}')) {
        const tenantErr = ValidateConnectedAccountTenantId(cleanTenant);
        if (tenantErr) {
            throw new ConnectedAccountOAuthError(400, 'invalid_tenant_id', tenantErr);
        }
    }
    const interpolated = template.replace(/\{tenantId\}/g, encodeURIComponent(cleanTenant));
    const urlErr = ValidateConnectedAccountOAuthUrl(interpolated, 'OAuth endpoint URL');
    if (urlErr) {
        throw new ConnectedAccountOAuthError(400, 'invalid_oauth_endpoint', urlErr);
    }
    return interpolated;
}

/** Hashes an opaque browser-session nonce with SHA-256 for state binding comparison. */
export function HashSessionNonce(nonce: string): string {
    return crypto.createHash('sha256').update(nonce, 'utf8').digest('base64url');
}

/** Signs an OAuth state payload object with HMAC-SHA256 using base64url encoding. */
export function SignOAuthStatePayload(payload: object, hmacSecret: string): string {
    const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = crypto.createHmac('sha256', hmacSecret).update(encoded).digest('base64url');
    return `${encoded}.${sig}`;
}

/** Validates an entire `ConnectedAccountOAuthConfig` block against SSRF, env-exfiltration, and key-injection rules. */
export function IsOAuthConfigSafe(cfg: ConnectedAccountOAuthConfig): boolean {
    if (ValidateConnectedAccountOAuthUrl(cfg.authorizeUrl, 'authorizeUrl')) {
        return false;
    }
    if (ValidateConnectedAccountOAuthUrl(cfg.tokenUrl, 'tokenUrl')) {
        return false;
    }
    if (cfg.userInfoUrl && ValidateConnectedAccountOAuthUrl(cfg.userInfoUrl, 'userInfoUrl')) {
        return false;
    }
    if (cfg.revokeUrl && ValidateConnectedAccountOAuthUrl(cfg.revokeUrl, 'revokeUrl')) {
        return false;
    }
    if (cfg.defaultTenantId && ValidateConnectedAccountTenantId(cfg.defaultTenantId)) {
        return false;
    }
    if (ValidateConnectedAccountEnvPrefix(cfg.envPrefix)) {
        return false;
    }
    if (
        cfg.tokenResponseRoot &&
        cfg.tokenResponseRoot.split('.').some((segment) => FORBIDDEN_PROTOTYPE_KEYS.has(segment.trim()))
    ) {
        return false;
    }
    if (cfg.extraAuthorizeParams) {
        for (const key of Object.keys(cfg.extraAuthorizeParams)) {
            if (
                FORBIDDEN_PROTOTYPE_KEYS.has(key) ||
                RESERVED_OAUTH_AUTHORIZE_PARAMS.has(key.toLowerCase())
            ) {
                return false;
            }
        }
    }
    return true;
}

/**
 * Resolves requested OAuth scopes clamped strictly to the account type's configured allowlist;
 * throws 400 `invalid_scopes` when requested scopes contain zero permitted values (never broadens back).
 */
export function ResolveRequestedOAuthScopes(
    oauthConfig: ConnectedAccountOAuthConfig,
    requested?: string | null
): string {
    const defaultScopes = oauthConfig.defaultScopes ?? '';
    const trimmed = (requested ?? '').trim();
    if (!trimmed) {
        return defaultScopes;
    }
    const delimiter = oauthConfig.scopeParam === 'user_scope' ? ',' : ' ';
    const allowed = new Set<string>();
    for (const s of defaultScopes.split(/[\s,]+/).filter(Boolean)) {
        allowed.add(s);
    }
    for (const opt of oauthConfig.availableScopes ?? []) {
        if (opt.scope?.trim()) {
            allowed.add(opt.scope.trim());
        }
    }
    const filtered = trimmed.split(/[\s,]+/).filter((s) => s && allowed.has(s));
    if (filtered.length === 0) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            'None of the requested OAuth scopes are permitted for this connected account type.'
        );
    }
    return filtered.join(delimiter);
}

/** Clamps non-OAuth secret connection scopes to `FieldSchemaJSON.availableScopes`. */
export function ResolveRequestedSecretScopes(
    schema: ConnectedAccountFieldSchema,
    grantedScopes?: string | null
): string {
    const allowedScopeNames = new Set((schema.availableScopes ?? []).map((s) => s.scope.trim()).filter(Boolean));
    const rawRequestedTokens = (grantedScopes ?? '')
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    const requestedSecretScopes = rawRequestedTokens.filter((s) => allowedScopeNames.has(s));
    if (rawRequestedTokens.length > 0 && requestedSecretScopes.length === 0) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            'None of the requested scopes are permitted for this connected account type.'
        );
    }
    return requestedSecretScopes.join(' ');
}

/** Builds a validated provider authorization URL with PKCE S256 challenge and sanitized extra params. */
export function BuildOAuthAuthorizeUrl(params: {
    OAuthConfig: ConnectedAccountOAuthConfig;
    ClientId: string;
    TenantId: string;
    RedirectUri: string;
    Scopes: string;
    State: string;
    CodeChallenge: string | null;
}): string {
    const authorizeEndpoint = InterpolateTenantUrlTemplate(params.OAuthConfig.authorizeUrl, params.TenantId);
    const url = new URL(authorizeEndpoint);
    url.searchParams.set('client_id', params.ClientId);
    if (params.OAuthConfig.scopeParam !== 'user_scope') {
        url.searchParams.set('response_type', 'code');
    }
    url.searchParams.set('redirect_uri', params.RedirectUri);
    if (params.Scopes) {
        url.searchParams.set(params.OAuthConfig.scopeParam || 'scope', params.Scopes);
    }
    url.searchParams.set('state', params.State);
    if (params.CodeChallenge) {
        url.searchParams.set('code_challenge', params.CodeChallenge);
        url.searchParams.set('code_challenge_method', 'S256');
    }
    const extras = params.OAuthConfig.extraAuthorizeParams ?? {};
    for (const [k, v] of Object.entries(extras)) {
        if (
            FORBIDDEN_PROTOTYPE_KEYS.has(k) ||
            RESERVED_OAUTH_AUTHORIZE_PARAMS.has(k.toLowerCase()) ||
            typeof v !== 'string'
        ) {
            continue;
        }
        url.searchParams.set(k, v);
    }
    return url.toString();
}

/** Parses and validates an OAuth token-endpoint JSON response payload (supporting nested `tokenResponseRoot`). */
export function ParseOAuthTokenExchangeResponse(params: {
    TypeName: string;
    OAuthConfig: ConnectedAccountOAuthConfig;
    Status: number;
    Ok: boolean;
    Data: OAuthJsonObject;
    NowMs: number;
}): {
    AccessToken: string;
    RefreshToken: string | null;
    TokenType: string;
    GrantedScopes: string;
    ExpiresAt: Date | null;
    RawResponse: OAuthJsonObject;
} {
    const { TypeName, OAuthConfig, Status, Ok, Data, NowMs } = params;
    if (!Ok || Data['ok'] === false || typeof Data['error'] === 'string') {
        const errDesc =
            (typeof Data['error_description'] === 'string' && Data['error_description']) ||
            (typeof Data['error'] === 'string' && Data['error']) ||
            'unknown error';
        throw new Error(`OAuth token exchange failed (${Status}): ${errDesc}`);
    }

    const rootKey = OAuthConfig.tokenResponseRoot?.trim();
    const nested =
        rootKey &&
        !FORBIDDEN_PROTOTYPE_KEYS.has(rootKey) &&
        Object.prototype.hasOwnProperty.call(Data, rootKey) &&
        Data[rootKey] &&
        typeof Data[rootKey] === 'object'
            ? (Data[rootKey] as OAuthJsonObject)
            : null;

    const accessToken = (ReadNestedString(nested, 'access_token') ?? ReadNestedString(Data, 'access_token')) ?? '';
    if (!accessToken) {
        throw new Error(`OAuth token exchange for ${TypeName} returned no access_token.`);
    }
    const refreshToken = ReadNestedString(nested, 'refresh_token') ?? ReadNestedString(Data, 'refresh_token');
    const tokenType = ReadNestedString(nested, 'token_type') ?? ReadNestedString(Data, 'token_type') ?? 'Bearer';
    const grantedScopes = ReadNestedString(nested, 'scope') ?? ReadNestedString(Data, 'scope') ?? '';
    const rawExpires = (nested?.['expires_in'] ?? Data['expires_in']) as number | undefined;
    const expiresAt =
        typeof rawExpires === 'number' && Number.isFinite(rawExpires) && rawExpires > 0
            ? new Date(NowMs + rawExpires * MS_PER_SECOND)
            : null;

    return {
        AccessToken: accessToken,
        RefreshToken: refreshToken,
        TokenType: tokenType,
        GrantedScopes: grantedScopes,
        ExpiresAt: expiresAt,
        RawResponse: Data,
    };
}

/**
 * Validates user-supplied non-OAuth secret fields strictly against `FieldSchemaJSON`,
 * rejecting unknown or prototype-polluting keys, non-string values, missing required fields,
 * malformed emails/URLs, and oversized values, assigning a random opaque fallback `ExternalAccountID`.
 */
export function ValidateSecretAccountFields(
    typeName: string,
    schema: ConnectedAccountFieldSchema,
    rawFields: Readonly<Record<string, string>>
): {
    PrimarySecret: string;
    SecretPayload: Record<string, string>;
    Profile: VerifiedOAuthProfile;
    HasVerifiedExternalIdentity: boolean;
} {
    if (!rawFields || typeof rawFields !== 'object' || Array.isArray(rawFields)) {
        throw new ConnectedAccountOAuthError(400, 'validation_failed', 'Submitted fields must be a plain object.');
    }
    for (const key of Object.getOwnPropertyNames(rawFields)) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
            throw new ConnectedAccountOAuthError(400, 'validation_failed', `Forbidden field key '${key}'.`);
        }
    }

    const allowedNames = new Set(schema.fields.map((f) => f.name));
    for (const suppliedKey of Object.keys(rawFields)) {
        if (!allowedNames.has(suppliedKey) || FORBIDDEN_PROTOTYPE_KEYS.has(suppliedKey)) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Unknown field '${suppliedKey}' for connected account type '${typeName}'.`
            );
        }
    }

    const secretFieldSet = new Set(
        schema.secretFields && schema.secretFields.length > 0
            ? schema.secretFields
            : schema.fields.filter((f) => f.type === 'password').map((f) => f.name)
    );

    const secretPayload = Object.create(null) as Record<string, string>;
    let externalAccountId: string | null = null;
    let externalEmail: string | null = null;
    let displayName: string | null = null;
    let tenantId: string | null = null;

    for (const def of schema.fields) {
        const rawVal: unknown = Object.prototype.hasOwnProperty.call(rawFields, def.name)
            ? rawFields[def.name]
            : undefined;
        if (rawVal !== undefined && rawVal !== null && typeof rawVal !== 'string') {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' must be a string.`
            );
        }
        const val = typeof rawVal === 'string' ? rawVal.trim() : '';
        if (def.required && !val) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' is required.`
            );
        }
        if (val.length > MAX_SECRET_FIELD_LENGTH) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' exceeds maximum allowed length.`
            );
        }
        if (!val) {
            continue;
        }
        if (def.type === 'email' && !BASIC_EMAIL_REGEX.test(val)) {
            throw new ConnectedAccountOAuthError(
                400,
                'validation_failed',
                `Field '${def.label || def.name}' must be a valid email address.`
            );
        }
        if (def.type === 'url') {
            if (/\{|\}/.test(val)) {
                throw new ConnectedAccountOAuthError(
                    400,
                    'validation_failed',
                    `Field '${def.label || def.name}' must not contain template placeholders.`
                );
            }
            const urlErr = ValidateConnectedAccountOAuthUrl(val, def.label || def.name);
            if (urlErr) {
                throw new ConnectedAccountOAuthError(400, 'validation_failed', urlErr);
            }
        }
        if (secretFieldSet.has(def.name) && !FORBIDDEN_PROTOTYPE_KEYS.has(def.name)) {
            secretPayload[def.name] = val;
        }
        if (def.isExternalAccountId && !externalAccountId) {
            externalAccountId = val;
        }
        if (def.isExternalEmail && !externalEmail) {
            externalEmail = val;
        }
        if (def.isDisplayName && !displayName) {
            displayName = val;
        }
        if (def.isTenantId && !tenantId) {
            tenantId = val;
        }
    }

    const safePayload: Record<string, string> = {};
    for (const [k, v] of Object.entries(secretPayload)) {
        if (!FORBIDDEN_PROTOTYPE_KEYS.has(k)) {
            safePayload[k] = v;
        }
    }

    const primarySecret =
        safePayload['access_token'] ??
        safePayload['api_key'] ??
        safePayload['token'] ??
        Object.values(safePayload)[0] ??
        '';
    if (!primarySecret) {
        throw new ConnectedAccountOAuthError(
            400,
            'validation_failed',
            `At least one secret credential value is required to connect '${typeName}'.`
        );
    }

    const explicitIdentity = externalAccountId || externalEmail || displayName || null;
    const resolvedExternalId = explicitIdentity || `secret-${crypto.randomUUID()}`;

    return {
        PrimarySecret: primarySecret,
        SecretPayload: safePayload,
        Profile: {
            ExternalAccountId: resolvedExternalId,
            ExternalEmail: externalEmail,
            DisplayName: displayName || externalEmail || typeName,
            TenantId: tenantId,
        },
        HasVerifiedExternalIdentity: Boolean(explicitIdentity),
    };
}
