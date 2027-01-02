import {
    ParseStrictBindingAllowedScopes,
    type BindingTargetDescriptor,
    type ConnectedAccountDescriptor,
    type TargetBindingState,
} from '@memberjunction/connected-accounts-core';
import {
    FORBIDDEN_PROTOTYPE_KEYS,
    MJUserConnectedAccountBindingEntity,
    MJUserConnectedAccountEntity,
    MJUserConnectedAccountTypeEntity,
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountScopeOption,
    type ConnectedAccountTypeCategory,
    type ConnectedAccountTypeStatus,
    ValidateConnectedAccountIconClass,
    ValidateConnectedAccountLogoUrl,
} from '@memberjunction/core-entities';
import { GroupByUUID, SafeJSONParse, UUIDMap, UUIDsEqual } from '@memberjunction/global';
import { BoundNameList } from '../shared/agent-tool-validation';

/** Standard OAuth consent popup window width in CSS pixels. */
export const DEFAULT_OAUTH_POPUP_WIDTH_PX = 600;
/** Standard OAuth consent popup window height in CSS pixels. */
export const DEFAULT_OAUTH_POPUP_HEIGHT_PX = 720;
/** Maximum character length allowed for an OAuth consent authorization URL before popup launch (matches server `MAX_BUILT_AUTHORIZE_URL_LENGTH`). */
const MAX_AUTHORIZE_URL_LENGTH = 4096;
/** Maximum character length allowed for an AEAD-wrapped `/start-redirect?ticket=...` launch URL carrying base64url-encoded encrypted `authorizeUrl` + flow metadata. */
const MAX_LAUNCH_URL_LENGTH = 8192;
/** Polling interval (ms) to detect manual user dismissal of the OAuth popup window. */
const OAUTH_POPUP_CLOSE_POLL_MS = 400;
/** Maximum characters shown for an application description preview in binding pickers. */
const MAX_APPLICATION_DESCRIPTION_PREVIEW_CHARS = 80;
/** Fallback Font Awesome icon class used when a type lacks a valid icon class. */
export const DEFAULT_CONNECTED_ACCOUNT_ICON_CLASS = 'fa-solid fa-plug';
/** Fallback Font Awesome icon class used for Application binding target rows. */
export const DEFAULT_APPLICATION_ICON_CLASS = 'fa-solid fa-grid-2';
/** Fallback Font Awesome icon class used for AI Agent binding target rows. */
export const DEFAULT_AGENT_ICON_CLASS = 'fa-solid fa-robot';
/** Milliseconds in one minute for human-readable token expiry formatting. */
const MS_PER_MINUTE = 60 * 1000;
/** Milliseconds in one hour for human-readable token expiry formatting. */
const MS_PER_HOUR = 60 * MS_PER_MINUTE;
/** Milliseconds in one day for human-readable token expiry formatting. */
const MS_PER_DAY = 24 * MS_PER_HOUR;

/** Valid environment variable prefix format allowed in `OAuthConfigJSON.envPrefix`. */
const VALID_ENV_PREFIX_REGEX = /^[A-Z][A-Z0-9_]{1,63}$/;

/** Display order of connected account categories in the My Connected Accounts card grid. */
export const CONNECTED_ACCOUNT_CATEGORY_ORDER: readonly ConnectedAccountTypeCategory[] = [
    'Productivity',
    'Communication',
    'Meetings',
    'CRM',
    'Developer Tools',
    'Project Management',
    'Other',
] as const;

/** Safe, non-secret administrator setup hint derived from OAuth metadata (`OAuthConfigJSON` + `Code`). */
export interface ConnectedAccountSetupHint {
    EnvPrefix: string;
    ClientIdEnvVar: string;
    ClientSecretEnvVar: string;
    TenantIdEnvVar: string | null;
    CallbackPath: string;
    CredentialNames: readonly string[];
}

/** Catalog item combining `MJ: User Connected Account Types` metadata with live server OAuth/secret readiness. */
export interface ConnectedAccountTypeCatalogItem {
    TypeId: string;
    Name: string;
    Code: string;
    Category: ConnectedAccountTypeCategory;
    Description: string | null;
    IconClass: string | null;
    LogoURL: string | null;
    AuthFlow: ConnectedAccountAuthFlow;
    AllowMultiplePerUser: boolean;
    EnabledForOrg: boolean;
    /** False when org-level communication/provider policy blocks user delegated OAuth even though `EnabledForOrg` is true. */
    PolicyAllowed?: boolean;
    /** Sanitized explanation from server connect-policy evaluation when `EnabledForOrg` is true and `PolicyAllowed` is false. */
    PolicyBlockedReason?: string | null;
    Configured: boolean;
    Available: boolean;
    /** True when live server availability was fetched from `/oauth/connected-accounts/providers`; false on metadata-only fallback. */
    ServerAvailabilityKnown?: boolean;
    FieldSchema: ConnectedAccountFieldSchema | null;
    DefaultScopes?: readonly string[];
    AvailableScopes: readonly ConnectedAccountScopeOption[];
    Status: ConnectedAccountTypeStatus;
    SetupHint: ConnectedAccountSetupHint | null;
}

/** Raw server availability payload returned by `GET /oauth/connected-accounts/providers`. */
export interface RawConnectedAccountProviderAvailability {
    typeId?: string;
    name?: string;
    provider?: string;
    code?: string;
    slug?: string;
    category?: ConnectedAccountTypeCategory;
    description?: string | null;
    iconClass?: string | null;
    logoUrl?: string | null;
    authFlow?: ConnectedAccountAuthFlow;
    allowMultiplePerUser?: boolean;
    enabledForOrg?: boolean;
    policyAllowed?: boolean;
    policyBlockedReason?: string | null;
    configured?: boolean;
    available?: boolean;
    fieldSchema?: ConnectedAccountFieldSchema | null;
    defaultScopes?: string | null;
    availableScopes?: ConnectedAccountScopeOption[];
}

