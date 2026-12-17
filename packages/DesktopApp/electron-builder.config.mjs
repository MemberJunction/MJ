/**
 * Cross-platform `electron-builder` configuration for `@memberjunction/desktop-app`
 * covering macOS (universal / arm64+x64 `.dmg` & `.zip`), Windows (NSIS `.exe` + `.blockmap`
 * with optional Azure Trusted Signing), and Linux (`AppImage` + `.deb` with `mj://` protocol).
 *
 * Brand-neutral defaults (`org.memberjunction.desktop` / `MemberJunction Desktop`) are fully
 * parameterizable via options or `MJ_DESKTOP_*` environment variables so Slice 3A
 * (`mj-native-brand`) can stamp white-label desktop builds without editing MJ Core.
 */

import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

/** Default brand-neutral desktop packaging constants. */
export const DEFAULT_DESKTOP_APP_ID = 'org.memberjunction.desktop';
export const DEFAULT_DESKTOP_PRODUCT_NAME = 'MemberJunction Desktop';
export const DEFAULT_DESKTOP_EXECUTABLE_NAME = 'memberjunction-desktop';
export const DEFAULT_DESKTOP_PROTOCOL_SCHEME = 'mj';
export const DEFAULT_DESKTOP_LINUX_MENU_NAME = 'MJ: Desktop';
export const DEFAULT_DESKTOP_GITHUB_OWNER = 'MemberJunction';
export const DEFAULT_DESKTOP_GITHUB_REPO = 'MJ';
export const DEFAULT_DESKTOP_GITHUB_TAG_PREFIX = 'desktop-v';

/**
 * Resolves the `electron-updater` publish provider list.
 * When `desktopFeedUrl` (or `MJ_DESKTOP_FEED_URL`) is supplied, uses the `generic` provider
 * (enabling Slice 3A per-brand CDN/S3/R2 update feeds); otherwise targets GitHub Releases.
 */
export function BuildDesktopPublishConfig(options = {}, env = process.env) {
    const feedUrl = (options.desktopFeedUrl ?? env.MJ_DESKTOP_FEED_URL ?? '').trim();
    const channel = (options.updateChannel ?? env.MJ_DESKTOP_UPDATE_CHANNEL ?? 'latest').trim() || 'latest';

    if (feedUrl.length > 0) {
        return [
            {
                provider: 'generic',
                url: feedUrl,
                channel,
                useMultipleRangeRequest: true,
            },
        ];
    }

    const owner = (options.githubOwner ?? env.MJ_DESKTOP_GITHUB_OWNER ?? DEFAULT_DESKTOP_GITHUB_OWNER).trim();
    const repo = (options.githubRepo ?? env.MJ_DESKTOP_GITHUB_REPO ?? DEFAULT_DESKTOP_GITHUB_REPO).trim();
    const tagNamePrefix = (
        options.githubTagPrefix ??
        env.MJ_DESKTOP_GITHUB_TAG_PREFIX ??
        DEFAULT_DESKTOP_GITHUB_TAG_PREFIX
    ).trim();
    const releaseType = (
        options.releaseType ??
        env.MJ_DESKTOP_RELEASE_TYPE ??
        (channel !== 'latest' ? 'prerelease' : 'release')
    ).trim();
    return [
        {
            provider: 'github',
            owner,
            repo,
            channel,
            tagNamePrefix,
            releaseType,
        },
    ];
}

/**
 * Resolves optional Windows Azure Trusted Signing configuration when all required
 * `AZURE_TRUSTED_SIGNING_*` environment variables are provided; returns `undefined`
 * for unsigned local/CI builds so Windows packaging succeeds without secrets.
 */
export function BuildWindowsAzureSignOptions(env = process.env) {
    const endpoint = env.AZURE_TRUSTED_SIGNING_ENDPOINT?.trim();
    const codeSigningAccountName = env.AZURE_TRUSTED_SIGNING_ACCOUNT?.trim();
    const certificateProfileName = env.AZURE_TRUSTED_SIGNING_CERT_PROFILE?.trim();
    const publisherName = env.AZURE_TRUSTED_SIGNING_PUBLISHER?.trim();

    if (!endpoint || !codeSigningAccountName || !certificateProfileName || !publisherName) {
        return undefined;
    }

    return {
        endpoint,
        codeSigningAccountName,
        certificateProfileName,
        publisherName,
        fileDigest: 'SHA256',
        timestampRfc3161: env.AZURE_TRUSTED_SIGNING_TIMESTAMP_URL?.trim() || 'http://timestamp.acs.microsoft.com',
    };
}

/**
 * Parses comma-separated macOS target architectures (`universal`, `arm64`, `x64`), defaulting to
 * `['universal']` for release packaging.
 */
export function ParseMacTargetArches(rawArch) {
    if (!rawArch || rawArch.trim().length === 0) {
        return ['universal'];
    }
    const valid = new Set(['universal', 'arm64', 'x64']);
    const parsed = rawArch
        .split(',')
        .map((item) => item.trim().toLowerCase())
        .filter((item) => valid.has(item));
    return parsed.length > 0 ? parsed : ['universal'];
}

/**
 * Constructs the complete `electron-builder` configuration object.
 * Exported as a pure factory so Slice 3A and unit tests can parameterize and validate every field.
 */
