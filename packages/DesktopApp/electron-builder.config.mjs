/**
 * Cross-platform `electron-builder` configuration for `@memberjunction/desktop-app`
 * covering macOS (universal / arm64+x64 `.dmg` & `.zip`), Windows (NSIS `.exe` + `.blockmap`
 * with optional Azure Trusted Signing), and Linux (`AppImage` + `.deb` with `mj://` protocol).
 *
 * Brand-neutral defaults (`org.memberjunction.desktop` / `MemberJunction Desktop`) are fully
 * parameterizable via `MJ_BRAND_CONFIG` (`brand-stamped.json` produced by `mj-native-brand stamp`),
 * `MJ_DESKTOP_*` environment variables, or explicit options so white-label desktop builds require
 * zero edits to MJ Core.
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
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
export const DEFAULT_DESKTOP_API_URL = 'http://localhost:4000/graphql';

function resolveExistingPath(baseDir, candidate) {
    if (typeof candidate !== 'string' || candidate.trim().length === 0) {
        return undefined;
    }
    const full = isAbsolute(candidate) ? candidate : resolve(baseDir, candidate);
    return existsSync(full) ? full : undefined;
}

/**
 * Loads a stamped brand JSON file (`brand-stamped.json` or `brand-app.config.json`)
 * referenced by `explicitPath` or `env.MJ_BRAND_CONFIG`. Returns `null` when unset.
 */
export function LoadDesktopBrandConfig(env = process.env, explicitPath = undefined) {
    const rawPath = (explicitPath ?? env.MJ_BRAND_CONFIG ?? '').trim();
    if (rawPath.length === 0) {
        return null;
    }
    const resolvedPath = resolve(rawPath);
    if (!existsSync(resolvedPath)) {
        throw new Error(`MJ_BRAND_CONFIG file not found: ${resolvedPath}`);
    }
    let parsed;
    try {
        parsed = JSON.parse(readFileSync(resolvedPath, 'utf8'));
    } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`Failed to parse MJ_BRAND_CONFIG JSON at "${resolvedPath}": ${message}`);
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`MJ_BRAND_CONFIG at "${resolvedPath}" must be a JSON object.`);
    }
    return {
        configPath: resolvedPath,
        baseDir: dirname(resolvedPath),
        payload: parsed,
    };
}

const CONTROL_OR_WHITESPACE_REGEX = /[\u0000-\u001f\u007f\s]/;
const ENCODED_WILDCARD_REGEX = /%2a/i;

