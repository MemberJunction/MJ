/**
 * @fileoverview White-label native brand stamper producing deterministic assets, theme CSS,
 * `desktop/open-apps-manifest.json`, `desktop/brand-config.json`, and `brand-stamped.json`
 * consumed by `MobileApp/app.config.ts` and `DesktopApp/electron-builder.config.mjs` with
 * zero edits to MJ Core.
 *
 * @module @memberjunction/native-brand-builder
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import {
    Derive,
    EmitLogoOverlayCss,
    EmitOverlayCss,
    ResolveSeeds,
    type ThemeLogos,
    type ThemeSeeds,
} from '@memberjunction/theme-engine';
import { GenerateNativeBrandAssets } from './AssetGenerator.js';
import {
    AssertNoBroadExternallyConnectableMatches,
    AssertValidExtensionMatchPattern,
    AssertValidExternallyConnectableMatches,
    FilterLoopbackMatchPatterns,
    IsLoopbackMatchPattern,
    ResolvePublicCwsHostPermissions,
} from './ExtensionMatchPatterns.js';
import {
    BRAND_SLUG_REGEX,
    LoadNativeBrandConfigFromFile,
    NATIVE_BRAND_STAMP_SCHEMA_VERSION,
    NPM_PACKAGE_NAME_REGEX,
    TS_IDENTIFIER_REGEX,
    ValidateNativeBrandConfig,
    type BrandStampTarget,
    type DesktopOpenAppsManifest,
    type DesktopSafeRuntimeBrandConfig,
    type NativeBrandAppConfig,
    type NativeBrandExtensionDistributionFlavor,
    type NativeBrandLinksConfig,
    type NativeBrandOpenAppConfig,
    type StampedNativeBrandConfig,
} from './BrandAppSchema.js';

const EXTENSION_MAX_RADIUS_PX = 24; // ExtensionBrandProfileSchema upper border-radius bound in pixels
const EXTENSION_DEFAULT_VERSION = '6.3.0';
const EXTENSION_DEFAULT_MIN_CHROME_VERSION = '122';
const EXTENSION_DEFAULT_BLOCKED_DOMAINS: readonly string[] = [
    '*.1password.com',
    '*.lastpass.com',
    '*.bitwarden.com',
    '*.dashlane.com',
];
const EXTENSION_DEFAULT_PUBLIC_OPTIONAL_HOSTS: readonly string[] = [
    'https://*.linkedin.com/*',
    'https://*/*',
];

/** Options for {@link StampNativeBrand}. */
export interface StampNativeBrandOptions {
    /** Path to `brand-app.config.json` OR an in-memory {@link NativeBrandAppConfig}. */
    readonly ConfigSource: string | NativeBrandAppConfig;
    /** Base directory for resolving relative asset paths when passing an in-memory config. */
    readonly ConfigDir?: string;
    /** Target platform(s) to stamp (`'mobile' | 'desktop' | 'extension' | 'all'`). */
    readonly Target: BrandStampTarget;
    /** Output directory receiving `brand-stamped.json`, generated assets, and manifests. */
    readonly OutputDir: string;
}

/** Result returned by {@link StampNativeBrand}. */
export interface StampNativeBrandResult {
    readonly StampedConfig: StampedNativeBrandConfig;
    readonly StampedConfigPath: string;
    readonly OutputDir: string;
    readonly ThemeCssPath: string;
    readonly DesktopRuntimeConfigPath?: string;
    readonly OpenAppsManifestPath?: string;
    readonly OpenAppsRegistrationsPath?: string;
    readonly ExtensionBrandProfilePath?: string;
    readonly ExtensionManifestPath?: string;
    readonly GeneratedFiles: readonly string[];
}

