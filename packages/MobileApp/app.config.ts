/**
 * @fileoverview Dynamic Expo configuration for `@memberjunction/mobile-app`.
 *
 * Wraps the static brand-neutral defaults in `app.json` and overlays a stamped
 * white-label brand payload when `MJ_BRAND_CONFIG` points to a `brand-stamped.json`
 * (or `brand-app.config.json`) produced by `@memberjunction/native-brand-builder`
 * (`mj-native-brand stamp`) — enabling zero-edit white-label mobile builds.
 *
 * Configures `runtimeVersion: { policy: 'fingerprint' }` and swappable Expo Updates
 * (`updates.url` + `updates.requestHeaders['expo-channel-name']`) per ADR-4.
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ConfigContext, ExpoConfig } from 'expo/config';

/** Default brand-neutral mobile app identity constants used when `MJ_BRAND_CONFIG` is unset. */
export const DEFAULT_MOBILE_APP_NAME = 'MemberJunction';
export const DEFAULT_MOBILE_APP_SLUG = 'mj-mobile';
export const DEFAULT_MOBILE_URL_SCHEME = 'memberjunction';
export const DEFAULT_MOBILE_BUNDLE_ID = 'org.memberjunction.mobile';
export const DEFAULT_MOBILE_UPDATE_CHANNEL = 'production';
export const DEFAULT_MOBILE_SPLASH_BG = '#0F2A44';

/**
 * Native client URI schemes queried by Unified Inbox "Open in <Provider>" on iOS
 * (`LSApplicationQueriesSchemes`) and Android (`<queries>` via `./plugins/with-inbox-native-client-queries`).
 */
export const INBOX_NATIVE_CLIENT_URL_SCHEMES: ReadonlyArray<string> = [
    'msteams',
    'slack',
    'ms-outlook',
    'googlegmail',
    'gchat',
];
const INBOX_ANDROID_QUERIES_PLUGIN = './plugins/with-inbox-native-client-queries';

type IOSPrivacyCollectedDataType = NonNullable<
    NonNullable<NonNullable<ExpoConfig['ios']>['privacyManifests']>['NSPrivacyCollectedDataTypes']
>[number];

/** Default Apple Required Reason API Privacy Manifest (`PrivacyInfo.xcprivacy`) per Decision D2. */
export const DEFAULT_IOS_PRIVACY_MANIFESTS: NonNullable<NonNullable<ExpoConfig['ios']>['privacyManifests']> = {
    NSPrivacyTracking: false,
    NSPrivacyTrackingDomains: [] as string[],
    NSPrivacyCollectedDataTypes: [] as IOSPrivacyCollectedDataType[],
    NSPrivacyAccessedAPITypes: [
        {
            NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryUserDefaults',
            NSPrivacyAccessedAPITypeReasons: ['CA92.1'],
        },
        {
            NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
            NSPrivacyAccessedAPITypeReasons: ['C617.1'],
        },
        {
            NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryDiskSpace',
            NSPrivacyAccessedAPITypeReasons: ['E174.1'],
        },
        {
            NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategorySystemBootTime',
            NSPrivacyAccessedAPITypeReasons: ['35F9.1'],
        },
    ],
};

