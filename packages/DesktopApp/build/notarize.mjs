/**
 * `electron-builder` `afterSign` hook performing Apple notarization via `@electron/notarize`
 * when macOS signing + notarization credentials (`APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`,
 * `APPLE_TEAM_ID`) are present. Skips cleanly on non-macOS builds and local unsigned builds.
 */

import { join } from 'node:path';
import { notarize } from '@electron/notarize';

/**
 * Resolves notarization eligibility and sanitized credential descriptor from `env`.
 * Returns `null` when notarization should be skipped (non-macOS or missing credentials).
 */
export function ResolveMacNotarizeOptions(context, env = process.env) {
    if (context.electronPlatformName !== 'darwin') {
        return null;
    }
    if (env.MJ_DESKTOP_SKIP_NOTARIZE === '1') {
        return null;
    }
    const appleId = env.APPLE_ID?.trim();
    const appleIdPassword = env.APPLE_APP_SPECIFIC_PASSWORD?.trim();
    const teamId = env.APPLE_TEAM_ID?.trim();
    if (!appleId || !appleIdPassword || !teamId) {
        return null;
    }

    const appName = context.packager.appInfo.productFilename;
    const appPath = join(context.appOutDir, `${appName}.app`);
    return {
        appPath,
        appleId,
        appleIdPassword,
        teamId,
    };
}

/**
 * `electron-builder` `afterSign` entry point.
 */
export async function NotarizeMacApp(context, env = process.env, notarizeFn = notarize) {
    const opts = ResolveMacNotarizeOptions(context, env);
    if (!opts) {
        if (context.electronPlatformName === 'darwin') {
            console.log(
                '[afterSign] Skipping macOS notarization (APPLE_ID, APPLE_APP_SPECIFIC_PASSWORD, or APPLE_TEAM_ID not set).'
            );
        }
        return false;
    }

    console.log(`[afterSign] Notarizing ${opts.appPath} with Apple Team ID ${opts.teamId}...`);
    await notarizeFn(opts);
    console.log(`[afterSign] Notarization completed for ${opts.appPath}.`);
    return true;
}

export default async function afterSign(context) {
    await NotarizeMacApp(context);
}
