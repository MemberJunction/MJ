/**
 * @module @memberjunction/teams-app-manifest
 * @description The next version of a Teams app package.
 */

const SEMVER_PARTS = /^(\d+)\.(\d+)\.(\d+)$/;

/** The first version of an app package. */
export const FIRST_APP_VERSION = '1.0.0';

/** Raises the patch number: `1.0.3` → `1.0.4`. A value that is not `MAJOR.MINOR.PATCH` gives {@link FIRST_APP_VERSION}. */
export function NextAppVersion(version: string): string {
    const parts = SEMVER_PARTS.exec(version.trim());
    if (!parts) {
        return FIRST_APP_VERSION;
    }
    return `${Number(parts[1])}.${Number(parts[2])}.${Number(parts[3]) + 1}`;
}
