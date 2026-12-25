/**
 * @fileoverview Dynamic `GET /auth/providers` catalog discovery with reachability status,
 * Tier 1 vs Tier 3 server switching validation, clickable legal-link sanitization,
 * configurable login tagline resolution, registered Apple/OIDC sign-in handlers,
 * and strict `__DEV__` gating for developer options.
 */

import type { PublicAuthProviderInfo } from '@memberjunction/core';
import { BaseSingleton } from '@memberjunction/global';
import type { MobileHydrationFetchOptions, MobileScopedLoginScreen } from '@/brand/runtime-brand-hydration';

/** Default sign-in tagline when neither brand config nor remote login screen supplies one. */
export const DEFAULT_LOGIN_TAGLINE = 'Talk to your data. Anywhere.';

const DEFAULT_AUTH_CATALOG_TIMEOUT_MS = 5000; // 5s timeout so offline login falls back cleanly
const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f]/;
const MAX_DISPLAY_TEXT_LEN = 120; // Bounds provider display names and taglines rendered on login

/** Normalized auth provider button descriptor rendered by `app/login.tsx`. */
export interface LoginAuthButtonOption {
    readonly Key: string;
    readonly Kind: 'auth0' | 'msal' | 'apple' | 'oidc';
    readonly DisplayName: string;
    readonly ProviderName: string;
    readonly Ready: boolean;
    readonly IsDefault: boolean;
    /** `true` when sourced from workspace `GET /auth/providers`, `false` when from build-time env fallback. */
    readonly FromCatalog: boolean;
    readonly ClientId?: string;
    readonly Domain?: string;
    readonly Issuer?: string;
    readonly Scopes?: readonly string[];
}

/** Context supplied to an optional registered Apple or generic OIDC sign-in handler. */
export interface ExternalAuthSignInContext {
    readonly Option: LoginAuthButtonOption;
    readonly ActiveServerUrl: string;
}

/** Optional external auth provider handler returning an authenticated JWT/idToken. */
export type ExternalAuthSignInHandler = (ctx: ExternalAuthSignInContext) => Promise<string>;

/**
 * Process-wide singleton holding optional Apple Sign In and generic OIDC sign-in handlers.
 * Buttons for `'apple'` and `'oidc'` are rendered ONLY when a matching handler is registered,
 * preventing non-functional buttons from reaching production builds or App Review.
 */
class ExternalAuthHandlerRegistry extends BaseSingleton<ExternalAuthHandlerRegistry> {
    private appleHandler: ExternalAuthSignInHandler | null = null;
    private oidcHandler: ExternalAuthSignInHandler | null = null;

    public constructor() {
        super();
    }

    public static get Instance(): ExternalAuthHandlerRegistry {
        return ExternalAuthHandlerRegistry.getInstance<ExternalAuthHandlerRegistry>();
    }

    public GetAppleHandler(): ExternalAuthSignInHandler | null {
        return this.appleHandler;
    }

    public SetAppleHandler(handler: ExternalAuthSignInHandler | null): void {
        this.appleHandler = handler;
    }

    public GetOidcHandler(): ExternalAuthSignInHandler | null {
        return this.oidcHandler;
    }

    public SetOidcHandler(handler: ExternalAuthSignInHandler | null): void {
        this.oidcHandler = handler;
    }
}

/** Registers (or clears with `null`) the native Sign in with Apple handler. */
export function RegisterAppleSignInHandler(handler: ExternalAuthSignInHandler | null): void {
    ExternalAuthHandlerRegistry.Instance.SetAppleHandler(handler);
}

/** Returns the registered Sign in with Apple handler, or `null` when unavailable. */
export function GetAppleSignInHandler(): ExternalAuthSignInHandler | null {
    return ExternalAuthHandlerRegistry.Instance.GetAppleHandler();
}

/** Registers (or clears with `null`) the generic OIDC provider sign-in handler. */
export function RegisterOidcSignInHandler(handler: ExternalAuthSignInHandler | null): void {
    ExternalAuthHandlerRegistry.Instance.SetOidcHandler(handler);
}

