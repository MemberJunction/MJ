/**
 * @fileoverview Runtime brand hydration (`GET /auth/login-screen?appSlug=`) and client
 * version policy (`GET /client-version-policy`) for `@memberjunction/mobile-app`.
 *
 * Pure TypeScript module (zero native Expo module imports so pure-Node unit tests and
 * `ThemeContext` stay completely decoupled from native runtime bindings).
 */

import { Platform } from 'react-native';
import type { PublicAuthProviderInfo } from '@memberjunction/core';
import {
    MJ_DEFAULT_SEEDS,
    ResolveSeeds,
    SanitizePublicLoginScreen,
    type PublicLoginScreen,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';
import { FetchAuthProviderCatalogWithStatus } from '@/auth/auth-provider-catalog';

/** Default brand-neutral display name when neither remote nor stamped branding is present. */
export const DEFAULT_MOBILE_BRAND_DISPLAY_NAME = 'MemberJunction';

/** Default brand-neutral slug when no white-label config is stamped. */
export const DEFAULT_MOBILE_BRAND_SLUG = 'mj-mobile';

const DEFAULT_FETCH_TIMEOUT_MS = 5000; // Fast pre-auth timeout so offline cold start falls back cleanly
const VALID_HEX_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const VALID_APP_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9_-]{0,118}[a-z0-9])?$/;
const SAFE_HTTPS_LOGO_URL_REGEX = /^https:\/\/[^\s"'<>()\\]+$/i;
const SAFE_LOOPBACK_HTTP_LOGO_URL_REGEX = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/[^\s"'<>()\\]*$/i;
const SAFE_DATA_IMAGE_URI_REGEX = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i;
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const ALLOWED_UPDATE_URL_PROTOCOLS = new Set(['https:', 'itms-apps:', 'market:']);
const ALLOWED_RELEASE_NOTES_PROTOCOLS = new Set(['https:']);
const UNSAFE_TEXT_CHARS = /[\u0000-\u001f\u007f<>]/g;
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;
const MAX_DISPLAY_NAME_LENGTH = 120; // Bounds display name rendered in mobile header and login chrome
const MAX_POLICY_MESSAGE_LENGTH = 500; // Bounds update modal copy length

/** Stamped fallback theme seeds injected into `expoConfig.extra.mjBrand.themeFallback`. */
export interface StampedMobileThemeFallback {
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json themeFallback shape
    readonly primary: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json themeFallback shape
    readonly accent?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json themeFallback shape
    readonly tertiary?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json themeFallback shape
    readonly neutralChroma?: number;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json themeFallback shape
    readonly radius?: number;
}

/** Sanitized brand links read from `expoConfig.extra.mjBrand.links`. */
export interface StampedMobileBrandLinks {
    readonly PrivacyPolicyUrl: string | null;
    readonly TermsOfServiceUrl: string | null;
    readonly SupportUrl: string | null;
    readonly DocsUrl: string | null;
    readonly HomepageUrl: string | null;
}

/** Sanitized mobile capability flags read from `expoConfig.extra.mjBrand.capabilities`. */
export interface StampedMobileBrandCapabilities {
    readonly Tabs: readonly string[];
    readonly DesktopControlEnabled: boolean;
    readonly RealtimeVoiceEnabled: boolean;
    readonly AppleSignInEnabled: boolean;
    readonly EnabledModules?: readonly string[];
}

/** Stamped runtime brand fallback read from `Constants.expoConfig.extra.mjBrand`. */
export interface StampedMobileBrandConfig {
    readonly Slug: string;
    readonly DisplayName: string;
    readonly LoginTagline: string | null;
    readonly DistributionTier: 'container' | 'abm-private' | 'client-store';
    readonly IosAppStoreId: string | null;
    readonly DefaultServerUrl: string;
    readonly ExplorerUrl: string;
    readonly AllowServerSwitching: boolean;
    readonly ThemeFallback: StampedMobileThemeFallback | null;
    readonly Logos: ThemeLogos;
    readonly Links: StampedMobileBrandLinks;
    readonly Capabilities: StampedMobileBrandCapabilities;
}

/** Scoped public login-screen payload returned by `GET /auth/login-screen?appSlug=...`. */
export interface MobileScopedLoginScreen extends PublicLoginScreen {
    readonly DisplayName: string | null;
    /** Optional workspace Explorer web URL published by the server for Desktop Handoff. */
    readonly ExplorerUrl?: string | null;
    /** Optional explicit login tagline when supplied by the server alongside `Design.Heading`. */
    readonly Tagline?: string | null;
}

/** Public response returned by `GET /client-version-policy`. */
export interface MobileClientVersionPolicy {
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly minSupportedVersion: string | null;
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly recommendedVersion: string | null;
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly updateUrl: string | null;
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly releaseNotesUrl: string | null;
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly forceUpdate: boolean;
    // case-violation-ok-legacy-back-compat: canonical GET /client-version-policy wire JSON contract
    readonly message: string | null;
}

/** Combined resolved mobile brand identity ready for `ThemeProvider` and UI chrome. */
export interface EffectiveMobileBrand {
    readonly Slug: string;
    readonly DisplayName: string;
    readonly Seeds: ThemeSeeds;
    readonly Logos: ThemeLogos;
    readonly Source: 'remote' | 'fallback' | 'default';
}

/** Combined result of boot/connect hydration for branding, version policy, and auth provider catalog. */
export interface MobileRuntimeHydrationResult {
    readonly Brand: EffectiveMobileBrand;
    readonly LoginScreen: MobileScopedLoginScreen | null;
    readonly VersionPolicy: MobileClientVersionPolicy | null;
    readonly ForceUpdateRequired: boolean;
    readonly DiscoveredProviders: readonly PublicAuthProviderInfo[];
    /** `true` when `GET /auth/providers` itself returned a valid HTTP 2xx MJAPI catalog (even if empty). */
    readonly CatalogReachable: boolean;
    /** `true` when at least one MJAPI public endpoint (`/auth/providers`, `/auth/login-screen`, or `/client-version-policy`) answered with valid MJAPI JSON. */
    readonly Reachable: boolean;
    /** Actionable error message when the target host is unreachable or not an MJAPI server. */
    readonly ReachabilityError: string | null;
}

/** Injectable seams for deterministic unit testing of network fetches and timeouts. */
export interface MobileHydrationFetchOptions {
    readonly FetchImpl?: typeof fetch;
    readonly TimeoutMs?: number;
}

/** Parameters for {@link HydrateMobileBrandAndVersionPolicy}. */
export interface HydrateMobileBrandAndVersionPolicyParams extends MobileHydrationFetchOptions {
    readonly GraphqlUrl: string;
    readonly AppSlugOverride?: string | null;
    readonly CurrentVersion: string;
    readonly PlatformOs?: string;
    readonly StampedBrand?: StampedMobileBrandConfig;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCleanString(value: unknown, maxLength: number): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const cleaned = value.replace(UNSAFE_TEXT_CHARS, '').trim().slice(0, maxLength);
    return cleaned.length > 0 ? cleaned : null;
}

function readValidSlug(value: unknown): string | null {
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim().toLowerCase();
    return VALID_APP_SLUG_REGEX.test(trimmed) ? trimmed : null;
}

function readValidHex(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    return VALID_HEX_REGEX.test(trimmed) ? trimmed : undefined;
}

/** Validates that a mobile brand logo URL is strictly https, loopback http, or strict base64 image data URI. */
export function IsSafeMobileLogoUrl(raw: unknown): raw is string {
    if (typeof raw !== 'string') {
        return false;
    }
    const trimmed = raw.trim();
    if (!trimmed || CONTROL_CHARS_REGEX.test(trimmed)) {
        return false;
    }
    return (
        SAFE_HTTPS_LOGO_URL_REGEX.test(trimmed) ||
        SAFE_LOOPBACK_HTTP_LOGO_URL_REGEX.test(trimmed) ||
        SAFE_DATA_IMAGE_URI_REGEX.test(trimmed)
    );
}

function sanitizeLogos(raw: unknown): ThemeLogos {
    if (!isRecord(raw)) {
        return {};
    }
    const out: ThemeLogos = {};
    for (const key of ['lightMarkURL', 'darkMarkURL', 'wordmarkURL', 'monochromeURL'] as const) {
        const candidate = typeof raw[key] === 'string' ? raw[key].trim() : '';
        if (IsSafeMobileLogoUrl(candidate)) {
            out[key] = candidate;
        }
    }
    return out;
}

function sanitizeSafeUrl(raw: unknown, allowedProtocols: ReadonlySet<string>): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        const protocol = parsed.protocol.toLowerCase();
        if (allowedProtocols.has(protocol)) {
            return trimmed;
        }
        if (
            protocol === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
        ) {
            return trimmed;
        }
        return null;
    } catch {
        return null;
    }
}

