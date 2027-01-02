import crypto from 'node:crypto';
import { type IMetadataProvider, LogError } from '@memberjunction/core';
import {
    IsMultiTenantEntraAuthority,
    IsValidMicrosoftTenantId,
    RedactOAuthSecrets,
    ResolveConnectedAccountOAuthAppCredentials,
} from '@memberjunction/core-actions';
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
import type { ConnectedAccountRevocationToken } from '@memberjunction/core-entities-server';
import { SafeOAuthHttpsFetch } from '@memberjunction/core-entities-server/safe-oauth-fetch';
import { SafeJSONParse } from '@memberjunction/global';
import type {
    ConnectedAccountTypeDescriptor,
    ResolvedOAuthTypeAppConfig,
    VerifiedOAuthProfile,
} from './UserConnectedAccountOAuthStore.js';
import { NormalizeConnectedAccountProvider, NormalizeTypeLookupKey } from './connectedAccountCatalog.js';

/** Default Microsoft Entra ID multi-tenant segment when tenantId is unset. */
const DEFAULT_MICROSOFT_TENANT_ID = 'common';
const CREDENTIAL_SUBSYSTEM = 'UserConnectedAccountOAuth';
/** Maximum OAuth HTTP request timeout (15s) aligned with outbound SSRF guard. */
export const OAUTH_HTTP_TIMEOUT_MS = 15_000;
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
    const interpolated = template.replace(/\{tenantId\}/g, () => encodeURIComponent(cleanTenant));
    const urlErr = ValidateConnectedAccountOAuthUrl(interpolated, 'OAuth endpoint URL');
    if (urlErr) {
        throw new ConnectedAccountOAuthError(400, 'invalid_oauth_endpoint', urlErr);
    }
    return interpolated;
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
 * Canonical per-provider allowlist of OAuth scopes accepted for incremental consent requests
 * (`requestedScopes`), merged with `OAuthConfig.defaultScopes` and `OAuthConfig.availableScopes`.
 */
export const CANONICAL_PROVIDER_SCOPE_ALLOWLIST: Readonly<Record<string, readonly string[]>> = Object.freeze({
    microsoft365: Object.freeze([
        'openid',
        'profile',
        'email',
        'offline_access',
        'User.Read',
        'User.ReadBasic.All',
        'Mail.Read',
        'Mail.ReadWrite',
        'Mail.Send',
        'Mail.ReadWrite.Shared',
        'Mail.Send.Shared',
        'Calendars.Read',
        'Calendars.ReadWrite',
        'Files.Read.All',
        'OnlineMeetings.Read',
        'OnlineMeetings.ReadWrite',
        'OnlineMeetingTranscript.Read.All',
        'Team.ReadBasic.All',
        'Channel.ReadBasic.All',
        'ChannelMessage.Read.All',
        'ChannelMessage.Send',
        'ChannelMember.Read.All',
        'Chat.Read',
        'Chat.ReadWrite',
        'ChatMessage.Send',
    ]),
    google: Object.freeze([
        'openid',
        'email',
        'profile',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.modify',
        'https://mail.google.com/',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/calendar',
        'https://www.googleapis.com/auth/calendar.readonly',
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/meetings.space.readonly',
        'https://www.googleapis.com/auth/chat.spaces.readonly',
        'https://www.googleapis.com/auth/chat.messages',
        'https://www.googleapis.com/auth/chat.messages.readonly',
        'https://www.googleapis.com/auth/chat.messages.create',
        'https://www.googleapis.com/auth/chat.messages.reactions',
        'https://www.googleapis.com/auth/chat.memberships.readonly',
        'https://www.googleapis.com/auth/chat.users.readstate.readonly',
        'https://www.googleapis.com/auth/chat.users.readstate',
    ]),
    slack: Object.freeze([
        'channels:read',
        'channels:history',
        'groups:read',
        'groups:history',
        'im:read',
        'im:history',
        'mpim:read',
        'mpim:history',
        'users:read',
        'users:read.email',
    ]),
    zoom: Object.freeze([
        'user:read',
        'meeting:read',
        'meeting:write',
        'cloud_recording:read',
    ]),
});

/**
 * Validates every entry in `RequestedScopes` strictly against the connected account type's
 * allowlist (failing closed with 400 `invalid_scopes` on ANY disallowed scope), then returns
 * the deduplicated union of existing granted scopes + default scopes + requested scopes.
 */
