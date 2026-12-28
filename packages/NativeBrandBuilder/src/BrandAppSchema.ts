/**
 * @fileoverview Strict TypeScript types and Zod validation schema for
 * `native-brand-app.v1.schema.json` (`brand-app.config.json`) white-label native app configs.
 *
 * All JSON schema property names match the canonical `brand-app.config.json` v1 contract
 * (Section 9.2 of the Cross-Platform Native v1 Architecture Plan).
 *
 * @module @memberjunction/native-brand-builder
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { z } from 'zod';
import {
    IsBroadHostMatchPattern,
    IsSingleLabelWildcardMatchPattern,
    IsValidExtensionMatchPattern,
} from './ExtensionMatchPatterns.js';

/** Official JSON Schema ID for `brand-app.config.json` v1 documents. */
export const NATIVE_BRAND_SCHEMA_ID = 'https://memberjunction.org/schemas/native-brand-app.v1.json';

/** Stamped output schema version written to `brand-stamped.json`. */
export const NATIVE_BRAND_STAMP_SCHEMA_VERSION = '1.0' as const;

/** Target platform selector for `mj-native-brand stamp`. */
export type BrandStampTarget = 'mobile' | 'desktop' | 'extension' | 'all';

/** 3-tier distribution model per ADR-5. */
export type NativeBrandDistributionTier = 'container' | 'abm-private' | 'client-store';

/** Pre-auth identity provider discovery strategy. */
export type NativeBrandAuthDiscoveryMode = 'catalog' | 'static' | 'manual';

/** Browser Extension distribution flavor per Decision D3. */
export type NativeBrandExtensionDistributionFlavor = 'public-cws' | 'enterprise-mdm';

/** Supported top-level navigation tabs for MobileApp / DesktopApp. */
export type NativeBrandCapabilityTab =
    | 'home'
    | 'inbox'
    | 'chats'
    | 'apps'
    | 'you'
    | 'dashboards'
    | 'explorer'
    | 'artifacts';

const HEX_COLOR_REGEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;
export const BRAND_SLUG_REGEX = /^(?:[a-z0-9][a-z0-9-]{1,62}[a-z0-9]|[a-z0-9]{2})$/;
const URL_SCHEME_REGEX = /^[a-z][a-z0-9+.-]{1,63}$/;
const IOS_BUNDLE_ID_REGEX = /^[a-zA-Z][a-zA-Z0-9-]*(?:\.[a-zA-Z][a-zA-Z0-9-]*)+$/;
const ANDROID_PACKAGE_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)+$/;
const DESKTOP_APP_ID_REGEX = /^[a-zA-Z][a-zA-Z0-9_-]*(?:\.[a-zA-Z][a-zA-Z0-9_-]*)+$/;
const EXECUTABLE_NAME_REGEX = /^[a-z0-9][a-z0-9-]{1,62}$/;
const APPLE_TEAM_ID_REGEX = /^[A-Z0-9]{10}$/;
const APP_STORE_ID_REGEX = /^[0-9]{5,20}$/;
const CHANNEL_NAME_REGEX = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const NPM_PACKAGE_NAME_REGEX = /^(?:@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/;
export const TS_IDENTIFIER_REGEX = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
export const SAFE_CSS_FONT_STACK_REGEX = /^[A-Za-z0-9 ,'"._-]{1,200}$/;
const ROUTE_PATH_REGEX = /^[a-z0-9][a-z0-9/_-]*$/;
const HOSTNAME_REGEX = /^(?=.{3,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i;
const CHROME_MANIFEST_VERSION_PART_REGEX = /^(?:0|[1-9]\d{0,4})$/;
const CHROME_MANIFEST_VERSION_MAX_PARTS = 4; // Chrome MV3 manifest.version allows 1-4 dot-separated integers
const CHROME_MANIFEST_VERSION_MAX_PART = 65535; // Chrome MV3 manifest.version requires each integer in 0..65535
const CHROME_VERSION_REGEX = /^\d+(?:\.\d+)*$/;
const EXTENSION_SLUG_REGEX = /^[a-z0-9-]{2,40}$/;
const CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001f\u007f\s]/;
const ENCODED_WILDCARD_REGEX = /%2a/i;
export const SAFE_LOGO_URL_REGEX = /^(?:https?:\/\/|\/|data:image\/(?:png|jpeg|webp|svg\+xml);)/i;

const MAX_BORDER_RADIUS_PX = 64; // Matches ThemeEngine's upper border-radius token clamp (64px / 4rem)

/** Legal, documentation, and support URLs propagated across native and extension surfaces. */
export interface NativeBrandLinksConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    privacyPolicyUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    termsOfServiceUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    supportUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    docsUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    homepageUrl?: string;
}

/** API endpoint and pre-auth discovery settings. */
export interface NativeBrandApiConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    defaultServerUrl: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    allowServerSwitching: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    authDiscoveryMode: NativeBrandAuthDiscoveryMode;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Option C Desktop explorer URL
    explorerUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Option C Desktop origin allowlist
    allowedExplorerOrigins?: string[];
}

/** iOS native bundle and store identity. */
export interface NativeBrandIosIdentity {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    bundleIdentifier: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    appleTeamId?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    appStoreId?: string;
}

/** Android native package identity. */
export interface NativeBrandAndroidIdentity {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    package: string;
}

/** Electron desktop installer and OS identity. */
export interface NativeBrandDesktopIdentity {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    appId: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    productName: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    executableName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    linuxDesktopName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    maintainer?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    protocolScheme?: string;
}

/** Browser extension identity and D3 distribution policy settings. */
export interface NativeBrandBrowserExtensionIdentity {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    slug?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    shortName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    brandName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    version?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    description?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    tagline?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    portalDisplayName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    platformDisplayName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    assistantDisplayName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Decision D3 field
    distributionFlavor?: NativeBrandExtensionDistributionFlavor;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Decision D3 field
    allowDebuggerCDP?: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    hostPermissions?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    optionalHostPermissions?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    externallyConnectableMatches?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    blockedDomains?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    /**
     * Declarative metadata reserved for future context-provider selection; NOT yet enforced at runtime.
     * Use `blockedDomains` and `hostPermissions` / `optionalHostPermissions` to restrict site access.
     */
    enabledContextProviders?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    minimumChromeVersion?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    firefoxExtensionId?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    safariBundleIdentifier?: string;
}

/** Cross-platform bundle, deep-link scheme, and Universal/App Link domain identity. */
export interface NativeBrandIdentityConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    urlScheme: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    associatedDomains: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    ios: NativeBrandIosIdentity;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    android: NativeBrandAndroidIdentity;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    desktop: NativeBrandDesktopIdentity;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    browserExtension?: NativeBrandBrowserExtensionIdentity;
}