function isSemVerBelow(current: string, minimum: string | null | undefined): boolean {
    if (!minimum) {
        return false;
    }
    const a = SEMVER_PATTERN.exec(current.trim());
    const b = SEMVER_PATTERN.exec(minimum.trim());
    if (!a || !b) {
        return false;
    }
    for (let idx = 1; idx <= 3; idx++) {
        const left = Number(a[idx]);
        const right = Number(b[idx]);
        if (left !== right) {
            return left < right;
        }
    }
    const preA = a[4] ? a[4].split('.').map((p) => (NUMERIC_IDENTIFIER_PATTERN.test(p) ? Number(p) : p)) : [];
    const preB = b[4] ? b[4].split('.').map((p) => (NUMERIC_IDENTIFIER_PATTERN.test(p) ? Number(p) : p)) : [];
    if (preA.length === 0 && preB.length === 0) return false;
    if (preA.length === 0) return false;
    if (preB.length === 0) return true;
    const len = Math.min(preA.length, preB.length);
    for (let i = 0; i < len; i++) {
        if (preA[i] === preB[i]) continue;
        const aNum = typeof preA[i] === 'number';
        const bNum = typeof preB[i] === 'number';
        if (aNum && bNum) return (preA[i] as number) < (preB[i] as number);
        if (aNum !== bNum) return aNum;
        return String(preA[i]) < String(preB[i]);
    }
    return preA.length < preB.length;
}

const ALLOWED_LEGAL_LINK_PROTOCOLS = new Set(['https:']);
const DEFAULT_STAMPED_TABS: readonly string[] = ['home', 'chats', 'apps', 'you'];
const MAX_TAGLINE_LENGTH = 160; // Bounds sign-in screen tagline length

function readCleanStringArray(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) {
        return undefined;
    }
    const items: string[] = [];
    const seen = new Set<string>();
    for (const entry of value) {
        if (typeof entry !== 'string') continue;
        const cleaned = entry.replace(UNSAFE_TEXT_CHARS, '').trim();
        if (!cleaned) continue;
        const lower = cleaned.toLowerCase();
        if (seen.has(lower)) continue;
        seen.add(lower);
        items.push(cleaned);
    }
    return items;
}

/**
 * Parses and sanitizes a raw `mjBrand` payload (from `Constants.expoConfig.extra.mjBrand`
 * or `brand-stamped.json`) into a {@link StampedMobileBrandConfig}.
 */