function isLoopbackHttpUrl(parsed) {
    return (
        parsed.protocol === 'http:' &&
        (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    );
}

function rawAuthorityContainsCredentials(rawUrl) {
    const schemeSep = rawUrl.indexOf('://');
    if (schemeSep < 0) {
        return false;
    }
    const afterScheme = rawUrl.slice(schemeSep + 3);
    const pathStart = afterScheme.search(/[/?#]/);
    const authority = pathStart >= 0 ? afterScheme.slice(0, pathStart) : afterScheme;
    return authority.includes('@');
}

function stripTrailingSlashes(pathname) {
    let end = pathname.length;
    while (end > 0 && pathname[end - 1] === '/') {
        end--;
    }
    return pathname.slice(0, end);
}

function normalizeDesktopExplorerUrl(rawUrl) {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (
        !trimmed ||
        CONTROL_OR_WHITESPACE_REGEX.test(trimmed) ||
        trimmed.includes('*') ||
        trimmed.includes('?') ||
        trimmed.includes('#') ||
        rawAuthorityContainsCredentials(trimmed)
    ) {
        return null;
    }
    let parsed;
    try {
        parsed = new URL(trimmed);
    } catch {
        return null;
    }
    if (
        parsed.username !== '' ||
        parsed.password !== '' ||
        parsed.search !== '' ||
        parsed.hash !== '' ||
        ENCODED_WILDCARD_REGEX.test(parsed.host)
    ) {
        return null;
    }
    if (parsed.protocol !== 'https:' && !isLoopbackHttpUrl(parsed)) {
        return null;
    }
    const origin = parsed.origin.trim().toLowerCase();
    if (!origin || origin === 'null' || !parsed.hostname) {
        return null;
    }
    const cleanPath = stripTrailingSlashes(parsed.pathname);
    return cleanPath.length > 0 ? `${origin}${cleanPath}` : origin;
}

function readNormalizedExplorerOrigin(value) {
    if (typeof value !== 'string') {
        return undefined;
    }
    const normalized = normalizeDesktopExplorerUrl(value);
    if (!normalized) {
        return undefined;
    }
    const parsed = new URL(normalized);
    if (parsed.pathname !== '/' && parsed.pathname !== '') {
        return undefined;
    }
    return parsed.origin.toLowerCase();
}

function readAllowedExplorerOrigins(raw) {
    if (!Array.isArray(raw)) {
        return undefined;
    }
    const seen = new Set();
    const valid = [];
    for (const item of raw) {
        const origin = readNormalizedExplorerOrigin(item);
        if (origin && !seen.has(origin)) {
            seen.add(origin);
            valid.push(origin);
        }
    }
    return valid;
}

function readValidHttpUrl(value) {
    if (typeof value !== 'string') {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed) {
        return undefined;
    }
    try {
        const parsed = new URL(trimmed);
        return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && parsed.hostname
            ? trimmed
            : undefined;
    } catch {
        return undefined;
    }
}

function readSafeBrandLinks(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
        return undefined;
    }
    const links = {};
    for (const key of ['privacyPolicyUrl', 'termsOfServiceUrl', 'supportUrl', 'docsUrl', 'homepageUrl']) {
        const valid = readValidHttpUrl(raw[key]);
        if (valid) {
            links[key] = valid;
        }
    }
    return Object.keys(links).length > 0 ? links : undefined;
}

/**
 * Validates an auto-updater feed URL with the exact same strict safety rules enforced at runtime:
 * only `https://` or loopback `http://`, with no embedded credentials, whitespace, or control chars.
 * Returns the trimmed URL when valid, or `null` when invalid.
 */
export function ValidateDesktopUpdateFeedUrl(rawUrl) {
    if (typeof rawUrl !== 'string') {
        return null;
    }
    const trimmed = rawUrl.trim();
    if (!trimmed || CONTROL_OR_WHITESPACE_REGEX.test(trimmed) || rawAuthorityContainsCredentials(trimmed)) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.username !== '' || parsed.password !== '' || !parsed.hostname) {
            return null;
        }
        return parsed.protocol === 'https:' || isLoopbackHttpUrl(parsed) ? trimmed : null;
    } catch {
        return null;
    }
}

/**
 * Single source of truth for Decision D1 (`desktopControlEnabled`) across packaging
 * (`electron-builder.config.mjs` macOS entitlements / Info.plist) and runtime brand stamping
 * (`prepare-package.mjs` -> `assets/brand-config.json`), ensuring both always agree.
 */
export function ResolveDesktopControlEnabled(loadedBrand = null, options = {}, env = {}) {
    if (typeof options.desktopControlEnabled === 'boolean') {
        return options.desktopControlEnabled;
    }
    const rawEnv = typeof env?.MJ_DESKTOP_CONTROL_ENABLED === 'string'
        ? env.MJ_DESKTOP_CONTROL_ENABLED.trim()
        : '';
    if (rawEnv === '1' || rawEnv.toLowerCase() === 'true') {
        return true;
    }
    if (rawEnv === '0' || rawEnv.toLowerCase() === 'false') {
        return false;
    }
    const payload = loadedBrand?.payload ?? null;
    const runtimeSource =
        payload?.desktopRuntimeConfig && typeof payload.desktopRuntimeConfig === 'object'
            ? payload.desktopRuntimeConfig
            : payload;
    return runtimeSource?.capabilities?.desktopControlEnabled === true;
}

function deriveBrandLinuxMaintainer(brand, productName, slug) {
    const name =
        (typeof brand?.displayName === 'string' && brand.displayName.trim()) ||
        (typeof productName === 'string' && productName.trim()) ||
        slug;
    const candidateUrls = [
        brand?.links?.homepageUrl,
        brand?.links?.supportUrl,
        brand?.links?.docsUrl,
    ];
    let host = '';
    for (const candidate of candidateUrls) {
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            try {
                host = new URL(candidate.trim()).hostname.replace(/^www\./i, '');
                if (host) {
                    break;
                }
            } catch {
                // Try next URL candidate
            }
        }
    }
    if (!host && Array.isArray(brand?.identity?.associatedDomains)) {
        const firstDomain = brand.identity.associatedDomains.find(
            (d) => typeof d === 'string' && d.trim().length > 0
        );
        if (firstDomain) {
            host = firstDomain.trim().toLowerCase().replace(/^www\./i, '');
        }
    }
    return host ? `${name} <support@${host}>` : name;
}