export function ResolveIncrementalOAuthScopes(params: {
    TypeCode: string;
    DefaultScopes?: string;
    ScopeParam?: string;
    AvailableScopes?: ReadonlyArray<{ scope: string }>;
    ExistingGrantedScopes?: string | null;
    RequestedScopes: readonly string[];
}): string {
    const delimiter = params.ScopeParam === 'user_scope' ? ',' : ' ';
    const normalizedKey = NormalizeTypeLookupKey(params.TypeCode);
    const allowedCanonicalByLower = new Map<string, string>();
    const registerAllowed = (raw: string): void => {
        const trimmed = raw.trim();
        if (trimmed && !allowedCanonicalByLower.has(trimmed.toLowerCase())) {
            allowedCanonicalByLower.set(trimmed.toLowerCase(), trimmed);
        }
    };

    for (const s of (params.DefaultScopes ?? '').split(/[\s,]+/).filter(Boolean)) {
        registerAllowed(s);
    }
    for (const opt of params.AvailableScopes ?? []) {
        if (opt.scope?.trim()) {
            registerAllowed(opt.scope);
        }
    }
    for (const s of CANONICAL_PROVIDER_SCOPE_ALLOWLIST[normalizedKey] ?? []) {
        registerAllowed(s);
    }

    const validatedRequested: string[] = [];
    for (const rawScope of params.RequestedScopes) {
        const trimmed = rawScope.trim();
        const canonical = allowedCanonicalByLower.get(trimmed.toLowerCase());
        if (!canonical) {
            throw new ConnectedAccountOAuthError(
                400,
                'invalid_scopes',
                `Requested OAuth scope '${trimmed}' is not permitted for connected account type '${params.TypeCode}'.`
            );
        }
        validatedRequested.push(canonical);
    }

    const union: string[] = [];
    const seen = new Set<string>();
    const addIfPermitted = (token: string): void => {
        const canonical = allowedCanonicalByLower.get(token.trim().toLowerCase());
        if (canonical && !seen.has(canonical.toLowerCase())) {
            seen.add(canonical.toLowerCase());
            union.push(canonical);
        }
    };

    for (const s of (params.ExistingGrantedScopes ?? '').split(/[\s,]+/).filter(Boolean)) {
        addIfPermitted(s);
    }
    for (const s of (params.DefaultScopes ?? '').split(/[\s,]+/).filter(Boolean)) {
        addIfPermitted(s);
    }
    for (const s of validatedRequested) {
        addIfPermitted(s);
    }

    return union.join(delimiter);
}

/** Merges two delimited OAuth scope strings into a deduplicated union preserving order. */
export function MergeGrantedScopeStrings(
    existing: string | null | undefined,
    additional: string | null | undefined,
    delimiter: string = ' '
): string {
    const merged: string[] = [];
    const seen = new Set<string>();
    for (const source of [existing, additional]) {
        for (const token of (source ?? '').split(/[\s,]+/).filter(Boolean)) {
            const lower = token.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                merged.push(token);
            }
        }
    }
    return merged.join(delimiter);
}

/**
 * Resolves requested OAuth scopes strictly against explicit configured allowlist tokens
 * (`DefaultScopes`, `AvailableScopes`, and `CANONICAL_PROVIDER_SCOPE_ALLOWLIST`);
 * fails closed with 400 `invalid_scopes` whenever ANY requested scope token is disallowed or unknown.
 */
