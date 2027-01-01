/**
 * @fileoverview Safe runtime brand fallback loader and serializer for `@memberjunction/desktop-app`.
 *
 * Reads `MJ_BRAND_CONFIG` (or packaged `assets/brand-config.json`) and projects strictly
 * public, zero-secret branding metadata exposed to the bundled Angular renderer via
 * `app://mj-shell/brand-config.json` and `app://mj-shell/open-apps-manifest.json`.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IsLoopbackHttpUrl } from '../preload/desktop-preload-bridge.js';
import {
    DEFAULT_DESKTOP_CONTROL_ENABLED,
    IsSafeDesktopLogoUrl,
} from './desktop-runtime-policy.js';

/** Default brand-neutral desktop runtime identity constants. */
export const DEFAULT_DESKTOP_BRAND_SLUG = 'memberjunction';
export const DEFAULT_DESKTOP_APP_ID = 'org.memberjunction.desktop';
export const DEFAULT_DESKTOP_BRAND_DISPLAY_NAME = 'MemberJunction Desktop';
export const DEFAULT_DESKTOP_BRAND_SCHEME = 'mj';
export const DEFAULT_DESKTOP_BRAND_API_URL = 'http://localhost:4000/graphql';
export const DEFAULT_DESKTOP_BRAND_PRIMARY_HEX = '#0076B6';
export const DEFAULT_DESKTOP_BRAND_ACCENT_HEX = '#5CC0ED';

/** OpenApp L3 package registration entry exposed via `app://mj-shell/open-apps-manifest.json`. */
export interface DesktopRuntimeOpenAppEntry {
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly packageName: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly moduleName: string | null;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly displayName: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly routePath: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly enabled: boolean;
}

/** Manifest exposed at `app://mj-shell/open-apps-manifest.json`. */
export interface DesktopRuntimeOpenAppsManifest {
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly schemaVersion: '1.0';
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly brandSlug: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/open-apps-manifest.json
    readonly openApps: readonly DesktopRuntimeOpenAppEntry[];
}

/** Optional legal, documentation, and support URLs exposed via `app://mj-shell/brand-config.json`. */
export interface DesktopRuntimeBrandLinks {
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly privacyPolicyUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly termsOfServiceUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly supportUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly docsUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly homepageUrl?: string;
}

/**
 * Strictly public, zero-secret brand fallback payload served over `app://mj-shell/brand-config.json`.
 * Never carries signing credentials, Apple Team IDs, API tokens, or host filesystem paths.
 */
export interface DesktopSafeRuntimeBrandConfig {
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly schemaVersion: '1.0';
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly slug: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly displayName: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly productName: string;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly brandKitId: string | null;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly distributionTier: 'container' | 'abm-private' | 'client-store';
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly api: {
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly defaultServerUrl: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly allowServerSwitching: boolean;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly authDiscoveryMode: 'catalog' | 'static' | 'manual';
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly explorerUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly allowedExplorerOrigins?: readonly string[];
    };
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly identity: {
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly urlScheme: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly associatedDomains: readonly string[];
    };
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly themeFallback: {
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly primary: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly accent?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly tertiary?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly neutralChroma?: number;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly radius?: number;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly fontFamily?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly fontFamilyMono?: string;
    };
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly logos: {
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly lightMarkURL?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly darkMarkURL?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly wordmarkURL?: string;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly monochromeURL?: string;
    };
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly capabilities: {
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly tabs: readonly string[];
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly desktopControlEnabled: boolean;
        // case-violation-ok-legacy-back-compat: canonical JSON contract
        readonly realtimeVoiceEnabled: boolean;
    };
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly links?: DesktopRuntimeBrandLinks;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly allowDevAuth?: boolean;
    // case-violation-ok-legacy-back-compat: canonical JSON contract for app://mj-shell/brand-config.json
    readonly openApps: readonly DesktopRuntimeOpenAppEntry[];
}

/** Auto-updater publish provider stamped at packaging time. */
export type DesktopUpdateProviderKind = 'generic' | 'github';

/** Optional update feed metadata extracted from `MJ_BRAND_CONFIG` for main-process autoUpdater. */
export interface DesktopBrandUpdateDefaults {
    readonly FeedUrl?: string;
    readonly Channel?: string;
}

