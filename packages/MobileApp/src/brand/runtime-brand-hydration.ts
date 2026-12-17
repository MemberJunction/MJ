/**
 * @fileoverview Runtime brand hydration (`GET /auth/login-screen?appSlug=`) and client
 * version policy (`GET /client-version-policy`) for `@memberjunction/mobile-app`.
 *
 * Pure TypeScript module (zero native Expo module imports so pure-Node unit tests and
 * `ThemeContext` stay completely decoupled from native runtime bindings).
 */

import { Platform } from 'react-native';
import {
    MJ_DEFAULT_SEEDS,
    ResolveSeeds,
    SanitizePublicLoginScreen,
    type PublicLoginScreen,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';

/** Default brand-neutral display name when neither remote nor stamped branding is present. */
export const DEFAULT_MOBILE_BRAND_DISPLAY_NAME = 'MemberJunction';

/** Default brand-neutral slug when no white-label config is stamped. */
export const DEFAULT_MOBILE_BRAND_SLUG = 'mj-mobile';

const DEFAULT_FETCH_TIMEOUT_MS = 5000; // Fast pre-auth timeout so offline cold start falls back cleanly
const VALID_HEX_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const VALID_APP_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9_-]{0,118}[a-z0-9])?$/;
const SAFE_LOGO_URL_REGEX = /^(?:https:\/\/[^\s"'<>()\\]+|data:image\/(?:png|jpeg|webp|svg\+xml);)/i;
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

/** Stamped runtime brand fallback read from `Constants.expoConfig.extra.mjBrand`. */
export interface StampedMobileBrandConfig {
    readonly Slug: string;
    readonly DisplayName: string;
    readonly DefaultServerUrl: string;
    readonly AllowServerSwitching: boolean;
    readonly ThemeFallback: StampedMobileThemeFallback | null;
    readonly Logos: ThemeLogos;
}

/** Scoped public login-screen payload returned by `GET /auth/login-screen?appSlug=...`. */
export interface MobileScopedLoginScreen extends PublicLoginScreen {
    readonly DisplayName: string | null;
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

/** Combined result of boot/connect hydration for branding and version policy. */
export interface MobileRuntimeHydrationResult {
    readonly Brand: EffectiveMobileBrand;
    readonly LoginScreen: MobileScopedLoginScreen | null;
    readonly VersionPolicy: MobileClientVersionPolicy | null;
    readonly ForceUpdateRequired: boolean;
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

function sanitizeLogos(raw: unknown): ThemeLogos {
    if (!isRecord(raw)) {
        return {};
    }
    const out: ThemeLogos = {};
    for (const key of ['lightMarkURL', 'darkMarkURL', 'wordmarkURL', 'monochromeURL'] as const) {
        const candidate = typeof raw[key] === 'string' ? raw[key].trim() : '';
        if (candidate.length > 0 && SAFE_LOGO_URL_REGEX.test(candidate)) {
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

/**
 * Parses and sanitizes a raw `mjBrand` payload (from `Constants.expoConfig.extra.mjBrand`
 * or `brand-stamped.json`) into a {@link StampedMobileBrandConfig}.
 */
export function ReadStampedMobileBrandConfig(rawMjBrand?: unknown): StampedMobileBrandConfig {
    const raw = isRecord(rawMjBrand) ? rawMjBrand : {};
    const api = isRecord(raw['api']) ? raw['api'] : {};
    const fallbackRaw = isRecord(raw['themeFallback']) ? raw['themeFallback'] : null;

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

    return {
        Slug: readValidSlug(raw['slug']) ?? DEFAULT_MOBILE_BRAND_SLUG,
        DisplayName: readCleanString(raw['displayName'], MAX_DISPLAY_NAME_LENGTH) ?? DEFAULT_MOBILE_BRAND_DISPLAY_NAME,
        DefaultServerUrl: defaultServerUrl,
        AllowServerSwitching: typeof api['allowServerSwitching'] === 'boolean' ? api['allowServerSwitching'] : true,
        ThemeFallback: themeFallback,
        Logos: sanitizeLogos(raw['logos']),
    };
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
        if (typeof candidate === 'string' && candidate.trim().length > 0 && SAFE_LOGO_URL_REGEX.test(candidate.trim())) {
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
        return {
            ...sanitized,
            DisplayName: displayName,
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
 * Fetches both `GET /auth/login-screen?appSlug=...` and `GET /client-version-policy?...` in
 * parallel on boot or server/tenant switch, falling back cleanly to `brand-stamped.json`
 * `themeFallback` when offline or unreachable.
 */
export async function HydrateMobileBrandAndVersionPolicy(
    params: HydrateMobileBrandAndVersionPolicyParams,
): Promise<MobileRuntimeHydrationResult> {
    const stamped = params.StampedBrand ?? ReadStampedMobileBrandConfig();
    const effectiveSlug = readValidSlug(params.AppSlugOverride) ?? stamped.Slug;
    const apiBaseUrl = BuildMobileApiBaseUrl(params.GraphqlUrl, stamped.DefaultServerUrl);
    const currentVersion = params.CurrentVersion.trim();
    const platform = ResolveMobilePolicyPlatform(params.PlatformOs);

    const [loginScreen, versionPolicy] = await Promise.all([
        FetchMobileLoginScreen(apiBaseUrl, effectiveSlug, params),
        FetchMobileClientVersionPolicy(
            apiBaseUrl,
            { Platform: platform, AppSlug: effectiveSlug, CurrentVersion: currentVersion },
            params,
        ),
    ]);

    const brand = ResolveEffectiveMobileBrand(loginScreen, stamped, effectiveSlug);
    const forceUpdateRequired = Boolean(
        versionPolicy &&
            (versionPolicy.forceUpdate ||
                (versionPolicy.minSupportedVersion !== null &&
                    isSemVerBelow(currentVersion, versionPolicy.minSupportedVersion))),
    );

    return {
        Brand: brand,
        LoginScreen: loginScreen,
        VersionPolicy: versionPolicy,
        ForceUpdateRequired: forceUpdateRequired,
    };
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