/** Optional synced brand logo URLs from `MJ: Brand Kits` or `GET /auth/login-screen`. */
export interface NativeBrandLogoUrls {
    // case-violation-ok-legacy-back-compat: mirrors ThemeLogos camelCase keys from @memberjunction/theme-engine
    lightMarkURL?: string;
    // case-violation-ok-legacy-back-compat: mirrors ThemeLogos camelCase keys from @memberjunction/theme-engine
    darkMarkURL?: string;
    // case-violation-ok-legacy-back-compat: mirrors ThemeLogos camelCase keys from @memberjunction/theme-engine
    wordmarkURL?: string;
    // case-violation-ok-legacy-back-compat: mirrors ThemeLogos camelCase keys from @memberjunction/theme-engine
    monochromeURL?: string;
}

/** Source icon, splash, and tray template asset paths. */
export interface NativeBrandAssetsConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    iconSourceSvgOrPng: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    adaptiveForeground?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    splashBackgroundColor: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    trayTemplateIcon?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    logos?: NativeBrandLogoUrls;
}

/** Build-time fallback theme seeds used before runtime `/auth/login-screen` hydration completes. */
export interface NativeBrandThemeFallbackConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    primary: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    accent?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    tertiary?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    neutralChroma?: number;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    radius?: number;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    fontFamily?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    fontFamilyMono?: string;
}

/** Future v1.1 wearable & automotive flags preserved cleanly in schema. */
export interface NativeBrandWearablesConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    watchOS?: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    wearOS?: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    carPlay?: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    androidAuto?: boolean;
}

/** Feature capability toggles stamped into native shells. */
export interface NativeBrandCapabilitiesConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    tabs: NativeBrandCapabilityTab[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    desktopControlEnabled: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    realtimeVoiceEnabled: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Decision D2 field
    /**
     * Enforced at Expo native build time (`ios.usesAppleSignIn: true` in `MobileApp/app.config.ts`)
     * and stamped into `extra.mjBrand.capabilities`; not yet read by Mobile runtime (`ReadStampedMobileBrandConfig`)
     * or Desktop runtime sanitizers.
     */
    appleSignInEnabled?: boolean;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 Decision D2 field
    /**
     * Declarative metadata stamped into `brand-stamped.json` and `extra.mjBrand.capabilities` for future
     * module gating; not yet enforced at runtime by Mobile (`ReadStampedMobileBrandConfig`) or Desktop sanitizers.
     */
    enabledModules?: string[];
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    wearables?: NativeBrandWearablesConfig;
}

/** OTA and binary self-update channel & feed configuration (ADR-4). */
export interface NativeBrandUpdatesConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    mobileChannel: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    mobileUpdateUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    easProjectId?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    desktopFeedUrl?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    desktopChannel?: string;
}

/** Optional compiled Angular L3 OpenApp package included in branded DesktopApp builds. */
export interface NativeBrandOpenAppConfig {
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    packageName: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    moduleName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    displayName?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    routePath?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    enabled?: boolean;
}