/** Projected `mj-extension-brand.json` contract emitted for `--target extension|all`. */
export interface StampedExtensionBrandProfile {
    readonly BrandSlug: string;
    readonly BrandName: string;
    readonly ShortName: string;
    readonly Version: string;
    readonly Description: string;
    readonly AssistantDisplayName: string;
    readonly PortalDisplayName: string;
    readonly PlatformDisplayName: string;
    readonly Tagline: string;
    readonly DefaultServerUrl: string;
    readonly DefaultPortalUrl?: string;
    readonly PrivacyPolicyURL?: string;
    readonly SupportURL?: string;
    readonly HomepageURL?: string;
    readonly MinimumChromeVersion: string;
    readonly FirefoxExtensionID?: string;
    readonly SafariBundleIdentifier?: string;
    readonly BrandKitID?: string;
    readonly DistributionFlavor: NativeBrandExtensionDistributionFlavor;
    readonly DefaultControlBackend: 'content-script';
    readonly IncludeDebuggerPermission: boolean;
    readonly IncludeOffscreenPermission: boolean;
    readonly HostPermissions: string[];
    readonly OptionalHostPermissions?: string[];
    readonly ExternallyConnectableMatches: string[];
    readonly BlockedDomains: string[];
    /** Declarative metadata reserved for future context-provider gating; not yet enforced at runtime. */
    readonly EnabledContextProviders?: string[];
    readonly ThemeSeeds: {
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly primary: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly accent?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly tertiary?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly neutralChroma?: number;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly radius?: number;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly fontFamily?: string;
        // case-violation-ok-legacy-back-compat: mirrors ThemeSeeds camelCase keys from @memberjunction/theme-engine
        readonly fontFamilyMono?: string;
    };
    readonly Icons: {
        readonly Icon16: string;
        readonly Icon32: string;
        readonly Icon48: string;
        readonly Icon128: string;
    };
}

/** Stamped MV3 `manifest.stamped.json` emitted for `--target extension|all` under Decision D3. */
export interface StampedNativeExtensionManifest {
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly manifest_version: 3;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly name: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly short_name: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly version: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly description: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly permissions: string[];
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly optional_permissions?: string[];
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly host_permissions: string[];
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly optional_host_permissions?: string[];
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly background: {
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly service_worker: string;
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly type: 'module';
    };
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly side_panel: {
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly default_path: string;
    };
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly action: {
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly default_title: string;
    };
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly content_scripts: Array<{
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly matches: string[];
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly js: string[];
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly run_at: 'document_idle';
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly all_frames: false;
    }>;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly externally_connectable?: {
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly matches: string[];
    };
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly storage?: {
        // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
        readonly managed_schema: string;
    };
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly homepage_url?: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly minimum_chrome_version?: string;
    // case-violation-ok-legacy-back-compat: W3C / Chromium MV3 manifest.json specification keys
    readonly icons: Record<string, string>;
}