/** Returns the registered generic OIDC sign-in handler, or `null` when unavailable. */
export function GetOidcSignInHandler(): ExternalAuthSignInHandler | null {
    return ExternalAuthHandlerRegistry.Instance.GetOidcHandler();
}

/** Structured reachability outcome returned by {@link FetchAuthProviderCatalogWithStatus}. */
export interface AuthProviderCatalogFetchResult {
    readonly Reachable: boolean;
    readonly Status: 'ok' | 'http-error' | 'network-error' | 'invalid-response';
    readonly HttpStatus?: number;
    readonly ErrorMessage: string | null;
    readonly Providers: PublicAuthProviderInfo[];
}

/** Input parameters for {@link ResolveLoginAuthOptions}. */
export interface ResolveLoginAuthOptionsParams {
    readonly DiscoveredProviders: readonly PublicAuthProviderInfo[];
    readonly Auth0Configured: boolean;
    readonly Auth0Ready: boolean;
    readonly MsalConfigured: boolean;
    readonly MsalReady: boolean;
    readonly AppleSignInEnabled: boolean;
    /** Build-time Auth0 tenant domain (`Env.auth0Domain`) for same-tenant native clientId precedence. */
    readonly EnvAuth0Domain?: string;
    /** Build-time Auth0 native client ID (`Env.auth0ClientId`). */
    readonly EnvAuth0ClientId?: string;
    /** Build-time Microsoft Entra authority (`Env.msalAuthority`) for same-tenant native clientId precedence. */
    readonly EnvMsalAuthority?: string;
    /** Build-time Microsoft Entra native client ID (`Env.msalClientId`). */
    readonly EnvMsalClientId?: string;
    /**
     * `true` when the active server is the build's default workspace (not switched via Tier 1).
     * Allows incomplete catalog rows with no conflicting tenant to fall back to `Env` configuration.
     */
    readonly IsDefaultWorkspace?: boolean;
    /** Override for testability; defaults to `GetAppleSignInHandler() !== null`. */
    readonly HasAppleSignInHandler?: boolean;
    /** Override for testability; defaults to `GetOidcSignInHandler() !== null`. */
    readonly HasOidcSignInHandler?: boolean;
}

/** Validation result returned by {@link ValidateServerSwitchUrl}. */
export interface ServerSwitchUrlValidation {
    readonly Valid: boolean;
    readonly NormalizedUrl: string;
    readonly Error?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCleanText(value: unknown, maxLen: number = MAX_DISPLAY_TEXT_LEN): string {
    if (typeof value !== 'string') return '';
    return value.replace(CONTROL_CHARS_RE, '').trim().slice(0, maxLen);
}

/** Builds the public `GET /auth/providers` catalog URL from an MJAPI base URL. */
export function BuildAuthProvidersUrl(apiBaseUrl: string): string {
    const normalized = apiBaseUrl.trim().replace(/\/+$/, '');
    const base = normalized.toLowerCase().endsWith('/graphql')
        ? normalized.slice(0, -'/graphql'.length).replace(/\/+$/, '')
        : normalized;
    return `${base}/auth/providers`;
}

function sanitizeProviderEntry(raw: unknown): PublicAuthProviderInfo | null {
    if (!isRecord(raw)) return null;
    const name = readCleanText(raw['name'], 80);
    const driverClass = readCleanText(raw['driverClass'], 80);
    if (!name || !driverClass) return null;
    const displayName = readCleanText(raw['displayName'], 80) || name;
    const sequence =
        typeof raw['sequence'] === 'number' && Number.isFinite(raw['sequence'])
            ? raw['sequence']
            : 0;
    const scopes = Array.isArray(raw['scopes'])
        ? raw['scopes'].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).map((s) => s.trim())
        : undefined;

