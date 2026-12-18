/**
 * @fileoverview Resolves the displayed app version from `expo-constants` and `package.json`.
 */

import Constants from 'expo-constants';
import pkg from '../../package.json';

/** Minimal Expo config surface needed by {@link ResolveAppVersion}. */
export interface AppVersionSources {
    readonly ExpoVersion?: string | null;
    readonly PackageVersion?: string | null;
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
 * Formats the Profile screen version footer string without hardcoded release labels.
 *
 * Example: `"MJ Mobile · v6.3.0 · auth0"` or `"MJ Mobile · v6.3.0"`.
 */
export function FormatAppVersionFooter(
    authMethod?: string | null,
    sources?: AppVersionSources,
): string {
    const version = ResolveAppVersion(sources);
    const suffix = authMethod && authMethod.trim().length > 0 ? ` · ${authMethod.trim()}` : '';
    return `MJ Mobile · v${version}${suffix}`;
}