export function ResolveRequestedOAuthScopes(
    allowlist: {
        TypeCode?: string;
        DefaultScopes?: string;
        ScopeParam?: string;
        AvailableScopes?: ReadonlyArray<{ scope: string }>;
    },
    requested?: string | null
): string {
    const defaultScopes = allowlist.DefaultScopes ?? '';
    const trimmed = (requested ?? '').trim();
    if (!trimmed) {
        return defaultScopes;
    }
    const delimiter = allowlist.ScopeParam === 'user_scope' ? ',' : ' ';
    const allowedCanonicalByLower = new Map<string, string>();
    const registerAllowed = (raw: string): void => {
        const clean = raw.trim();
        if (clean && !allowedCanonicalByLower.has(clean.toLowerCase())) {
            allowedCanonicalByLower.set(clean.toLowerCase(), clean);
        }
    };
    for (const s of defaultScopes.split(/[\s,]+/).filter(Boolean)) {
        registerAllowed(s);
    }
    for (const opt of allowlist.AvailableScopes ?? []) {
        if (opt.scope?.trim()) {
            registerAllowed(opt.scope);
        }
    }
    if (allowlist.TypeCode) {
        const normalizedKey = NormalizeTypeLookupKey(allowlist.TypeCode);
        for (const s of CANONICAL_PROVIDER_SCOPE_ALLOWLIST[normalizedKey] ?? []) {
            registerAllowed(s);
        }
    }
    const tokens = trimmed.split(/[\s,]+/).filter(Boolean);
    const disallowed: string[] = [];
    const deduplicated: string[] = [];
    const seen = new Set<string>();
    for (const token of tokens) {
        const lower = token.toLowerCase();
        const canonical = allowedCanonicalByLower.get(lower);
        if (!canonical) {
            disallowed.push(token);
            continue;
        }
        if (!seen.has(lower)) {
            seen.add(lower);
            deduplicated.push(canonical);
        }
    }
    if (disallowed.length > 0) {
        throw new ConnectedAccountOAuthError(
            400,
            'invalid_scopes',
            `Requested OAuth scope(s) are not permitted for this connected account type: ${disallowed.join(', ')}.`
        );
    }
    return deduplicated.join(delimiter);
}

/** Returns `true` when `resolvedScopes` contains at least one scope token not present in `defaultScopes`. */
export function HasScopesBeyondDefaults(
    resolvedScopes: string | null | undefined,
    defaultScopes: string | null | undefined
): boolean {
    const defaultSet = new Set(
        (defaultScopes ?? '')
            .split(/[\s,]+/)
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean)
    );
    for (const token of (resolvedScopes ?? '').split(/[\s,]+/).filter(Boolean)) {
        if (!defaultSet.has(token.trim().toLowerCase())) {
            return true;
        }
    }
    return false;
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
    AuthorizeEndpointTemplate: string;
    ScopeParam?: string;
    ExtraAuthorizeParams?: Readonly<Record<string, string>>;
    ClientId: string;
    TenantId: string;
    RedirectUri: string;
    Scopes: string;
    State: string;
    CodeChallenge: string | null;
}): string {
    const authorizeEndpoint = InterpolateTenantUrlTemplate(params.AuthorizeEndpointTemplate, params.TenantId);
    const url = new URL(authorizeEndpoint);
    url.searchParams.set('client_id', params.ClientId);
    if (params.ScopeParam !== 'user_scope') {
        url.searchParams.set('response_type', 'code');
    }
    url.searchParams.set('redirect_uri', params.RedirectUri);
    if (params.Scopes) {
        url.searchParams.set(params.ScopeParam || 'scope', params.Scopes);
    }
    url.searchParams.set('state', params.State);
    if (params.CodeChallenge) {
        url.searchParams.set('code_challenge', params.CodeChallenge);
        url.searchParams.set('code_challenge_method', 'S256');
    }
    const extras = params.ExtraAuthorizeParams ?? {};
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
        const rawErr =
            (typeof Data['error_description'] === 'string' && Data['error_description']) ||
            (typeof Data['error'] === 'string' && Data['error']) ||
            'unknown error';
        throw new Error(`OAuth token exchange failed (${Status}): ${RedactOAuthSecrets(rawErr)}`);
    }

    const rootKey = OAuthConfig.tokenResponseRoot?.trim();
    if (rootKey) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(rootKey)) {
            throw new Error(`Unsafe tokenResponseRoot '${rootKey}' rejected.`);
        }
        const nested =
            Object.prototype.hasOwnProperty.call(Data, rootKey) &&
            Data[rootKey] &&
            typeof Data[rootKey] === 'object'
                ? (Data[rootKey] as OAuthJsonObject)
                : null;
        // Security (L-5): Never fall back to top-level access_token when tokenResponseRoot (e.g. Slack authed_user) is configured.
        const userAccessToken = ReadNestedString(nested, 'access_token') ?? '';
        if (!userAccessToken) {
            throw new Error(`OAuth token exchange for ${TypeName} returned no user access_token in '${rootKey}'.`);
        }
        const rawUserExpires = nested?.['expires_in'] as number | undefined;
        return {
            AccessToken: userAccessToken,
            RefreshToken: ReadNestedString(nested, 'refresh_token'),
            TokenType: ReadNestedString(nested, 'token_type') ?? 'Bearer',
            GrantedScopes: ReadNestedString(nested, 'scope') ?? '',
            ExpiresAt:
                typeof rawUserExpires === 'number' && Number.isFinite(rawUserExpires) && rawUserExpires > 0
                    ? new Date(NowMs + rawUserExpires * MS_PER_SECOND)
                    : null,
            RawResponse: Data,
        };
    }

    const accessToken = ReadNestedString(Data, 'access_token') ?? '';
    if (!accessToken) {
        throw new Error(`OAuth token exchange for ${TypeName} returned no access_token.`);
    }
    const refreshToken = ReadNestedString(Data, 'refresh_token');
    const tokenType = ReadNestedString(Data, 'token_type') ?? 'Bearer';
    const grantedScopes = ReadNestedString(Data, 'scope') ?? '';
    const rawExpires = Data['expires_in'] as number | undefined;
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

    const secretEntries = new Map<string, string>();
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
            secretEntries.set(def.name, val);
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

    const safePayload = Object.fromEntries(secretEntries);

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