    return {
        name,
        driverClass,
        displayName,
        sequence,
        isDefault: raw['isDefault'] === true,
        ...(readCleanText(raw['icon'], 64) ? { icon: readCleanText(raw['icon'], 64) } : {}),
        ...(readCleanText(raw['clientId'], 160) ? { clientId: readCleanText(raw['clientId'], 160) } : {}),
        ...(readCleanText(raw['issuer'], 240) ? { issuer: readCleanText(raw['issuer'], 240) } : {}),
        ...(readCleanText(raw['domain'], 160) ? { domain: readCleanText(raw['domain'], 160) } : {}),
        ...(scopes && scopes.length > 0 ? { scopes } : {}),
    };
}

/**
 * Fetches and sanitizes `GET /auth/providers` while preserving explicit reachability diagnostics
 * distinguishing a reachable MJAPI returning an empty catalog (`Status: 'ok'`, `Reachable: true`)
 * from HTTP errors, non-MJAPI responses, and network/timeout failures (`Reachable: false`).
 */
export async function FetchAuthProviderCatalogWithStatus(
    apiBaseUrl: string,
    options: MobileHydrationFetchOptions = {},
): Promise<AuthProviderCatalogFetchResult> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn || !apiBaseUrl.trim()) {
        return {
            Reachable: false,
            Status: 'network-error',
            ErrorMessage: 'Server URL is empty or network fetch is unavailable.',
            Providers: [],
        };
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_AUTH_CATALOG_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const url = BuildAuthProvidersUrl(apiBaseUrl);
    try {
        const response = await fetchFn(url, { method: 'GET', signal: controller.signal });
        if (!response.ok) {
            return {
                Reachable: false,
                Status: 'http-error',
                HttpStatus: response.status,
                ErrorMessage: `Server at ${apiBaseUrl} returned HTTP ${response.status} from /auth/providers.`,
                Providers: [],
            };
        }
        let body: unknown;
        try {
            body = await response.json();
        } catch {
            return {
                Reachable: false,
                Status: 'invalid-response',
                HttpStatus: response.status,
                ErrorMessage: `Server at ${apiBaseUrl} did not return a valid MJAPI /auth/providers JSON catalog.`,
                Providers: [],
            };
        }
        if (!isRecord(body) || !Array.isArray(body['providers'])) {
            return {
                Reachable: false,
                Status: 'invalid-response',
                HttpStatus: response.status,
                ErrorMessage: `Server at ${apiBaseUrl} did not return an MJAPI providers list.`,
                Providers: [],
            };
        }
        const providers = body['providers']
            .map(sanitizeProviderEntry)
            .filter((entry): entry is PublicAuthProviderInfo => entry !== null)
            .sort((a, b) => a.sequence - b.sequence || a.displayName.localeCompare(b.displayName));
        return {
            Reachable: true,
            Status: 'ok',
            HttpStatus: response.status,
            ErrorMessage: null,
            Providers: providers,
        };
    } catch (err) {
        const detail = err instanceof Error && err.message.trim() ? err.message.trim() : 'connection failed';
        return {
            Reachable: false,
            Status: 'network-error',
            ErrorMessage: `Could not reach MJAPI at ${apiBaseUrl} (${detail}).`,
            Providers: [],
        };
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Fetches and sanitizes the unauthenticated `GET /auth/providers` catalog from MJAPI.
 * Never throws; returns `[]` on network error, timeout, or non-2xx response.
 */
export async function FetchAuthProviderCatalog(
    apiBaseUrl: string,
    options: MobileHydrationFetchOptions = {},
): Promise<PublicAuthProviderInfo[]> {
    const result = await FetchAuthProviderCatalogWithStatus(apiBaseUrl, options);
    return result.Providers;
}

function classifyProviderKind(provider: PublicAuthProviderInfo): LoginAuthButtonOption['Kind'] {
    const driver = provider.driverClass.toLowerCase();
    const name = provider.name.toLowerCase();
    if (driver.includes('auth0') || name.includes('auth0')) return 'auth0';
    if (driver.includes('msal') || driver.includes('azure') || driver.includes('entra') || name.includes('microsoft')) {
        return 'msal';
    }
    if (driver.includes('apple') || name.includes('apple')) return 'apple';
    return 'oidc';
}

function extractHostFromUrlOrDomain(raw?: string): string | undefined {
    if (!raw) return undefined;
    const trimmed = raw.trim();
    if (!trimmed) return undefined;
    try {
        const parsed = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
        return parsed.host || undefined;
    } catch {
        return undefined;
    }
}

/**
 * Normalizes a Microsoft Entra ID / MSAL issuer, domain, or tenant ID into a clean
 * authority base URL (without `/oauth2/v2.0/...` or trailing `/v2.0`).
 */
export function ResolveMsalAuthorityFromProvider(provider: {
    readonly Issuer?: string;
    readonly Domain?: string;
}): string | undefined {
    const rawIssuer = provider.Issuer?.trim();
    if (rawIssuer && /^https:\/\//i.test(rawIssuer)) {
        return rawIssuer
            .replace(/\/+$/, '')
            .replace(/\/oauth2\/v2\.0(?:\/(?:authorize|token|logout))?$/i, '')
            .replace(/\/v2\.0$/i, '');
    }
    const rawDomain = provider.Domain?.trim();
    if (rawDomain) {
        if (/^https:\/\//i.test(rawDomain)) {
            return rawDomain.replace(/\/+$/, '').replace(/\/v2\.0$/i, '');
        }
        return `https://login.microsoftonline.com/${rawDomain.replace(/^\/+|\/+$/g, '')}`;
    }
    return undefined;
}

function resolveCatalogAuth0Option(
    provider: PublicAuthProviderInfo,
    params: ResolveLoginAuthOptionsParams,
): LoginAuthButtonOption {
    const catalogDomain = extractHostFromUrlOrDomain(provider.domain ?? provider.issuer);
    const catalogClientId = provider.clientId?.trim() || undefined;
    const envDomain = extractHostFromUrlOrDomain(params.EnvAuth0Domain);
    const envClientId = params.EnvAuth0ClientId?.trim() || undefined;
    const sameTenant = Boolean(
        catalogDomain && envDomain && catalogDomain.toLowerCase() === envDomain.toLowerCase(),
    );

    if (sameTenant && envClientId) {
        return {
            Key: `auth0:${provider.name.toLowerCase()}`,
            Kind: 'auth0',
            DisplayName: provider.displayName,
            ProviderName: provider.name,
            Ready: true,
            IsDefault: provider.isDefault,
            FromCatalog: true,
            ClientId: envClientId,
            Domain: catalogDomain,
            ...(provider.issuer ? { Issuer: provider.issuer } : {}),
            ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
        };
    }

    const hasConflictingTenant = Boolean(catalogDomain && !sameTenant);
    const isIncomplete = !catalogDomain || !catalogClientId;
    if (isIncomplete && !hasConflictingTenant && params.IsDefaultWorkspace === true) {
        if (envDomain && envClientId) {
            return {
                Key: `auth0:${provider.name.toLowerCase()}`,
                Kind: 'auth0',
                DisplayName: provider.displayName,
                ProviderName: provider.name,
                Ready: true,
                IsDefault: provider.isDefault,
                FromCatalog: true,
                ClientId: envClientId,
                Domain: envDomain,
                ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
            };
        }
        if (params.Auth0Configured && params.Auth0Ready) {
            return {
                Key: `auth0:${provider.name.toLowerCase()}`,
                Kind: 'auth0',
                DisplayName: provider.displayName,
                ProviderName: provider.name,
                Ready: true,
                IsDefault: provider.isDefault,
                FromCatalog: false,
                ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
            };
        }
    }

    const ready = Boolean(catalogDomain && catalogClientId);
    return {
        Key: `auth0:${provider.name.toLowerCase()}`,
        Kind: 'auth0',
        DisplayName: provider.displayName,
        ProviderName: provider.name,
        Ready: ready,
        IsDefault: provider.isDefault,
        FromCatalog: true,
        ...(catalogClientId ? { ClientId: catalogClientId } : {}),
        ...(catalogDomain ? { Domain: catalogDomain } : {}),
        ...(provider.issuer ? { Issuer: provider.issuer } : {}),
        ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
    };
}

function resolveCatalogMsalOption(
    provider: PublicAuthProviderInfo,
    params: ResolveLoginAuthOptionsParams,
): LoginAuthButtonOption {
    const catalogAuthority = ResolveMsalAuthorityFromProvider({
        Issuer: provider.issuer,
        Domain: provider.domain,
    });
    const catalogClientId = provider.clientId?.trim() || undefined;
    const envAuthority = ResolveMsalAuthorityFromProvider({
        Issuer: params.EnvMsalAuthority,
    });
    const envClientId = params.EnvMsalClientId?.trim() || undefined;
    const sameTenant = Boolean(
        catalogAuthority &&
            envAuthority &&
            catalogAuthority.toLowerCase() === envAuthority.toLowerCase(),
    );

    if (sameTenant && envClientId) {
        return {
            Key: `msal:${provider.name.toLowerCase()}`,
            Kind: 'msal',
            DisplayName: provider.displayName,
            ProviderName: provider.name,
            Ready: true,
            IsDefault: provider.isDefault,
            FromCatalog: true,
            ClientId: envClientId,
            ...(provider.domain ? { Domain: provider.domain } : {}),
            Issuer: catalogAuthority,
            ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
        };
    }

    const hasConflictingTenant = Boolean(catalogAuthority && !sameTenant);
    const isIncomplete = !catalogAuthority || !catalogClientId;
    if (isIncomplete && !hasConflictingTenant && params.IsDefaultWorkspace === true) {
        if (envAuthority && envClientId) {
            return {
                Key: `msal:${provider.name.toLowerCase()}`,
                Kind: 'msal',
                DisplayName: provider.displayName,
                ProviderName: provider.name,
                Ready: true,
                IsDefault: provider.isDefault,
                FromCatalog: true,
                ClientId: envClientId,
                Issuer: envAuthority,
                ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
            };
        }
        if (params.MsalConfigured && params.MsalReady) {
            return {
                Key: `msal:${provider.name.toLowerCase()}`,
                Kind: 'msal',
                DisplayName: provider.displayName,
                ProviderName: provider.name,
                Ready: true,
                IsDefault: provider.isDefault,
                FromCatalog: false,
                ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
            };
        }
    }

    const ready = Boolean(catalogClientId && catalogAuthority);
    return {
        Key: `msal:${provider.name.toLowerCase()}`,
        Kind: 'msal',
        DisplayName: provider.displayName,
        ProviderName: provider.name,
        Ready: ready,
        IsDefault: provider.isDefault,
        FromCatalog: true,
        ...(catalogClientId ? { ClientId: catalogClientId } : {}),
        ...(provider.domain ? { Domain: provider.domain } : {}),
        ...(catalogAuthority ? { Issuer: catalogAuthority } : {}),
        ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
    };
}

/**
 * Merges discovered `/auth/providers` catalog rows with local Auth0/MSAL readiness and
 * optional registered Sign in with Apple / generic OIDC handlers.
 *
 * Client ID & fallback precedence for Auth0 / MSAL catalog rows:
 * 1. **Same tenant as `Env` native config**: prefers `Env.auth0ClientId` / `Env.msalClientId`
 *    so mobile uses the Native-type OAuth app with `memberjunction://auth` registered instead
 *    of Explorer's web SPA `clientId`.
 * 2. **Incomplete catalog row on the default workspace** (`IsDefaultWorkspace === true`, with
 *    no conflicting tenant domain/authority): falls back to the complete build-time `Env` config.
 * 3. **Different tenant**: NEVER applies build-time `Env` client IDs to another tenant; uses
 *    the catalog row verbatim (or disables the button if incomplete).
 * 4. **Empty catalog**: falls back to build-time `Env` Auth0 and MSAL options.
 *
 * Guarantees every button marked `Ready: true` has complete configuration and an executable
 * sign-in flow — never renders a button whose handler is missing or unconfigured.
 */
export function ResolveLoginAuthOptions(params: ResolveLoginAuthOptionsParams): LoginAuthButtonOption[] {
    const options: LoginAuthButtonOption[] = [];
    const seenKinds = new Set<string>();
    const hasAppleHandler = params.HasAppleSignInHandler ?? GetAppleSignInHandler() !== null;
    const hasOidcHandler = params.HasOidcSignInHandler ?? GetOidcSignInHandler() !== null;

    if (params.DiscoveredProviders.length > 0) {
        for (const provider of params.DiscoveredProviders) {
            const kind = classifyProviderKind(provider);

            if (kind === 'apple') {
                if (!params.AppleSignInEnabled || !hasAppleHandler) {
                    continue;
                }
                seenKinds.add('apple');
                options.push({
                    Key: `apple:${provider.name.toLowerCase()}`,
                    Kind: 'apple',
                    DisplayName: provider.displayName,
                    ProviderName: provider.name,
                    Ready: true,
                    IsDefault: provider.isDefault,
                    FromCatalog: true,
                    ...(provider.clientId ? { ClientId: provider.clientId } : {}),
                });
                continue;
            }

            if (kind === 'oidc') {
                if (!hasOidcHandler) {
                    continue;
                }
                const hasEndpoint = Boolean(provider.issuer || provider.domain);
                if (!hasEndpoint) {
                    continue;
                }
                seenKinds.add('oidc');
                options.push({
                    Key: `oidc:${provider.name.toLowerCase()}`,
                    Kind: 'oidc',
                    DisplayName: provider.displayName,
                    ProviderName: provider.name,
                    Ready: true,
                    IsDefault: provider.isDefault,
                    FromCatalog: true,
                    ...(provider.clientId ? { ClientId: provider.clientId } : {}),
                    ...(provider.domain ? { Domain: provider.domain } : {}),
                    ...(provider.issuer ? { Issuer: provider.issuer } : {}),
                    ...(provider.scopes?.length ? { Scopes: provider.scopes } : {}),
                });
                continue;
            }

            if (kind === 'auth0') {
                seenKinds.add('auth0');
                options.push(resolveCatalogAuth0Option(provider, params));
                continue;
            }

            // kind === 'msal'
            seenKinds.add('msal');
            options.push(resolveCatalogMsalOption(provider, params));
        }
    } else {
        options.push({
            Key: 'auth0:default',
            Kind: 'auth0',
            DisplayName: 'Auth0',
            ProviderName: 'auth0',
            Ready: params.Auth0Configured && params.Auth0Ready,
            IsDefault: true,
            FromCatalog: false,
        });
        options.push({
            Key: 'msal:default',
            Kind: 'msal',
            DisplayName: 'Microsoft',
            ProviderName: 'msal',
            Ready: params.MsalConfigured && params.MsalReady,
            IsDefault: false,
            FromCatalog: false,
        });
        seenKinds.add('auth0');
        seenKinds.add('msal');
    }

    if (params.AppleSignInEnabled && hasAppleHandler && !seenKinds.has('apple')) {
        options.push({
            Key: 'apple:capability',
            Kind: 'apple',
            DisplayName: 'Apple',
            ProviderName: 'apple',
            Ready: true,
            IsDefault: false,
            FromCatalog: false,
        });
    }

    return options;
}

/**
 * Validates that a Terms of Service or Privacy Policy URL is strictly `https://`
 * (rejecting `javascript:`, `data:`, non-HTTPS `http://`, and control characters).
 */
export function ResolveLegalLinkUrl(rawUrl?: string | null): string | null {
    if (typeof rawUrl !== 'string') return null;
    const trimmed = rawUrl.trim();
    if (!trimmed || CONTROL_CHARS_RE.test(trimmed)) return null;
    try {
        const parsed = new URL(trimmed);
        return parsed.protocol.toLowerCase() === 'https:' ? trimmed : null;
    } catch {
        return null;
    }
}

/**
 * Resolves the configurable login tagline from brand config, remote login screen
 * (`Tagline` or sanitized `Design.Heading`), or default copy.
 */
export function ResolveLoginTagline(params: {
    readonly BrandLoginTagline?: string | null;
    readonly RemoteLoginScreen?: MobileScopedLoginScreen | null;
}): string {
    const fromBrand = readCleanText(params.BrandLoginTagline, 160);
    if (fromBrand) return fromBrand;
    const fromRemoteTagline = readCleanText(params.RemoteLoginScreen?.Tagline, 160);
    if (fromRemoteTagline) return fromRemoteTagline;
    const fromRemoteHeading = readCleanText(params.RemoteLoginScreen?.Design?.Heading, 160);
    if (fromRemoteHeading) return fromRemoteHeading;
    return DEFAULT_LOGIN_TAGLINE;
}

/** Brand-neutral vs developer notice copy shown on login when no identity provider is ready. */
export interface LoginNoProviderNoticeCopy {
    readonly Title: string;
    readonly Message: string;
    readonly RetryLabel: string;
}

/**
 * Returns user-facing copy when no sign-in provider is available.
 * Never exposes `.env` or `EXPO_PUBLIC_*` developer instructions in production (`showDeveloperOptions === false`).
 */
export function ResolveNoProviderNoticeCopy(showDeveloperOptions: boolean): LoginNoProviderNoticeCopy {
    if (showDeveloperOptions) {
        return {
            Title: 'Identity provider not configured',
            Message:
                'Connect to a workspace serving /auth/providers or set EXPO_PUBLIC_AUTH0_* / EXPO_PUBLIC_MSAL_* in packages/MobileApp/.env.',
            RetryLabel: 'Retry connection',
        };
    }
    return {
        Title: 'Sign-in unavailable',
        Message: 'Sign-in is unavailable right now. Check your connection or contact your administrator.',
        RetryLabel: 'Retry',
    };
}

function isLocalDevHost(hostname: string): boolean {
    const lower = hostname.toLowerCase();
    return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '10.0.2.2';
}

/**
 * Validates a user-entered MJAPI server URL in the Tier 1 Container server switcher.
 * Accepts `https://` URLs and loopback `http://` hosts for local dev.
 */
export function ValidateServerSwitchUrl(rawUrl: string): ServerSwitchUrlValidation {
    const trimmed = rawUrl.trim();
    if (!trimmed) {
        return { Valid: false, NormalizedUrl: '', Error: 'Enter a server URL (e.g. https://api.example.org).' };
    }
    if (CONTROL_CHARS_RE.test(trimmed)) {
        return { Valid: false, NormalizedUrl: '', Error: 'Server URL contains invalid characters.' };
    }
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    try {
        const parsed = new URL(withScheme);
        const protocol = parsed.protocol.toLowerCase();
        if (protocol === 'https:') {
            return { Valid: true, NormalizedUrl: withScheme.replace(/\/+$/, '') };
        }
        if (protocol === 'http:' && isLocalDevHost(parsed.hostname)) {
            return { Valid: true, NormalizedUrl: withScheme.replace(/\/+$/, '') };
        }
        return {
            Valid: false,
            NormalizedUrl: '',
            Error: 'Server URL must use https:// (or http://localhost for local development).',
        };
    } catch {
        return { Valid: false, NormalizedUrl: '', Error: 'Enter a valid server URL.' };
    }
}

/**
 * Strict release-safety gate for `'Developer options'` (Paste JWT `DevTokenSheet`).
 * Never returns `true` in production Release builds (`__DEV__ === false`).
 */
export function ShouldShowDeveloperOptions(
    isDev: boolean = typeof __DEV__ !== 'undefined' ? Boolean(__DEV__) : false,
): boolean {
    return isDev === true;
}