/** Top-level tab identifier in the My Connected Accounts resource. */
export type ConnectedAccountsTab = 'accounts' | 'admin';

/** Status filter values on the end-user `My Accounts` tab. */
export type MyAccountsStatusFilter = 'all' | 'active' | 'attention';

/** Readiness filter values on the Owner-only `Organization Connectors` tab. */
export type AdminConnectorsStatusFilter = 'all' | 'ready' | 'needs-setup' | 'disabled';

/** Legacy/combined status filter union preserved for backward compatibility. */
export type ConnectedAccountStatusFilter = 'all' | 'connected' | 'available';

/** Target option shown in the Access & Bindings drawer (either an AI Agent or an Application). */
export interface ConnectedAccountBindingTargetOption {
    EntityName: 'MJ: AI Agents' | 'MJ: Applications';
    EntityID: string;
    RecordID: string;
    Name: string;
    Subtitle: string | null;
    IconClass: string;
    IsPersonal?: boolean;
    OwnerUserID?: string | null;
    ActionNames?: readonly string[];
    SkillNames?: readonly string[];
}

/** Returns a sanitized Font Awesome class string, or `fallback` when the input fails strict token validation. */
export function SanitizeConnectedAccountIconClass(
    raw: string | null | undefined,
    fallback: string = DEFAULT_CONNECTED_ACCOUNT_ICON_CLASS
): string {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return fallback;
    }
    return ValidateConnectedAccountIconClass(trimmed) === null ? trimmed : fallback;
}

/** Returns a strictly validated `https:` logo URL with no embedded credentials, or `null` if unsafe/invalid. */
export function SanitizeConnectedAccountLogoUrl(raw: string | null | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return null;
    }
    return ValidateConnectedAccountLogoUrl(trimmed) === null ? trimmed : null;
}

/** Safely parses an absolute or root-relative HTTP(S) URL into its `.origin` without throwing. */
export function ParseUrlOriginSafe(url: string): string | null {
    try {
        const baseHref = typeof window !== 'undefined' ? window.location.href : undefined;
        const parsed = new URL(url, baseHref);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        return parsed.origin;
    } catch {
        return null;
    }
}

/**
 * Validates that a server-returned OAuth authorize URL is strictly `https:` without embedded credentials,
 * and optionally restricts the hostname to an explicit allowlist.
 */
export function ValidateOAuthAuthorizeUrl(
    rawUrl: string | null | undefined,
    allowedHosts?: readonly string[]
): string | null {
    const trimmed = (rawUrl ?? '').trim();
    if (!trimmed || trimmed.length > MAX_AUTHORIZE_URL_LENGTH) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
            return null;
        }
        if (allowedHosts && !allowedHosts.includes(parsed.hostname.toLowerCase())) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

/**
 * Validates a same-origin `start-redirect` launch URL returned by MJAPI (`M-1`) so first-party
 * popup navigation binds the `SameSite=Lax` HttpOnly browser cookie cleanly before provider consent.
 */
export function ValidateOAuthLaunchUrl(
    rawUrl: string | null | undefined,
    expectedOrigin: string,
    expectedTypeCode: string
): string | null {
    const trimmed = (rawUrl ?? '').trim();
    const cleanCode = expectedTypeCode.trim().toLowerCase();
    if (!trimmed || trimmed.length > MAX_LAUNCH_URL_LENGTH || !cleanCode) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            return null;
        }
        if (parsed.username || parsed.password) {
            return null;
        }
        if (parsed.origin.toLowerCase() !== expectedOrigin.toLowerCase()) {
            return null;
        }
        const rawPath = parsed.pathname.toLowerCase();
        const encodedSuffix = `/oauth/connected-accounts/${encodeURIComponent(cleanCode).toLowerCase()}/start-redirect`;
        const plainSuffix = `/oauth/connected-accounts/${cleanCode}/start-redirect`;
        if (!rawPath.endsWith(encodedSuffix) && !rawPath.endsWith(plainSuffix)) {
            return null;
        }
        return parsed.toString();
    } catch {
        return null;
    }
}

/** Completion payload posted back from the MJAPI OAuth callback HTML window via `postMessage`. */
export interface OAuthConsentPopupResult {
    type?: string;
    typeId?: string | null;
    provider?: string;
    typeCode?: string;
    slug?: string;
    status?: 'pending_completion' | 'connected' | 'error';
    code?: string | null;
    state?: string | null;
    externalEmail?: string | null;
    errorCode?: string | null;
    error?: string | null;
}

/** Context used by {@link ExecuteConnectedAccountFetch} to format actionable, sanitized network/CORS errors. */
export interface ConnectedAccountFetchContext {
    BaseUrl: string;
    Token: string;
    ActionDescription: string;
}

/** Replaces any literal occurrence of `secret` in `detail` with `[redacted]`. */
export function RedactConnectedAccountSecret(detail: string, secret: string): string {
    const trimmed = secret.trim();
    if (!trimmed) {
        return detail;
    }
    return detail.split(trimmed).join('[redacted]');
}

function getCurrentBrowserOrigin(): string | null {
    if (typeof window === 'undefined' || !window.location?.origin || window.location.origin === 'null') {
        return null;
    }
    return window.location.origin;
}

/** Formats a clear, sanitized error message when `fetch()` fails due to network unreachability or CORS rejection. */
export function FormatConnectedAccountNetworkError(context: ConnectedAccountFetchContext): string {
    const safeBaseUrl = RedactConnectedAccountSecret(context.BaseUrl, context.Token) || 'configured MJAPI endpoint';
    const currentOrigin = getCurrentBrowserOrigin();
    const originClause = currentOrigin ? ` from ${RedactConnectedAccountSecret(currentOrigin, context.Token)}` : '';
    return (
        `Unable to ${context.ActionDescription}: could not reach MJAPI (${safeBaseUrl})${originClause}. ` +
        `Check that MJAPI is running and that this Explorer origin is allowed via MJ_EXPLORER_URL or cors.allowedOrigins in MJAPI configuration.`
    );
}