/** Validates Microsoft Entra `id_token` `aud`, `iss` (`v2.0` / `sts.windows.net`), and `tid` format (`M-2`). */
export function ParseAndValidateMicrosoftIdToken(
    rawIdToken: unknown,
    expectedClientId: string
): { TenantId: string; Upn: string | null; PreferredUsername: string | null } | null {
    const trimmed = typeof rawIdToken === 'string' ? rawIdToken.trim() : '';
    if (!trimmed) {
        return null;
    }
    const parts = trimmed.split('.');
    if (parts.length !== 3 || !parts[1]) {
        throw new Error('Microsoft Entra id_token format is invalid.');
    }
    const claims = SafeJSONParse<{
        aud?: string | string[];
        iss?: string;
        tid?: string;
        upn?: string;
        preferred_username?: string;
    }>(Buffer.from(parts[1], 'base64url').toString('utf8'));
    if (!claims) {
        throw new Error('Microsoft Entra id_token claims could not be parsed.');
    }
    const audMatches = Array.isArray(claims.aud)
        ? claims.aud.some((a) => String(a).trim() === expectedClientId)
        : typeof claims.aud === 'string' && claims.aud.trim() === expectedClientId;
    if (!audMatches) {
        throw new Error('Microsoft Entra id_token audience mismatch.');
    }
    const tid = claims.tid?.trim() ?? '';
    if (!tid || !IsValidMicrosoftTenantId(tid)) {
        throw new Error('Microsoft Entra id_token missing valid tenant id.');
    }
    const issNormalized = (claims.iss ?? '').trim().toLowerCase();
    const tidLower = tid.toLowerCase();
    const expectedV2Issuer = `https://login.microsoftonline.com/${tidLower}/v2.0`;
    const expectedV1Issuer = `https://sts.windows.net/${tidLower}/`;
    if (issNormalized !== expectedV2Issuer && issNormalized !== expectedV1Issuer) {
        throw new Error('Microsoft Entra id_token issuer mismatch.');
    }
    return {
        TenantId: tid,
        Upn: claims.upn?.trim() || null,
        PreferredUsername: claims.preferred_username?.trim() || null,
    };
}

/**
 * Verifies the user's external OAuth identity using SSRF-guarded HTTPS fetches (`SafeOAuthHttpsFetch`)
 * plus provider-specific verification rules (Microsoft UPN/Entra tenant/`#EXT#`, Google `verified_email`,
 * Slack `auth.test` `ok`+`user_id` match, Zoom `verified` email, and metadata `profileMapping`).
 */