/**
 * Projects a loaded stamped brand payload into a strictly public, zero-secret runtime
 * fallback object suitable for `app://mj-shell/brand-config.json`.
 * Never includes Apple Team IDs, signing credentials, API tokens, or local host paths.
 */
export function BuildSafeDesktopBrandRuntimeConfig(loadedBrand = null, options = {}, env = {}) {
    const payload = loadedBrand?.payload ?? null;
    const runtimeSource =
        payload?.desktopRuntimeConfig && typeof payload.desktopRuntimeConfig === 'object'
            ? payload.desktopRuntimeConfig
            : payload;

    const slug =
        typeof runtimeSource?.slug === 'string' && runtimeSource.slug.trim().length > 0
            ? runtimeSource.slug.trim()
            : 'memberjunction';
    const displayName =
        typeof runtimeSource?.displayName === 'string' && runtimeSource.displayName.trim().length > 0
            ? runtimeSource.displayName.trim()
            : DEFAULT_DESKTOP_PRODUCT_NAME;
    const productName =
        typeof runtimeSource?.productName === 'string' && runtimeSource.productName.trim().length > 0
            ? runtimeSource.productName.trim()
            : typeof payload?.identity?.desktop?.productName === 'string' &&
                payload.identity.desktop.productName.trim().length > 0
              ? payload.identity.desktop.productName.trim()
              : displayName;
    const urlScheme =
        typeof payload?.identity?.desktop?.protocolScheme === 'string' &&
        payload.identity.desktop.protocolScheme.trim().length > 0
            ? payload.identity.desktop.protocolScheme.trim().toLowerCase()
            : typeof runtimeSource?.identity?.urlScheme === 'string' &&
                runtimeSource.identity.urlScheme.trim().length > 0
              ? runtimeSource.identity.urlScheme.trim().toLowerCase()
              : DEFAULT_DESKTOP_PROTOCOL_SCHEME;
    const associatedDomains = Array.isArray(runtimeSource?.identity?.associatedDomains)
        ? runtimeSource.identity.associatedDomains
              .filter((d) => typeof d === 'string' && d.trim().length > 0)
              .map((d) => d.trim().toLowerCase())
        : [];
    const defaultServerUrl =
        typeof runtimeSource?.api?.defaultServerUrl === 'string' &&
        runtimeSource.api.defaultServerUrl.trim().length > 0
            ? runtimeSource.api.defaultServerUrl.trim()
            : DEFAULT_DESKTOP_API_URL;
    const allowServerSwitching =
        typeof runtimeSource?.api?.allowServerSwitching === 'boolean'
            ? runtimeSource.api.allowServerSwitching
            : true;
    const authDiscoveryMode =
        runtimeSource?.api?.authDiscoveryMode === 'static' || runtimeSource?.api?.authDiscoveryMode === 'manual'
            ? runtimeSource.api.authDiscoveryMode
            : 'catalog';
    const allowedExplorerOrigins = readAllowedExplorerOrigins(runtimeSource?.api?.allowedExplorerOrigins);
    const rawExplorerUrl =
        typeof runtimeSource?.api?.explorerUrl === 'string'
            ? normalizeDesktopExplorerUrl(runtimeSource.api.explorerUrl)
            : null;
    const explorerUrl =
        rawExplorerUrl &&
        (allowedExplorerOrigins === undefined ||
            allowedExplorerOrigins.includes(new URL(rawExplorerUrl).origin.toLowerCase()))
            ? rawExplorerUrl
            : undefined;

    const rawTheme =
        runtimeSource?.themeFallback && typeof runtimeSource.themeFallback === 'object'
            ? runtimeSource.themeFallback
            : {};
    const themeFallback = {
        primary: typeof rawTheme.primary === 'string' && rawTheme.primary.trim().length > 0 ? rawTheme.primary.trim() : '#0076B6',
        ...(typeof rawTheme.accent === 'string' && rawTheme.accent.trim().length > 0 ? { accent: rawTheme.accent.trim() } : {}),
        ...(typeof rawTheme.tertiary === 'string' && rawTheme.tertiary.trim().length > 0 ? { tertiary: rawTheme.tertiary.trim() } : {}),
        ...(typeof rawTheme.neutralChroma === 'number' && Number.isFinite(rawTheme.neutralChroma)
            ? { neutralChroma: rawTheme.neutralChroma }
            : {}),
        ...(typeof rawTheme.radius === 'number' && Number.isFinite(rawTheme.radius) ? { radius: rawTheme.radius } : {}),
        ...(typeof rawTheme.fontFamily === 'string' && rawTheme.fontFamily.trim().length > 0
            ? { fontFamily: rawTheme.fontFamily.trim() }
            : {}),
        ...(typeof rawTheme.fontFamilyMono === 'string' && rawTheme.fontFamilyMono.trim().length > 0
            ? { fontFamilyMono: rawTheme.fontFamilyMono.trim() }
            : {}),
    };

    const rawLogos =
        runtimeSource?.logos && typeof runtimeSource.logos === 'object'
            ? runtimeSource.logos
            : payload?.assets?.logos && typeof payload.assets.logos === 'object'
              ? payload.assets.logos
              : {};
    const logos = {};
    for (const key of ['lightMarkURL', 'darkMarkURL', 'wordmarkURL', 'monochromeURL']) {
        if (typeof rawLogos[key] === 'string' && rawLogos[key].trim().length > 0) {
            logos[key] = rawLogos[key].trim();
        }
    }

    const rawOpenApps = Array.isArray(runtimeSource?.openApps) ? runtimeSource.openApps : [];
    const openApps = rawOpenApps
        .filter((item) => item && typeof item === 'object' && typeof item.packageName === 'string')
        .map((item) => ({
            packageName: item.packageName.trim(),
            moduleName: typeof item.moduleName === 'string' ? item.moduleName.trim() : null,
            displayName: typeof item.displayName === 'string' ? item.displayName.trim() : item.packageName.trim(),
            routePath: typeof item.routePath === 'string' ? item.routePath.trim() : item.packageName.trim(),
            enabled: item.enabled !== false,
        }));

    const links = readSafeBrandLinks(runtimeSource?.links ?? payload?.links);
    const desktopControlEnabled = ResolveDesktopControlEnabled(loadedBrand, options, env);
    const publishTarget = resolveDesktopPublishTarget(options, env, loadedBrand, false);
    const safeUpdates = {
        ...(publishTarget.feedUrl ? { desktopFeedUrl: publishTarget.feedUrl } : {}),
        ...(publishTarget.rawChannel ? { desktopChannel: publishTarget.rawChannel } : {}),
        ...(publishTarget.provider ? { desktopProvider: publishTarget.provider } : {}),
        autoUpdateEnabled: publishTarget.autoUpdateEnabled,
    };

    const resolvedAppId = resolveDesktopAppId(loadedBrand, options, env);

    return {
        schemaVersion: '1.0',
        slug,
        displayName,
        productName,
        brandKitId: typeof runtimeSource?.brandKitId === 'string' ? runtimeSource.brandKitId.trim() : null,
        distributionTier:
            runtimeSource?.distributionTier === 'abm-private' || runtimeSource?.distributionTier === 'client-store'
                ? runtimeSource.distributionTier
                : 'container',
        api: {
            defaultServerUrl,
            allowServerSwitching,
            authDiscoveryMode,
            ...(explorerUrl !== undefined ? { explorerUrl } : {}),
            ...(allowedExplorerOrigins !== undefined ? { allowedExplorerOrigins } : {}),
        },
        identity: {
            urlScheme,
            associatedDomains,
            desktopAppId: resolvedAppId,
        },
        themeFallback,
        logos,
        capabilities: {
            tabs: Array.isArray(runtimeSource?.capabilities?.tabs)
                ? runtimeSource.capabilities.tabs.filter((t) => typeof t === 'string')
                : ['home', 'chats', 'apps', 'you'],
            desktopControlEnabled,
            realtimeVoiceEnabled:
                typeof runtimeSource?.capabilities?.realtimeVoiceEnabled === 'boolean'
                    ? runtimeSource.capabilities.realtimeVoiceEnabled
                    : true,
        },
        ...(links ? { links } : {}),
        updates: safeUpdates,
        openApps,
    };
}

