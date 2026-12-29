/**
 * @fileoverview Shared runtime brand hydration (`GET /auth/login-screen?appSlug=`) and
 * client version policy (`GET /client-version-policy`) helpers for `@memberjunction/desktop-app`.
 *
 * Used by both the Electron main process (`ElectronUpdateHostAdapter` policy resolver) and
 * the bundled Angular 21 renderer (`DesktopShellStateService`) so pre-auth, post-auth, and
 * offline fallback branding stay 100% consistent.
 */

import type { PublicAuthProviderInfo } from '@memberjunction/core';
import {
    Derive,
    EmitLogoOverlayCss,
    EmitOverlayCss,
    ResolveSeeds,
    SanitizePublicLoginScreen,
    type PublicLoginScreen,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';

const DEFAULT_RUNTIME_POLICY_TIMEOUT_MS = 4000; // Fast pre-auth timeout so offline startup falls back promptly
const VALID_APP_SLUG_REGEX = /^[a-z0-9](?:[a-z0-9_-]{0,118}[a-z0-9])?$/;
const SAFE_HTTPS_LOGO_URL_REGEX = /^https:\/\/[^\s"'<>()\\]+$/i;
const SAFE_LOOPBACK_HTTP_LOGO_URL_REGEX = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?\/[^\s"'<>()\\]*$/i;
const SAFE_RELATIVE_LOGO_PATH_REGEX = /^\/(?!\/)[^\s"'<>()\\]+$/;
const SAFE_DATA_IMAGE_URI_REGEX = /^data:image\/(?:png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=]+$/i;
const CONTROL_CHARS_REGEX = /[\u0000-\u001f\u007f]/;
const SAFE_CSS_FONT_STACK_REGEX = /^[A-Za-z0-9 ,'"._-]{1,200}$/;
const UNSAFE_TEXT_CHARS = /[\u0000-\u001f\u007f<>]/g;
const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;
const ALLOWED_UPDATE_URL_PROTOCOLS = new Set(['https:']);
const MAX_DISPLAY_NAME_LENGTH = 120; // Bounds public display names rendered in desktop titlebar and connect screen
const MAX_POLICY_MESSAGE_LENGTH = 500; // Bounds update modal message length

/** Decision D1: OS desktop control is strictly disabled by default unless explicitly opted in. */
export const DEFAULT_DESKTOP_CONTROL_ENABLED = false;

/** Evaluates whether OS desktop control is explicitly enabled (`=== true`) in a runtime capability object. */
export function IsDesktopControlEnabled(
    capabilities: { readonly desktopControlEnabled?: boolean } | null | undefined
): boolean {
    return capabilities?.desktopControlEnabled === true;
}

/** Pure browser-safe SemVer 2.0.0 check returning `true` iff `currentVersion < minSupportedVersion`. */
export function IsDesktopPolicyVersionBelowMinimum(
    currentVersion: string,
    minSupportedVersion: string | null | undefined
): boolean {
    if (!minSupportedVersion) {
        return false;
    }
    const a = SEMVER_PATTERN.exec(currentVersion.trim());
    const b = SEMVER_PATTERN.exec(minSupportedVersion.trim());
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

/** Desktop OS platform value passed to `GET /client-version-policy?platform=`. */
export type DesktopPolicyPlatform = 'macos' | 'windows' | 'linux';

/** Public response returned by `GET /client-version-policy`. */
export interface DesktopClientVersionPolicy {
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

/** Scoped public login-screen response returned by `GET /auth/login-screen?appSlug=...`. */
export interface DesktopScopedLoginScreen extends PublicLoginScreen {
    readonly DisplayName: string | null;
    readonly AuthProviders: readonly PublicAuthProviderInfo[];
}

/** Fetch options allowing deterministic unit test injection. */
export interface DesktopRuntimeFetchOptions {
    readonly FetchImpl?: typeof fetch;
    readonly TimeoutMs?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readCleanText(value: unknown, maxLength: number): string | null {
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

function sanitizeHttpsOrLoopbackUrl(raw: unknown): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const trimmed = raw.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        const proto = parsed.protocol.toLowerCase();
        if (ALLOWED_UPDATE_URL_PROTOCOLS.has(proto)) {
            return trimmed;
        }
        if (
            proto === 'http:' &&
            (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
        ) {
            return trimmed;
        }
        return null;
    } catch {
        return null;
    }
}

/** Strips trailing slashes and `/graphql` suffix to derive the MJAPI HTTP base URL. */
export function BuildDesktopApiBaseUrl(graphqlUrl: string): string {
    const trimmed = graphqlUrl.trim();
    if (!trimmed) {
        return '';
    }
    const stripTrailingSlashes = (value: string): string => {
        let end = value.length;
        while (end > 0 && value[end - 1] === '/') {
            end--;
        }
        return value.slice(0, end);
    };
    let normalized = stripTrailingSlashes(trimmed);
    if (normalized.toLowerCase().endsWith('/graphql')) {
        normalized = stripTrailingSlashes(normalized.slice(0, -'/graphql'.length));
    }
    return normalized;
}

/** Maps Electron's `process.platform` (`darwin | win32 | linux`) to policy query values (`macos | windows | linux`). */
export function MapDesktopPlatformToPolicyPlatform(
    platform: 'darwin' | 'win32' | 'linux' | string
): DesktopPolicyPlatform {
    const lower = platform.trim().toLowerCase();
    if (lower === 'darwin' || lower === 'macos') {
        return 'macos';
    }
    if (lower === 'win32' || lower === 'windows') {
        return 'windows';
    }
    return 'linux';
}

/** Builds `GET /auth/login-screen` with optional validated `?appSlug=`. */
export function BuildDesktopLoginScreenUrl(graphqlUrl: string, appSlug?: string | null): string {
    const base = BuildDesktopApiBaseUrl(graphqlUrl);
    if (!base) {
        return '';
    }
    const slug = readValidSlug(appSlug);
    return slug ? `${base}/auth/login-screen?appSlug=${encodeURIComponent(slug)}` : `${base}/auth/login-screen`;
}

/** Builds `GET /client-version-policy?platform=...&appSlug=...&currentVersion=...`. */
export function BuildDesktopClientVersionPolicyUrl(
    graphqlUrl: string,
    params: {
        readonly Platform: 'darwin' | 'win32' | 'linux' | DesktopPolicyPlatform;
        readonly AppSlug?: string | null;
        readonly CurrentVersion: string;
    }
): string {
    const base = BuildDesktopApiBaseUrl(graphqlUrl);
    if (!base) {
        return '';
    }
    const search = new URLSearchParams();
    search.set('platform', MapDesktopPlatformToPolicyPlatform(params.Platform));
    const slug = readValidSlug(params.AppSlug);
    if (slug) {
        search.set('appSlug', slug);
    }
    const version = params.CurrentVersion.trim();
    if (version.length > 0) {
        search.set('currentVersion', version);
    }
    return `${base}/client-version-policy?${search.toString()}`;
}

/** Validates that a desktop brand logo URL is strictly https, loopback http, single-slash relative, or base64 image data URI. */
export function IsSafeDesktopLogoUrl(raw: unknown): raw is string {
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
        SAFE_RELATIVE_LOGO_PATH_REGEX.test(trimmed) ||
        SAFE_DATA_IMAGE_URI_REGEX.test(trimmed)
    );
}

/** Selects the best sanitized brand logo URL for the current light or dark theme. */
export function PickDesktopBrandLogoUrl(
    logos: ThemeLogos | null | undefined,
    theme: 'light' | 'dark'
): string | null {
    if (!logos) {
        return null;
    }
    const ordered =
        theme === 'dark'
            ? [logos.darkMarkURL, logos.lightMarkURL, logos.wordmarkURL, logos.monochromeURL]
            : [logos.lightMarkURL, logos.darkMarkURL, logos.wordmarkURL, logos.monochromeURL];
    for (const candidate of ordered) {
        if (IsSafeDesktopLogoUrl(candidate)) {
            return candidate.trim();
        }
    }
    return null;
}

/**
 * Generates full light + dark `--mj-*` CSS custom property overlay rules from brand seeds
 * and logo URLs via `@memberjunction/theme-engine`'s `Derive(ResolveSeeds(seeds))`.
 */
export function BuildDesktopOverlayThemeCss(
    slug: string,
    seeds: ThemeSeeds,
    logos: ThemeLogos = {},
    overrides?: Record<string, string>
): string {
    const cleanSlug = readValidSlug(slug) ?? 'brand';
    const safeFontFamily =
        typeof seeds.fontFamily === 'string' && SAFE_CSS_FONT_STACK_REGEX.test(seeds.fontFamily.trim())
            ? seeds.fontFamily.trim()
            : undefined;
    const safeFontMono =
        typeof seeds.fontFamilyMono === 'string' && SAFE_CSS_FONT_STACK_REGEX.test(seeds.fontFamilyMono.trim())
            ? seeds.fontFamilyMono.trim()
            : undefined;

    const resolvedSeeds = ResolveSeeds({
        primary: seeds.primary,
        ...(seeds.accent ? { accent: seeds.accent } : {}),
        ...(seeds.tertiary ? { tertiary: seeds.tertiary } : {}),
        ...(seeds.neutralChroma !== undefined ? { neutralChroma: seeds.neutralChroma } : {}),
        ...(seeds.vibrancy !== undefined ? { vibrancy: seeds.vibrancy } : {}),
        ...(seeds.radius !== undefined ? { radius: seeds.radius } : {}),
        ...(seeds.depth !== undefined ? { depth: seeds.depth } : {}),
        ...(safeFontFamily ? { fontFamily: safeFontFamily } : {}),
        ...(safeFontMono ? { fontFamilyMono: safeFontMono } : {}),
    });

    const derived = Derive(resolvedSeeds);
    const baseCss = EmitOverlayCss(cleanSlug, derived, overrides ? { overrides } : undefined);
    const safeLogos: ThemeLogos = {
        ...(IsSafeDesktopLogoUrl(logos.lightMarkURL) ? { lightMarkURL: logos.lightMarkURL.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(logos.darkMarkURL) ? { darkMarkURL: logos.darkMarkURL.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(logos.wordmarkURL) ? { wordmarkURL: logos.wordmarkURL.trim() } : {}),
        ...(IsSafeDesktopLogoUrl(logos.monochromeURL) ? { monochromeURL: logos.monochromeURL.trim() } : {}),
    };
    const hasLogo = Boolean(
        safeLogos.lightMarkURL || safeLogos.darkMarkURL || safeLogos.wordmarkURL || safeLogos.monochromeURL
    );
    return hasLogo ? `${baseCss}\n${EmitLogoOverlayCss(cleanSlug, safeLogos)}` : baseCss;
}

/** Fetches `GET /auth/login-screen?appSlug=...` with timeout and strict sanitization. Never throws. */
export async function FetchDesktopLoginScreen(
    graphqlUrl: string,
    appSlug?: string | null,
    options: DesktopRuntimeFetchOptions = {}
): Promise<DesktopScopedLoginScreen | null> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    const url = BuildDesktopLoginScreenUrl(graphqlUrl, appSlug);
    if (!fetchFn || !url) {
        return null;
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_RUNTIME_POLICY_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(url, {
            method: 'GET',
            signal: controller.signal,
            credentials: 'omit',
        });
        if (!response.ok) {
            return null;
        }
        const raw: unknown = await response.json();
        if (!isRecord(raw)) {
            return null;
        }
        const sanitized = SanitizePublicLoginScreen(raw);
        const displayName = readCleanText(raw['DisplayName'], MAX_DISPLAY_NAME_LENGTH);
        const authProviders = Array.isArray(raw['AuthProviders'])
            ? (raw['AuthProviders'] as PublicAuthProviderInfo[])
            : [];
        return {
            ...sanitized,
            DisplayName: displayName,
            AuthProviders: authProviders,
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}

/** Fetches `GET /client-version-policy?...` with timeout and strict sanitization. Never throws. */
export async function FetchDesktopClientVersionPolicy(
    graphqlUrl: string,
    params: {
        readonly Platform: 'darwin' | 'win32' | 'linux' | DesktopPolicyPlatform;
        readonly AppSlug?: string | null;
        readonly CurrentVersion: string;
    },
    options: DesktopRuntimeFetchOptions = {}
): Promise<DesktopClientVersionPolicy | null> {
    const fetchFn = options.FetchImpl ?? (typeof fetch === 'function' ? fetch : null);
    const url = BuildDesktopClientVersionPolicyUrl(graphqlUrl, params);
    if (!fetchFn || !url) {
        return null;
    }
    const timeoutMs = options.TimeoutMs ?? DEFAULT_RUNTIME_POLICY_TIMEOUT_MS;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
        const response = await fetchFn(url, {
            method: 'GET',
            signal: controller.signal,
            credentials: 'omit',
        });
        if (!response.ok) {
            return null;
        }
        const raw: unknown = await response.json();
        if (!isRecord(raw)) {
            return null;
        }
        return {
            minSupportedVersion: readCleanText(raw['minSupportedVersion'], 64),
            recommendedVersion: readCleanText(raw['recommendedVersion'], 64),
            updateUrl: sanitizeHttpsOrLoopbackUrl(raw['updateUrl']),
            releaseNotesUrl: sanitizeHttpsOrLoopbackUrl(raw['releaseNotesUrl']),
            forceUpdate: raw['forceUpdate'] === true,
            message: readCleanText(raw['message'], MAX_POLICY_MESSAGE_LENGTH),
        };
    } catch {
        return null;
    } finally {
        clearTimeout(timer);
    }
}