export async function FetchAndVerifyOAuthProfile(params: {
    AccountType: ConnectedAccountTypeDescriptor;
    OAuthConfig: ConnectedAccountOAuthConfig;
    ClientId: string;
    TenantId: string;
    AccessToken: string;
    RawTokenResponse: OAuthJsonObject;
    FetchFn?: typeof fetch;
}): Promise<VerifiedOAuthProfile> {
    const { AccountType, OAuthConfig, ClientId, TenantId, AccessToken, RawTokenResponse, FetchFn } = params;
    const authHeaders = {
        Authorization: `Bearer ${AccessToken}`,
        Accept: 'application/json',
    };
    const safeGetJson = async (url: string, label: string): Promise<{ Ok: boolean; Status: number; Data: OAuthJsonObject | null }> => {
        const resp = await SafeOAuthHttpsFetch(
            url,
            { headers: authHeaders, signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS) },
            { FetchFn }
        );
        const text = await resp.text();
        const data = SafeJSONParse<OAuthJsonObject>(text);
        if (!resp.ok && label) {
            return { Ok: false, Status: resp.status, Data: data };
        }
        return { Ok: resp.ok, Status: resp.status, Data: data };
    };

    const normalizedCode = AccountType.Code.trim().toLowerCase();

    if (normalizedCode === 'microsoft365' || AccountType.Name === 'Microsoft 365') {
        const idClaims = ParseAndValidateMicrosoftIdToken(RawTokenResponse['id_token'], ClientId);
        const meUrl = InterpolateTenantUrlTemplate(
            OAuthConfig.userInfoUrl?.trim() || 'https://graph.microsoft.com/v1.0/me',
            TenantId
        );
        const meRes = await safeGetJson(meUrl, 'Microsoft Graph /v1.0/me');
        if (!meRes.Ok || !meRes.Data) {
            throw new Error(`Microsoft Graph /v1.0/me failed with HTTP ${meRes.Status}.`);
        }
        const externalId = ReadNestedString(meRes.Data, 'id');
        if (!externalId) {
            throw new Error('Microsoft Graph /v1.0/me returned no user id.');
        }
        // Security (M-2): NEVER trust admin-editable me.mail; require UPN/id_token UPN and reject B2B #EXT# guests.
        const verifiedUpn = (
            ReadNestedString(meRes.Data, 'userPrincipalName') ||
            idClaims?.Upn ||
            idClaims?.PreferredUsername ||
            ''
        ).trim();
        const externalEmail = verifiedUpn && !verifiedUpn.toLowerCase().includes('#ext#') ? verifiedUpn : null;

        let resolvedTenantId = idClaims?.TenantId ?? null;
        if (!resolvedTenantId) {
            try {
                const orgRes = await safeGetJson('https://graph.microsoft.com/v1.0/organization?$select=id', '');
                const orgList = Array.isArray(orgRes.Data?.['value'])
                    ? (orgRes.Data!['value'] as Array<{ id?: unknown }>)
                    : [];
                const orgTid = typeof orgList[0]?.id === 'string' ? orgList[0].id.trim() : '';
                if (orgTid && IsValidMicrosoftTenantId(orgTid)) {
                    resolvedTenantId = orgTid;
                }
            } catch (orgErr) {
                LogError(
                    `[UserConnectedAccountOAuth] Failed reading Graph /v1.0/organization tenant id: ${RedactOAuthSecrets(
                        orgErr instanceof Error ? orgErr.message : String(orgErr)
                    )}`
                );
            }
        }
        if (!resolvedTenantId && !IsMultiTenantEntraAuthority(TenantId)) {
            resolvedTenantId = TenantId;
        }
        return {
            ExternalAccountId: externalId,
            ExternalEmail: externalEmail,
            DisplayName: ReadNestedString(meRes.Data, 'displayName'),
            TenantId: resolvedTenantId,
        };
    }

    if (normalizedCode === 'google' || AccountType.Name === 'Google') {
        const infoUrl = InterpolateTenantUrlTemplate(
            OAuthConfig.userInfoUrl?.trim() || 'https://www.googleapis.com/oauth2/v2/userinfo',
            TenantId
        );
        const infoRes = await safeGetJson(infoUrl, 'Google userinfo');
        if (!infoRes.Ok || !infoRes.Data) {
            throw new Error(`Google userinfo failed with HTTP ${infoRes.Status}.`);
        }
        const externalId = ReadNestedString(infoRes.Data, 'id') ?? ReadNestedString(infoRes.Data, 'sub');
        if (!externalId) {
            throw new Error('Google userinfo returned no subject id.');
        }
        const verifiedEmail = infoRes.Data['verified_email'] === true ? ReadNestedString(infoRes.Data, 'email') : null;
        return {
            ExternalAccountId: externalId,
            ExternalEmail: verifiedEmail,
            DisplayName: ReadNestedString(infoRes.Data, 'name'),
            TenantId: ReadNestedString(infoRes.Data, 'hd'),
        };
    }

    if (normalizedCode === 'slack' || AccountType.Name === 'Slack') {
        const authTestUrl = InterpolateTenantUrlTemplate(
            OAuthConfig.userInfoUrl?.trim() || 'https://slack.com/api/auth.test',
            TenantId
        );
        const infoRes = await safeGetJson(authTestUrl, 'Slack auth.test');
        if (!infoRes.Ok || !infoRes.Data || infoRes.Data['ok'] !== true) {
            throw new Error('Slack OAuth identity verification failed (auth.test did not succeed).');
        }
        const externalId = ReadNestedString(infoRes.Data, 'user_id');
        const tokenUserId = ReadNestedString(RawTokenResponse, 'authed_user.id');
        if (!externalId || !tokenUserId || tokenUserId !== externalId) {
            throw new Error('Slack auth.test user mismatch.');
        }
        return {
            ExternalAccountId: externalId,
            ExternalEmail: null,
            DisplayName: ReadNestedString(infoRes.Data, 'user') ?? ReadNestedString(RawTokenResponse, 'team.name'),
            TenantId: ReadNestedString(infoRes.Data, 'team_id') ?? ReadNestedString(RawTokenResponse, 'team.id'),
        };
    }

    if (normalizedCode === 'zoom' || AccountType.Name === 'Zoom') {
        const zoomUrl = InterpolateTenantUrlTemplate(
            OAuthConfig.userInfoUrl?.trim() || 'https://api.zoom.us/v2/users/me',
            TenantId
        );
        const zoomRes = await safeGetJson(zoomUrl, 'Zoom /v2/users/me');
        if (!zoomRes.Ok || !zoomRes.Data) {
            throw new Error(`Zoom /v2/users/me failed with HTTP ${zoomRes.Status}.`);
        }
        const externalId = ReadNestedString(zoomRes.Data, 'id');
        if (!externalId) {
            throw new Error('Zoom /v2/users/me returned no user id.');
        }
        const rawVerified = zoomRes.Data['verified'];
        const isEmailVerified = rawVerified === 1 || rawVerified === true;
        const fullName = [
            ReadNestedString(zoomRes.Data, 'first_name'),
            ReadNestedString(zoomRes.Data, 'last_name'),
        ]
            .filter(Boolean)
            .join(' ')
            .trim();
        return {
            ExternalAccountId: externalId,
            ExternalEmail: isEmailVerified ? ReadNestedString(zoomRes.Data, 'email') : null,
            DisplayName: fullName || ReadNestedString(zoomRes.Data, 'display_name') || null,
            TenantId: ReadNestedString(zoomRes.Data, 'account_id'),
        };
    }

    // Metadata-driven generic profile resolution for custom OAuth account types
    let userInfoJson: OAuthJsonObject | null = null;
    const userInfoUrlTemplate = OAuthConfig.userInfoUrl?.trim();
    if (userInfoUrlTemplate) {
        const userInfoUrl = InterpolateTenantUrlTemplate(userInfoUrlTemplate, TenantId);
        const res = await safeGetJson(userInfoUrl, AccountType.Name);
        if (res.Ok && res.Data) {
            userInfoJson = res.Data;
        } else if (!OAuthConfig.tokenResponseRoot) {
            throw new Error(`${AccountType.Name} user profile lookup failed with HTTP ${res.Status}.`);
        }
    }
    const mapping = OAuthConfig.profileMapping;
    const externalAccountId = ReadFirstMappedValue(
        mapping?.externalAccountId ?? ['id', 'sub', 'user_id'],
        userInfoJson,
        RawTokenResponse
    );
    if (!externalAccountId) {
        throw new Error(`${AccountType.Name} profile verification returned no external account id.`);
    }
    const explicitlyUnverified =
        userInfoJson?.['verified_email'] === false ||
        userInfoJson?.['verified'] === false ||
        userInfoJson?.['verified'] === 0;
    const externalEmail = explicitlyUnverified
        ? null
        : ReadFirstMappedValue(mapping?.externalEmail ?? ['email', 'mail', 'userPrincipalName'], userInfoJson, RawTokenResponse);
    const displayName = ReadFirstMappedValue(
        mapping?.displayName ?? ['displayName', 'name', 'user'],
        userInfoJson,
        RawTokenResponse
    );
    const mappedTenant = ReadFirstMappedValue(mapping?.tenantId, userInfoJson, RawTokenResponse);
    const defaultTenant = OAuthConfig.defaultTenantId?.trim() || 'common';
    const tenantId = mappedTenant ?? (TenantId !== defaultTenant ? TenantId : null);

    return {
        ExternalAccountId: externalAccountId,
        ExternalEmail: externalEmail,
        DisplayName: displayName,
        TenantId: tenantId,
    };
}