/** Top-level declarative `brand-app.config.json` v1 configuration contract. */
export interface NativeBrandAppConfig {
    // case-violation-ok-legacy-back-compat: canonical JSON Schema $schema pointer
    $schema?: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    slug: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    displayName: string;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    brandKitId?: string | null;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    distributionTier: NativeBrandDistributionTier;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    api: NativeBrandApiConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    identity: NativeBrandIdentityConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    assets: NativeBrandAssetsConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    themeFallback: NativeBrandThemeFallbackConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    capabilities: NativeBrandCapabilitiesConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    updates: NativeBrandUpdatesConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v2 JSON schema field
    links?: NativeBrandLinksConfig;
    // case-violation-ok-legacy-back-compat: canonical brand-app.config.json v1 JSON schema field
    openApps?: NativeBrandOpenAppConfig[];
}

/** Generated browser extension icon asset paths produced by `mj-native-brand stamp --target extension|all`. */
export interface StampedExtensionAssets {
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by browser extension tooling
    iconsDir: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by browser extension tooling
    icon16Path: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by browser extension tooling
    icon32Path: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by browser extension tooling
    icon48Path: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by browser extension tooling
    icon128Path: string;
}

/** Generated mobile icon/splash asset paths produced by `mj-native-brand stamp`. */
export interface StampedMobileAssets {
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    iconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    adaptiveIconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    splashIconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    notificationIconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    faviconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by MobileApp/app.config.ts
    splashBackgroundColor: string;
}

/** Generated desktop icon/tray asset paths produced by `mj-native-brand stamp`. */
export interface StampedDesktopAssets {
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    buildResourcesDir: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    icnsPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    icoPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    pngPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    linuxIconsDir: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    trayDir: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    trayIconPath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    trayTemplatePath: string;
    // case-violation-ok-legacy-back-compat: stamped JSON manifest consumed by DesktopApp/electron-builder.config.mjs
    trayTemplate2xPath: string;
}

/** Generated Desktop OpenApp L3 manifest emitted to `desktop/open-apps-manifest.json`. */
export interface DesktopOpenAppsManifest {
    // case-violation-ok-legacy-back-compat: serialized JSON manifest served over app://mj-shell/open-apps-manifest.json
    schemaVersion: typeof NATIVE_BRAND_STAMP_SCHEMA_VERSION;
    // case-violation-ok-legacy-back-compat: serialized JSON manifest served over app://mj-shell/open-apps-manifest.json
    brandSlug: string;
    // case-violation-ok-legacy-back-compat: serialized JSON manifest served over app://mj-shell/open-apps-manifest.json
    openApps: Array<{
        // case-violation-ok-legacy-back-compat: serialized JSON manifest entry
        packageName: string;
        // case-violation-ok-legacy-back-compat: serialized JSON manifest entry
        moduleName: string | null;
        // case-violation-ok-legacy-back-compat: serialized JSON manifest entry
        displayName: string;
        // case-violation-ok-legacy-back-compat: serialized JSON manifest entry
        routePath: string;
        // case-violation-ok-legacy-back-compat: serialized JSON manifest entry
        enabled: boolean;
    }>;
}

/**
 * Strictly public, zero-secret runtime brand fallback payload exposed to the Desktop renderer
 * via `app://mj-shell/brand-config.json` (and embedded in MobileApp `extra.mjBrand`).
 * Never includes signing certificates, Apple Team IDs, API tokens, or local host filesystem paths.
 */
export interface DesktopSafeRuntimeBrandConfig {
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    schemaVersion: typeof NATIVE_BRAND_STAMP_SCHEMA_VERSION;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    slug: string;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    displayName: string;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    productName: string;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    brandKitId: string | null;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    distributionTier: NativeBrandDistributionTier;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    api: NativeBrandApiConfig;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    identity: {
        // case-violation-ok-legacy-back-compat: serialized runtime JSON payload
        urlScheme: string;
        // case-violation-ok-legacy-back-compat: serialized runtime JSON payload
        associatedDomains: string[];
    };
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    themeFallback: NativeBrandThemeFallbackConfig;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    logos: NativeBrandLogoUrls;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    capabilities: NativeBrandCapabilitiesConfig;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    links?: NativeBrandLinksConfig;
    // case-violation-ok-legacy-back-compat: serialized runtime JSON payload for app://mj-shell/brand-config.json
    openApps: DesktopOpenAppsManifest['openApps'];
}