/** Executes a connected-account REST `fetch()` and converts raw network/CORS rejections into actionable errors. */
export async function ExecuteConnectedAccountFetch(
    url: string,
    init: RequestInit,
    context: ConnectedAccountFetchContext
): Promise<Response> {
    try {
        return await fetch(url, init);
    } catch {
        throw new Error(FormatConnectedAccountNetworkError(context));
    }
}

/** Completes an authenticated (`H-1`) OAuth callback via `POST /oauth/connected-accounts/:typeCode/complete`. */
export async function CompleteOAuthPendingConnection(params: {
    BaseUrl: string;
    Token: string;
    TypeCode: string;
    Code: string;
    State: string;
}): Promise<{
    Success: boolean;
    ConnectedAccountId: string | null;
    ExternalEmail: string | null;
    ErrorMessage?: string;
}> {
    const resp = await ExecuteConnectedAccountFetch(
        `${params.BaseUrl}/oauth/connected-accounts/${encodeURIComponent(params.TypeCode)}/complete`,
        {
            method: 'POST',
            credentials: 'include',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${params.Token}`,
            },
            body: JSON.stringify({ code: params.Code, state: params.State }),
        },
        {
            BaseUrl: params.BaseUrl,
            Token: params.Token,
            ActionDescription: `complete ${params.TypeCode} connection`,
        }
    );
    const data = (await resp.json().catch(() => ({}))) as {
        success?: boolean;
        connectedAccountId?: string | null;
        externalEmail?: string | null;
        errorMessage?: string;
    };
    if (!resp.ok || !data.success) {
        return {
            Success: false,
            ConnectedAccountId: null,
            ExternalEmail: null,
            ErrorMessage: data.errorMessage
                ? RedactConnectedAccountSecret(data.errorMessage, params.Token)
                : undefined,
        };
    }
    return {
        Success: true,
        ConnectedAccountId: data.connectedAccountId ?? null,
        ExternalEmail: data.externalEmail ?? null,
    };
}

/**
 * Opens an OAuth consent popup after validating `https:` authorize target (plus optional `launchUrl`
 * first-party `start-redirect`), enforcing strict `event.origin` AND `event.source === popupWindow`,
 * and monitoring `popupWindow.closed` so manual dismissal resets busy state immediately. Returns an
 * idempotent cleanup callback safe for `ngOnDestroy`.
 */
export function LaunchOAuthConsentPopup(params: {
    AuthorizeUrl: string;
    LaunchUrl?: string | null;
    AllowedAuthorizeHosts?: readonly string[];
    ExpectedOrigin: string;
    ExpectedTypeCode?: string;
    WindowName?: string;
    OnComplete: (payload: OAuthConsentPopupResult) => void;
    OnManualClose: () => void;
}): (() => void) | null {
    const safeAuthorizeUrl = ValidateOAuthAuthorizeUrl(params.AuthorizeUrl, params.AllowedAuthorizeHosts);
    if (!safeAuthorizeUrl) {
        throw new Error('Server returned an unsafe OAuth authorization URL.');
    }
    let popupTargetUrl = safeAuthorizeUrl;
    if (params.LaunchUrl) {
        const safeLaunchUrl = ValidateOAuthLaunchUrl(
            params.LaunchUrl,
            params.ExpectedOrigin,
            params.ExpectedTypeCode ?? ''
        );
        if (!safeLaunchUrl) {
            throw new Error('Server returned an untrusted OAuth launch URL.');
        }
        popupTargetUrl = safeLaunchUrl;
    }

    let popupWindow: Window | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let cleaned = false;

    const cleanup = (): void => {
        if (cleaned) {
            return;
        }
        cleaned = true;
        window.removeEventListener('message', messageHandler);
        if (pollTimer !== null) {
            clearInterval(pollTimer);
            pollTimer = null;
        }
    };

    const messageHandler = (event: MessageEvent): void => {
        if (event.origin !== params.ExpectedOrigin || !popupWindow || event.source !== popupWindow) {
            return;
        }
        const payload = event.data as OAuthConsentPopupResult | null;
        if (!payload || payload.type !== 'mj-connected-account-oauth-complete') {
            return;
        }
        if (
            params.ExpectedTypeCode &&
            ((payload.typeCode && payload.typeCode !== params.ExpectedTypeCode) ||
                (payload.slug && payload.slug !== params.ExpectedTypeCode))
        ) {
            return;
        }
        cleanup();
        params.OnComplete(payload);
    };

    window.addEventListener('message', messageHandler);

    const left = Math.max(0, Math.round((window.screen.width - DEFAULT_OAUTH_POPUP_WIDTH_PX) / 2));
    const top = Math.max(0, Math.round((window.screen.height - DEFAULT_OAUTH_POPUP_HEIGHT_PX) / 2));
    const windowSlug = params.ExpectedTypeCode ? params.ExpectedTypeCode.replace(/[^a-zA-Z0-9_-]/g, '_') : 'flow';
    const windowName = params.WindowName ?? `mj-connected-account-oauth-${windowSlug}-${Date.now()}`;
    popupWindow = window.open(
        popupTargetUrl,
        windowName,
        `width=${DEFAULT_OAUTH_POPUP_WIDTH_PX},height=${DEFAULT_OAUTH_POPUP_HEIGHT_PX},left=${left},top=${top},popup=yes`
    );
    if (!popupWindow) {
        cleanup();
        return null;
    }

    pollTimer = setInterval(() => {
        try {
            if (popupWindow && popupWindow.closed) {
                cleanup();
                params.OnManualClose();
            }
        } catch {
            cleanup();
            params.OnManualClose();
        }
    }, OAUTH_POPUP_CLOSE_POLL_MS);

    return cleanup;
}

/** Returns true when `authFlow` uses OAuth2 authorization-code popup sign-in. */
export function IsOAuthAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'OAuth2 PKCE' || authFlow === 'OAuth2';
}

/** Returns true when `authFlow` uses direct user-entered secret credentials (`FieldSchemaJSON`). */
export function IsSecretAuthFlow(authFlow: ConnectedAccountAuthFlow): boolean {
    return authFlow === 'API Key' || authFlow === 'Personal Access Token';
}

/** Formats a relative expiry string like `"Expires in 54m"`, `"Expires in 2h 15m"`, `"Expires in 3d"`, or `"Expired"`. */
export function FormatTokenExpiryRelative(
    expiresAt: Date | string | null | undefined,
    nowMs: number = Date.now()
): string | null {
    if (!expiresAt) {
        return null;
    }
    const expMs = expiresAt instanceof Date ? expiresAt.getTime() : Date.parse(String(expiresAt));
    if (!Number.isFinite(expMs)) {
        return null;
    }
    const diffMs = expMs - nowMs;
    if (diffMs <= 0) {
        return 'Expired';
    }
    if (diffMs < MS_PER_MINUTE) {
        return 'Expires in <1m';
    }
    if (diffMs < MS_PER_HOUR) {
        const mins = Math.round(diffMs / MS_PER_MINUTE);
        return `Expires in ${mins}m`;
    }
    if (diffMs < MS_PER_DAY) {
        const hours = Math.floor(diffMs / MS_PER_HOUR);
        const mins = Math.round((diffMs % MS_PER_HOUR) / MS_PER_MINUTE);
        return mins > 0 ? `Expires in ${hours}h ${mins}m` : `Expires in ${hours}h`;
    }
    const days = Math.round(diffMs / MS_PER_DAY);
    return `Expires in ${days}d`;
}

/** Formats a concise human identity badge such as `"Connected as alex.morgan@northstar.example · Expires in 54m"`. */
export function FormatAccountIdentityBadge(
    account: Pick<MJUserConnectedAccountEntity, 'ExternalEmail' | 'DisplayName' | 'ExternalAccountID' | 'Status' | 'ExpiresAt'>,
    nowMs: number = Date.now()
): string {
    const identity =
        account.ExternalEmail?.trim() ||
        account.DisplayName?.trim() ||
        account.ExternalAccountID?.trim() ||
        'Personal account';
    const prefix = account.Status === 'Connected' ? `Connected as ${identity}` : `${account.Status}: ${identity}`;
    if (account.Status !== 'Connected') {
        return prefix;
    }
    const expiry = FormatTokenExpiryRelative(account.ExpiresAt, nowMs);
    return expiry ? `${prefix} · ${expiry}` : prefix;
}

/** Identity/refresh OAuth scopes that should remain selected on reconnect when present in defaults. */
const REQUIRED_IDENTITY_DEFAULT_SCOPES = new Set<string>([
    'openid',
    'profile',
    'email',
    'offline_access',
    'user.read',
    'user:read',
]);

/** Splits a space- or comma-delimited OAuth scope string (or array) into deduplicated tokens. */
export function ParseOAuthScopeTokens(raw: string | readonly string[] | null | undefined): string[] {
    if (!raw) {
        return [];
    }
    const parts = Array.isArray(raw) ? raw : String(raw).split(/[\s,]+/);
    const seen = new Set<string>();
    const tokens: string[] = [];
    for (const part of parts) {
        const trimmed = typeof part === 'string' ? part.trim() : '';
        if (!trimmed) {
            continue;
        }
        const lower = trimmed.toLowerCase();
        if (!seen.has(lower)) {
            seen.add(lower);
            tokens.push(trimmed);
        }
    }
    return tokens;
}

/**
 * Returns non-toggleable base OAuth scopes (e.g. `openid`, `profile`, `email`, `offline_access`)
 * that are present in `DefaultScopes` but not listed as checkboxes in `AvailableScopes`.
 */
export function ExtractRequiredBaseOAuthScopes(
    type: Pick<ConnectedAccountTypeCatalogItem, 'DefaultScopes' | 'AvailableScopes'>
): string[] {
    const availableLower = new Set(type.AvailableScopes.map((opt) => opt.scope.trim().toLowerCase()));
    return ParseOAuthScopeTokens(type.DefaultScopes).filter((s) => !availableLower.has(s.toLowerCase()));
}

/** Extracts a lowercase lookup set of currently granted OAuth scopes from an existing account record. */
export function ExtractCurrentlyGrantedScopeSet(
    existingAccount: Pick<MJUserConnectedAccountEntity, 'GrantedScopes'> | null | undefined
): Set<string> {
    return new Set(ParseOAuthScopeTokens(existingAccount?.GrantedScopes).map((s) => s.toLowerCase()));
}

/**
 * Computes the initial checked subset of `AvailableScopes` for the OAuth Connect / Reconnect wizard:
 * - On reconnect (when `existingAccount.GrantedScopes` has known scopes): union of currently granted
 *   scopes and required identity defaults (`User.Read`, `user:read`), preserving canonical casing.
 * - On new connect (or when `GrantedScopes` is empty): `DefaultScopes` intersecting `AvailableScopes`,
 *   falling back to all `AvailableScopes` if no defaults are configured.
 */
export function BuildInitialSelectedOAuthScopes(
    type: Pick<ConnectedAccountTypeCatalogItem, 'DefaultScopes' | 'AvailableScopes'>,
    existingAccount?: Pick<MJUserConnectedAccountEntity, 'GrantedScopes'> | null
): string[] {
    if (type.AvailableScopes.length === 0) {
        return [];
    }
    const availableByLower = new Map<string, string>();
    for (const opt of type.AvailableScopes) {
        const clean = opt.scope.trim();
        if (clean && !availableByLower.has(clean.toLowerCase())) {
            availableByLower.set(clean.toLowerCase(), clean);
        }
    }

    const defaultTokens = ParseOAuthScopeTokens(type.DefaultScopes);
    const grantedTokens = ParseOAuthScopeTokens(existingAccount?.GrantedScopes);
    const matchedGranted = grantedTokens
        .map((s) => availableByLower.get(s.toLowerCase()))
        .filter((s): s is string => Boolean(s));

    if (existingAccount && matchedGranted.length > 0) {
        const selected = new Set<string>(matchedGranted);
        for (const def of defaultTokens) {
            const lower = def.toLowerCase();
            const canonical = availableByLower.get(lower);
            if (canonical && REQUIRED_IDENTITY_DEFAULT_SCOPES.has(lower)) {
                selected.add(canonical);
            }
        }
        return Array.from(selected);
    }

    const matchedDefaults = defaultTokens
        .map((s) => availableByLower.get(s.toLowerCase()))
        .filter((s): s is string => Boolean(s));
    if (matchedDefaults.length > 0) {
        return matchedDefaults;
    }

    return Array.from(availableByLower.values());
}

/**
 * Combines required non-toggleable base scopes (`openid`, `profile`, `email`, `offline_access`)
 * with the user's selected `AvailableScopes` into the final ordered scope list sent to `/start`.
 */
export function BuildSubmittedOAuthScopes(
    type: Pick<ConnectedAccountTypeCatalogItem, 'DefaultScopes' | 'AvailableScopes'>,
    selectedAvailableScopes: readonly string[]
): string[] {
    if (type.AvailableScopes.length === 0) {
        return [];
    }
    const baseScopes = ExtractRequiredBaseOAuthScopes(type);
    return ParseOAuthScopeTokens([...baseScopes, ...selectedAvailableScopes]);
}

/** Safely parses `MJUserConnectedAccountBindingEntity.AllowedScopesJSON` into a string array (empty => no scopes). */
export function ParseBindingAllowedScopes(raw: string | null | undefined): string[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const parsed = SafeJSONParse<unknown>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed
        .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
        .map((item) => item.trim());
}

/**
 * Parses `AllowedScopesJSON` strictly with exact parity to backend `ParseBindingAllowedScopesStrict`:
 * - `null` / blank -> `null` (all account scopes permitted)
 * - `'[]'` -> `[]` (explicit fail-closed zero permitted scopes)
 * - Valid JSON string array -> cleaned custom allowlist
 * - Corrupt / invalid JSON that the backend denies -> `[]` (fail-closed; NEVER widens to `null`)
 */
export function ParseBindingAllowedScopesNullable(raw: string | null | undefined): string[] | null {
    const parsed = ParseStrictBindingAllowedScopes(raw);
    return parsed.Valid ? parsed.Scopes : [];
}

/**
 * Serializes selected binding scopes to `AllowedScopesJSON`.
 * - Pass `allowAllScopes = true` explicitly to emit `null` (all account scopes permitted).
 * - Otherwise emits a JSON array (including `'[]'` when empty = zero scopes permitted, never silently widening).
 */
export function SerializeBindingAllowedScopes(
    scopes: readonly string[],
    allowAllScopes: boolean = false
): string | null {
    if (allowAllScopes) {
        return null;
    }
    const unique = Array.from(new Set(scopes.map((s) => s.trim()).filter(Boolean)));
    return JSON.stringify(unique);
}

/** Client-side validation for `FieldSchemaJSON` forms before submitting to `/connect-secret`. */
export function ValidateSecretFormInputs(
    schema: ConnectedAccountFieldSchema | null,
    values: Readonly<Record<string, string>>
): string | null {
    if (!schema || !Array.isArray(schema.fields) || schema.fields.length === 0) {
        return 'This account type does not have a configured credential form schema.';
    }
    for (const field of schema.fields) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(field.name)) {
            return 'Invalid credential schema field configuration.';
        }
        const raw = Object.hasOwn(values, field.name) ? values[field.name] : '';
        const val = (typeof raw === 'string' ? raw : '').trim();
        if (field.required && !val) {
            return `${field.label || field.name} is required.`;
        }
        if (val && field.type === 'url') {
            if (!ValidateOAuthAuthorizeUrl(val)) {
                return `${field.label || field.name} must be a valid HTTPS URL.`;
            }
        }
    }
    return null;
}

/** Initializes non-secret form values for a `FieldSchemaJSON` credential dialog (never pre-fills password fields). */
export function BuildInitialSecretFieldValues(
    type: ConnectedAccountTypeCatalogItem,
    existingAccount?: MJUserConnectedAccountEntity | null
): Record<string, string> {
    const values: Record<string, string> = {};
    for (const field of type.FieldSchema?.fields ?? []) {
        if (FORBIDDEN_PROTOTYPE_KEYS.has(field.name)) {
            continue;
        }
        if (field.type === 'password') {
            values[field.name] = '';
        } else if (field.isExternalEmail && existingAccount?.ExternalEmail) {
            values[field.name] = existingAccount.ExternalEmail;
        } else if (field.isDisplayName && existingAccount?.DisplayName) {
            values[field.name] = existingAccount.DisplayName;
        } else if (field.isExternalAccountId && existingAccount?.ExternalAccountID) {
            values[field.name] = existingAccount.ExternalAccountID;
        } else {
            values[field.name] = '';
        }
    }
    return values;
}

/** Derives non-secret env-var & OAuth callback setup instructions for Owner admins from `OAuthConfigJSON`. */
export function ExtractConnectedAccountTypeSetupHint(
    type: Pick<MJUserConnectedAccountTypeEntity, 'Code' | 'AuthFlow' | 'OAuthConfigJSON'>
): ConnectedAccountSetupHint | null {
    if (!IsOAuthAuthFlow(type.AuthFlow)) {
        return null;
    }
    const cleanCode = type.Code.trim();
    const cfg = type.OAuthConfigJSON ? SafeJSONParse<ConnectedAccountOAuthConfig>(type.OAuthConfigJSON) ?? null : null;
    const rawPrefix = cfg?.envPrefix?.trim() ?? '';
    const fallbackCodePart = cleanCode.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'CUSTOM';
    const envPrefix = VALID_ENV_PREFIX_REGEX.test(rawPrefix) ? rawPrefix : `OAUTH_${fallbackCodePart}`;
    const usesTenantTemplate = Boolean(
        cfg?.defaultTenantId ||
            cfg?.authorizeUrl?.includes('{tenantId}') ||
            cfg?.tokenUrl?.includes('{tenantId}')
    );
    const credentialNames = Array.isArray(cfg?.credentialNames)
        ? cfg.credentialNames.filter((name): name is string => typeof name === 'string' && name.trim().length > 0)
        : [];
    return {
        EnvPrefix: envPrefix,
        ClientIdEnvVar: `${envPrefix}_CLIENT_ID`,
        ClientSecretEnvVar: `${envPrefix}_CLIENT_SECRET`,
        TenantIdEnvVar: usesTenantTemplate ? `${envPrefix}_TENANT_ID` : null,
        CallbackPath: `/oauth/connected-accounts/${encodeURIComponent(cleanCode)}/callback`,
        CredentialNames: credentialNames,
    };
}

/** Merges `MJ: User Connected Account Types` entities with live server readiness metadata. */
export function MergeConnectedAccountTypeCatalog(
    entities: readonly MJUserConnectedAccountTypeEntity[],
    serverMap: UUIDMap<RawConnectedAccountProviderAvailability>
): ConnectedAccountTypeCatalogItem[] {
    return entities.map((e) => {
        const server = serverMap.Get(e.ID);
        const oauthCfg = e.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(e.OAuthConfigJSON) ?? null
            : null;
        const fieldSchema =
            server?.fieldSchema ??
            (e.FieldSchemaJSON ? SafeJSONParse<ConnectedAccountFieldSchema>(e.FieldSchemaJSON) ?? null : null);
        const defaultScopes = ParseOAuthScopeTokens(server?.defaultScopes ?? oauthCfg?.defaultScopes);
        const availableScopes =
            server?.availableScopes ?? oauthCfg?.availableScopes ?? fieldSchema?.availableScopes ?? [];
        const enabledForOrg = server?.enabledForOrg ?? Boolean(e.IsEnabledForOrg);
        const policyAllowed = server?.policyAllowed ?? true;
        const policyBlockedReason =
            enabledForOrg &&
            !policyAllowed &&
            typeof server?.policyBlockedReason === 'string' &&
            server.policyBlockedReason.trim()
                ? server.policyBlockedReason.trim()
                : null;
        const configured =
            server?.configured ??
            (IsSecretAuthFlow(e.AuthFlow) ? Boolean(fieldSchema?.fields?.length) : false);
        return {
            TypeId: e.ID,
            Name: e.Name,
            Code: e.Code,
            Category: e.Category,
            Description: e.Description ?? null,
            IconClass: SanitizeConnectedAccountIconClass(e.IconClass ?? server?.iconClass),
            LogoURL: SanitizeConnectedAccountLogoUrl(e.LogoURL ?? server?.logoUrl),
            AuthFlow: e.AuthFlow,
            AllowMultiplePerUser: Boolean(e.AllowMultiplePerUser),
            EnabledForOrg: enabledForOrg,
            PolicyAllowed: policyAllowed,
            PolicyBlockedReason: policyBlockedReason,
            Configured: configured,
            Available: server?.available ?? (enabledForOrg && policyAllowed && configured),
            ServerAvailabilityKnown: Boolean(server),
            FieldSchema: fieldSchema,
            DefaultScopes: defaultScopes,
            AvailableScopes: availableScopes,
            Status: e.Status,
            SetupHint: ExtractConnectedAccountTypeSetupHint(e),
        };
    });
}

/** Input shape for {@link BuildConnectedAccountsAgentContext}. Never include tokens, secrets, or admin config. */
export interface ConnectedAccountsAgentContextInput {
    ActiveTab?: ConnectedAccountsTab;
    CanManageOrgConnectors?: boolean;
    SearchText: string;
    CategoryFilter: string;
    StatusFilter: string;
    Types: readonly ConnectedAccountTypeCatalogItem[];
    ActiveAccounts: readonly MJUserConnectedAccountEntity[];
    AttentionAccountCount?: number;
    EnabledBindingCount: number;
    EnabledWorkSurfaceCount?: number;
    TotalWorkSurfaceCount?: number;
    VisibleTypeNames: readonly string[];
    SelectedAccountForBindingsLabel: string | null;
}

/**
 * Builds the read-only agent context payload for `ConnectedAccountsResource`.
 * Security invariant: publishes counts, category/status filters, and bounded display names only —
 * NEVER access tokens, API keys, refresh tokens, env var hints, or secret field values.
 */
export function BuildConnectedAccountsAgentContext(
    input: ConnectedAccountsAgentContextInput
): Record<string, unknown> {
    const visibleTypes = BoundNameList(input.VisibleTypeNames);
    const connectedNames = BoundNameList(
        input.ActiveAccounts.map((a) => (a.Label ? `${a.Type || 'Account'} (${a.Label})` : a.Type || 'Account'))
    );
    const availableCount = input.Types.filter((t) => t.EnabledForOrg && t.Available).length;
    return {
        Surface: 'my-connected-accounts',
        ActiveTab: input.CanManageOrgConnectors ? (input.ActiveTab ?? 'accounts') : 'accounts',
        SearchText: input.SearchText,
        CategoryFilter: input.CategoryFilter,
        StatusFilter: input.StatusFilter,
        TotalTypeCount: input.CanManageOrgConnectors ? input.Types.length : availableCount,
        AvailableTypeCount: availableCount,
        ConnectedAccountCount: input.ActiveAccounts.length,
        AttentionAccountCount: input.AttentionAccountCount ?? 0,
        EnabledBindingCount: input.EnabledBindingCount,
        EnabledWorkSurfaceCount: input.EnabledWorkSurfaceCount ?? 0,
        TotalWorkSurfaceCount: input.TotalWorkSurfaceCount ?? 0,
        VisibleTypes: visibleTypes,
        VisibleTypesTruncated: input.VisibleTypeNames.length > visibleTypes.length,
        ConnectedAccounts: connectedNames,
        BindingsDrawerOpen: Boolean(input.SelectedAccountForBindingsLabel),
        SelectedAccountForBindings: input.SelectedAccountForBindingsLabel,
    };
}

/** Resolves whether a given connected account has an explicit binding for `(entityName, recordId)`. */
export function FindBindingForTarget(
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    accountId: string,
    targetEntityId: string | null,
    targetEntityName: string,
    targetRecordId: string
): MJUserConnectedAccountBindingEntity | null {
    return (
        bindings.find(
            (b) =>
                UUIDsEqual(b.UserConnectedAccountID, accountId) &&
                UUIDsEqual(b.TargetRecordID, targetRecordId) &&
                ((targetEntityId && UUIDsEqual(b.TargetEntityID, targetEntityId)) ||
                    (b.TargetEntity ?? '').trim().toLowerCase() === targetEntityName.toLowerCase())
        ) ?? null
    );
}

/** Lightweight projection of `MJ: AI Agents` loaded via `ResultType: 'simple'` for binding target pickers. */
export interface SimpleAgentBindingRow {
    ID: string;
    Name?: string | null;
    Description?: string | null;
    ParentID?: string | null;
    BaseAgentID?: string | null;
    OwnerUserID?: string | null;
    IconClass?: string | null;
}

/** Lightweight projection of `MJ: Applications` loaded via `ResultType: 'simple'` for binding target pickers. */
export interface SimpleApplicationBindingRow {
    ID: string;
    Name: string;
    Description?: string | null;
    Icon?: string | null;
}

/** Projects lightweight agent and application rows into sorted `ConnectedAccountBindingTargetOption` lists. */
export function BuildBindingTargetOptions(params: {
    Agents: readonly SimpleAgentBindingRow[];
    Applications: readonly SimpleApplicationBindingRow[];
    AiAgentsEntityId: string | null;
    ApplicationsEntityId: string | null;
    CurrentUserId: string | null;
    AgentActionsByAgentId?: UUIDMap<string[]>;
    AgentSkillsByAgentId?: UUIDMap<string[]>;
}): {
    AgentTargets: ConnectedAccountBindingTargetOption[];
    ApplicationTargets: ConnectedAccountBindingTargetOption[];
} {
    const {
        Agents,
        Applications,
        AiAgentsEntityId,
        ApplicationsEntityId,
        CurrentUserId,
        AgentActionsByAgentId,
        AgentSkillsByAgentId,
    } = params;
    const collectCapabilityNames = (
        map: UUIDMap<string[]> | undefined,
        agent: SimpleAgentBindingRow
    ): string[] => {
        if (!map) {
            return [];
        }
        const combined = new Set<string>();
        for (const item of map.Get(agent.ID) ?? []) {
            combined.add(item);
        }
        if (agent.BaseAgentID) {
            for (const item of map.Get(agent.BaseAgentID) ?? []) {
                combined.add(item);
            }
        }
        return Array.from(combined);
    };

    const agentTargets: ConnectedAccountBindingTargetOption[] = AiAgentsEntityId
        ? Agents.filter((a) => a.ParentID == null || Boolean(a.BaseAgentID))
              .sort((a, b) => {
                  const aOwned = CurrentUserId && a.OwnerUserID && UUIDsEqual(a.OwnerUserID, CurrentUserId) ? 0 : 1;
                  const bOwned = CurrentUserId && b.OwnerUserID && UUIDsEqual(b.OwnerUserID, CurrentUserId) ? 0 : 1;
                  if (aOwned !== bOwned) {
                      return aOwned - bOwned;
                  }
                  return (a.Name ?? '').localeCompare(b.Name ?? '');
              })
              .map((a) => {
                  const isPersonal = Boolean(CurrentUserId && a.OwnerUserID && UUIDsEqual(a.OwnerUserID, CurrentUserId));
                  const trimmedDesc = a.Description?.trim() || null;
                  const subtitle = trimmedDesc
                      ? trimmedDesc.slice(0, MAX_APPLICATION_DESCRIPTION_PREVIEW_CHARS)
                      : isPersonal
                        ? 'Personal agent'
                        : 'Shared agent';
                  return {
                      EntityName: 'MJ: AI Agents' as const,
                      EntityID: AiAgentsEntityId,
                      RecordID: a.ID,
                      Name: a.Name?.trim() || 'Unnamed Agent',
                      Subtitle: subtitle,
                      IconClass: SanitizeConnectedAccountIconClass(a.IconClass, DEFAULT_AGENT_ICON_CLASS),
                      IsPersonal: isPersonal,
                      OwnerUserID: a.OwnerUserID ?? null,
                      ActionNames: collectCapabilityNames(AgentActionsByAgentId, a),
                      SkillNames: collectCapabilityNames(AgentSkillsByAgentId, a),
                  };
              })
        : [];

    const appTargets: ConnectedAccountBindingTargetOption[] = ApplicationsEntityId
        ? Applications.map((app) => ({
              EntityName: 'MJ: Applications' as const,
              EntityID: ApplicationsEntityId,
              RecordID: app.ID,
              Name: app.Name,
              Subtitle: app.Description?.slice(0, MAX_APPLICATION_DESCRIPTION_PREVIEW_CHARS) || 'Explorer Application',
              IconClass: SanitizeConnectedAccountIconClass(app.Icon, DEFAULT_APPLICATION_ICON_CLASS),
          }))
        : [];

    return { AgentTargets: agentTargets, ApplicationTargets: appTargets };
}


/** Projects a `ConnectedAccountBindingTargetOption` into an L0 `BindingTargetDescriptor`. */
export function MapTargetOptionToDescriptor(
    target: ConnectedAccountBindingTargetOption
): BindingTargetDescriptor {
    const isAgent = target.EntityName === 'MJ: AI Agents';
    return {
        Id: target.RecordID,
        Kind: isAgent ? 'agent' : 'application',
        Name: target.Name,
        Subtitle: target.Subtitle,
        BadgeLabel: isAgent ? (target.IsPersonal ? 'My Agent' : 'Shared') : 'Application',
        IsPersonal: Boolean(target.IsPersonal),
        OwnerUserId: target.OwnerUserID ?? null,
        IconClass: target.IconClass,
        ActionNames: target.ActionNames ?? [],
        SkillNames: target.SkillNames ?? [],
    };
}

/** Minimal read-only account-type metadata shape shared by catalog items and simple RunView projections. */
export interface ConnectedAccountTypeLike {
    ID?: string | null;
    TypeId?: string | null;
    Name: string;
    Code: string;
    Category?: string | null;
    IconClass?: string | null;
    LogoURL?: string | null;
    AvailableScopes?: readonly ConnectedAccountScopeOption[];
    OAuthConfigJSON?: string | null;
    FieldSchemaJSON?: string | null;
}

/** Extracts selectable OAuth scope options from either a catalog item or raw type JSON columns. */
export function ExtractAccountTypeAvailableScopes(
    accountType: ConnectedAccountTypeLike | null | undefined
): readonly ConnectedAccountScopeOption[] {
    if (!accountType) {
        return [];
    }
    if (accountType.AvailableScopes && accountType.AvailableScopes.length > 0) {
        return accountType.AvailableScopes;
    }
    const oauthCfg = accountType.OAuthConfigJSON
        ? SafeJSONParse<ConnectedAccountOAuthConfig>(accountType.OAuthConfigJSON)
        : null;
    if (oauthCfg?.availableScopes?.length) {
        return oauthCfg.availableScopes;
    }
    const fieldSchema = accountType.FieldSchemaJSON
        ? SafeJSONParse<ConnectedAccountFieldSchema>(accountType.FieldSchemaJSON)
        : null;
    return fieldSchema?.availableScopes ?? [];
}

/** Projects a connected account entity + optional account-type descriptor into an L0 `ConnectedAccountDescriptor`. */
export function MapAccountToDescriptor(
    account: MJUserConnectedAccountEntity,
    accountType: ConnectedAccountTypeLike | null
): ConnectedAccountDescriptor {
    const identity =
        account.ExternalEmail?.trim() ||
        account.DisplayName?.trim() ||
        account.ExternalAccountID?.trim() ||
        FormatAccountIdentityBadge(account);
    const availableScopes = ExtractAccountTypeAvailableScopes(accountType);
    return {
        AccountId: account.ID,
        AccountTypeId: accountType?.TypeId ?? accountType?.ID ?? account.TypeID ?? null,
        ProviderName: accountType?.Name || account.Type || 'Connected Account',
        ProviderCode: accountType?.Code || account.Type || '',
        ProviderCategory: accountType?.Category ?? null,
        Label: account.Label?.trim() || null,
        IdentitySummary: identity,
        Status: account.Status || 'Connected',
        IconClass: SanitizeConnectedAccountIconClass(accountType?.IconClass),
        LogoUrl: accountType?.LogoURL ?? null,
        AvailableScopes: availableScopes.map((opt) => ({
            Scope: opt.scope,
            Label: opt.label,
            Description: opt.description ?? null,
        })),
    };
}

/** Projects committed binding rows for a single connected account into L0 `TargetBindingState[]` using UUIDMap indexing. */
export function MapAccountBindingsToTargetStates(
    accountId: string,
    bindings: readonly MJUserConnectedAccountBindingEntity[],
    agentTargets: readonly ConnectedAccountBindingTargetOption[],
    applicationTargets: readonly ConnectedAccountBindingTargetOption[]
): TargetBindingState[] {
    const bindingsByAccount = GroupByUUID(bindings, (b) => b.UserConnectedAccountID);
    const accountBindings = bindingsByAccount.Get(accountId) ?? [];
    const bindingsByTargetRecord = GroupByUUID(accountBindings, (b) => b.TargetRecordID);

    const states: TargetBindingState[] = [];
    const appendForList = (
        targets: readonly ConnectedAccountBindingTargetOption[],
        kind: 'agent' | 'application'
    ): void => {
        for (const target of targets) {
            const candidates = bindingsByTargetRecord.Get(target.RecordID);
            if (!candidates || candidates.length === 0) {
                continue;
            }
            const match = FindBindingForTarget(
                candidates,
                accountId,
                target.EntityID,
                target.EntityName,
                target.RecordID
            );
            if (!match) {
                continue;
            }
            const parsed = ParseStrictBindingAllowedScopes(match.AllowedScopesJSON);
            states.push({
                AccountId: accountId,
                TargetId: target.RecordID,
                Kind: kind,
                BindingId: match.ID,
                IsBound: true,
                IsEnabled: Boolean(match.IsEnabled),
                AllowedScopes: parsed.Valid ? parsed.Scopes : [],
                HasInvalidScopes: !parsed.Valid,
            });
        }
    };
    appendForList(agentTargets, 'agent');
    appendForList(applicationTargets, 'application');
    return states;
}