function resolveDesktopPublishTarget(options = {}, env = {}, loadedBrand = null, throwOnInvalidFeedUrl = false) {
    const brandUpdates = loadedBrand?.payload?.updates ?? {};
    const rawFeedUrl = (
        options.desktopFeedUrl ??
        env?.MJ_DESKTOP_FEED_URL ??
        brandUpdates.desktopFeedUrl ??
        ''
    ).trim();
    const rawChannel = (
        options.updateChannel ??
        env?.MJ_DESKTOP_UPDATE_CHANNEL ??
        brandUpdates.desktopChannel ??
        ''
    ).trim();
    const channel = rawChannel || 'latest';

    if (rawFeedUrl.length > 0) {
        const validatedFeedUrl = ValidateDesktopUpdateFeedUrl(rawFeedUrl);
        if (!validatedFeedUrl) {
            if (throwOnInvalidFeedUrl) {
                throw new Error(
                    `Invalid desktop update feed URL "${rawFeedUrl}": must use https:// (or loopback http://) without credentials or whitespace.`
                );
            }
            return {
                provider: null,
                autoUpdateEnabled: false,
                feedUrl: undefined,
                rawChannel,
                channel,
            };
        }
        return {
            provider: 'generic',
            autoUpdateEnabled: true,
            feedUrl: validatedFeedUrl,
            rawChannel,
            channel,
        };
    }

    const explicitGithubOwner = (options.githubOwner ?? env?.MJ_DESKTOP_GITHUB_OWNER ?? '').trim();
    const explicitGithubRepo = (options.githubRepo ?? env?.MJ_DESKTOP_GITHUB_REPO ?? '').trim();
    if (loadedBrand !== null && (!explicitGithubOwner || !explicitGithubRepo)) {
        return {
            provider: null,
            autoUpdateEnabled: false,
            feedUrl: undefined,
            rawChannel,
            channel,
        };
    }

    return {
        provider: 'github',
        autoUpdateEnabled: true,
        feedUrl: undefined,
        rawChannel,
        channel,
        owner: explicitGithubOwner || DEFAULT_DESKTOP_GITHUB_OWNER,
        repo: explicitGithubRepo || DEFAULT_DESKTOP_GITHUB_REPO,
    };
}