/** Resolved `brand-stamped.json` artifact consumed by `MobileApp/app.config.ts`, `DesktopApp/electron-builder.config.mjs`, and BrowserExtension tooling. */
export interface StampedNativeBrandConfig {
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    schemaVersion: typeof NATIVE_BRAND_STAMP_SCHEMA_VERSION;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    target: BrandStampTarget;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    slug: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    displayName: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    brandKitId: string | null;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    distributionTier: NativeBrandDistributionTier;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    api: NativeBrandApiConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    identity: NativeBrandIdentityConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    themeFallback: NativeBrandThemeFallbackConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    capabilities: NativeBrandCapabilitiesConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    updates: NativeBrandUpdatesConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    links?: NativeBrandLinksConfig;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    logos: NativeBrandLogoUrls;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    openApps: DesktopOpenAppsManifest['openApps'];
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    assets: {
        // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract
        splashBackgroundColor: string;
        // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract
        mobile?: StampedMobileAssets;
        // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract
        desktop?: StampedDesktopAssets;
        // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract
        extension?: StampedExtensionAssets;
    };
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    extensionAssets?: StampedExtensionAssets;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    themeCssPath: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    desktopRuntimeConfigPath?: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    openAppsManifestPath?: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    openAppsRegistrationsPath?: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by browser extension tooling
    extensionBrandProfilePath?: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by browser extension tooling
    extensionManifestPath?: string;
    // case-violation-ok-legacy-back-compat: serialized brand-stamped.json contract consumed by Expo & electron-builder
    desktopRuntimeConfig: DesktopSafeRuntimeBrandConfig;
}

/**
 * Validates Chrome / Chromium Manifest V3 `version` format:
 * 1 to 4 dot-separated integers between `0` and `65535`, with no leading zeros on non-zero parts,
 * not all zeros, and no SemVer prerelease or build-metadata suffix.
 */
export function IsValidChromeManifestVersion(raw: string): boolean {
    const trimmed = raw.trim();
    if (!trimmed) {
        return false;
    }
    const parts = trimmed.split('.');
    if (parts.length < 1 || parts.length > CHROME_MANIFEST_VERSION_MAX_PARTS) {
        return false;
    }
    let hasNonZero = false;
    for (const part of parts) {
        if (!CHROME_MANIFEST_VERSION_PART_REGEX.test(part)) {
            return false;
        }
        const value = Number(part);
        if (!Number.isInteger(value) || value < 0 || value > CHROME_MANIFEST_VERSION_MAX_PART) {
            return false;
        }
        if (value > 0) {
            hasNonZero = true;
        }
    }
    return hasNonZero;
}

function isValidHttpUrl(raw: string): boolean {
    try {
        const parsed = new URL(raw);
        return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname.length > 0;
    } catch {
        return false;
    }
}

function isLoopbackHttpUrl(parsed: URL): boolean {
    return (
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    );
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
 * Validates and normalizes an Option C Desktop Explorer URL (`api.explorerUrl`):
 * must be `https://` or loopback `http://`, with no credentials, wildcards, query, fragment, or control chars.
 */
export function NormalizeBrandExplorerUrl(raw: string): string {
    const trimmed = raw.trim();
    if (
        !trimmed ||
        CONTROL_OR_WHITESPACE_REGEX.test(trimmed) ||
        trimmed.includes('*') ||
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        rawAuthorityContainsCredentials(trimmed)
    ) {
        throw new Error(
            `Invalid explorerUrl "${raw}". Must be an https:// or loopback http:// URL with no credentials, wildcards, query, or fragment.`
        );
    }
    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        throw new Error(`Invalid explorerUrl "${raw}". Must be a valid URL.`);
    }
    if (
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.search !== '' ||
        parsed.hash !== '' ||
        ENCODED_WILDCARD_REGEX.test(parsed.host) ||
        (parsed.protocol !== 'https:' && !isLoopbackHttpUrl(parsed)) ||
        !parsed.hostname ||
        parsed.origin === 'null'
    ) {
        throw new Error(
            `Invalid explorerUrl "${raw}". Must be an https:// or loopback http:// URL with no credentials, wildcards, query, or fragment.`
        );
    }
    const origin = parsed.origin.trim().toLowerCase();
    const cleanPath = stripTrailingSlashes(parsed.pathname);
    return cleanPath.length > 0 ? `${origin}${cleanPath}` : origin;
}

/**
 * Validates and normalizes an Option C Desktop Explorer allowed origin (`api.allowedExplorerOrigins[]`):
 * must be an `https://` or loopback `http://` origin without path, credentials, wildcards, query, or fragment.
 */
export function NormalizeBrandExplorerOrigin(raw: string): string {
    const normalized = NormalizeBrandExplorerUrl(raw);
    const parsed = new URL(normalized);
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
        throw new Error(
            `Invalid allowedExplorerOrigins entry "${raw}". Origin entries must not contain a URL path.`
        );
    }
    return parsed.origin.toLowerCase();
}

/**
 * Normalizes an associated domain entry by stripping an optional `applinks:` prefix and lowercasing,
 * while strictly validating RFC 1035 hostname syntax.
 */