/**
 * Best-effort upstream token revocation routed through SSRF-guarded {@link SafeOAuthHttpsFetch}.
 * Never blocks local token purge or account disconnect on failure.
 */
export async function RevokeOAuthTokensBestEffort(params: {
    TypeCode: string;
    TypeName: string;
    RevokeUrlTemplate?: string | null;
    Tokens: ReadonlyArray<ConnectedAccountRevocationToken>;
    Creds: { ClientId: string; ClientSecret: string; TenantId: string } | null;
    FetchFn?: typeof fetch;
}): Promise<void> {
    const { TypeCode, TypeName, RevokeUrlTemplate, Tokens, Creds, FetchFn } = params;
    const codeLower = TypeCode.trim().toLowerCase();
    // Entra v2 has no unprivileged per-token revocation endpoint; local purge revokes MJ access immediately.
    if (codeLower === 'microsoft365' || TypeName === 'Microsoft 365') {
        return;
    }

    const template =
        RevokeUrlTemplate?.trim() ||
        (codeLower === 'google' || TypeName === 'Google'
            ? 'https://oauth2.googleapis.com/revoke'
            : codeLower === 'slack' || TypeName === 'Slack'
              ? 'https://slack.com/api/auth.revoke'
              : codeLower === 'zoom' || TypeName === 'Zoom'
                ? 'https://zoom.us/oauth/revoke'
                : '');
    if (!template) {
        return;
    }

    let revokeUrl: string;
    try {
        revokeUrl = InterpolateTenantUrlTemplate(template, Creds?.TenantId || 'common');
    } catch (error) {
        LogError(
            `[UserConnectedAccountOAuth] Skipping unsafe revocation URL for ${TypeName}: ${RedactOAuthSecrets(
                error instanceof Error ? error.message : String(error)
            )}`
        );
        return;
    }

    for (const item of Tokens) {
        const refreshOrAccess = (item.RefreshToken || item.AccessToken || '').trim();
        const accessOnly = (item.AccessToken || '').trim();
        try {
            if (codeLower === 'slack' || TypeName === 'Slack') {
                if (!accessOnly) {
                    continue;
                }
                await SafeOAuthHttpsFetch(
                    revokeUrl,
                    {
                        method: 'POST',
                        headers: { Authorization: `Bearer ${accessOnly}` },
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    },
                    { FetchFn }
                );
            } else if (codeLower === 'zoom' || TypeName === 'Zoom') {
                if (!refreshOrAccess || !Creds) {
                    continue;
                }
                const basic = Buffer.from(`${Creds.ClientId}:${Creds.ClientSecret}`, 'utf8').toString('base64');
                const body = new URLSearchParams({ token: refreshOrAccess });
                await SafeOAuthHttpsFetch(
                    revokeUrl,
                    {
                        method: 'POST',
                        headers: {
                            'Content-Type': 'application/x-www-form-urlencoded',
                            Authorization: `Basic ${basic}`,
                        },
                        body: body.toString(),
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    },
                    { FetchFn }
                );
            } else if (refreshOrAccess) {
                const body = new URLSearchParams({ token: refreshOrAccess });
                const headers: Record<string, string> = { 'Content-Type': 'application/x-www-form-urlencoded' };
                if (Creds) {
                    const basic = Buffer.from(`${Creds.ClientId}:${Creds.ClientSecret}`, 'utf8').toString('base64');
                    headers['Authorization'] = `Basic ${basic}`;
                }
                await SafeOAuthHttpsFetch(
                    revokeUrl,
                    {
                        method: 'POST',
                        headers,
                        body: body.toString(),
                        signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS),
                    },
                    { FetchFn }
                );
            }
        } catch (error) {
            LogError(
                `[UserConnectedAccountOAuth] Best-effort provider revocation failed (${TypeName}): ${RedactOAuthSecrets(
                    error instanceof Error ? error.message : String(error)
                )}`
            );
        }
    }
}

