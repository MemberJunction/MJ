/**
 * @fileoverview Resolves the displayed app version and active brand name from
 * `expo-constants`, brand hydration, and `package.json`.
 */

import Constants from 'expo-constants';
import pkg from '../../package.json';

/** Brand-neutral fallback display name when neither runtime brand nor Expo config specifies one. */
export const DEFAULT_APP_BRAND_NAME = 'MemberJunction';

/** Minimal Expo config / brand surface needed by {@link ResolveAppVersion} and {@link FormatAppVersionFooter}. */
export interface AppVersionSources {
    readonly ExpoVersion?: string | null;
    readonly PackageVersion?: string | null;
    readonly BrandDisplayName?: string | null;
}

/**
 * Resolves the active mobile app version string.
 * Prefers `Constants.expoConfig.version` (from `app.json` / native manifest) and
 * falls back to `packages/MobileApp/package.json` `version`.
 */
export function ResolveAppVersion(sources?: AppVersionSources): string {
    const expoVersion = sources ? sources.ExpoVersion : Constants.expoConfig?.version;
    if (typeof expoVersion === 'string' && expoVersion.trim().length > 0) {
        return expoVersion.trim();
    }
    const packageVersion = sources ? sources.PackageVersion : pkg.version;
    if (typeof packageVersion === 'string' && packageVersion.trim().length > 0) {
        return packageVersion.trim();
    }
    return '0.0.0';
}

/**
 * Resolves the active brand display name for version footers and profile metadata
 * without hardcoding `'MJ Mobile'`.
 */
export function ResolveAppBrandDisplayName(sources?: AppVersionSources): string {
    const explicit = sources?.BrandDisplayName?.trim();
    if (explicit) {
        return explicit;
    }
    const extra = Constants.expoConfig?.extra as { mjBrand?: { displayName?: unknown } } | undefined;
    const stampedDisplayName =
        typeof extra?.mjBrand?.displayName === 'string' ? extra.mjBrand.displayName.trim() : '';
    if (stampedDisplayName) {
        return stampedDisplayName;
    }
    const expoName = typeof Constants.expoConfig?.name === 'string' ? Constants.expoConfig.name.trim() : '';
    if (expoName && expoName !== 'MJ Mobile') {
        return expoName;
    }
    return DEFAULT_APP_BRAND_NAME;
}

/**
 * Formats the Profile screen version footer string using the active white-label brand display name.
 *
 * Example: `"Acme Member Hub · v6.3.0 · auth0"` or `"MemberJunction · v6.3.0"`.
 */
export function FormatAppVersionFooter(
    authMethod?: string | null,
    sources?: AppVersionSources,
): string {
    const brandName = ResolveAppBrandDisplayName(sources);
    const version = ResolveAppVersion(sources);
    const suffix = authMethod && authMethod.trim().length > 0 ? ` · ${authMethod.trim()}` : '';
    return `${brandName} · v${version}${suffix}`;
}