export function NormalizeAssociatedDomain(raw: string): string {
    const trimmed = raw.trim().toLowerCase().replace(/^applinks:/, '');
    if (!HOSTNAME_REGEX.test(trimmed)) {
        throw new Error(
            `Invalid associated domain "${raw}". Expected a valid DNS hostname (e.g. "app.acme-assoc.org").`
        );
    }
    return trimmed;
}

/**
 * Validates that an asset path string is a clean config-relative path containing no NUL bytes,
 * control characters, backslashes, absolute roots, Windows drive letters, URI schemes, or
 * path traversal segments (`..`), and points to a supported image extension (`.svg` or `.png`).
 */
export function ValidateBrandAssetPath(raw: string, fieldName: string): string {
    const trimmed = raw.trim();
    if (trimmed.length === 0 || /[\x00-\x1f\x7f]/.test(trimmed)) {
        throw new Error(`${fieldName} must be a non-empty relative path without control characters or null bytes.`);
    }
    if (trimmed.startsWith('/') || trimmed.includes('\\') || /^[a-zA-Z]:/.test(trimmed)) {
        throw new Error(`${fieldName} ("${trimmed}") must be a relative path within the config directory without path traversal.`);
    }
    if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(trimmed)) {
        throw new Error(`${fieldName} ("${trimmed}") must be a relative file path, not a URI scheme.`);
    }
    const normalized = trimmed.replace(/^(?:\.\/)+/, '');
    const segments = normalized.split('/');
    if (!normalized || segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
        throw new Error(`${fieldName} ("${trimmed}") must be a relative path within the config directory without path traversal.`);
    }
    const ext = path.extname(normalized).toLowerCase();
    if (ext !== '.svg' && ext !== '.png') {
        throw new Error(`${fieldName} ("${trimmed}") must point to an .svg or .png file.`);
    }
    return trimmed;
}

/**
 * Resolves a validated config-relative asset path and enforces `realpathSync` containment within
 * `configDir` so neither `..` traversal nor symlinks can escape the brand config directory.
 */
export function ResolveContainedBrandAssetPath(
    configDir: string,
    relativeAssetPath: string,
    fieldName: string
): string {
    const validatedRel = ValidateBrandAssetPath(relativeAssetPath, fieldName);
    const resolvedDir = path.resolve(configDir);
    if (!fs.existsSync(resolvedDir)) {
        throw new Error(`Brand config directory not found: ${resolvedDir}`);
    }
    const realConfigDir = fs.realpathSync(resolvedDir);
    const candidatePath = path.resolve(realConfigDir, validatedRel);
    if (!fs.existsSync(candidatePath)) {
        throw new Error(`Brand source asset not found: ${candidatePath}`);
    }
    const realAssetPath = fs.realpathSync(candidatePath);
    const dirPrefix = realConfigDir.endsWith(path.sep) ? realConfigDir : `${realConfigDir}${path.sep}`;
    if (!realAssetPath.startsWith(dirPrefix)) {
        throw new Error(
            `${fieldName} ("${relativeAssetPath}") resolves outside the brand config directory "${realConfigDir}".`
        );
    }
    return realAssetPath;
}

const HttpUrlSchema = z
    .string()
    .trim()
    .refine(isValidHttpUrl, 'Must be a valid http:// or https:// URL');

const OptionalHttpUrlSchema = z.preprocess(
    (val) => (val === null || (typeof val === 'string' && val.trim() === '') ? undefined : val),
    HttpUrlSchema.optional()
);

const ExplorerUrlSchema = z.string().transform((val, ctx) => {
    try {
        return NormalizeBrandExplorerUrl(val);
    } catch (err) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err instanceof Error ? err.message : String(err),
        });
        return z.NEVER;
    }
});

const ExplorerOriginSchema = z.string().transform((val, ctx) => {
    try {
        return NormalizeBrandExplorerOrigin(val);
    } catch (err) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err instanceof Error ? err.message : String(err),
        });
        return z.NEVER;
    }
});

const NativeBrandLinksSchema = z
    .object({
        privacyPolicyUrl: OptionalHttpUrlSchema,
        termsOfServiceUrl: OptionalHttpUrlSchema,
        supportUrl: OptionalHttpUrlSchema,
        docsUrl: OptionalHttpUrlSchema,
        homepageUrl: OptionalHttpUrlSchema,
    })
    .strict();

const ExtensionMatchPatternSchema = z
    .string()
    .trim()
    .refine(
        IsValidExtensionMatchPattern,
        'Must be "<all_urls>" or a valid Chrome MV3 match pattern "(*|http|https)://<host>[:<port>]/<path>" with a required leading "/" path (e.g. "https://portal.example.com/*")'
    );

const ExternallyConnectableMatchPatternSchema = ExtensionMatchPatternSchema.refine(
    (pattern) => !IsSingleLabelWildcardMatchPattern(pattern),
    'Single-label wildcard patterns such as "https://*.com/*" are forbidden in externallyConnectableMatches; specify at least a second-level domain (e.g. "https://*.example.com/*" or "https://portal.example.com/*")'
);

