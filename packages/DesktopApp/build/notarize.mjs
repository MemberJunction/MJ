/**
 * `electron-builder` `afterSign` hook performing Apple notarization via `@electron/notarize`.
 *
 * Authentication precedence:
 * 1. App Store Connect API Key (preferred for CI/CD): `ASC_API_KEY`, `ASC_API_KEY_ID`,
 *    and optional/team `ASC_API_ISSUER`.
 * 2. Legacy Apple ID fallback: `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`.
 *
 * Skips cleanly on non-macOS builds, when `MJ_DESKTOP_SKIP_NOTARIZE=1`, or on unsigned
 * local builds without credentials. Also exports {@link NotarizeMacArtifact} for optional
 * outer `.dmg` notarization and `xcrun stapler staple`.
 */

import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { notarize } from '@electron/notarize';

const execFileAsync = promisify(execFile);

/**
 * Resolves notarization credentials from `env`, preferring App Store Connect API Key
 * (`ASC_API_KEY`, `ASC_API_KEY_ID`, `ASC_API_ISSUER`) over Apple ID credentials.
 * Returns `null` when no complete credential set is configured.
 */
export function ResolveMacNotarizeCredentials(env = process.env) {
    const apiKey = env.ASC_API_KEY?.trim();
    const apiKeyId = env.ASC_API_KEY_ID?.trim();
    const apiIssuer = env.ASC_API_ISSUER?.trim();
    if (apiKey && apiKeyId) {
        return {
            appleApiKey: apiKey,
            appleApiKeyId: apiKeyId,
            ...(apiIssuer ? { appleApiIssuer: apiIssuer } : {}),
        };
    }

    const appleId = env.APPLE_ID?.trim();
    const appleIdPassword = env.APPLE_APP_SPECIFIC_PASSWORD?.trim();
    const teamId = env.APPLE_TEAM_ID?.trim();
    if (appleId && appleIdPassword && teamId) {
        return {
            appleId,
            appleIdPassword,
            teamId,
        };
    }

    return null;
}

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
    const creds = ResolveMacNotarizeCredentials(env);
    if (!creds) {
        return null;
    }

    const appName = context.packager.appInfo.productFilename;
    const appPath = join(context.appOutDir, `${appName}.app`);
    return {
        appPath,
        ...creds,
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
                '[afterSign] Skipping macOS notarization (neither ASC_API_KEY/ASC_API_KEY_ID nor APPLE_ID/APPLE_APP_SPECIFIC_PASSWORD/APPLE_TEAM_ID set).'
            );
        }
        return false;
    }

    const authSummary =
        'appleApiKeyId' in opts
            ? `App Store Connect API Key ${opts.appleApiKeyId}`
            : `Apple Team ID ${opts.teamId}`;
    console.log(`[afterSign] Notarizing ${opts.appPath} with ${authSummary}...`);
    await notarizeFn(opts);
    console.log(`[afterSign] Notarization completed for ${opts.appPath}.`);
    return true;
}

async function defaultStapleArtifact(artifactPath) {
    await execFileAsync('xcrun', ['stapler', 'staple', artifactPath]);
}

/**
 * Optional helper for notarizing and stapling an outer macOS artifact (e.g. `.dmg`).
 * Skips cleanly when `platform !== 'darwin'`, `MJ_DESKTOP_SKIP_NOTARIZE=1`, or credentials
 * are absent so unsigned local builds never fail.
 */
export async function NotarizeMacArtifact(
    artifactPath,
    env = process.env,
    options = {}
) {
    const platform = options.platform ?? process.platform;
    if (platform !== 'darwin' || env.MJ_DESKTOP_SKIP_NOTARIZE === '1') {
        return false;
    }
    if (typeof artifactPath !== 'string' || artifactPath.trim().length === 0) {
        return false;
    }
    const creds = ResolveMacNotarizeCredentials(env);
    if (!creds) {
        console.log(
            `[notarize] Skipping outer macOS artifact notarization for ${artifactPath} (credentials not set).`
        );
        return false;
    }

    const notarizeFn = options.notarizeFn ?? notarize;
    const stapleFn = options.stapleFn ?? defaultStapleArtifact;
    const shouldStaple = options.staple !== false;

    const resolvedPath = artifactPath.trim();
    console.log(`[notarize] Notarizing macOS artifact ${resolvedPath}...`);
    await notarizeFn({
        appPath: resolvedPath,
        ...creds,
    });
    if (shouldStaple) {
        console.log(`[notarize] Stapling notarization ticket to ${resolvedPath}...`);
        await stapleFn(resolvedPath);
    }
    console.log(`[notarize] Artifact notarization completed for ${resolvedPath}.`);
    return true;
}

export default async function afterSign(context) {
    await NotarizeMacApp(context);
}