/** Minimal structural shape accepted from `MJ_BRAND_CONFIG` (`brand-stamped.json` or `brand-app.config.json`). */
export interface MobileBrandConfigPayload {
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    slug: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    displayName: string;
    // case-violation-ok-legacy-back-compat: optional configurable tagline for the mobile sign-in screen
    loginTagline?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    brandKitId?: string | null;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    distributionTier?: 'container' | 'abm-private' | 'client-store';
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    api?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        defaultServerUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        allowServerSwitching?: boolean;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        authDiscoveryMode?: 'catalog' | 'static' | 'manual';
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        explorerUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        allowedExplorerOrigins?: string[];
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    identity?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        urlScheme?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        associatedDomains?: string[];
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        ios?: {
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            bundleIdentifier?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            appleTeamId?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            appStoreId?: string;
        };
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        android?: {
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            package?: string;
        };
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    assets?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        splashBackgroundColor?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-app.config.json contract
        logos?: Record<string, string | undefined>;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        mobile?: {
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            iconPath?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            adaptiveIconPath?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            splashIconPath?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            notificationIconPath?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            faviconPath?: string;
            // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
            splashBackgroundColor?: string;
        };
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    themeFallback?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        primary?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        accent?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        tertiary?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        neutralChroma?: number;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        radius?: number;
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    logos?: Record<string, string | undefined>;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    capabilities?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        tabs?: string[];
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        desktopControlEnabled?: boolean;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        realtimeVoiceEnabled?: boolean;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 Decision D2 contract
        /**
         * Enforced at Expo native build time (`ios.usesAppleSignIn: true`) and stamped into
         * `extra.mjBrand.capabilities`; not yet read by Mobile runtime (`ReadStampedMobileBrandConfig`).
         */
        appleSignInEnabled?: boolean;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 Decision D2 contract
        /**
         * Declarative metadata stamped into `extra.mjBrand.capabilities` for future module gating;
         * not yet enforced at runtime by `ReadStampedMobileBrandConfig`.
         */
        enabledModules?: string[];
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        wearables?: Record<string, boolean | undefined>;
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json v2 contract
    links?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        privacyPolicyUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        termsOfServiceUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        supportUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        docsUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json v2 contract
        homepageUrl?: string;
    };
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    updates?: {
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        mobileChannel?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        mobileUpdateUrl?: string;
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        easProjectId?: string;
    };
}

/** Loaded brand config plus its base directory for resolving relative asset paths. */
export interface LoadedMobileBrandConfig {
    readonly ConfigPath: string;
    readonly BaseDir: string;
    readonly Payload: MobileBrandConfigPayload;
}

/**
 * Loads and structurally validates a JSON brand config referenced by `MJ_BRAND_CONFIG`.
 */