const NativeBrandBrowserExtensionSchema = z
    .object({
        slug: z
            .string()
            .trim()
            .regex(EXTENSION_SLUG_REGEX, 'identity.browserExtension.slug must be lowercase alphanumeric with hyphens (2-40 chars)')
            .optional(),
        shortName: z.string().trim().min(2).max(12).optional(),
        brandName: z.string().trim().min(2).max(45).optional(),
        version: z
            .string()
            .trim()
            .refine(
                IsValidChromeManifestVersion,
                'identity.browserExtension.version must be a valid Chrome manifest version (1-4 dot-separated integers between 0 and 65535, not all zero, with no prerelease suffix — e.g. "6.3.0" or "6.3.0.1")'
            )
            .optional(),
        description: z.string().trim().min(10).max(132).optional(),
        tagline: z.string().trim().min(2).max(96).optional(),
        portalDisplayName: z.string().trim().min(1).max(60).optional(),
        platformDisplayName: z.string().trim().min(1).max(60).optional(),
        assistantDisplayName: z.string().trim().min(1).max(32).optional(),
        distributionFlavor: z.enum(['public-cws', 'enterprise-mdm']).default('public-cws'),
        allowDebuggerCDP: z.boolean().default(false),
        hostPermissions: z.array(ExtensionMatchPatternSchema).optional(),
        optionalHostPermissions: z.array(ExtensionMatchPatternSchema).optional(),
        externallyConnectableMatches: z.array(ExternallyConnectableMatchPatternSchema).optional(),
        blockedDomains: z.array(z.string()).optional(),
        enabledContextProviders: z.array(z.string().trim().min(1).max(80)).optional(),
        minimumChromeVersion: z
            .string()
            .trim()
            .regex(CHROME_VERSION_REGEX, 'identity.browserExtension.minimumChromeVersion must be a numeric dotted version')
            .optional(),
        firefoxExtensionId: z.string().trim().min(1).max(128).optional(),
        safariBundleIdentifier: z
            .string()
            .trim()
            .regex(IOS_BUNDLE_ID_REGEX, 'identity.browserExtension.safariBundleIdentifier must be reverse-DNS')
            .optional(),
    })
    .strict()
    .superRefine((ext, ctx) => {
        if (ext.distributionFlavor === 'public-cws' && ext.allowDebuggerCDP === true) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['allowDebuggerCDP'],
                message:
                    'allowDebuggerCDP cannot be true when distributionFlavor is "public-cws" (Decision D3). Set distributionFlavor to "enterprise-mdm" for managed CDP deployments.',
            });
        }
        if (ext.distributionFlavor === 'public-cws' && ext.externallyConnectableMatches) {
            const broadPatterns = ext.externallyConnectableMatches.filter((pattern) =>
                IsBroadHostMatchPattern(pattern)
            );
            if (broadPatterns.length > 0) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['externallyConnectableMatches'],
                    message:
                        `externallyConnectableMatches cannot contain broad wildcard patterns (${broadPatterns.join(', ')}) when distributionFlavor is "public-cws" (Decision D3). Restrict externallyConnectableMatches to explicit portal origins (e.g. "https://portal.example.com/*").`,
                });
            }
        }
    });

const HexColorSchema = z
    .string()
    .trim()
    .regex(HEX_COLOR_REGEX, 'Must be a valid hex color (#RGB or #RRGGBB)');

const SafeLogoUrlSchema = z
    .string()
    .trim()
    .refine((val) => SAFE_LOGO_URL_REGEX.test(val), 'Logo URL must be http(s)://, root-relative /, or a safe image data URI');

const AssociatedDomainSchema = z.string().transform((val, ctx) => {
    try {
        return NormalizeAssociatedDomain(val);
    } catch (err) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: err instanceof Error ? err.message : String(err),
        });
        return z.NEVER;
    }
});

function createAssetPathSchema(fieldName: string): z.ZodEffects<z.ZodString, string, string> {
    return z.string().transform((val, ctx) => {
        try {
            return ValidateBrandAssetPath(val, fieldName);
        } catch (err) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                message: err instanceof Error ? err.message : String(err),
            });
            return z.NEVER;
        }
    });
}

/** Zod schema for an optional compiled Angular L3 OpenApp entry. */
export const NativeBrandOpenAppSchema = z
    .object({
        packageName: z
            .string()
            .trim()
            .regex(NPM_PACKAGE_NAME_REGEX, 'openApps[].packageName must be a valid npm package name'),
        moduleName: z
            .string()
            .trim()
            .min(1)
            .max(120)
            .regex(TS_IDENTIFIER_REGEX, 'openApps[].moduleName must be a valid TypeScript identifier')
            .optional(),
        displayName: z.string().trim().min(1).max(80).optional(),
        routePath: z
            .string()
            .trim()
            .regex(ROUTE_PATH_REGEX, 'openApps[].routePath must be a lowercase URL path segment')
            .optional(),
        enabled: z.boolean().optional(),
    })
    .strict();

