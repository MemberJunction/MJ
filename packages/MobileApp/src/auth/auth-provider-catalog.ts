/**
 * @fileoverview Dynamic `GET /auth/providers` catalog discovery, Tier 1 vs Tier 3
 * server switching validation, clickable legal-link sanitization, configurable login
 * tagline resolution, Apple Sign In capability option resolution, and strict `__DEV__`
 * gating for developer options.
 */

import type { PublicAuthProviderInfo } from '@memberjunction/core';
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
    readonly ClientId?: string;
    readonly Domain?: string;
    readonly Issuer?: string;
}

/** Input parameters for {@link ResolveLoginAuthOptions}. */
export interface ResolveLoginAuthOptionsParams {
    readonly DiscoveredProviders: readonly PublicAuthProviderInfo[];
    readonly Auth0Configured: boolean;
    readonly Auth0Ready: boolean;
    readonly MsalConfigured: boolean;
    readonly MsalReady: boolean;
    readonly AppleSignInEnabled: boolean;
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
 * Fetches and sanitizes the unauthenticated `GET /auth/providers` catalog from MJAPI.
 * Never throws; returns `[]` on network error, timeout, or non-2xx response.
 */
export async function FetchAuthProviderCatalog(
    apiBaseUrl: string,
    options: MobileHydrationFetchOptions = {},
): Promise<PublicAuthProviderInfo[]> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn || !apiBaseUrl.trim()) {
        return [];
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_AUTH_CATALOG_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = BuildAuthProvidersUrl(apiBaseUrl);
        const response = await fetchFn(url, { method: 'GET', signal: controller.signal });
        if (!response.ok) {
            return [];
        }
        const body: unknown = await response.json();
        if (!isRecord(body) || !Array.isArray(body['providers'])) {
            return [];
        }
        return body['providers']
            .map(sanitizeProviderEntry)
            .filter((entry): entry is PublicAuthProviderInfo => entry !== null)
            .sort((a, b) => a.sequence - b.sequence || a.displayName.localeCompare(b.displayName));
    } catch {
        return [];
    } finally {
        clearTimeout(timer);
    }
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

/**
 * Merges discovered `/auth/providers` catalog rows with local Auth0/MSAL readiness and
 * optional Sign in with Apple capability (`extra.mjBrand.capabilities.appleSignInEnabled`).
 */
export function ResolveLoginAuthOptions(params: ResolveLoginAuthOptionsParams): LoginAuthButtonOption[] {
    const options: LoginAuthButtonOption[] = [];
    const seenKinds = new Set<string>();

    if (params.DiscoveredProviders.length > 0) {
        for (const provider of params.DiscoveredProviders) {
            const kind = classifyProviderKind(provider);
            const ready =
                kind === 'auth0'
                    ? params.Auth0Ready || Boolean(provider.domain && provider.clientId)
                    : kind === 'msal'
                      ? params.MsalReady || Boolean(provider.clientId)
                      : kind === 'apple'
                        ? params.AppleSignInEnabled
                        : Boolean(provider.issuer || provider.domain);
            if (kind === 'apple' && !params.AppleSignInEnabled) {
                continue;
            }
            seenKinds.add(kind);
            options.push({
                Key: `${kind}:${provider.name.toLowerCase()}`,
                Kind: kind,
                DisplayName: provider.displayName,
                ProviderName: provider.name,
                Ready: ready,
                IsDefault: provider.isDefault,
                ...(provider.clientId ? { ClientId: provider.clientId } : {}),
                ...(provider.domain ? { Domain: provider.domain } : {}),
                ...(provider.issuer ? { Issuer: provider.issuer } : {}),
            });
        }
    } else {
        options.push({
            Key: 'auth0:default',
            Kind: 'auth0',
            DisplayName: 'Auth0',
            ProviderName: 'auth0',
            Ready: params.Auth0Ready,
            IsDefault: true,
        });
        options.push({
            Key: 'msal:default',
            Kind: 'msal',
            DisplayName: 'Microsoft',
            ProviderName: 'msal',
            Ready: params.MsalReady,
            IsDefault: false,
        });
        seenKinds.add('auth0');
        seenKinds.add('msal');
    }

    if (params.AppleSignInEnabled && !seenKinds.has('apple')) {
        options.push({
            Key: 'apple:capability',
            Kind: 'apple',
            DisplayName: 'Apple',
            ProviderName: 'apple',
            Ready: true,
            IsDefault: false,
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

/** Resolves the configurable login tagline from brand config, remote login screen, or default copy. */
export function ResolveLoginTagline(params: {
    readonly BrandLoginTagline?: string | null;
    readonly RemoteLoginScreen?: MobileScopedLoginScreen | null;
}): string {
    const fromBrand = readCleanText(params.BrandLoginTagline, 160);
    if (fromBrand) return fromBrand;
    const design = params.RemoteLoginScreen?.Design as Record<string, unknown> | null | undefined;
    const fromRemote =
        readCleanText(design?.['Tagline'], 160) || readCleanText(design?.['tagline'], 160);
    if (fromRemote) return fromRemote;
    return DEFAULT_LOGIN_TAGLINE;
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