function normalizeOpenApps(
    openApps: readonly NativeBrandOpenAppConfig[] | undefined
): DesktopOpenAppsManifest['openApps'] {
    if (!openApps || openApps.length === 0) {
        return [];
    }
    return openApps.map((entry) => {
        const unscoped = entry.packageName.replace(/^@[^/]+\//, '');
        const defaultRoute = unscoped.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        return {
            packageName: entry.packageName,
            moduleName: entry.moduleName ?? null,
            displayName: entry.displayName ?? unscoped,
            routePath: entry.routePath ?? defaultRoute,
            enabled: entry.enabled !== false,
        };
    });
}

function copyLinks(links: NativeBrandLinksConfig | undefined): NativeBrandLinksConfig | undefined {
    if (!links) {
        return undefined;
    }
    const clean: NativeBrandLinksConfig = {
        ...(links.privacyPolicyUrl ? { privacyPolicyUrl: links.privacyPolicyUrl } : {}),
        ...(links.termsOfServiceUrl ? { termsOfServiceUrl: links.termsOfServiceUrl } : {}),
        ...(links.supportUrl ? { supportUrl: links.supportUrl } : {}),
        ...(links.docsUrl ? { docsUrl: links.docsUrl } : {}),
        ...(links.homepageUrl ? { homepageUrl: links.homepageUrl } : {}),
    };
    return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Projects a validated {@link NativeBrandAppConfig} into a strictly public, zero-secret
 * runtime fallback payload suitable for serving at `app://mj-shell/brand-config.json`.
 */
export function BuildSafeDesktopRuntimeConfig(
    config: NativeBrandAppConfig
): DesktopSafeRuntimeBrandConfig {
    const cleanLinks = copyLinks(config.links);
    return {
        schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
        slug: config.slug,
        displayName: config.displayName,
        productName: config.identity.desktop.productName,
        brandKitId: config.brandKitId ?? null,
        distributionTier: config.distributionTier,
        api: {
            defaultServerUrl: config.api.defaultServerUrl,
            allowServerSwitching: config.api.allowServerSwitching,
            authDiscoveryMode: config.api.authDiscoveryMode,
            ...(config.api.explorerUrl !== undefined ? { explorerUrl: config.api.explorerUrl } : {}),
            ...(config.api.allowedExplorerOrigins !== undefined
                ? { allowedExplorerOrigins: [...config.api.allowedExplorerOrigins] }
                : {}),
        },
        identity: {
            urlScheme: config.identity.desktop.protocolScheme ?? config.identity.urlScheme,
            associatedDomains: [...config.identity.associatedDomains],
        },
        themeFallback: { ...config.themeFallback },
        logos: { ...(config.assets.logos ?? {}) },
        capabilities: {
            tabs: [...config.capabilities.tabs],
            desktopControlEnabled: config.capabilities.desktopControlEnabled,
            realtimeVoiceEnabled: config.capabilities.realtimeVoiceEnabled,
            ...(config.capabilities.appleSignInEnabled !== undefined
                ? { appleSignInEnabled: config.capabilities.appleSignInEnabled }
                : {}),
            ...(config.capabilities.enabledModules !== undefined
                ? { enabledModules: [...config.capabilities.enabledModules] }
                : {}),
            ...(config.capabilities.wearables ? { wearables: { ...config.capabilities.wearables } } : {}),
        },
        ...(cleanLinks ? { links: cleanLinks } : {}),
        openApps: normalizeOpenApps(config.openApps),
    };
}

function toOriginMatchPattern(rawUrl: string): string | null {
    try {
        const parsed = new URL(rawUrl);
        if ((parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname) {
            return `${parsed.origin.toLowerCase()}/*`;
        }
        return null;
    } catch {
        return null;
    }
}

function dedupeStrings(values: readonly string[]): string[] {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const v of values) {
        const trimmed = v.trim();
        if (trimmed.length > 0 && !seen.has(trimmed)) {
            seen.add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

function derivePortalOriginPatterns(config: NativeBrandAppConfig, stripLoopback: boolean): string[] {
    const candidates: string[] = [];
    if (config.api.explorerUrl) {
        const match = toOriginMatchPattern(config.api.explorerUrl);
        if (match) candidates.push(match);
    }
    if (config.api.allowedExplorerOrigins) {
        for (const origin of config.api.allowedExplorerOrigins) {
            const match = toOriginMatchPattern(origin);
            if (match) candidates.push(match);
        }
    }
    for (const domain of config.identity.associatedDomains) {
        candidates.push(`https://${domain.toLowerCase()}/*`);
    }
    const deduped = dedupeStrings(candidates);
    return stripLoopback ? FilterLoopbackMatchPatterns(deduped) : deduped;
}

function deriveExtensionShortName(displayName: string, slug: string): string {
    const compact = displayName.trim();
    if (compact.length >= 2 && compact.length <= 12) {
        return compact;
    }
    const firstWord = compact.split(/\s+/)[0] ?? '';
    if (firstWord.length >= 2 && firstWord.length <= 12) {
        return firstWord;
    }
    return (compact.length >= 2 ? compact : slug).slice(0, 12).trim();
}

/**
 * Projects a validated {@link NativeBrandAppConfig} into a Decision D3 compliant
 * `mj-extension-brand.json` profile matching `ExtensionBrandProfileSchema`.
 */
export function BuildStampedExtensionBrandProfile(
    config: NativeBrandAppConfig
): StampedExtensionBrandProfile {
    const ext = config.identity.browserExtension;
    const flavor: NativeBrandExtensionDistributionFlavor = ext?.distributionFlavor ?? 'public-cws';
    const isPublicCws = flavor === 'public-cws';
    const allowDebugger = isPublicCws ? false : Boolean(ext?.allowDebuggerCDP);

    const rawHostPerms = ext?.hostPermissions ?? [];
    const portalOrigins = derivePortalOriginPatterns(config, isPublicCws);

    let hostPermissions: string[];
    let optionalHostPermissions: string[] | undefined;

    if (isPublicCws) {
        const resolvedPublicHosts = ResolvePublicCwsHostPermissions({
            HostPermissions: rawHostPerms,
            OptionalHostPermissions: ext?.optionalHostPermissions,
            FallbackHostPermissions: portalOrigins,
            DefaultOptionalHostsWhenEmpty: EXTENSION_DEFAULT_PUBLIC_OPTIONAL_HOSTS,
        });
        hostPermissions = resolvedPublicHosts.HostPermissions;
        optionalHostPermissions = resolvedPublicHosts.OptionalHostPermissions;
    } else {
        const validatedRawHosts = rawHostPerms.map((pattern) =>
            AssertValidExtensionMatchPattern(pattern, 'hostPermissions')
        );
        hostPermissions =
            validatedRawHosts.length > 0
                ? dedupeStrings(validatedRawHosts)
                : portalOrigins.length > 0
                  ? portalOrigins
                  : ['<all_urls>'];
        if (ext?.optionalHostPermissions && ext.optionalHostPermissions.length > 0) {
            optionalHostPermissions = dedupeStrings(
                ext.optionalHostPermissions.map((pattern) =>
                    AssertValidExtensionMatchPattern(pattern, 'optionalHostPermissions')
                )
            );
        }
    }

    const rawConnectable =
        ext?.externallyConnectableMatches && ext.externallyConnectableMatches.length > 0
            ? ext.externallyConnectableMatches
            : portalOrigins.length > 0
              ? portalOrigins
              : [toOriginMatchPattern(config.api.defaultServerUrl) ?? 'https://app.memberjunction.org/*'];

    let externallyConnectableMatches = dedupeStrings(rawConnectable);
    if (isPublicCws) {
        AssertNoBroadExternallyConnectableMatches(externallyConnectableMatches);
        externallyConnectableMatches = FilterLoopbackMatchPatterns(
            externallyConnectableMatches,
            'externally_connectable.matches'
        );
        if (externallyConnectableMatches.length === 0) {
            const fallbackServerMatch = toOriginMatchPattern(config.api.defaultServerUrl);
            if (fallbackServerMatch && !IsLoopbackMatchPattern(fallbackServerMatch)) {
                externallyConnectableMatches = [fallbackServerMatch];
            }
        }
    } else {
        AssertValidExternallyConnectableMatches(externallyConnectableMatches, {
            AllowBroadPatterns: true,
        });
    }

    const brandSlug = (ext?.slug ?? config.slug).slice(0, 40);
    const brandName = (ext?.brandName ?? config.displayName).slice(0, 45);
    const shortName = (ext?.shortName ?? deriveExtensionShortName(config.displayName, config.slug)).slice(0, 12);
    const description = (
        ext?.description ?? `${config.displayName} AI workspace assistant and contextual browser sidekick.`
    ).slice(0, 132);
    const tagline = (ext?.tagline ?? `${config.displayName} Browser Sidekick`).slice(0, 96);
    const assistantDisplayName = (ext?.assistantDisplayName ?? config.displayName).slice(0, 32);
    const portalDisplayName = (ext?.portalDisplayName ?? `${config.displayName} Portal`).slice(0, 60);
    const platformDisplayName = (ext?.platformDisplayName ?? config.displayName).slice(0, 60);

    const clampedRadius =
        config.themeFallback.radius !== undefined
            ? Math.min(EXTENSION_MAX_RADIUS_PX, Math.max(0, config.themeFallback.radius))
            : undefined;

    return {
        BrandSlug: brandSlug,
        BrandName: brandName,
        ShortName: shortName,
        Version: ext?.version ?? EXTENSION_DEFAULT_VERSION,
        Description: description,
        AssistantDisplayName: assistantDisplayName,
        PortalDisplayName: portalDisplayName,
        PlatformDisplayName: platformDisplayName,
        Tagline: tagline,
        DefaultServerUrl: config.api.defaultServerUrl,
        ...(config.api.explorerUrl ? { DefaultPortalUrl: config.api.explorerUrl } : {}),
        ...(config.links?.privacyPolicyUrl ? { PrivacyPolicyURL: config.links.privacyPolicyUrl } : {}),
        ...(config.links?.supportUrl ? { SupportURL: config.links.supportUrl } : {}),
        ...(config.links?.homepageUrl ? { HomepageURL: config.links.homepageUrl } : {}),
        MinimumChromeVersion: ext?.minimumChromeVersion ?? EXTENSION_DEFAULT_MIN_CHROME_VERSION,
        ...(ext?.firefoxExtensionId ? { FirefoxExtensionID: ext.firefoxExtensionId } : {}),
        ...(ext?.safariBundleIdentifier ? { SafariBundleIdentifier: ext.safariBundleIdentifier } : {}),
        ...(config.brandKitId ? { BrandKitID: config.brandKitId } : {}),
        DistributionFlavor: flavor,
        DefaultControlBackend: 'content-script',
        IncludeDebuggerPermission: allowDebugger,
        IncludeOffscreenPermission: false,
        HostPermissions: hostPermissions,
        ...(optionalHostPermissions ? { OptionalHostPermissions: optionalHostPermissions } : {}),
        ExternallyConnectableMatches: externallyConnectableMatches,
        BlockedDomains: ext?.blockedDomains ? [...ext.blockedDomains] : [...EXTENSION_DEFAULT_BLOCKED_DOMAINS],
        ...(ext?.enabledContextProviders ? { EnabledContextProviders: [...ext.enabledContextProviders] } : {}),
        ThemeSeeds: {
            primary: config.themeFallback.primary,
            ...(config.themeFallback.accent ? { accent: config.themeFallback.accent } : {}),
            ...(config.themeFallback.tertiary ? { tertiary: config.themeFallback.tertiary } : {}),
            ...(config.themeFallback.neutralChroma !== undefined
                ? { neutralChroma: config.themeFallback.neutralChroma }
                : {}),
            ...(clampedRadius !== undefined ? { radius: clampedRadius } : {}),
            ...(config.themeFallback.fontFamily ? { fontFamily: config.themeFallback.fontFamily } : {}),
            ...(config.themeFallback.fontFamilyMono ? { fontFamilyMono: config.themeFallback.fontFamilyMono } : {}),
        },
        Icons: {
            Icon16: 'icons/icon-16.png',
            Icon32: 'icons/icon-32.png',
            Icon48: 'icons/icon-48.png',
            Icon128: 'icons/icon-128.png',
        },
    };
}

/**
 * Generates a Decision D3 compliant Chromium MV3 `manifest.stamped.json` from a projected
 * {@link StampedExtensionBrandProfile}.
 */
export function BuildStampedExtensionManifest(
    profile: StampedExtensionBrandProfile
): StampedNativeExtensionManifest {
    const isPublicCws = profile.DistributionFlavor === 'public-cws';
    const permissions = ['sidePanel', 'activeTab', 'scripting', 'storage', 'tabs', 'identity'];
    const resolvedPublicHosts = isPublicCws
        ? ResolvePublicCwsHostPermissions({
              HostPermissions: profile.HostPermissions,
              OptionalHostPermissions: profile.OptionalHostPermissions,
          })
        : null;
    const hostPermissions = resolvedPublicHosts
        ? resolvedPublicHosts.HostPermissions
        : profile.HostPermissions.map((pattern) =>
              AssertValidExtensionMatchPattern(pattern, 'host_permissions')
          );
    const optionalHostPermissions = resolvedPublicHosts
        ? resolvedPublicHosts.OptionalHostPermissions
        : profile.OptionalHostPermissions
          ? profile.OptionalHostPermissions.map((pattern) =>
                AssertValidExtensionMatchPattern(pattern, 'optional_host_permissions')
            )
          : undefined;
    if (isPublicCws) {
        AssertNoBroadExternallyConnectableMatches(profile.ExternallyConnectableMatches);
    } else {
        AssertValidExternallyConnectableMatches(profile.ExternallyConnectableMatches, {
            AllowBroadPatterns: true,
        });
    }
    const connectableMatches = isPublicCws
        ? FilterLoopbackMatchPatterns(
              profile.ExternallyConnectableMatches,
              'externally_connectable.matches'
          )
        : [...profile.ExternallyConnectableMatches];

    const contentScripts =
        hostPermissions.length > 0
            ? [
                  {
                      matches: hostPermissions,
                      js: ['content-script.js'],
                      run_at: 'document_idle' as const,
                      all_frames: false as const,
                  },
              ]
            : [];

    return {
        manifest_version: 3,
        name: profile.BrandName,
        short_name: profile.ShortName,
        version: profile.Version,
        description: profile.Description,
        permissions,
        ...(!isPublicCws && profile.IncludeDebuggerPermission ? { optional_permissions: ['debugger'] } : {}),
        host_permissions: hostPermissions,
        ...(optionalHostPermissions && optionalHostPermissions.length > 0
            ? { optional_host_permissions: optionalHostPermissions }
            : {}),
        background: {
            service_worker: 'service-worker.js',
            type: 'module',
        },
        side_panel: {
            default_path: 'sidepanel.html',
        },
        action: {
            default_title: `Open ${profile.ShortName}`,
        },
        content_scripts: contentScripts,
        ...(connectableMatches.length > 0 ? { externally_connectable: { matches: connectableMatches } } : {}),
        ...(!isPublicCws ? { storage: { managed_schema: 'managed-schema.json' } } : {}),
        ...(profile.HomepageURL ? { homepage_url: profile.HomepageURL } : {}),
        ...(profile.MinimumChromeVersion ? { minimum_chrome_version: profile.MinimumChromeVersion } : {}),
        icons: {
            '16': profile.Icons.Icon16,
            '32': profile.Icons.Icon32,
            '48': profile.Icons.Icon48,
            '128': profile.Icons.Icon128,
        },
    };
}

/**
 * Generates the deterministic TypeScript OpenApp L3 registration module consumed when
 * compiling a branded DesktopApp Angular bundle with custom OpenApp packages.
 */
export function GenerateOpenAppsRegistrationsSource(manifest: DesktopOpenAppsManifest): string {
    if (!BRAND_SLUG_REGEX.test(manifest.brandSlug)) {
        throw new Error(`Invalid brandSlug "${manifest.brandSlug}" in OpenApps manifest.`);
    }
    const enabledApps = manifest.openApps.filter((app) => app.enabled);
    for (const app of enabledApps) {
        if (!NPM_PACKAGE_NAME_REGEX.test(app.packageName)) {
            throw new Error(`Invalid openApps[].packageName "${app.packageName}" in OpenApps manifest.`);
        }
        if (app.moduleName !== null && !TS_IDENTIFIER_REGEX.test(app.moduleName)) {
            throw new Error(
                `Invalid openApps[].moduleName "${app.moduleName}": must be a valid TypeScript identifier.`
            );
        }
    }
    const lines: string[] = [
        '/**',
        ` * Auto-generated by @memberjunction/native-brand-builder for brand "${manifest.brandSlug}".`,
        ' * Do not edit manually; regenerate via `mj-native-brand stamp`.',
        ' */',
        '',
    ];

    enabledApps.forEach((app, index) => {
        if (app.moduleName) {
            lines.push(`import { ${app.moduleName} as OpenAppModule_${index} } from '${app.packageName}';`);
        } else {
            lines.push(`import * as OpenAppModule_${index} from '${app.packageName}';`);
        }
    });

    lines.push('');
    lines.push('export interface StampedDesktopOpenAppRegistration {');
    lines.push('    readonly PackageName: string;');
    lines.push('    readonly DisplayName: string;');
    lines.push('    readonly RoutePath: string;');
    lines.push('    readonly ModuleRef: object;');
    lines.push('}');
    lines.push('');
    lines.push('export const STAMPED_DESKTOP_OPEN_APPS: ReadonlyArray<StampedDesktopOpenAppRegistration> = [');
    enabledApps.forEach((app, index) => {
        lines.push('    {');
        lines.push(`        PackageName: ${JSON.stringify(app.packageName)},`);
        lines.push(`        DisplayName: ${JSON.stringify(app.displayName)},`);
        lines.push(`        RoutePath: ${JSON.stringify(app.routePath)},`);
        lines.push(`        ModuleRef: OpenAppModule_${index},`);
        lines.push('    },');
    });
    lines.push('];');
    lines.push('');

    return lines.join('\n');
}

function buildBrandThemeCss(config: NativeBrandAppConfig): string {
    const seedsInput: ThemeSeeds = {
        primary: config.themeFallback.primary,
        ...(config.themeFallback.accent ? { accent: config.themeFallback.accent } : {}),
        ...(config.themeFallback.tertiary ? { tertiary: config.themeFallback.tertiary } : {}),
        ...(config.themeFallback.neutralChroma !== undefined
            ? { neutralChroma: config.themeFallback.neutralChroma }
            : {}),
        ...(config.themeFallback.radius !== undefined ? { radius: config.themeFallback.radius } : {}),
        ...(config.themeFallback.fontFamily ? { fontFamily: config.themeFallback.fontFamily } : {}),
        ...(config.themeFallback.fontFamilyMono ? { fontFamilyMono: config.themeFallback.fontFamilyMono } : {}),
    };
    const resolved = ResolveSeeds(seedsInput);
    const derived = Derive(resolved);
    const baseCss = EmitOverlayCss(config.slug, derived);
    const logos: ThemeLogos = config.assets.logos ?? {};
    const hasLogo = Boolean(
        logos.lightMarkURL || logos.darkMarkURL || logos.wordmarkURL || logos.monochromeURL
    );
    return hasLogo ? `${baseCss}\n${EmitLogoOverlayCss(config.slug, logos)}` : baseCss;
}

/**
 * Stamps a validated `brand-app.config.json` into a self-contained output directory containing:
 * - Resized mobile and/or desktop assets (`assets/mobile/*`, `assets/desktop/*`)
 * - Derived `@memberjunction/theme-engine` fallback CSS (`theme/brand-theme.css`)
 * - Safe runtime brand fallback JSON (`desktop/brand-config.json`)
 * - OpenApp L3 manifest & TypeScript registration module (`desktop/open-apps-manifest.json`, `desktop/open-apps-registrations.ts`)
 * - Resolved `brand-stamped.json` consumed by `MobileApp/app.config.ts` and `DesktopApp/electron-builder.config.mjs`
 */
export function StampNativeBrand(options: StampNativeBrandOptions): StampNativeBrandResult {
    const loaded =
        typeof options.ConfigSource === 'string'
            ? LoadNativeBrandConfigFromFile(options.ConfigSource)
            : {
                  ConfigPath: null,
                  ConfigDir: path.resolve(options.ConfigDir ?? process.cwd()),
                  Config: ValidateNativeBrandConfig(options.ConfigSource),
              };

    const config = loaded.Config;
    const outputDir = path.resolve(options.OutputDir);
    fs.mkdirSync(outputDir, { recursive: true });

    const assetResult = GenerateNativeBrandAssets({
        Config: config,
        ConfigDir: loaded.ConfigDir,
        OutputDir: outputDir,
        Target: options.Target,
    });

    const themeDir = path.join(outputDir, 'theme');
    fs.mkdirSync(themeDir, { recursive: true });
    const themeCssPath = path.join(themeDir, 'brand-theme.css');
    fs.writeFileSync(themeCssPath, `${buildBrandThemeCss(config)}\n`, 'utf8');

    const normalizedOpenApps = normalizeOpenApps(config.openApps);
    const desktopRuntimeConfig = BuildSafeDesktopRuntimeConfig(config);

    const allGeneratedFiles: string[] = [...assetResult.GeneratedFiles, themeCssPath];
    let desktopRuntimeConfigPath: string | undefined;
    let openAppsManifestPath: string | undefined;
    let openAppsRegistrationsPath: string | undefined;
    let extensionBrandProfilePath: string | undefined;
    let extensionManifestPath: string | undefined;

    if (options.Target === 'desktop' || options.Target === 'all') {
        const desktopDir = path.join(outputDir, 'desktop');
        fs.mkdirSync(desktopDir, { recursive: true });

        desktopRuntimeConfigPath = path.join(desktopDir, 'brand-config.json');
        fs.writeFileSync(
            desktopRuntimeConfigPath,
            `${JSON.stringify(desktopRuntimeConfig, null, 2)}\n`,
            'utf8'
        );

        const openAppsManifest: DesktopOpenAppsManifest = {
            schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
            brandSlug: config.slug,
            openApps: normalizedOpenApps,
        };
        openAppsManifestPath = path.join(desktopDir, 'open-apps-manifest.json');
        fs.writeFileSync(
            openAppsManifestPath,
            `${JSON.stringify(openAppsManifest, null, 2)}\n`,
            'utf8'
        );

        openAppsRegistrationsPath = path.join(desktopDir, 'open-apps-registrations.ts');
        fs.writeFileSync(
            openAppsRegistrationsPath,
            GenerateOpenAppsRegistrationsSource(openAppsManifest),
            'utf8'
        );

        allGeneratedFiles.push(
            desktopRuntimeConfigPath,
            openAppsManifestPath,
            openAppsRegistrationsPath
        );
    }

    if (options.Target === 'extension' || options.Target === 'all') {
        const extensionDir = path.join(outputDir, 'extension');
        const extensionIconsDir = path.join(extensionDir, 'icons');
        fs.mkdirSync(extensionIconsDir, { recursive: true });

        if (assetResult.Extension) {
            const iconPairs: ReadonlyArray<readonly [string, string]> = [
                [assetResult.Extension.icon16Path, path.join(extensionIconsDir, 'icon-16.png')],
                [assetResult.Extension.icon32Path, path.join(extensionIconsDir, 'icon-32.png')],
                [assetResult.Extension.icon48Path, path.join(extensionIconsDir, 'icon-48.png')],
                [assetResult.Extension.icon128Path, path.join(extensionIconsDir, 'icon-128.png')],
            ];
            for (const [src, dst] of iconPairs) {
                fs.copyFileSync(src, dst);
                allGeneratedFiles.push(dst);
            }
        }

        const extensionProfile = BuildStampedExtensionBrandProfile(config);
        extensionBrandProfilePath = path.join(extensionDir, 'mj-extension-brand.json');
        fs.writeFileSync(
            extensionBrandProfilePath,
            `${JSON.stringify(extensionProfile, null, 2)}\n`,
            'utf8'
        );

        const extensionManifest = BuildStampedExtensionManifest(extensionProfile);
        extensionManifestPath = path.join(extensionDir, 'manifest.stamped.json');
        fs.writeFileSync(
            extensionManifestPath,
            `${JSON.stringify(extensionManifest, null, 2)}\n`,
            'utf8'
        );

        allGeneratedFiles.push(extensionBrandProfilePath, extensionManifestPath);
    }

    const cleanLinks = copyLinks(config.links);
    const stampedConfig: StampedNativeBrandConfig = {
        schemaVersion: NATIVE_BRAND_STAMP_SCHEMA_VERSION,
        target: options.Target,
        slug: config.slug,
        displayName: config.displayName,
        brandKitId: config.brandKitId ?? null,
        distributionTier: config.distributionTier,
        api: config.api,
        identity: config.identity,
        themeFallback: config.themeFallback,
        capabilities: config.capabilities,
        updates: config.updates,
        ...(cleanLinks ? { links: cleanLinks } : {}),
        logos: { ...(config.assets.logos ?? {}) },
        openApps: normalizedOpenApps,
        assets: {
            splashBackgroundColor: config.assets.splashBackgroundColor,
            ...(assetResult.Mobile ? { mobile: assetResult.Mobile } : {}),
            ...(assetResult.Desktop ? { desktop: assetResult.Desktop } : {}),
            ...(assetResult.Extension ? { extension: assetResult.Extension } : {}),
        },
        ...(assetResult.Extension ? { extensionAssets: assetResult.Extension } : {}),
        themeCssPath,
        ...(desktopRuntimeConfigPath ? { desktopRuntimeConfigPath } : {}),
        ...(openAppsManifestPath ? { openAppsManifestPath } : {}),
        ...(openAppsRegistrationsPath ? { openAppsRegistrationsPath } : {}),
        ...(extensionBrandProfilePath ? { extensionBrandProfilePath } : {}),
        ...(extensionManifestPath ? { extensionManifestPath } : {}),
        desktopRuntimeConfig,
    };

    const stampedConfigPath = path.join(outputDir, 'brand-stamped.json');
    fs.writeFileSync(stampedConfigPath, `${JSON.stringify(stampedConfig, null, 2)}\n`, 'utf8');
    allGeneratedFiles.push(stampedConfigPath);

    return {
        StampedConfig: stampedConfig,
        StampedConfigPath: stampedConfigPath,
        OutputDir: outputDir,
        ThemeCssPath: themeCssPath,
        ...(desktopRuntimeConfigPath ? { DesktopRuntimeConfigPath: desktopRuntimeConfigPath } : {}),
        ...(openAppsManifestPath ? { OpenAppsManifestPath: openAppsManifestPath } : {}),
        ...(openAppsRegistrationsPath ? { OpenAppsRegistrationsPath: openAppsRegistrationsPath } : {}),
        ...(extensionBrandProfilePath ? { ExtensionBrandProfilePath: extensionBrandProfilePath } : {}),
        ...(extensionManifestPath ? { ExtensionManifestPath: extensionManifestPath } : {}),
        GeneratedFiles: allGeneratedFiles.sort(),
    };
}