/** Combined main-process resolved brand result. */
export interface ResolvedDesktopBrandBundle {
    /** Application ID used for Windows AppUserModelID (`app.setAppUserModelId`) and OS notifications. */
    readonly AppId: string;
    readonly RuntimeConfig: DesktopSafeRuntimeBrandConfig;
    readonly OpenAppsManifest: DesktopRuntimeOpenAppsManifest;
    readonly UpdateDefaults: DesktopBrandUpdateDefaults;
    readonly AutoUpdateEnabled: boolean;
    readonly UpdateProvider?: DesktopUpdateProviderKind;
    readonly SourcePath: string | null;
}

const VALID_HEX_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
const BRAND_SLUG_REGEX = /^(?:[a-z0-9][a-z0-9-]{1,62}[a-z0-9]|[a-z0-9]{2})$/;
const URL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;
const SAFE_CSS_FONT_STACK_REGEX = /^[A-Za-z0-9 ,'"._-]{1,200}$/;
const CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001f\u007f\s]/;
const ENCODED_WILDCARD_REGEX = /%2a/i;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readNonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined;
}

function readValidHex(value: unknown): string | undefined {
    const str = readNonEmptyString(value);
    return str && VALID_HEX_REGEX.test(str) ? str : undefined;
}

function readValidSlug(value: unknown): string | undefined {
    const str = readNonEmptyString(value)?.toLowerCase();
    return str && BRAND_SLUG_REGEX.test(str) ? str : undefined;
}

function readValidUrlScheme(value: unknown): string | undefined {
    const str = readNonEmptyString(value)?.toLowerCase();
    return str && URL_SCHEME_REGEX.test(str) ? str : undefined;
}

function readValidFontStack(value: unknown): string | undefined {
    const str = readNonEmptyString(value);
    return str && SAFE_CSS_FONT_STACK_REGEX.test(str) ? str : undefined;
}

function readValidHttpUrl(value: unknown): string | undefined {
    const str = readNonEmptyString(value);
    if (!str) return undefined;
    try {
        const parsed = new URL(str);
        return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? str : undefined;
    } catch {
        return undefined;
    }
}

/**
 * Validates and normalizes an auto-updater feed URL (`https://` or loopback `http://`,
 * with no embedded credentials, whitespace, or control characters). Returns `undefined` when invalid.
 */
export function SanitizeDesktopUpdateFeedUrl(value: unknown): string | undefined {
    const str = readNonEmptyString(value);
    if (!str || CONTROL_OR_WHITESPACE_REGEX.test(str) || rawAuthorityContainsCredentials(str)) {
        return undefined;
    }
    try {
        const parsed = new URL(str);
        if (parsed.username !== '' || parsed.password !== '' || !parsed.hostname) {
            return undefined;
        }
        return parsed.protocol === 'https:' || IsLoopbackHttpUrl(parsed) ? str : undefined;
    } catch {
        return undefined;
    }
}

function readSafeUpdateFeedUrl(value: unknown): string | undefined {
    return SanitizeDesktopUpdateFeedUrl(value);
}