export function ReadStampedMobileBrandConfig(rawMjBrand?: unknown): StampedMobileBrandConfig {
    const raw = isRecord(rawMjBrand) ? rawMjBrand : {};
    const api = isRecord(raw['api']) ? raw['api'] : {};
    const fallbackRaw = isRecord(raw['themeFallback']) ? raw['themeFallback'] : null;
    const linksRaw = isRecord(raw['links']) ? raw['links'] : {};
    const capsRaw = isRecord(raw['capabilities']) ? raw['capabilities'] : {};

    const primary = fallbackRaw ? readValidHex(fallbackRaw['primary']) : undefined;
    const themeFallback: StampedMobileThemeFallback | null = primary
        ? {
              primary,
              ...(readValidHex(fallbackRaw?.['accent']) ? { accent: readValidHex(fallbackRaw?.['accent']) } : {}),
              ...(readValidHex(fallbackRaw?.['tertiary']) ? { tertiary: readValidHex(fallbackRaw?.['tertiary']) } : {}),
              ...(typeof fallbackRaw?.['neutralChroma'] === 'number' && Number.isFinite(fallbackRaw['neutralChroma'])
                  ? { neutralChroma: fallbackRaw['neutralChroma'] }
                  : {}),
              ...(typeof fallbackRaw?.['radius'] === 'number' && Number.isFinite(fallbackRaw['radius'])
                  ? { radius: fallbackRaw['radius'] }
                  : {}),
          }
        : null;

    const defaultServerUrl =
        typeof api['defaultServerUrl'] === 'string' && api['defaultServerUrl'].trim().length > 0
            ? api['defaultServerUrl'].trim()
            : '';
    const explorerUrl =
        typeof api['explorerUrl'] === 'string' && api['explorerUrl'].trim().length > 0
            ? sanitizeSafeUrl(api['explorerUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS) ?? ''
            : '';
    const tierRaw = raw['distributionTier'];
    const distributionTier: StampedMobileBrandConfig['DistributionTier'] =
        tierRaw === 'abm-private' || tierRaw === 'client-store' ? tierRaw : 'container';
    const iosAppStoreIdRaw = typeof raw['iosAppStoreId'] === 'string' ? raw['iosAppStoreId'].trim() : '';
    const iosAppStoreId = /^[1-9]\d{4,15}$/.test(iosAppStoreIdRaw) ? iosAppStoreIdRaw : null;

    const parsedTabs = readCleanStringArray(capsRaw['tabs']);
    const enabledModules = readCleanStringArray(capsRaw['enabledModules']);

    return {
        Slug: readValidSlug(raw['slug']) ?? DEFAULT_MOBILE_BRAND_SLUG,
        DisplayName: readCleanString(raw['displayName'], MAX_DISPLAY_NAME_LENGTH) ?? DEFAULT_MOBILE_BRAND_DISPLAY_NAME,
        LoginTagline: readCleanString(raw['loginTagline'], MAX_TAGLINE_LENGTH),
        DistributionTier: distributionTier,
        IosAppStoreId: iosAppStoreId,
        DefaultServerUrl: defaultServerUrl,
        ExplorerUrl: explorerUrl,
        AllowServerSwitching: typeof api['allowServerSwitching'] === 'boolean' ? api['allowServerSwitching'] : true,
        ThemeFallback: themeFallback,
        Logos: sanitizeLogos(raw['logos']),
        Links: {
            PrivacyPolicyUrl: sanitizeSafeUrl(linksRaw['privacyPolicyUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS),
            TermsOfServiceUrl: sanitizeSafeUrl(linksRaw['termsOfServiceUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS),
            SupportUrl: sanitizeSafeUrl(linksRaw['supportUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS),
            DocsUrl: sanitizeSafeUrl(linksRaw['docsUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS),
            HomepageUrl: sanitizeSafeUrl(linksRaw['homepageUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS),
        },
        Capabilities: {
            Tabs: parsedTabs && parsedTabs.length > 0 ? parsedTabs : DEFAULT_STAMPED_TABS,
            DesktopControlEnabled: capsRaw['desktopControlEnabled'] === true,
            RealtimeVoiceEnabled: capsRaw['realtimeVoiceEnabled'] !== false,
            AppleSignInEnabled: capsRaw['appleSignInEnabled'] === true,
            ...(enabledModules ? { EnabledModules: enabledModules } : {}),
        },
    };
}

/** Parameters for {@link ResolveEffectiveMobileServerUrl}. */
export interface ResolveEffectiveMobileServerUrlParams {
    /** Explicit runtime tenant override URL (honored only when `StampedBrand.AllowServerSwitching !== false`). */
    readonly OverrideServerUrl?: string | null;
    /** Explicit `EXPO_PUBLIC_MJ_GRAPHQL_URL` build/env override, if configured. */
    readonly ExplicitGraphqlEnvUrl?: string | null;
    /** Local dev fallback URL (`Env.graphqlUrl`, e.g. `http://localhost:4000/graphql` or `http://10.0.2.2:4000/graphql`). */
    readonly FallbackEnvGraphqlUrl: string;
    /** Stamped runtime brand config from `expoConfig.extra.mjBrand`. */
    readonly StampedBrand: StampedMobileBrandConfig;
}

/**
 * Resolves the effective MJAPI server URL in deterministic precedence order:
 * 1. Explicit Tier 1 `OverrideServerUrl` (only when `StampedBrand.AllowServerSwitching !== false`)
 * 2. Explicit `EXPO_PUBLIC_MJ_GRAPHQL_URL` env override (when explicitly configured)
 * 3. Stamped `brand-stamped.json` `api.defaultServerUrl` (zero-edit white-label builds)
 * 4. Local dev fallback (`FallbackEnvGraphqlUrl`)
 */
export function ResolveEffectiveMobileServerUrl(params: ResolveEffectiveMobileServerUrlParams): string {
    const overrideUrl = params.OverrideServerUrl?.trim() || '';
    if (params.StampedBrand.AllowServerSwitching !== false && overrideUrl.length > 0) {
        return overrideUrl;
    }
    const explicitEnvUrl = params.ExplicitGraphqlEnvUrl?.trim() || '';
    if (explicitEnvUrl.length > 0) {
        return explicitEnvUrl;
    }
    const stampedUrl = params.StampedBrand.DefaultServerUrl.trim();
    if (stampedUrl.length > 0) {
        return stampedUrl;
    }
    return params.FallbackEnvGraphqlUrl.trim();
}

/** Normalizes an MJAPI base/GraphQL URL into matching HTTP GraphQL and WebSocket subscription URLs. */
export function ResolveMobileGraphqlEndpoints(
    serverUrl: string,
    explicitWsUrl?: string | null,
): { readonly GraphqlUrl: string; readonly GraphqlWsUrl: string } {
    const trimmed = serverUrl.trim();
    let graphqlUrl = trimmed;
    if (trimmed) {
        try {
            const parsed = new URL(trimmed);
            if (!parsed.pathname || parsed.pathname === '/') {
                graphqlUrl = `${trimmed.replace(/\/+$/, '')}/graphql`;
            }
        } catch {
            // Preserve unparseable raw strings verbatim
        }
    }
    const trimmedWs = explicitWsUrl?.trim() || '';
    const derivedWs = /^https:\/\//i.test(graphqlUrl)
        ? graphqlUrl.replace(/^https:\/\//i, 'wss://')
        : /^http:\/\//i.test(graphqlUrl)
          ? graphqlUrl.replace(/^http:\/\//i, 'ws://')
          : graphqlUrl;
    return {
        GraphqlUrl: graphqlUrl,
        GraphqlWsUrl: trimmedWs || derivedWs,
    };
}

/** Returns `true` when two server/GraphQL URLs refer to the same MJAPI endpoint. */
export function AreSameMobileServerEndpoints(urlA: string, urlB: string): boolean {
    const baseA = BuildMobileApiBaseUrl(urlA);
    const baseB = BuildMobileApiBaseUrl(urlB);
    try {
        const a = new URL(baseA);
        const b = new URL(baseB);
        return (
            a.origin.toLowerCase() === b.origin.toLowerCase() &&
            a.pathname.replace(/\/+$/, '').toLowerCase() === b.pathname.replace(/\/+$/, '').toLowerCase()
        );
    } catch {
        return baseA.toLowerCase() === baseB.toLowerCase();
    }
}

/**
 * Converts a GraphQL URL (or stamped server URL) into the MJAPI HTTP base URL used for
 * `/auth/login-screen` and `/client-version-policy`.
 */
export function BuildMobileApiBaseUrl(graphqlUrl: string, stampedDefaultServerUrl?: string): string {
    const raw = graphqlUrl.trim() || stampedDefaultServerUrl?.trim() || '';
    if (!raw) {
        return '';
    }
    let normalized = raw.replace(/\/+$/, '');
    if (normalized.toLowerCase().endsWith('/graphql')) {
        normalized = normalized.slice(0, -'/graphql'.length).replace(/\/+$/, '');
    }
    return normalized;
}

/** Builds `GET /auth/login-screen` URL with optional validated `?appSlug=`. */
export function BuildMobileLoginScreenUrl(apiBaseUrl: string, appSlug?: string | null): string {
    const base = apiBaseUrl.replace(/\/+$/, '');
    const slug = readValidSlug(appSlug);
    return slug ? `${base}/auth/login-screen?appSlug=${encodeURIComponent(slug)}` : `${base}/auth/login-screen`;
}

/** Builds `GET /client-version-policy` URL with platform, appSlug, and currentVersion query params. */
export function BuildMobileClientVersionPolicyUrl(
    apiBaseUrl: string,
    params: {
        readonly Platform: 'ios' | 'android';
        readonly AppSlug?: string | null;
        readonly CurrentVersion: string;
    },
): string {
    const base = apiBaseUrl.replace(/\/+$/, '');
    const search = new URLSearchParams();
    search.set('platform', params.Platform);
    const slug = readValidSlug(params.AppSlug);
    if (slug) {
        search.set('appSlug', slug);
    }
    if (params.CurrentVersion.trim().length > 0) {
        search.set('currentVersion', params.CurrentVersion.trim());
    }
    return `${base}/client-version-policy?${search.toString()}`;
}

/** Resolves the mobile platform query value (`'ios'` or `'android'`). */
export function ResolveMobilePolicyPlatform(platformOs: string = Platform?.OS ?? 'ios'): 'ios' | 'android' {
    return platformOs.trim().toLowerCase() === 'android' ? 'android' : 'ios';
}

/** Selects the best logo URL for the current light/dark mode. */
export function PickMobileLogoUrl(logos: ThemeLogos | null | undefined, isDark: boolean): string | null {
    if (!logos) {
        return null;
    }
    const ordered = isDark
        ? [logos.darkMarkURL, logos.lightMarkURL, logos.wordmarkURL, logos.monochromeURL]
        : [logos.lightMarkURL, logos.darkMarkURL, logos.wordmarkURL, logos.monochromeURL];
    for (const candidate of ordered) {
        if (IsSafeMobileLogoUrl(candidate)) {
            return candidate.trim();
        }
    }
    return null;
}

/** Resolves effective theme seeds from remote `/auth/login-screen` seeds, stamped fallback, or MJ defaults. */
export function ResolveEffectiveMobileSeeds(
    remoteSeeds: ThemeSeeds | null | undefined,
    fallback: StampedMobileThemeFallback | null | undefined,
): { readonly Seeds: ThemeSeeds; readonly Source: 'remote' | 'fallback' | 'default' } {
    if (remoteSeeds?.primary) {
        return { Seeds: ResolveSeeds(remoteSeeds), Source: 'remote' };
    }
    if (fallback?.primary) {
        return {
            Seeds: ResolveSeeds({
                primary: fallback.primary,
                ...(fallback.accent ? { accent: fallback.accent } : {}),
                ...(fallback.tertiary ? { tertiary: fallback.tertiary } : {}),
                ...(fallback.neutralChroma !== undefined ? { neutralChroma: fallback.neutralChroma } : {}),
                ...(fallback.radius !== undefined ? { radius: fallback.radius } : {}),
            }),
            Source: 'fallback',
        };
    }
    return { Seeds: MJ_DEFAULT_SEEDS, Source: 'default' };
}

/** Merges remote login-screen branding over stamped fallback branding. */
export function ResolveEffectiveMobileBrand(
    remote: MobileScopedLoginScreen | null,
    fallback: StampedMobileBrandConfig,
    slugOverride?: string | null,
): EffectiveMobileBrand {
    const resolvedSeeds = ResolveEffectiveMobileSeeds(remote?.Seeds, fallback.ThemeFallback);
    const mergedLogos: ThemeLogos = {
        ...fallback.Logos,
        ...(remote?.Logos ?? {}),
    };
    const displayName =
        readCleanString(remote?.DisplayName, MAX_DISPLAY_NAME_LENGTH) ??
        readCleanString(remote?.ThemeName, MAX_DISPLAY_NAME_LENGTH) ??
        fallback.DisplayName ??
        DEFAULT_MOBILE_BRAND_DISPLAY_NAME;
    const effectiveSlug = readValidSlug(slugOverride) ?? fallback.Slug ?? DEFAULT_MOBILE_BRAND_SLUG;

    return {
        Slug: effectiveSlug,
        DisplayName: displayName,
        Seeds: resolvedSeeds.Seeds,
        Logos: mergedLogos,
        Source: resolvedSeeds.Source,
    };
}

/** Fetches `GET /auth/login-screen?appSlug=...` with timeout and strict sanitization. Never throws. */
export async function FetchMobileLoginScreen(
    apiBaseUrl: string,
    appSlug?: string | null,
    options: MobileHydrationFetchOptions = {},
): Promise<MobileScopedLoginScreen | null> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn || !apiBaseUrl.trim()) {
        return null;
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = BuildMobileLoginScreenUrl(apiBaseUrl, appSlug);
        const response = await fetchFn(url, { method: 'GET', signal: controller.signal });
        if (!response.ok) {
            return null;
        }
        const raw: unknown = await response.json();
        if (!isRecord(raw)) {
            return null;
        }
        const sanitized = SanitizePublicLoginScreen(raw);
        const displayName = readCleanString(raw['DisplayName'], MAX_DISPLAY_NAME_LENGTH);
        const designObj = isRecord(raw['Design']) ? raw['Design'] : null;
        const tagline =
            readCleanString(raw['Tagline'] ?? raw['tagline'], MAX_TAGLINE_LENGTH) ??
            readCleanString(designObj?.['Tagline'] ?? designObj?.['tagline'], MAX_TAGLINE_LENGTH);
        const explorerUrl =
            sanitizeSafeUrl(raw['ExplorerUrl'] ?? raw['explorerUrl'], ALLOWED_LEGAL_LINK_PROTOCOLS) ??
            sanitizeSafeUrl(
                designObj?.['ExplorerUrl'] ?? designObj?.['explorerUrl'],
                ALLOWED_LEGAL_LINK_PROTOCOLS,
            );
        return {
            ...sanitized,
            DisplayName: displayName,
            ...(explorerUrl ? { ExplorerUrl: explorerUrl } : {}),
            ...(tagline ? { Tagline: tagline } : {}),
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** Fetches `GET /client-version-policy` with timeout and strict payload sanitization. Never throws. */
export async function FetchMobileClientVersionPolicy(
    apiBaseUrl: string,
    params: {
        readonly Platform: 'ios' | 'android';
        readonly AppSlug?: string | null;
        readonly CurrentVersion: string;
    },
    options: MobileHydrationFetchOptions = {},
): Promise<MobileClientVersionPolicy | null> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    if (!fetchFn || !apiBaseUrl.trim()) {
        return null;
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const url = BuildMobileClientVersionPolicyUrl(apiBaseUrl, params);
        const response = await fetchFn(url, { method: 'GET', signal: controller.signal });
        if (!response.ok) {
            return null;
        }
        const raw: unknown = await response.json();
        return sanitizeMobileVersionPolicy(raw);
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/**
 * Fetches `GET /auth/login-screen?appSlug=...`, `GET /client-version-policy?...`, and
 * `GET /auth/providers` in parallel on boot or server/tenant switch, falling back cleanly
 * to `brand-stamped.json` `themeFallback` when offline or unreachable while preserving
 * explicit server reachability diagnostics.
 */
export async function HydrateMobileBrandAndVersionPolicy(
    params: HydrateMobileBrandAndVersionPolicyParams,
): Promise<MobileRuntimeHydrationResult> {
    const stamped = params.StampedBrand ?? ReadStampedMobileBrandConfig();
    const effectiveSlug = readValidSlug(params.AppSlugOverride) ?? stamped.Slug;
    const apiBaseUrl = BuildMobileApiBaseUrl(params.GraphqlUrl, stamped.DefaultServerUrl);
    const currentVersion = params.CurrentVersion.trim();
    const platform = ResolveMobilePolicyPlatform(params.PlatformOs);

    const [loginScreen, versionPolicy, catalogResult] = await Promise.all([
        FetchMobileLoginScreen(apiBaseUrl, effectiveSlug, params),
        FetchMobileClientVersionPolicy(
            apiBaseUrl,
            { Platform: platform, AppSlug: effectiveSlug, CurrentVersion: currentVersion },
            params,
        ),
        FetchAuthProviderCatalogWithStatus(apiBaseUrl, params),
    ]);

    const brand = ResolveEffectiveMobileBrand(loginScreen, stamped, effectiveSlug);
    const forceUpdateRequired = Boolean(
        versionPolicy &&
            (versionPolicy.forceUpdate ||
                (versionPolicy.minSupportedVersion !== null &&
                    isSemVerBelow(currentVersion, versionPolicy.minSupportedVersion))),
    );
    const reachable = catalogResult.Reachable || loginScreen !== null || versionPolicy !== null;
    const reachabilityError = reachable
        ? null
        : catalogResult.ErrorMessage ?? `Could not reach MJAPI server at ${apiBaseUrl || params.GraphqlUrl}.`;

    return {
        Brand: brand,
        LoginScreen: loginScreen,
        VersionPolicy: versionPolicy,
        ForceUpdateRequired: forceUpdateRequired,
        DiscoveredProviders: catalogResult.Providers,
        CatalogReachable: catalogResult.Reachable,
        Reachable: reachable,
        ReachabilityError: reachabilityError,
    };
}

/** Options for constructing {@link MobileRuntimeBrandCoordinator}. */
export interface MobileRuntimeBrandCoordinatorOptions {
    readonly StampedBrand: StampedMobileBrandConfig;
    readonly ExplicitGraphqlEnvUrl?: string | null;
    readonly ExplicitGraphqlWsUrl?: string | null;
    readonly FallbackEnvGraphqlUrl: string;
    /** Optional persisted Tier 1 server URL override restored before boot (ignored when `AllowServerSwitching === false`). */
    readonly InitialOverrideServerUrl?: string | null;
}

/** Authoritative snapshot published by {@link MobileRuntimeBrandCoordinator}. */
export interface MobileRuntimeBrandCoordinatorSnapshot extends MobileRuntimeHydrationResult {
    readonly ActiveServerUrl: string;
    readonly ActiveAppSlug: string;
    readonly ActiveGraphqlUrl: string;
    readonly ActiveGraphqlWsUrl: string;
    /** `true` when Tier 1 server switching has pointed the app at a host different from the stamped default server. */
    readonly HasSwitchedFromStampedServer: boolean;
}

/** Refresh parameters for {@link MobileRuntimeBrandCoordinator.Refresh}. */
export interface MobileRuntimeBrandRefreshParams extends MobileHydrationFetchOptions {
    readonly OverrideServerUrl?: string;
    readonly OverrideAppSlug?: string;
    readonly CurrentVersion: string;
    readonly PlatformOs?: string;
    /**
     * When `true` (e.g. explicit user server switch in Tier 1 Container), an unreachable or
     * non-MJAPI host is rejected without mutating the previously active server or branding.
     */
    readonly RequireReachable?: boolean;
}

/**
 * Stateful, pure-TypeScript coordinator used by `MJProviderRoot` to manage active server URL
 * resolution, Tier 1 tenant switching persistence across post-auth refreshes, monotonic
 * out-of-order response discarding (covering login-screen, version-policy, AND `/auth/providers`),
 * host reachability verification, and transient offline hard-update gate preservation.
 */
export class MobileRuntimeBrandCoordinator {
    private readonly stampedBrand: StampedMobileBrandConfig;
    private readonly explicitGraphqlEnvUrl: string;
    private readonly explicitGraphqlWsUrl: string;
    private readonly fallbackEnvGraphqlUrl: string;
    private readonly defaultServerUrl: string;

    private activeServerUrl: string;
    private activeAppSlug: string;
    private requestSeq = 0;
    private lastBrandServerUrl: string | null = null;
    private lastPolicyServerUrl: string | null = null;
    private lastCatalogServerUrl: string | null = null;
    private snapshot: MobileRuntimeBrandCoordinatorSnapshot;

    constructor(options: MobileRuntimeBrandCoordinatorOptions) {
        this.stampedBrand = options.StampedBrand;
        this.explicitGraphqlEnvUrl = options.ExplicitGraphqlEnvUrl?.trim() || '';
        this.explicitGraphqlWsUrl = options.ExplicitGraphqlWsUrl?.trim() || '';
        this.fallbackEnvGraphqlUrl = options.FallbackEnvGraphqlUrl.trim();
        this.defaultServerUrl = ResolveEffectiveMobileServerUrl({
            ExplicitGraphqlEnvUrl: this.explicitGraphqlEnvUrl,
            FallbackEnvGraphqlUrl: this.fallbackEnvGraphqlUrl,
            StampedBrand: this.stampedBrand,
        });
        this.activeServerUrl = ResolveEffectiveMobileServerUrl({
            OverrideServerUrl: options.InitialOverrideServerUrl,
            ExplicitGraphqlEnvUrl: this.explicitGraphqlEnvUrl,
            FallbackEnvGraphqlUrl: this.fallbackEnvGraphqlUrl,
            StampedBrand: this.stampedBrand,
        });
        this.activeAppSlug = this.stampedBrand.Slug;
        const endpoints = this.GetActiveGraphqlEndpoints();
        this.snapshot = {
            Brand: ResolveEffectiveMobileBrand(null, this.stampedBrand, this.activeAppSlug),
            LoginScreen: null,
            VersionPolicy: null,
            ForceUpdateRequired: false,
            DiscoveredProviders: [],
            CatalogReachable: false,
            Reachable: true,
            ReachabilityError: null,
            ActiveServerUrl: this.activeServerUrl,
            ActiveAppSlug: this.activeAppSlug,
            ActiveGraphqlUrl: endpoints.GraphqlUrl,
            ActiveGraphqlWsUrl: endpoints.GraphqlWsUrl,
            HasSwitchedFromStampedServer: this.computeHasSwitchedFromStampedServer(this.activeServerUrl),
        };
    }

    /** Current authoritative runtime brand and version-policy snapshot. */
    public get Snapshot(): MobileRuntimeBrandCoordinatorSnapshot {
        return this.snapshot;
    }

    /** Resolves the active GraphQL HTTP and WebSocket URLs matching the active server/tenant. */
    public GetActiveGraphqlEndpoints(): { readonly GraphqlUrl: string; readonly GraphqlWsUrl: string } {
        const useExplicitWs =
            this.explicitGraphqlWsUrl.length > 0 &&
            (this.explicitGraphqlEnvUrl.length === 0 ||
                AreSameMobileServerEndpoints(this.activeServerUrl, this.explicitGraphqlEnvUrl)) &&
            AreSameMobileServerEndpoints(
                this.activeServerUrl,
                this.explicitGraphqlEnvUrl || this.fallbackEnvGraphqlUrl,
            );
        return ResolveMobileGraphqlEndpoints(this.activeServerUrl, useExplicitWs ? this.explicitGraphqlWsUrl : undefined);
    }

    /** Invalidates any in-flight hydration responses (e.g. on provider unmount). */
    public InvalidatePending(): void {
        this.requestSeq += 1;
    }

    /**
     * Resets an active Tier 1 workspace server override back to the stamped/env default server,
     * invalidating any in-flight hydration requests and clearing any switched-server hard-update
     * gate so a user is never locked out of every workspace.
     * No-ops on Tier 3 locked builds (`AllowServerSwitching === false`).
     */
    public ResetToDefaultServer(): MobileRuntimeBrandCoordinatorSnapshot {
        if (this.stampedBrand.AllowServerSwitching === false) {
            return this.snapshot;
        }
        this.requestSeq += 1;
        this.activeServerUrl = this.defaultServerUrl;
        this.activeAppSlug = this.stampedBrand.Slug;
        this.lastBrandServerUrl = null;
        this.lastPolicyServerUrl = null;
        this.lastCatalogServerUrl = null;
        const endpoints = this.GetActiveGraphqlEndpoints();
        this.snapshot = {
            Brand: ResolveEffectiveMobileBrand(null, this.stampedBrand, this.activeAppSlug),
            LoginScreen: null,
            VersionPolicy: null,
            ForceUpdateRequired: false,
            DiscoveredProviders: [],
            CatalogReachable: false,
            Reachable: true,
            ReachabilityError: null,
            ActiveServerUrl: this.activeServerUrl,
            ActiveAppSlug: this.activeAppSlug,
            ActiveGraphqlUrl: endpoints.GraphqlUrl,
            ActiveGraphqlWsUrl: endpoints.GraphqlWsUrl,
            HasSwitchedFromStampedServer: false,
        };
        return this.snapshot;
    }

    /**
     * Fetches runtime branding, version policy, and `/auth/providers` catalog atomically under a
     * single monotonic sequence guard. Returns `null` when superseded by a newer request.
     * When `RequireReachable` is `true` and the target server fails reachability, preserves the
     * previous active server/branding/providers and returns a snapshot with `Reachable: false`.
     */
    public async Refresh(
        params: MobileRuntimeBrandRefreshParams,
    ): Promise<MobileRuntimeBrandCoordinatorSnapshot | null> {
        const allowSwitching = this.stampedBrand.AllowServerSwitching !== false;
        const requestedServer = params.OverrideServerUrl?.trim() || '';
        const candidateServerUrl =
            allowSwitching && requestedServer.length > 0 ? requestedServer : this.activeServerUrl;
        const requestedSlug = readValidSlug(params.OverrideAppSlug);
        const candidateAppSlug =
            requestedSlug && (allowSwitching || requestedSlug === this.stampedBrand.Slug)
                ? requestedSlug
                : this.activeAppSlug;

        const switchedServer = !AreSameMobileServerEndpoints(candidateServerUrl, this.activeServerUrl);
        const requireReachable = params.RequireReachable === true && requestedServer.length > 0;

        // For passive refreshes or non-verified switches, update active target immediately;
        // for verified server switches (`RequireReachable: true`), hold off committing until
        // the new host proves it is a reachable MJAPI endpoint.
        if (!requireReachable) {
            this.activeServerUrl = candidateServerUrl;
            this.activeAppSlug = candidateAppSlug;
            if (switchedServer) {
                this.lastBrandServerUrl = null;
                this.lastPolicyServerUrl = null;
                this.lastCatalogServerUrl = null;
            }
        }

        const seq = ++this.requestSeq;
        const hydrated = await HydrateMobileBrandAndVersionPolicy({
            GraphqlUrl: candidateServerUrl,
            AppSlugOverride: candidateAppSlug,
            CurrentVersion: params.CurrentVersion,
            PlatformOs: params.PlatformOs,
            StampedBrand: this.stampedBrand,
            FetchImpl: params.FetchImpl,
            TimeoutMs: params.TimeoutMs,
        });

        if (seq !== this.requestSeq) {
            return null;
        }
        if (!requireReachable && !AreSameMobileServerEndpoints(candidateServerUrl, this.activeServerUrl)) {
            return null;
        }

        if (requireReachable && !hydrated.Reachable) {
            return {
                ...this.snapshot,
                Reachable: false,
                ReachabilityError:
                    hydrated.ReachabilityError ?? `Could not reach MJAPI server at ${candidateServerUrl}.`,
            };
        }

        if (requireReachable) {
            this.activeServerUrl = candidateServerUrl;
            this.activeAppSlug = candidateAppSlug;
            if (switchedServer) {
                this.lastBrandServerUrl = null;
                this.lastPolicyServerUrl = null;
                this.lastCatalogServerUrl = null;
            }
        }

        const brandOutcome = this.mergeBrandOutcome(candidateServerUrl, hydrated);
        const policyOutcome = this.mergePolicyOutcome(candidateServerUrl, hydrated);
        const catalogOutcome = this.mergeCatalogOutcome(candidateServerUrl, hydrated);
        const endpoints = this.GetActiveGraphqlEndpoints();

        this.snapshot = {
            Brand: brandOutcome.Brand,
            LoginScreen: brandOutcome.LoginScreen,
            VersionPolicy: policyOutcome.VersionPolicy,
            ForceUpdateRequired: policyOutcome.ForceUpdateRequired,
            DiscoveredProviders: catalogOutcome.Providers,
            CatalogReachable: catalogOutcome.CatalogReachable,
            Reachable: hydrated.Reachable,
            ReachabilityError: hydrated.ReachabilityError,
            ActiveServerUrl: this.activeServerUrl,
            ActiveAppSlug: this.activeAppSlug,
            ActiveGraphqlUrl: endpoints.GraphqlUrl,
            ActiveGraphqlWsUrl: endpoints.GraphqlWsUrl,
            HasSwitchedFromStampedServer: this.computeHasSwitchedFromStampedServer(this.activeServerUrl),
        };
        return this.snapshot;
    }

    private computeHasSwitchedFromStampedServer(currentServerUrl: string): boolean {
        const referenceServer = this.stampedBrand.DefaultServerUrl.trim() || this.defaultServerUrl;
        if (!referenceServer) {
            return false;
        }
        return !AreSameMobileServerEndpoints(currentServerUrl, referenceServer);
    }

    private mergeCatalogOutcome(
        serverUrl: string,
        hydrated: MobileRuntimeHydrationResult,
    ): { readonly Providers: readonly PublicAuthProviderInfo[]; readonly CatalogReachable: boolean } {
        if (hydrated.CatalogReachable) {
            this.lastCatalogServerUrl = serverUrl;
            return {
                Providers: hydrated.DiscoveredProviders,
                CatalogReachable: true,
            };
        }
        const sameCatalogServer =
            this.lastCatalogServerUrl !== null && AreSameMobileServerEndpoints(serverUrl, this.lastCatalogServerUrl);
        if (sameCatalogServer) {
            return {
                Providers: this.snapshot.DiscoveredProviders,
                CatalogReachable: false,
            };
        }
        return {
            Providers: [],
            CatalogReachable: false,
        };
    }

    private mergeBrandOutcome(
        serverUrl: string,
        hydrated: MobileRuntimeHydrationResult,
    ): { readonly Brand: EffectiveMobileBrand; readonly LoginScreen: MobileScopedLoginScreen | null } {
        if (hydrated.LoginScreen !== null) {
            this.lastBrandServerUrl = serverUrl;
            return { Brand: hydrated.Brand, LoginScreen: hydrated.LoginScreen };
        }
        const sameBrandServer =
            this.lastBrandServerUrl !== null && AreSameMobileServerEndpoints(serverUrl, this.lastBrandServerUrl);
        if (sameBrandServer) {
            return { Brand: this.snapshot.Brand, LoginScreen: this.snapshot.LoginScreen };
        }
        return { Brand: hydrated.Brand, LoginScreen: null };
    }

    private mergePolicyOutcome(
        serverUrl: string,
        hydrated: MobileRuntimeHydrationResult,
    ): { readonly VersionPolicy: MobileClientVersionPolicy | null; readonly ForceUpdateRequired: boolean } {
        if (hydrated.VersionPolicy !== null) {
            this.lastPolicyServerUrl = serverUrl;
            return {
                VersionPolicy: hydrated.VersionPolicy,
                ForceUpdateRequired: hydrated.ForceUpdateRequired,
            };
        }
        const samePolicyServer =
            this.lastPolicyServerUrl !== null && AreSameMobileServerEndpoints(serverUrl, this.lastPolicyServerUrl);
        if (samePolicyServer) {
            return {
                VersionPolicy: this.snapshot.VersionPolicy,
                ForceUpdateRequired: this.snapshot.ForceUpdateRequired,
            };
        }
        return { VersionPolicy: null, ForceUpdateRequired: false };
    }
}

function sanitizeMobileVersionPolicy(raw: unknown): MobileClientVersionPolicy | null {
    if (!isRecord(raw)) {
        return null;
    }
    return {
        minSupportedVersion: readCleanString(raw['minSupportedVersion'], 64),
        recommendedVersion: readCleanString(raw['recommendedVersion'], 64),
        updateUrl: sanitizeSafeUrl(raw['updateUrl'], ALLOWED_UPDATE_URL_PROTOCOLS),
        releaseNotesUrl: sanitizeSafeUrl(raw['releaseNotesUrl'], ALLOWED_RELEASE_NOTES_PROTOCOLS),
        forceUpdate: raw['forceUpdate'] === true,
        message: readCleanString(raw['message'], MAX_POLICY_MESSAGE_LENGTH),
    };
}