/** Resolves OAuth client credentials (`OrgAppCredentialID`, `CredentialEngine`, or env vars) for one account type. */
export async function ResolveOAuthCredentialsForType(params: {
    AccountType: ConnectedAccountTypeDescriptor;
    MetadataProvider?: IMetadataProvider;
    ResolveFromStore: () => Promise<{ ClientId?: string; ClientSecret?: string; TenantId?: string } | null>;
}): Promise<{ ClientId: string; ClientSecret: string; TenantId: string } | null> {
    const { AccountType, MetadataProvider, ResolveFromStore } = params;
    const defaultNames = NormalizeConnectedAccountProvider(AccountType.Code)?.CredentialNames ?? [];
    const rawPrefix = AccountType.OAuthConfig?.envPrefix?.trim();
    if (rawPrefix && ValidateConnectedAccountEnvPrefix(rawPrefix)) {
        return null;
    }
    const envPrefix = rawPrefix || `OAUTH_${AccountType.Code.toUpperCase().replace(/[^A-Z0-9]/g, '')}`;
    if (ValidateConnectedAccountEnvPrefix(envPrefix)) {
        return null;
    }
    const defaultTenant = AccountType.OAuthConfig?.defaultTenantId?.trim() || DEFAULT_MICROSOFT_TENANT_ID;
    if (AccountType.Name === 'Microsoft 365' && !IsValidMicrosoftTenantId(defaultTenant)) {
        throw new Error('Invalid Microsoft 365 Tenant ID configuration.');
    }

    return ResolveConnectedAccountOAuthAppCredentials({
        Provider: AccountType.Name,
        CredentialId: AccountType.OrgAppCredentialID,
        CredentialNames: AccountType.OAuthConfig?.credentialNames ?? defaultNames,
        EnvPrefix: envPrefix,
        DefaultTenantId: defaultTenant,
        Subsystem: CREDENTIAL_SUBSYSTEM,
        MetadataProvider,
        ResolveFromStore,
    });
}