export function BuildElectronBuilderConfig(options = {}, env = process.env) {
    const appId = (options.appId ?? env.MJ_DESKTOP_APP_ID ?? DEFAULT_DESKTOP_APP_ID).trim();
    const productName = (options.productName ?? env.MJ_DESKTOP_PRODUCT_NAME ?? DEFAULT_DESKTOP_PRODUCT_NAME).trim();
    const executableName = (
        options.executableName ??
        env.MJ_DESKTOP_EXECUTABLE_NAME ??
        DEFAULT_DESKTOP_EXECUTABLE_NAME
    ).trim();
    const protocolScheme = (
        options.protocolScheme ??
        env.MJ_DESKTOP_PROTOCOL_SCHEME ??
        DEFAULT_DESKTOP_PROTOCOL_SCHEME
    )
        .trim()
        .toLowerCase();
    const linuxDesktopName = (
        options.linuxDesktopName ??
        env.MJ_DESKTOP_LINUX_MENU_NAME ??
        DEFAULT_DESKTOP_LINUX_MENU_NAME
    ).trim();
    const macArches = ParseMacTargetArches(options.macArch ?? env.MJ_DESKTOP_MAC_ARCH);
    const azureSignOptions = BuildWindowsAzureSignOptions(env);
    const publish = BuildDesktopPublishConfig(options, env);

    const appDir = options.appDir ?? resolve(here, '.package-stage');
    const buildResourcesDir = options.buildResourcesDir ?? resolve(here, 'build');
    const outputDir = options.outputDir ?? resolve(here, 'release');

    return {
        appId,
        productName,
        asar: true,
        generateUpdatesFilesForAllChannels: true,
        directories: {
            app: appDir,
            buildResources: buildResourcesDir,
            output: outputDir,
        },
        files: [
            'dist/**/*',
            'assets/**/*',
            'src/renderer/**/*',
            { from: 'node_modules', to: 'node_modules', filter: ['**/*'] },
            'package.json',
        ],
        protocols: [
            {
                name: `${productName} Protocol`,
                schemes: [protocolScheme],
            },
        ],
        beforeBuild: resolve(here, 'build', 'before-build.mjs'),
        afterPack: resolve(here, 'build', 'after-pack.mjs'),
        afterSign: resolve(here, 'build', 'notarize.mjs'),
        publish,
        mac: {
            category: 'public.app-category.productivity',
            icon: resolve(buildResourcesDir, 'icon.icns'),
            hardenedRuntime: true,
            gatekeeperAssess: false,
            entitlements: resolve(buildResourcesDir, 'entitlements.mac.plist'),
            entitlementsInherit: resolve(buildResourcesDir, 'entitlements.mac.inherit.plist'),
            notarize: false, // Handled cleanly by our env-gated build/notarize.mjs afterSign hook
            // DesktopApp ships zero native `.node` addons inside app.asar, so x64 and arm64 ASARs
            // are byte-for-byte identical. Disabling mergeASARs avoids repacking the 146 MB ASAR
            // and bypasses @electron/asar@3.4.1's `util.promisify(glob)` incompatibility with the
            // monorepo's root `glob@^10.5.0` security override.
            mergeASARs: false,
            target: [
                { target: 'dmg', arch: macArches },
                { target: 'zip', arch: macArches },
            ],
            extendInfo: {
                NSMicrophoneUsageDescription: `${productName} uses your microphone for realtime voice conversations and meeting audio.`,
                NSCameraUsageDescription: `${productName} uses your camera for realtime video conversations and meetings.`,
                NSScreenCaptureUsageDescription: `${productName} uses screen recording only when you explicitly share a screen or window.`,
                NSAppleEventsUsageDescription: `${productName} uses automation events only when you explicitly grant a time-boxed desktop control lease.`,
            },
        },
        dmg: {
            sign: false,
            contents: [
                { x: 140, y: 180, type: 'file' },
                { x: 400, y: 180, type: 'link', path: '/Applications' },
            ],
        },
        win: {
            icon: resolve(buildResourcesDir, 'icon.ico'),
            target: [{ target: 'nsis', arch: ['x64', 'arm64'] }],
            ...(azureSignOptions ? { azureSignOptions } : {}),
        },
        nsis: {
            oneClick: false,
            perMachine: false,
            allowToChangeInstallationDirectory: true,
            createDesktopShortcut: true,
            createStartMenuShortcut: true,
            shortcutName: productName,
            differentialPackage: true,
        },
        linux: {
            executableName,
            category: 'Office',
            icon: resolve(buildResourcesDir, 'icons'),
            maintainer: 'MemberJunction <maintainers@memberjunction.org>',
            desktop: {
                entry: {
                    Name: linuxDesktopName,
                    Comment: `${productName} Native Workspace`,
                    Categories: 'Office;Network;Utility;',
                    MimeType: `x-scheme-handler/${protocolScheme};`,
                    StartupWMClass: productName,
                },
            },
            target: [
                { target: 'AppImage', arch: ['x64', 'arm64'] },
                { target: 'deb', arch: ['x64', 'arm64'] },
            ],
        },
    };
}

export default BuildElectronBuilderConfig();