/**
 * Resolves the `electron-updater` publish provider list.
 * - Rejects unsafe feed URLs at build time (matching runtime `SanitizeDesktopUpdateFeedUrl`).
 * - When `desktopFeedUrl` (or `MJ_DESKTOP_FEED_URL` or `MJ_BRAND_CONFIG.updates.desktopFeedUrl`)
 *   is supplied, uses the `generic` provider.
 * - When a brand config is loaded without a feed URL or explicit GitHub owner/repo override,
 *   returns `null` (electron-builder's explicit "do not publish" sentinel) so `app-builder-lib`
 *   does not fall back to `package.json`'s `repository` field and emit an `app-update.yml`
 *   pointing branded installers at MemberJunction's GitHub feed.
 * - Otherwise targets MemberJunction GitHub Releases.
 */
export function BuildDesktopPublishConfig(options = {}, env = process.env, loadedBrand = undefined) {
    const brand = loadedBrand === undefined ? LoadDesktopBrandConfig(env, options.brandConfigPath) : loadedBrand;
    const target = resolveDesktopPublishTarget(options, env, brand, true);

    if (target.provider === 'generic') {
        return [
            {
                provider: 'generic',
                url: target.feedUrl,
                channel: target.channel,
                useMultipleRangeRequest: true,
            },
        ];
    }

    if (target.provider !== 'github') {
        return null;
    }

    const tagNamePrefix = (
        options.githubTagPrefix ??
        env.MJ_DESKTOP_GITHUB_TAG_PREFIX ??
        DEFAULT_DESKTOP_GITHUB_TAG_PREFIX
    ).trim();
    const releaseType = (
        options.releaseType ??
        env.MJ_DESKTOP_RELEASE_TYPE ??
        (target.channel !== 'latest' ? 'prerelease' : 'release')
    ).trim();
    return [
        {
            provider: 'github',
            owner: target.owner,
            repo: target.repo,
            channel: target.channel,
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

function resolveDesktopAppId(loadedBrand = null, options = {}, env = {}) {
    const brandDesktop = loadedBrand?.payload?.identity?.desktop ?? {};
    return (
        options.appId ??
        env?.MJ_DESKTOP_APP_ID ??
        brandDesktop.appId ??
        DEFAULT_DESKTOP_APP_ID
    ).trim();
}

/**
 * Constructs the complete `electron-builder` configuration object.
 * Exported as a pure factory so Slice 3A and unit tests can parameterize and validate every field.
 */
export function BuildElectronBuilderConfig(options = {}, env = process.env) {
    const loadedBrand = LoadDesktopBrandConfig(env, options.brandConfigPath);
    const brand = loadedBrand?.payload ?? null;
    const brandDesktop = brand?.identity?.desktop ?? {};
    const brandDesktopAssets = brand?.assets?.desktop ?? {};

    const appId = resolveDesktopAppId(loadedBrand, options, env);
    const productName = (
        options.productName ??
        env.MJ_DESKTOP_PRODUCT_NAME ??
        brandDesktop.productName ??
        brand?.displayName ??
        DEFAULT_DESKTOP_PRODUCT_NAME
    ).trim();
    const executableName = (
        options.executableName ??
        env.MJ_DESKTOP_EXECUTABLE_NAME ??
        brandDesktop.executableName ??
        brand?.slug ??
        DEFAULT_DESKTOP_EXECUTABLE_NAME
    ).trim();
    const protocolScheme = (
        options.protocolScheme ??
        env.MJ_DESKTOP_PROTOCOL_SCHEME ??
        brandDesktop.protocolScheme ??
        brand?.identity?.urlScheme ??
        DEFAULT_DESKTOP_PROTOCOL_SCHEME
    )
        .trim()
        .toLowerCase();
    const linuxDesktopName = (
        options.linuxDesktopName ??
        env.MJ_DESKTOP_LINUX_MENU_NAME ??
        brandDesktop.linuxDesktopName ??
        (brand ? productName : DEFAULT_DESKTOP_LINUX_MENU_NAME)
    ).trim();
    const safeRuntimeForPolicy = BuildSafeDesktopBrandRuntimeConfig(loadedBrand, options, env);
    const linuxMaintainer = (
        options.linuxMaintainer ??
        env.MJ_DESKTOP_LINUX_MAINTAINER ??
        brandDesktop.maintainer ??
        (loadedBrand
            ? deriveBrandLinuxMaintainer(brand, productName, safeRuntimeForPolicy.slug)
            : 'MemberJunction <maintainers@memberjunction.org>')
    ).trim();
    const desktopControlEnabled = safeRuntimeForPolicy.capabilities.desktopControlEnabled === true;
    const macArches = ParseMacTargetArches(options.macArch ?? env.MJ_DESKTOP_MAC_ARCH);
    const azureSignOptions = BuildWindowsAzureSignOptions(env);
    const publish = BuildDesktopPublishConfig(options, env, loadedBrand);

    const appDir = options.appDir ?? resolve(here, '.package-stage');
    const buildResourcesDir = options.buildResourcesDir ?? resolve(here, 'build');
    const outputDir = options.outputDir ?? resolve(here, 'release');

    const macEntitlementsPath = resolve(
        buildResourcesDir,
        desktopControlEnabled ? 'entitlements.mac.desktop-control.plist' : 'entitlements.mac.plist'
    );

    const brandBaseDir = loadedBrand?.baseDir ?? here;
    const macIconPath =
        resolveExistingPath(brandBaseDir, brandDesktopAssets.icnsPath) ??
        resolve(buildResourcesDir, 'icon.icns');
    const winIconPath =
        resolveExistingPath(brandBaseDir, brandDesktopAssets.icoPath) ??
        resolve(buildResourcesDir, 'icon.ico');
    const linuxIconsPath =
        resolveExistingPath(brandBaseDir, brandDesktopAssets.linuxIconsDir) ??
        resolve(buildResourcesDir, 'icons');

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
            icon: macIconPath,
            hardenedRuntime: true,
            gatekeeperAssess: false,
            entitlements: macEntitlementsPath,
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
                ...(desktopControlEnabled
                    ? {
                          NSAppleEventsUsageDescription: `${productName} uses automation events only when you explicitly grant a time-boxed desktop control lease.`,
                      }
                    : {}),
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
            icon: winIconPath,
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
            icon: linuxIconsPath,
            maintainer: linuxMaintainer,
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