/** Canonical Zod schema validating `brand-app.config.json` v1 payloads. */
export const NativeBrandAppConfigSchema = z
    .object({
        $schema: z.string().trim().min(1).optional(),
        slug: z
            .string()
            .trim()
            .min(2)
            .max(64)
            .regex(BRAND_SLUG_REGEX, 'slug must be lowercase alphanumeric with internal hyphens (2-64 chars)'),
        displayName: z.string().trim().min(2).max(80),
        brandKitId: z.string().trim().min(1).max(128).nullable().optional(),
        distributionTier: z.enum(['container', 'abm-private', 'client-store']).default('client-store'),
        api: z
            .object({
                defaultServerUrl: HttpUrlSchema,
                allowServerSwitching: z.boolean(),
                authDiscoveryMode: z.enum(['catalog', 'static', 'manual']),
                explorerUrl: ExplorerUrlSchema.optional(),
                allowedExplorerOrigins: z.array(ExplorerOriginSchema).optional(),
            })
            .strict()
            .superRefine((api, ctx) => {
                if (typeof api.explorerUrl === 'string' && Array.isArray(api.allowedExplorerOrigins)) {
                    let explorerOrigin: string;
                    try {
                        explorerOrigin = new URL(api.explorerUrl).origin.toLowerCase();
                    } catch {
                        // Invalid explorerUrl is already reported by ExplorerUrlSchema
                        return;
                    }
                    if (!api.allowedExplorerOrigins.includes(explorerOrigin)) {
                        ctx.addIssue({
                            code: z.ZodIssueCode.custom,
                            path: ['allowedExplorerOrigins'],
                            message:
                                `api.explorerUrl origin ("${explorerOrigin}") must be included in api.allowedExplorerOrigins when api.allowedExplorerOrigins is specified. Add "${explorerOrigin}" to api.allowedExplorerOrigins or omit api.allowedExplorerOrigins.`,
                        });
                    }
                }
            }),
        identity: z
            .object({
                urlScheme: z
                    .string()
                    .trim()
                    .toLowerCase()
                    .regex(URL_SCHEME_REGEX, 'identity.urlScheme must be a valid lowercase RFC 3986 scheme'),
                associatedDomains: z.array(AssociatedDomainSchema),
                ios: z
                    .object({
                        bundleIdentifier: z
                            .string()
                            .trim()
                            .regex(IOS_BUNDLE_ID_REGEX, 'identity.ios.bundleIdentifier must be reverse-DNS'),
                        appleTeamId: z
                            .string()
                            .trim()
                            .regex(APPLE_TEAM_ID_REGEX, 'identity.ios.appleTeamId must be a 10-char alphanumeric Team ID')
                            .optional(),
                        appStoreId: z
                            .string()
                            .trim()
                            .regex(APP_STORE_ID_REGEX, 'identity.ios.appStoreId must be numeric (5-20 digits)')
                            .optional(),
                    })
                    .strict(),
                android: z
                    .object({
                        package: z
                            .string()
                            .trim()
                            .regex(ANDROID_PACKAGE_REGEX, 'identity.android.package must be reverse-DNS'),
                    })
                    .strict(),
                desktop: z
                    .object({
                        appId: z
                            .string()
                            .trim()
                            .regex(DESKTOP_APP_ID_REGEX, 'identity.desktop.appId must be reverse-DNS'),
                        productName: z.string().trim().min(2).max(80),
                        executableName: z
                            .string()
                            .trim()
                            .regex(EXECUTABLE_NAME_REGEX, 'identity.desktop.executableName must be lowercase kebab-case')
                            .optional(),
                        linuxDesktopName: z.string().trim().min(2).max(80).optional(),
                        maintainer: z.string().trim().min(2).max(160).optional(),
                        protocolScheme: z
                            .string()
                            .trim()
                            .toLowerCase()
                            .regex(URL_SCHEME_REGEX, 'identity.desktop.protocolScheme must be a valid lowercase RFC 3986 scheme')
                            .optional(),
                    })
                    .strict(),
                browserExtension: NativeBrandBrowserExtensionSchema.optional(),
            })
            .strict(),
        assets: z
            .object({
                iconSourceSvgOrPng: createAssetPathSchema('assets.iconSourceSvgOrPng'),
                adaptiveForeground: createAssetPathSchema('assets.adaptiveForeground').optional(),
                splashBackgroundColor: HexColorSchema,
                trayTemplateIcon: createAssetPathSchema('assets.trayTemplateIcon').optional(),
                logos: z
                    .object({
                        lightMarkURL: SafeLogoUrlSchema.optional(),
                        darkMarkURL: SafeLogoUrlSchema.optional(),
                        wordmarkURL: SafeLogoUrlSchema.optional(),
                        monochromeURL: SafeLogoUrlSchema.optional(),
                    })
                    .strict()
                    .optional(),
            })
            .strict(),
        themeFallback: z
            .object({
                primary: HexColorSchema,
                accent: HexColorSchema.optional(),
                tertiary: HexColorSchema.optional(),
                neutralChroma: z.number().finite().min(0).max(1).optional(),
                radius: z.number().finite().min(0).max(MAX_BORDER_RADIUS_PX).optional(),
                fontFamily: z
                    .string()
                    .trim()
                    .min(1)
                    .max(200)
                    .regex(SAFE_CSS_FONT_STACK_REGEX, 'themeFallback.fontFamily contains disallowed CSS characters')
                    .optional(),
                fontFamilyMono: z
                    .string()
                    .trim()
                    .min(1)
                    .max(200)
                    .regex(SAFE_CSS_FONT_STACK_REGEX, 'themeFallback.fontFamilyMono contains disallowed CSS characters')
                    .optional(),
            })
            .strict(),
        capabilities: z
            .object({
                tabs: z
                    .array(z.enum(['home', 'inbox', 'chats', 'apps', 'you', 'dashboards', 'explorer', 'artifacts']))
                    .min(1, 'capabilities.tabs must contain at least one tab'),
                desktopControlEnabled: z.boolean().default(false),
                realtimeVoiceEnabled: z.boolean(),
                appleSignInEnabled: z.boolean().default(false),
                enabledModules: z.array(z.string().trim().min(1).max(80)).optional(),
                wearables: z
                    .object({
                        watchOS: z.boolean().optional(),
                        wearOS: z.boolean().optional(),
                        carPlay: z.boolean().optional(),
                        androidAuto: z.boolean().optional(),
                    })
                    .strict()
                    .optional(),
            })
            .strict(),
        updates: z
            .object({
                mobileChannel: z
                    .string()
                    .trim()
                    .regex(CHANNEL_NAME_REGEX, 'updates.mobileChannel must be a valid channel slug'),
                mobileUpdateUrl: OptionalHttpUrlSchema,
                easProjectId: z.string().trim().min(1).max(128).optional(),
                desktopFeedUrl: OptionalHttpUrlSchema,
                desktopChannel: z
                    .string()
                    .trim()
                    .regex(CHANNEL_NAME_REGEX, 'updates.desktopChannel must be a valid channel slug')
                    .optional(),
            })
            .strict(),
        links: NativeBrandLinksSchema.optional(),
        openApps: z.array(NativeBrandOpenAppSchema).optional(),
    })
    .strict();