export function LoadMobileBrandConfig(configPath: string): LoadedMobileBrandConfig {
    const resolvedPath = path.resolve(configPath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error(`MJ_BRAND_CONFIG file not found: ${resolvedPath}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to parse MJ_BRAND_CONFIG JSON at "${resolvedPath}": ${msg}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`MJ_BRAND_CONFIG at "${resolvedPath}" must be a JSON object.`);
    }
    const candidate = parsed as Partial<MobileBrandConfigPayload>;
    if (typeof candidate.slug !== 'string' || candidate.slug.trim().length === 0) {
        throw new Error(`MJ_BRAND_CONFIG at "${resolvedPath}" is missing a non-empty "slug".`);
    }
    if (typeof candidate.displayName !== 'string' || candidate.displayName.trim().length === 0) {
        throw new Error(`MJ_BRAND_CONFIG at "${resolvedPath}" is missing a non-empty "displayName".`);
    }
    return {
        ConfigPath: resolvedPath,
        BaseDir: path.dirname(resolvedPath),
        Payload: candidate as MobileBrandConfigPayload,
    };
}

function resolveExistingAssetPath(baseDir: string, candidatePath?: string): string | undefined {
    if (!candidatePath || candidatePath.trim().length === 0) {
        return undefined;
    }
    const resolved = path.isAbsolute(candidatePath)
        ? candidatePath
        : path.resolve(baseDir, candidatePath);
    return fs.existsSync(resolved) ? resolved : undefined;
}

const MAX_HOSTNAME_LENGTH = 253; // RFC 1035 maximum DNS domain name length
const DNS_LABEL_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PLACEHOLDER_EXACT_HOSTS = new Set([
    'localhost',
    'example.com',
    'example.org',
    'example.net',
]);
const PLACEHOLDER_SUFFIXES = [
    '.example',
    '.example.com',
    '.example.org',
    '.example.net',
    '.invalid',
    '.test',
    '.localhost',
];

function isPlaceholderHost(host: string): boolean {
    if (PLACEHOLDER_EXACT_HOSTS.has(host)) {
        return true;
    }
    return PLACEHOLDER_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

/**
 * Sanitizes a single Universal Link / App Link host value into a bare lowercase DNS hostname.
 * Strips `applinks:`, `http(s)://` schemes, paths, queries, and fragments; rejects wildcards,
 * ports, credentials, single-label hosts, malformed labels, and RFC 2606 placeholder domains
 * (e.g. `.example`, `example.com`, `localhost`).
 */
export function SanitizeUniversalLinkHost(raw: string): string | null {
    const trimmed = raw.trim().toLowerCase();
    if (trimmed.length === 0) {
        return null;
    }
    const withoutPrefix = trimmed
        .replace(/^applinks:/, '')
        .replace(/^https?:\/\//, '');
    // Cut at path, query, or fragment delimiter
    const hostPort = withoutPrefix.split(/[/?#]/, 1)[0] ?? '';
    if (hostPort.length === 0 || hostPort.includes('@') || hostPort.includes(':') || hostPort.includes('*')) {
        return null;
    }
    const host = hostPort.replace(/\.$/, '');
    if (host.length === 0 || host.length > MAX_HOSTNAME_LENGTH || !host.includes('.')) {
        return null;
    }
    const labels = host.split('.');
    if (!labels.every((label) => DNS_LABEL_PATTERN.test(label))) {
        return null;
    }
    if (isPlaceholderHost(host)) {
        return null;
    }
    return host;
}

function normalizeAssociatedDomainHosts(domains: readonly string[] | undefined): string[] {
    if (!domains || domains.length === 0) {
        return [];
    }
    const normalized = new Set<string>();
    for (const raw of domains) {
        const host = SanitizeUniversalLinkHost(raw);
        if (host) {
            normalized.add(host);
        }
    }
    return Array.from(normalized);
}

/**
 * Resolves sanitized Universal Link / App Link hosts with precedence:
 *   1. `EXPO_PUBLIC_UNIVERSAL_LINK_HOST` (single host or comma-separated list)
 *   2. Brand config `identity.associatedDomains`
 *   3. Base `app.json` `ios.associatedDomains`
 *
 * Returns an empty array when unconfigured or when only placeholder domains were provided.
 */
export function ResolveUniversalLinkHosts(
    env: Readonly<Record<string, string | undefined>>,
    brandDomains?: readonly string[],
    baseDomains?: readonly string[]
): string[] {
    const envRaw = env.EXPO_PUBLIC_UNIVERSAL_LINK_HOST;
    if (typeof envRaw === 'string' && envRaw.trim().length > 0) {
        return normalizeAssociatedDomainHosts(envRaw.split(','));
    }
    if (brandDomains !== undefined) {
        return normalizeAssociatedDomainHosts(brandDomains);
    }
    return normalizeAssociatedDomainHosts(baseDomains);
}

function buildBrandedPlugins(
    basePlugins: ExpoConfig['plugins'],
    displayName: string,
    notificationIconPath: string | undefined,
    accentHex: string | undefined
): NonNullable<ExpoConfig['plugins']> {
    const existing = Array.isArray(basePlugins) ? [...basePlugins] : [];
    const mapped: NonNullable<ExpoConfig['plugins']> = existing.map((entry) => {
        if (Array.isArray(entry) && entry[0] === 'expo-image-picker') {
            return [
                'expo-image-picker',
                {
                    photosPermission: `${displayName} accesses your photos to attach images to conversations and records.`,
                    cameraPermission: `${displayName} uses the camera for video meetings and capturing photos to attach to conversations and records.`,
                },
            ];
        }
        if (Array.isArray(entry) && entry[0] === 'expo-local-authentication') {
            return [
                'expo-local-authentication',
                {
                    faceIDPermission: `${displayName} uses Face ID to unlock the app.`,
                },
            ];
        }
        if (entry === 'expo-notifications' && (notificationIconPath || accentHex)) {
            return [
                'expo-notifications',
                {
                    ...(notificationIconPath ? { icon: notificationIconPath } : {}),
                    ...(accentHex ? { color: accentHex } : {}),
                },
            ];
        }
        if (Array.isArray(entry) && entry[0] === 'expo-notifications') {
            const baseOptions =
                entry[1] && typeof entry[1] === 'object' ? (entry[1] as Record<string, string>) : {};
            const mergedOptions: Record<string, string> = {
                ...baseOptions,
                ...(notificationIconPath ? { icon: notificationIconPath } : {}),
                ...(accentHex ? { color: accentHex } : {}),
            };
            return ['expo-notifications', mergedOptions];
        }
        return entry;
    });
    const hasAndroidQueriesPlugin = mapped.some(
        (entry) =>
            entry === INBOX_ANDROID_QUERIES_PLUGIN ||
            (Array.isArray(entry) && entry[0] === INBOX_ANDROID_QUERIES_PLUGIN)
    );
    if (!hasAndroidQueriesPlugin) {
        mapped.push(INBOX_ANDROID_QUERIES_PLUGIN);
    }
    return mapped;
}

function mergeIosQuerySchemes(baseInfoPlist: Record<string, unknown> | undefined): string[] {
    const existing = Array.isArray(baseInfoPlist?.LSApplicationQueriesSchemes)
        ? (baseInfoPlist.LSApplicationQueriesSchemes as unknown[]).filter(
              (s): s is string => typeof s === 'string' && s.trim().length > 0
          )
        : [];
    const seen = new Set(existing.map((s) => s.trim().toLowerCase()));
    const merged = [...existing];
    for (const scheme of INBOX_NATIVE_CLIENT_URL_SCHEMES) {
        if (!seen.has(scheme)) {
            merged.push(scheme);
            seen.add(scheme);
        }
    }
    return merged;
}

function resolveExpoUpdatesConfig(
    brand: MobileBrandConfigPayload | null,
    slug: string,
    env: Readonly<Record<string, string | undefined>>
): {
    readonly Updates: NonNullable<ExpoConfig['updates']>;
    readonly EasProjectId?: string;
    readonly Channel: string;
} {
    const channel =
        env.MJ_MOBILE_UPDATE_CHANNEL?.trim() ||
        brand?.updates?.mobileChannel?.trim() ||
        DEFAULT_MOBILE_UPDATE_CHANNEL;
    const easProjectId =
        env.MJ_EAS_PROJECT_ID?.trim() ||
        brand?.updates?.easProjectId?.trim() ||
        undefined;
    // ADR-4: swappable between EAS Update (`https://u.expo.dev/<projectId>`) and self-hosted Expo Updates
    const explicitUrl =
        env.MJ_MOBILE_UPDATES_URL?.trim() ||
        brand?.updates?.mobileUpdateUrl?.trim() ||
        (easProjectId ? `https://u.expo.dev/${easProjectId}` : `https://u.expo.dev/${slug}`);

    return {
        Updates: {
            enabled: true,
            checkAutomatically: 'ON_LOAD',
            fallbackToCacheTimeout: 0,
            url: explicitUrl,
            requestHeaders: {
                'expo-channel-name': channel,
            },
        },
        ...(easProjectId ? { EasProjectId: easProjectId } : {}),
        Channel: channel,
    };
}

/**
 * Pure Expo configuration factory combining static `app.json` defaults with optional
 * `MJ_BRAND_CONFIG` white-label stamping, ADR-4 Expo Updates, and fingerprint `runtimeVersion`.
 */
export function ResolveMobileExpoConfig(
    baseConfig: Partial<ExpoConfig>,
    env: Readonly<Record<string, string | undefined>> = process.env
): ExpoConfig {
    const rawBrandPath = env.MJ_BRAND_CONFIG?.trim();
    const loadedBrand = rawBrandPath ? LoadMobileBrandConfig(rawBrandPath) : null;
    const brand = loadedBrand?.Payload ?? null;

    const displayName = brand?.displayName?.trim() || DEFAULT_MOBILE_APP_NAME;
    const slug = brand?.slug?.trim() || baseConfig.slug || DEFAULT_MOBILE_APP_SLUG;
    const scheme = brand?.identity?.urlScheme?.trim().toLowerCase() ||
        (typeof baseConfig.scheme === 'string' ? baseConfig.scheme : DEFAULT_MOBILE_URL_SCHEME);
    const iosBundleId =
        brand?.identity?.ios?.bundleIdentifier?.trim() ||
        baseConfig.ios?.bundleIdentifier ||
        DEFAULT_MOBILE_BUNDLE_ID;
    const iosAppleTeamId = brand?.identity?.ios?.appleTeamId?.trim() || undefined;
    const iosAppStoreId = brand?.identity?.ios?.appStoreId?.trim() || undefined;
    const appleSignInEnabled = brand?.capabilities?.appleSignInEnabled === true;
    const androidPackage =
        brand?.identity?.android?.package?.trim() ||
        baseConfig.android?.package ||
        DEFAULT_MOBILE_BUNDLE_ID;

    const domainHosts = ResolveUniversalLinkHosts(
        env,
        brand?.identity?.associatedDomains,
        baseConfig.ios?.associatedDomains
    );
    const iosAssociatedDomains = domainHosts.map((host) => `applinks:${host}`);
    const androidIntentFilters =
        domainHosts.length > 0
            ? [
                  {
                      action: 'VIEW',
                      autoVerify: true,
                      data: domainHosts.map((host) => ({
                          scheme: 'https',
                          host,
                          pathPrefix: '/',
                      })),
                      category: ['BROWSABLE', 'DEFAULT'],
                  },
              ]
            : undefined;

    const mobileAssets = brand?.assets?.mobile;
    const baseDir = loadedBrand?.BaseDir ?? process.cwd();
    const iconPath = resolveExistingAssetPath(baseDir, mobileAssets?.iconPath) ?? baseConfig.icon;
    const adaptiveIconPath =
        resolveExistingAssetPath(baseDir, mobileAssets?.adaptiveIconPath) ??
        baseConfig.android?.adaptiveIcon?.foregroundImage;
    const splashIconPath =
        resolveExistingAssetPath(baseDir, mobileAssets?.splashIconPath) ?? baseConfig.splash?.image;
    const notificationIconPath = resolveExistingAssetPath(baseDir, mobileAssets?.notificationIconPath);
    const faviconPath =
        resolveExistingAssetPath(baseDir, mobileAssets?.faviconPath) ?? baseConfig.web?.favicon;
    const splashBackgroundColor =
        mobileAssets?.splashBackgroundColor ||
        brand?.assets?.splashBackgroundColor ||
        (typeof baseConfig.splash?.backgroundColor === 'string'
            ? baseConfig.splash.backgroundColor
            : DEFAULT_MOBILE_SPLASH_BG);

    const updatesInfo = resolveExpoUpdatesConfig(brand, slug, env);
    const brandedPlugins = buildBrandedPlugins(
        baseConfig.plugins,
        displayName,
        notificationIconPath,
        brand?.themeFallback?.accent ?? brand?.themeFallback?.primary
    );

    const existingExtra =
        baseConfig.extra && typeof baseConfig.extra === 'object' ? { ...baseConfig.extra } : {};
    const {
        associatedDomains: _baseIosAssociatedDomains,
        privacyManifests: basePrivacyManifests,
        ...restBaseIos
    } = baseConfig.ios ?? {};
    const { intentFilters: _baseAndroidIntentFilters, adaptiveIcon: _baseAdaptiveIcon, ...restBaseAndroid } =
        baseConfig.android ?? {};

    const brandLinks = brand?.links
        ? {
              ...(brand.links.privacyPolicyUrl ? { privacyPolicyUrl: brand.links.privacyPolicyUrl } : {}),
              ...(brand.links.termsOfServiceUrl ? { termsOfServiceUrl: brand.links.termsOfServiceUrl } : {}),
              ...(brand.links.supportUrl ? { supportUrl: brand.links.supportUrl } : {}),
              ...(brand.links.docsUrl ? { docsUrl: brand.links.docsUrl } : {}),
              ...(brand.links.homepageUrl ? { homepageUrl: brand.links.homepageUrl } : {}),
          }
        : undefined;
    const hasBrandLinks = brandLinks !== undefined && Object.keys(brandLinks).length > 0;
    const enabledModules = Array.isArray(brand?.capabilities?.enabledModules)
        ? [...brand.capabilities.enabledModules]
        : undefined;

    return {
        ...baseConfig,
        name: displayName,
        slug,
        scheme,
        version: baseConfig.version || '6.3.0',
        orientation: baseConfig.orientation || 'default',
        userInterfaceStyle: baseConfig.userInterfaceStyle || 'automatic',
        ...(iconPath ? { icon: iconPath } : {}),
        splash: {
            ...(baseConfig.splash ?? {}),
            ...(splashIconPath ? { image: splashIconPath } : {}),
            resizeMode: 'contain',
            backgroundColor: splashBackgroundColor,
        },
        ...(faviconPath
            ? {
                  web: {
                      ...(baseConfig.web ?? {}),
                      favicon: faviconPath,
                  },
              }
            : {}),
        runtimeVersion: {
            policy: 'fingerprint',
        },
        updates: updatesInfo.Updates,
        ios: {
            ...restBaseIos,
            bundleIdentifier: iosBundleId,
            ...(iosAppleTeamId ? { appleTeamId: iosAppleTeamId } : {}),
            ...(appleSignInEnabled ? { usesAppleSignIn: true } : {}),
            supportsTablet: true,
            ...(iosAssociatedDomains.length > 0 ? { associatedDomains: iosAssociatedDomains } : {}),
            privacyManifests: {
                ...DEFAULT_IOS_PRIVACY_MANIFESTS,
                ...(basePrivacyManifests ?? {}),
            },
            infoPlist: {
                ...(baseConfig.ios?.infoPlist ?? {}),
                LSApplicationQueriesSchemes: mergeIosQuerySchemes(baseConfig.ios?.infoPlist),
                NSMicrophoneUsageDescription: `${displayName} uses your microphone for live voice conversations with agents and meetings.`,
                NSCameraUsageDescription: `${displayName} uses the camera for video meetings and capturing photos to attach to conversations and records.`,
                NSFaceIDUsageDescription: `${displayName} uses Face ID to unlock the app.`,
                NSPhotoLibraryUsageDescription: `${displayName} accesses your photo library to attach images to conversations and records.`,
                NSPhotoLibraryAddUsageDescription: `${displayName} saves images you export to your photo library.`,
            },
        },
        android: {
            ...restBaseAndroid,
            package: androidPackage,
            ...(adaptiveIconPath
                ? {
                      adaptiveIcon: {
                          foregroundImage: adaptiveIconPath,
                          backgroundColor: splashBackgroundColor,
                      },
                  }
                : {}),
            ...(androidIntentFilters ? { intentFilters: androidIntentFilters } : {}),
        },
        plugins: brandedPlugins,
        extra: {
            ...existingExtra,
            ...(updatesInfo.EasProjectId ? { eas: { projectId: updatesInfo.EasProjectId } } : {}),
            mjBrand: {
                slug,
                displayName,
                ...(brand?.loginTagline?.trim() ? { loginTagline: brand.loginTagline.trim() } : {}),
                ...(brand?.brandKitId ? { brandKitId: brand.brandKitId } : {}),
                ...(iosAppStoreId ? { iosAppStoreId } : {}),
                distributionTier: brand?.distributionTier ?? 'container',
                api: brand?.api ?? {
                    defaultServerUrl: '',
                    allowServerSwitching: true,
                    authDiscoveryMode: 'catalog',
                },
                themeFallback: brand?.themeFallback ?? null,
                logos: brand?.logos ?? brand?.assets?.logos ?? {},
                ...(hasBrandLinks ? { links: brandLinks } : {}),
                capabilities: {
                    tabs: brand?.capabilities?.tabs ?? ['home', 'chats', 'apps', 'you'],
                    desktopControlEnabled: brand?.capabilities?.desktopControlEnabled ?? false,
                    realtimeVoiceEnabled: brand?.capabilities?.realtimeVoiceEnabled ?? true,
                    appleSignInEnabled,
                    ...(enabledModules ? { enabledModules } : {}),
                    ...(brand?.capabilities?.wearables ? { wearables: brand.capabilities.wearables } : {}),
                },
                updateChannel: updatesInfo.Channel,
            },
        },
    };
}

export default ({ config }: ConfigContext): ExpoConfig => ResolveMobileExpoConfig(config, process.env);