/** Exchanges an OAuth 2.0 authorization code (with optional PKCE verifier) via SSRF-guarded HTTPS fetch. */
export async function ExchangeOAuthAuthorizationCode(params: {
    Config: ResolvedOAuthTypeAppConfig;
    Code: string;
    CodeVerifier: string | null;
    NowMs: number;
    FetchFn?: typeof fetch;
}): Promise<{
    AccessToken: string;
    RefreshToken: string | null;
    TokenType: string;
    GrantedScopes: string;
    ExpiresAt: Date | null;
    RawResponse: OAuthJsonObject;
}> {
    const { Config, Code, CodeVerifier, NowMs, FetchFn } = params;
    const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code: Code,
        redirect_uri: Config.RedirectUri,
    });
    if (CodeVerifier) {
        body.set('code_verifier', CodeVerifier);
    }
    const headers: Record<string, string> = {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
    };
    if (Config.OAuthConfig.tokenAuthMethod === 'basic') {
        const basic = Buffer.from(`${Config.ClientId}:${Config.ClientSecret}`, 'utf8').toString('base64');
        headers['Authorization'] = `Basic ${basic}`;
    } else {
        body.set('client_id', Config.ClientId);
        body.set('client_secret', Config.ClientSecret);
    }

    const tokenUrl = InterpolateTenantUrlTemplate(Config.OAuthConfig.tokenUrl, Config.TenantId);
    const resp = await SafeOAuthHttpsFetch(
        tokenUrl,
        { method: 'POST', headers, body: body.toString(), signal: AbortSignal.timeout(OAUTH_HTTP_TIMEOUT_MS) },
        { FetchFn }
    );
    const rawBody = await resp.text();
    const data = SafeJSONParse<OAuthJsonObject>(rawBody);
    if (!data) {
        throw new Error(`OAuth token exchange failed (${resp.status}): invalid JSON response.`);
    }
    return ParseOAuthTokenExchangeResponse({
        TypeName: Config.AccountType.Name,
        OAuthConfig: Config.OAuthConfig,
        Status: resp.status,
        Ok: resp.ok,
        Data: data,
        NowMs,
    });
}
