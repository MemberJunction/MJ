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

/** Minimal structural shape accepted from `MJ_BRAND_CONFIG` (`brand-stamped.json` or `brand-app.config.json`). */
export interface MobileBrandConfigPayload {
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    slug: string;
    // case-violation-ok-legacy-back-compat: canonical brand-stamped.json / brand-app.config.json contract
    displayName: string;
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
        // case-violation-ok-legacy-back-compat: canonical brand-stamped.json contract
        wearables?: Record<string, boolean | undefined>;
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

function normalizeAssociatedDomainHosts(domains: readonly string[] | undefined): string[] {
    if (!domains || domains.length === 0) {
        return [];
    }
    const normalized = new Set<string>();
    for (const raw of domains) {
        const host = raw.trim().toLowerCase().replace(/^applinks:/, '');
        if (host.length > 0) {
            normalized.add(host);
        }
    }
    return Array.from(normalized);
}

function buildBrandedPlugins(
    basePlugins: ExpoConfig['plugins'],
    displayName: string,
    notificationIconPath: string | undefined,
    accentHex: string | undefined
): NonNullable<ExpoConfig['plugins']> {
    const existing = Array.isArray(basePlugins) ? [...basePlugins] : [];
    return existing.map((entry) => {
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
        return entry;
    });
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
    const androidPackage =
        brand?.identity?.android?.package?.trim() ||
        baseConfig.android?.package ||
        DEFAULT_MOBILE_BUNDLE_ID;

    const domainHosts = brand
        ? normalizeAssociatedDomainHosts(brand.identity?.associatedDomains)
        : normalizeAssociatedDomainHosts(baseConfig.ios?.associatedDomains);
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
            : brand
              ? undefined
              : baseConfig.android?.intentFilters;

    const mobileAssets = brand?.assets?.mobile;
    const baseDir = loadedBrand?.BaseDir ?? process.cwd();
    const iconPath = resolveExistingAssetPath(baseDir, mobileAssets?.iconPath);
    const adaptiveIconPath = resolveExistingAssetPath(baseDir, mobileAssets?.adaptiveIconPath);
    const splashIconPath = resolveExistingAssetPath(baseDir, mobileAssets?.splashIconPath);
    const notificationIconPath = resolveExistingAssetPath(baseDir, mobileAssets?.notificationIconPath);
    const splashBackgroundColor =
        mobileAssets?.splashBackgroundColor ||
        brand?.assets?.splashBackgroundColor ||
        DEFAULT_MOBILE_SPLASH_BG;

    const updatesInfo = resolveExpoUpdatesConfig(brand, slug, env);
    const brandedPlugins = buildBrandedPlugins(
        baseConfig.plugins,
        displayName,
        notificationIconPath,
        brand?.themeFallback?.accent ?? brand?.themeFallback?.primary
    );

    const existingExtra =
        baseConfig.extra && typeof baseConfig.extra === 'object' ? { ...baseConfig.extra } : {};
    const { associatedDomains: _baseIosAssociatedDomains, ...restBaseIos } = baseConfig.ios ?? {};
    const { intentFilters: _baseAndroidIntentFilters, ...restBaseAndroid } = baseConfig.android ?? {};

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
        runtimeVersion: {
            policy: 'fingerprint',
        },
        updates: updatesInfo.Updates,
        ios: {
            ...restBaseIos,
            bundleIdentifier: iosBundleId,
            ...(iosAppleTeamId ? { appleTeamId: iosAppleTeamId } : {}),
            supportsTablet: true,
            ...(iosAssociatedDomains.length > 0 ? { associatedDomains: iosAssociatedDomains } : {}),
            infoPlist: {
                ...(baseConfig.ios?.infoPlist ?? {}),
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
                ...(brand?.brandKitId ? { brandKitId: brand.brandKitId } : {}),
                distributionTier: brand?.distributionTier ?? 'container',
                api: brand?.api ?? {
                    defaultServerUrl: '',
                    allowServerSwitching: true,
                    authDiscoveryMode: 'catalog',
                },
                themeFallback: brand?.themeFallback ?? null,
                logos: brand?.logos ?? brand?.assets?.logos ?? {},
                capabilities: brand?.capabilities ?? {
                    tabs: ['home', 'chats', 'apps', 'you'],
                    desktopControlEnabled: false,
                    realtimeVoiceEnabled: true,
                },
                updateChannel: updatesInfo.Channel,
            },
        },
    };
}

export default ({ config }: ConfigContext): ExpoConfig => ResolveMobileExpoConfig(config, process.env);