function rawAuthorityContainsCredentials(rawUrl: string): boolean {
    const schemeSep = rawUrl.indexOf('://');
    if (schemeSep < 0) {
        return false;
    }
    const afterScheme = rawUrl.slice(schemeSep + 3);
    const pathStart = afterScheme.search(/[/?#]/);
    const authority = pathStart >= 0 ? afterScheme.slice(0, pathStart) : afterScheme;
    return authority.includes('@');
}

function stripTrailingSlashes(pathname: string): string {
    let end = pathname.length;
    while (end > 0 && pathname[end - 1] === '/') {
        end--;
    }
    return pathname.slice(0, end);
}

/**
 * Normalizes and validates a desktop MJ Explorer URL under the strict origin policy:
 * - Only `https://` or loopback `http://` (`localhost`, `127.0.0.1`, `[::1]`)
 * - Rejects embedded credentials, wildcards, query strings, fragments, control chars, and opaque origins
 * Returns `null` (fail-closed) when invalid.
 */
export function NormalizeDesktopExplorerUrl(rawUrl: string): string | null {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (
        !trimmed ||
        CONTROL_OR_WHITESPACE_REGEX.test(trimmed) ||
        trimmed.includes('*') ||
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        rawAuthorityContainsCredentials(trimmed)
    ) {
        return null;
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.search !== '' ||
        parsed.hash !== '' ||
        ENCODED_WILDCARD_REGEX.test(parsed.host)
    ) {
        return null;
    }
    if (parsed.protocol !== 'https:' && !IsLoopbackHttpUrl(parsed)) {
        return null;
    }
    const origin = parsed.origin.trim().toLowerCase();
    if (!origin || origin === 'null' || !parsed.hostname) {
        return null;
    }
    const cleanPath = stripTrailingSlashes(parsed.pathname);
    return cleanPath.length > 0 ? `${origin}${cleanPath}` : origin;
}

function readNormalizedExplorerOrigin(value: unknown): string | undefined {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = NormalizeDesktopExplorerUrl(value);
    if (!normalized) {
        return undefined;
    }
    const parsed = new URL(normalized);
    // An allowlisted origin must not carry a non-root path segment
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
        return undefined;
    }
    return parsed.origin.toLowerCase();
}

function readAllowedExplorerOrigins(raw: unknown): readonly string[] | undefined {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const seen = new Set<string>();
    const valid: string[] = [];
    for (const item of raw) {
        const origin = readNormalizedExplorerOrigin(item);
        if (origin && !seen.has(origin)) {
            seen.add(origin);
            valid.push(origin);
        }
    }
    return valid;
}

function sanitizeOpenApps(raw: unknown): DesktopRuntimeOpenAppEntry[] {
    if (!Array.isArray(raw)) {
        return [];
    }
    const entries: DesktopRuntimeOpenAppEntry[] = [];
    for (const item of raw) {
        if (!isRecord(item)) continue;
        const packageName = readNonEmptyString(item['packageName']);
        if (!packageName) continue;
        entries.push({
            packageName,
            moduleName: readNonEmptyString(item['moduleName']) ?? null,
            displayName: readNonEmptyString(item['displayName']) ?? packageName,
            routePath: readNonEmptyString(item['routePath']) ?? packageName,
            enabled: item['enabled'] !== false,
        });
    }
    return entries;
}

function sanitizeLogos(raw: unknown): DesktopSafeRuntimeBrandConfig['logos'] {
    if (!isRecord(raw)) return {};
    const out: Record<string, string> = {};
    for (const key of ['lightMarkURL', 'darkMarkURL', 'wordmarkURL', 'monochromeURL']) {
        const candidate = readNonEmptyString(raw[key]);
        if (candidate && IsSafeDesktopLogoUrl(candidate)) {
            out[key] = candidate;
        }
    }
    return out;
}

function sanitizeLinks(raw: unknown): DesktopRuntimeBrandLinks | undefined {
    if (!isRecord(raw)) {
        return undefined;
    }
    const privacyPolicyUrl = readValidHttpUrl(raw['privacyPolicyUrl']);
    const termsOfServiceUrl = readValidHttpUrl(raw['termsOfServiceUrl']);
    const supportUrl = readValidHttpUrl(raw['supportUrl']);
    const docsUrl = readValidHttpUrl(raw['docsUrl']);
    const homepageUrl = readValidHttpUrl(raw['homepageUrl']);
    const out: DesktopRuntimeBrandLinks = {
        ...(privacyPolicyUrl ? { privacyPolicyUrl } : {}),
        ...(termsOfServiceUrl ? { termsOfServiceUrl } : {}),
        ...(supportUrl ? { supportUrl } : {}),
        ...(docsUrl ? { docsUrl } : {}),
        ...(homepageUrl ? { homepageUrl } : {}),
    };
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Projects any raw `brand-stamped.json` or `brand-config.json` object into a strictly
 * sanitized, zero-secret {@link DesktopSafeRuntimeBrandConfig}.
 */
export function SanitizeDesktopRuntimeBrandConfig(raw: unknown): DesktopSafeRuntimeBrandConfig {
    const root = isRecord(raw) ? raw : {};
    const source = isRecord(root['desktopRuntimeConfig']) ? root['desktopRuntimeConfig'] : root;
    const apiRaw = isRecord(source['api']) ? source['api'] : {};
    const identityRaw = isRecord(source['identity']) ? source['identity'] : {};
    const rootIdentityRaw = isRecord(root['identity']) ? root['identity'] : {};
    const desktopIdentityRaw = isRecord(rootIdentityRaw['desktop']) ? rootIdentityRaw['desktop'] : {};
    const themeRaw = isRecord(source['themeFallback']) ? source['themeFallback'] : {};
    const capsRaw = isRecord(source['capabilities']) ? source['capabilities'] : {};
    const assetsRaw = isRecord(root['assets']) ? root['assets'] : {};

    const slug = readValidSlug(source['slug']) ?? DEFAULT_DESKTOP_BRAND_SLUG;
    const displayName = readNonEmptyString(source['displayName']) ?? DEFAULT_DESKTOP_BRAND_DISPLAY_NAME;
    const productName =
        readNonEmptyString(source['productName']) ??
        readNonEmptyString(desktopIdentityRaw['productName']) ??
        displayName;
    const rawTier = readNonEmptyString(source['distributionTier']);
    const distributionTier: DesktopSafeRuntimeBrandConfig['distributionTier'] =
        rawTier === 'abm-private' || rawTier === 'client-store' ? rawTier : 'container';

    const rawAuthMode = readNonEmptyString(apiRaw['authDiscoveryMode']);
    const authDiscoveryMode: 'catalog' | 'static' | 'manual' =
        rawAuthMode === 'static' || rawAuthMode === 'manual' ? rawAuthMode : 'catalog';

    const allowedExplorerOrigins = readAllowedExplorerOrigins(apiRaw['allowedExplorerOrigins']);
    const rawExplorerUrl =
        typeof apiRaw['explorerUrl'] === 'string' ? NormalizeDesktopExplorerUrl(apiRaw['explorerUrl']) : null;
    const explorerUrl =
        rawExplorerUrl &&
        (allowedExplorerOrigins === undefined ||
            allowedExplorerOrigins.includes(new URL(rawExplorerUrl).origin.toLowerCase()))
            ? rawExplorerUrl
            : undefined;

    const urlScheme =
        readValidUrlScheme(desktopIdentityRaw['protocolScheme']) ??
        readValidUrlScheme(identityRaw['urlScheme']) ??
        DEFAULT_DESKTOP_BRAND_SCHEME;
    const associatedDomains = Array.isArray(identityRaw['associatedDomains'])
        ? identityRaw['associatedDomains']
              .filter((d): d is string => typeof d === 'string' && d.trim().length > 0)
              .map((d) => d.trim().toLowerCase())
        : [];

    const primary = readValidHex(themeRaw['primary']) ?? DEFAULT_DESKTOP_BRAND_PRIMARY_HEX;
    const accent = readValidHex(themeRaw['accent']);
    const tertiary = readValidHex(themeRaw['tertiary']);
    const neutralChroma =
        typeof themeRaw['neutralChroma'] === 'number' && Number.isFinite(themeRaw['neutralChroma'])
            ? themeRaw['neutralChroma']
            : undefined;
    const radius =
        typeof themeRaw['radius'] === 'number' && Number.isFinite(themeRaw['radius'])
            ? themeRaw['radius']
            : undefined;
    const fontFamily = readValidFontStack(themeRaw['fontFamily']);
    const fontFamilyMono = readValidFontStack(themeRaw['fontFamilyMono']);

    const tabs = Array.isArray(capsRaw['tabs'])
        ? capsRaw['tabs'].filter((t): t is string => typeof t === 'string' && t.trim().length > 0)
        : ['home', 'chats', 'apps', 'you'];

    const links = sanitizeLinks(source['links'] ?? root['links']);

    return {
        schemaVersion: '1.0',
        slug,
        displayName,
        productName,
        brandKitId: readNonEmptyString(source['brandKitId']) ?? null,
        distributionTier,
        api: {
            defaultServerUrl: readValidHttpUrl(apiRaw['defaultServerUrl']) ?? DEFAULT_DESKTOP_BRAND_API_URL,
            allowServerSwitching:
                typeof apiRaw['allowServerSwitching'] === 'boolean' ? apiRaw['allowServerSwitching'] : true,
            authDiscoveryMode,
            ...(explorerUrl !== undefined ? { explorerUrl } : {}),
            ...(allowedExplorerOrigins !== undefined ? { allowedExplorerOrigins } : {}),
        },
        identity: {
            urlScheme,
            associatedDomains,
        },
        themeFallback: {
            primary,
            ...(accent ? { accent } : { accent: DEFAULT_DESKTOP_BRAND_ACCENT_HEX }),
            ...(tertiary ? { tertiary } : {}),
            ...(neutralChroma !== undefined ? { neutralChroma } : {}),
            ...(radius !== undefined ? { radius } : {}),
            ...(fontFamily ? { fontFamily } : {}),
            ...(fontFamilyMono ? { fontFamilyMono } : {}),
        },
        logos: sanitizeLogos(source['logos'] ?? assetsRaw['logos']),
        capabilities: {
            tabs: tabs.length > 0 ? tabs : ['home', 'chats', 'apps', 'you'],
            desktopControlEnabled:
                typeof capsRaw['desktopControlEnabled'] === 'boolean'
                    ? capsRaw['desktopControlEnabled']
                    : DEFAULT_DESKTOP_CONTROL_ENABLED,
            realtimeVoiceEnabled:
                typeof capsRaw['realtimeVoiceEnabled'] === 'boolean' ? capsRaw['realtimeVoiceEnabled'] : true,
        },
        ...(links ? { links } : {}),
        openApps: sanitizeOpenApps(source['openApps']),
    };
}

function resolveDefaultPackagedBrandConfigPath(): string {
    const here = dirname(fileURLToPath(import.meta.url));
    return resolve(here, '..', '..', 'assets', 'brand-config.json');
}

/**
 * Resolves the active desktop brand runtime fallback bundle from:
 * 1. Explicit `options.BrandConfigPath`
 * 2. `env.MJ_BRAND_CONFIG`
 * 3. Packaged `assets/brand-config.json` (staged by `prepare-package.mjs`)
 * 4. Brand-neutral defaults (`MemberJunction Desktop`)
 */
export function ResolveDesktopRuntimeBrandBundle(options: {
    readonly BrandConfigPath?: string;
    readonly Env?: Readonly<Record<string, string | undefined>>;
} = {}): ResolvedDesktopBrandBundle {
    const env = options.Env ?? process.env;
    const explicitPath = (options.BrandConfigPath ?? env['MJ_BRAND_CONFIG'] ?? '').trim();
    const candidatePath =
        explicitPath.length > 0 ? resolve(explicitPath) : resolveDefaultPackagedBrandConfigPath();

    let parsedRaw: unknown = null;
    let sourcePath: string | null = null;
    if (existsSync(candidatePath)) {
        try {
            parsedRaw = JSON.parse(readFileSync(candidatePath, 'utf8'));
            sourcePath = candidatePath;
        } catch {
            // Fall back cleanly to brand-neutral defaults if packaged JSON is unreadable
            parsedRaw = null;
        }
    }

    const runtimeConfig = SanitizeDesktopRuntimeBrandConfig(parsedRaw);
    const openAppsManifest: DesktopRuntimeOpenAppsManifest = {
        schemaVersion: '1.0',
        brandSlug: runtimeConfig.slug,
        openApps: runtimeConfig.openApps,
    };

    const rawUpdates = isRecord(parsedRaw) && isRecord(parsedRaw['updates']) ? parsedRaw['updates'] : {};
    const updateFeedUrl = readSafeUpdateFeedUrl(rawUpdates['desktopFeedUrl']);
    const updateChannel = readNonEmptyString(rawUpdates['desktopChannel']);
    const rawProvider = readNonEmptyString(rawUpdates['desktopProvider']);
    const updateProvider: DesktopUpdateProviderKind | undefined =
        rawProvider === 'generic' || rawProvider === 'github'
            ? rawProvider
            : updateFeedUrl
              ? 'generic'
              : undefined;
    const isCustomBrand = runtimeConfig.slug !== DEFAULT_DESKTOP_BRAND_SLUG;
    const explicitAutoUpdateFlag =
        typeof rawUpdates['autoUpdateEnabled'] === 'boolean' ? rawUpdates['autoUpdateEnabled'] : undefined;
    const autoUpdateEnabled =
        explicitAutoUpdateFlag === false
            ? false
            : updateFeedUrl !== undefined
              ? true
              : updateProvider === 'github'
                ? true
                : explicitAutoUpdateFlag === true
                  ? updateProvider !== 'generic'
                  : !isCustomBrand;

    const rawIdentity = isRecord(parsedRaw) && isRecord(parsedRaw['identity']) ? parsedRaw['identity'] : {};
    const rawIdentityDesktop = isRecord(rawIdentity['desktop']) ? rawIdentity['desktop'] : {};
    // Exact 1:1 precedence with `electron-builder.config.mjs` (`resolveDesktopAppId` -> stamped `identity.desktopAppId`).
    const resolvedAppId =
        readNonEmptyString(env['MJ_DESKTOP_APP_ID']) ??
        readNonEmptyString(rawIdentity['desktopAppId']) ??
        readNonEmptyString(rawIdentityDesktop['appId']) ??
        DEFAULT_DESKTOP_APP_ID;

    return {
        AppId: resolvedAppId,
        RuntimeConfig: runtimeConfig,
        OpenAppsManifest: openAppsManifest,
        UpdateDefaults: {
            ...(updateFeedUrl ? { FeedUrl: updateFeedUrl } : {}),
            ...(updateChannel ? { Channel: updateChannel } : {}),
        },
        AutoUpdateEnabled: autoUpdateEnabled,
        ...(updateProvider ? { UpdateProvider: updateProvider } : {}),
        SourcePath: sourcePath,
    };
}