/** Structured result returned by {@link ValidateNativeBrandConfigSafe}. */
export interface BrandConfigValidationResult {
    readonly Valid: boolean;
    readonly Config: NativeBrandAppConfig | null;
    readonly Errors: readonly string[];
}

/**
 * Strictly validates an unknown JSON value against {@link NativeBrandAppConfigSchema},
 * throwing a descriptive error listing every failing path when invalid.
 */
export function ValidateNativeBrandConfig(input: unknown): NativeBrandAppConfig {
    const result = NativeBrandAppConfigSchema.safeParse(input);
    if (!result.success) {
        const formatted = result.error.issues
            .map((issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`)
            .join('; ');
        throw new Error(`Invalid native brand app config: ${formatted}`);
    }
    return result.data;
}

/**
 * Non-throwing counterpart to {@link ValidateNativeBrandConfig} returning structured errors
 * suitable for CLI diagnostics and `--json` reports.
 */
export function ValidateNativeBrandConfigSafe(input: unknown): BrandConfigValidationResult {
    const result = NativeBrandAppConfigSchema.safeParse(input);
    if (!result.success) {
        return {
            Valid: false,
            Config: null,
            Errors: result.error.issues.map(
                (issue) => `${issue.path.join('.') || '<root>'}: ${issue.message}`
            ),
        };
    }
    return {
        Valid: true,
        Config: result.data,
        Errors: [],
    };
}

/**
 * Reads, parses, and validates a `brand-app.config.json` file from disk.
 */
export function LoadNativeBrandConfigFromFile(configPath: string): {
    readonly ConfigPath: string;
    readonly ConfigDir: string;
    readonly Config: NativeBrandAppConfig;
} {
    const resolvedPath = path.resolve(configPath);
    if (!fs.existsSync(resolvedPath)) {
        throw new Error(`Brand config file not found: ${resolvedPath}`);
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(fs.readFileSync(resolvedPath, 'utf8'));
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to parse JSON in "${resolvedPath}": ${msg}`);
    }
    return {
        ConfigPath: resolvedPath,
        ConfigDir: path.dirname(resolvedPath),
        Config: ValidateNativeBrandConfig(parsed),
    };
}
