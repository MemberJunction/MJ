/**
 * @fileoverview Offline `app://` custom protocol asset server and Gate G10 SRI / P7
 * verification for `@memberjunction/desktop-app`.
 *
 * Serves local `tokens.css`, `primitives.css`, React 19, Babel Standalone, and approved
 * P7 libraries exclusively from local packaged buffers/files with zero CDN requests,
 * strict path-traversal rejection, and cryptographic Subresource Integrity verification.
 */

import { readdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path, { dirname, extname, join, resolve, type PlatformPath } from 'node:path';
import {
    AssertLibraryAssetIntegrity,
    ComputeSriDigest,
    GetCoreRuntimeLibrariesForHost,
    IsPublicCdnUrl,
    ResolveLibraryAssetUrl,
    SanitizeRelativeAssetPath,
    ValidateSriHash,
    VerifyLibraryAssetIntegrity,
    type CoreLibraryHostOptions,
    type SriAlgorithm,
} from '@memberjunction/react-runtime';
import type { ExternalLibraryConfig } from '@memberjunction/react-runtime';
import {
    IsPathContainedInDirectory,
    type ElectronProtocolHost,
    type ElectronProtocolRequest,
    type ElectronProtocolResponse,
} from '../contracts/electron-host.js';

/** Custom Electron protocol scheme registered by the desktop shell. */
export const APP_PROTOCOL_SCHEME = 'app' as const;

/** Default P7 host asset base URL for offline Electron desktop execution. */
export const DESKTOP_ASSET_BASE_URL = 'app://mj-libs' as const;

/** Allowed logical hostnames under the `app://` protocol scheme. */
export const DEFAULT_ALLOWED_APP_HOSTS: readonly string[] = ['mj-libs', 'mj-shell'];

/** Logical host under `app://` that serves static runtime libraries and styles (never shell HTML). */
export const APP_LIBS_HOST = 'mj-libs' as const;

/** Logical host under `app://` that serves desktop shell documents requiring strict CSP headers. */
export const APP_SHELL_HOST = 'mj-shell' as const;

/**
 * Restrictive Content-Security-Policy header injected on all `app://mj-libs` responses so
 * static asset URLs can never execute scripts or render interactive documents if navigated to.
 */
export const DEFAULT_LIBS_CONTENT_SECURITY_POLICY = "default-src 'none'; sandbox";

/**
 * Strict Content-Security-Policy header injected on `app://mj-shell` responses.
 * Disallows `unsafe-eval`, inline scripts, external script origins, and framing.
 */
export const DEFAULT_SHELL_CONTENT_SECURITY_POLICY = [
    "default-src 'self' app://mj-shell app://mj-libs",
    "script-src 'self' blob: app://mj-shell app://mj-libs",
    "style-src 'self' 'unsafe-inline' app://mj-shell app://mj-libs",
    "img-src 'self' app://mj-shell app://mj-libs data: blob: https: http://localhost:* http://127.0.0.1:*",
    "font-src 'self' app://mj-shell app://mj-libs data:",
    "media-src 'self' app://mj-shell app://mj-libs blob: https:",
    "connect-src 'self' app://mj-shell app://mj-libs https: wss: http://localhost:* http://127.0.0.1:* ws://localhost:* ws://127.0.0.1:*",
    "worker-src 'self' blob: app://mj-shell app://mj-libs",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join('; ');

const DEFAULT_HTTP_STATUS_OK = 200; // HTTP 200 OK for verified offline app:// asset delivery
const DEFAULT_HTTP_STATUS_BAD_REQUEST = 400; // HTTP 400 Bad Request for malformed URLs or traversal
const DEFAULT_HTTP_STATUS_FORBIDDEN = 403; // HTTP 403 Forbidden for SRI failures or disallowed hosts
const DEFAULT_HTTP_STATUS_NOT_FOUND = 404; // HTTP 404 Not Found for unregistered local assets

const MIME_TYPES_BY_EXTENSION: Readonly<Record<string, string>> = {
    '.css': 'text/css; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.mjs': 'application/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.html': 'text/html; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.ico': 'image/x-icon',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.eot': 'application/vnd.ms-fontobject',
    '.wasm': 'application/wasm',
    '.txt': 'text/plain; charset=utf-8',
};

/** Registered local asset entry served over `app://`. */
export interface LocalAssetEntry {
    /** Relative path beneath the configured `app://<host>/` base. */
    readonly RelativePath: string;
    /** Optional logical `app://` host owning this asset (`mj-libs` or `mj-shell`). */
    readonly Host?: string;
    /** MIME content type emitted in the response `Content-Type` header. */
    readonly ContentType: string;
    /** Expected W3C SRI digest (`sha256-`, `sha384-`, `sha512-`). */
    readonly Integrity: string;
    /** Optional in-memory bytes for packaged/virtual assets. */
    readonly Bytes?: Uint8Array;
    /** Optional absolute path on disk inside a trusted root directory. */
    readonly FilePath?: string;
}

/** Configuration options for {@link LocalAssetProtocolHandler}. */
export interface LocalAssetProtocolOptions {
    /** Host asset base URL (defaults to {@link DESKTOP_ASSET_BASE_URL}). */
    readonly AssetBaseUrl?: string;
    /** Allowed `app://` host names (defaults to {@link DEFAULT_ALLOWED_APP_HOSTS}). */
    readonly AllowedHosts?: readonly string[];
    /** Optional trusted root directory bounding all `FilePath` reads. */
    readonly TrustedRootDir?: string;
    /** Initial pre-registered local assets. */
    readonly Assets?: readonly LocalAssetEntry[];
    /** Strict CSP header value emitted on `app://mj-shell` responses. */
    readonly ShellContentSecurityPolicy?: string;
    /** Restrictive CSP header value emitted on `app://mj-libs` responses. */
    readonly LibsContentSecurityPolicy?: string;
}

/** Error raised when an asset URL, path, or SRI digest fails desktop security checks. */
export class LocalAssetSecurityError extends Error {
    public readonly StatusCode: number;

    constructor(message: string, statusCode: number = DEFAULT_HTTP_STATUS_FORBIDDEN) {
        super(message);
        this.name = 'LocalAssetSecurityError';
        this.StatusCode = statusCode;
    }
}

/**
 * Resolves the filesystem path to `@memberjunction/ui-primitives-core/styles` inside the
 * workspace or installed `node_modules` tree without hardcoding relative paths.
 */
export function ResolveUiPrimitivesStylesDir(): string {
    const req = createRequire(import.meta.url);
    const tokensCssPath = req.resolve('@memberjunction/ui-primitives-core/tokens.css');
    return dirname(tokensCssPath);
}

/**
 * Loads `tokens.css` and `primitives.css` from `@memberjunction/ui-primitives-core` and
 * returns verified {@link LocalAssetEntry} descriptors with SHA-384 SRI digests.
 */
export async function CreateUiPrimitivesAssetEntries(
    stylesDir: string = ResolveUiPrimitivesStylesDir(),
    algorithm: SriAlgorithm = 'sha384'
): Promise<LocalAssetEntry[]> {
    const files: ReadonlyArray<{ RelativePath: string; FileName: string }> = [
        { RelativePath: 'ui/tokens.css', FileName: 'tokens.css' },
        { RelativePath: 'ui/primitives.css', FileName: 'primitives.css' },
    ];
    const entries: LocalAssetEntry[] = [];
    for (const file of files) {
        const fullPath = resolve(stylesDir, file.FileName);
        const bytes = new Uint8Array(await readFile(fullPath));
        const integrity = await ComputeSriDigest(bytes, algorithm);
        entries.push({
            RelativePath: file.RelativePath,
            ContentType: 'text/css; charset=utf-8',
            Integrity: integrity,
            Bytes: bytes,
            FilePath: fullPath,
        });
    }
    return entries;
}

/**
 * Resolves P7 desktop core runtime libraries (`React` 19, `ReactDOM` 19, `Babel Standalone`)
 * pinned deterministically against `app://mj-libs` with zero CDN URLs and empty fallbacks.
 */
export function GetDesktopCoreLibraryConfig(
    options: Omit<CoreLibraryHostOptions, 'assetBaseUrl'> & { AssetBaseUrl?: string } = {}
): ExternalLibraryConfig[] {
    const assetBaseUrl = options.AssetBaseUrl ?? DESKTOP_ASSET_BASE_URL;
    if (IsPublicCdnUrl(assetBaseUrl)) {
        throw new LocalAssetSecurityError(
            `Public CDN base "${assetBaseUrl}" is forbidden in DesktopApp offline P7 mode.`,
            DEFAULT_HTTP_STATUS_FORBIDDEN
        );
    }
    const libs = GetCoreRuntimeLibrariesForHost({
        reactVersion: options.reactVersion ?? '19',
        assetBaseUrl,
        debug: options.debug,
        pinnedVersions: options.pinnedVersions,
        integrityByLibraryId: options.integrityByLibraryId,
        includeDeprecatedAxios: options.includeDeprecatedAxios,
    });
    for (const lib of libs) {
        if (IsPublicCdnUrl(lib.cdnUrl) || (lib.fallbackCdnUrls && lib.fallbackCdnUrls.length > 0)) {
            throw new LocalAssetSecurityError(
                `Library "${lib.id}" resolved to a non-offline CDN URL (${lib.cdnUrl}).`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
    }
    return libs;
}

/**
 * Resolves a single approved P7 library asset path against `app://mj-libs`, rejecting
 * traversal attempts and public CDN URLs.
 */
export function ResolveDesktopAssetUrl(relativePath: string, assetBaseUrl: string = DESKTOP_ASSET_BASE_URL): string {
    if (IsPublicCdnUrl(relativePath) || /^https?:\/\//i.test(relativePath.trim())) {
        throw new LocalAssetSecurityError(
            `External network asset URL "${relativePath}" is disallowed in offline desktop mode.`,
            DEFAULT_HTTP_STATUS_FORBIDDEN
        );
    }
    return ResolveLibraryAssetUrl(relativePath, {
        assetBaseUrl,
        allowPublicCdn: false,
    });
}

/**
 * Handles Electron `app://` custom protocol requests offline with strict host validation,
 * path-traversal blocking, and fail-closed Gate G10 SRI digest verification.
 */
export class LocalAssetProtocolHandler {
    private readonly assetBaseUrl: string;
    private readonly defaultAssetHost: string;
    private readonly allowedHosts: ReadonlySet<string>;
    private readonly trustedRootDir?: string;
    private readonly directoryTrustedRoots = new Set<string>();
    private readonly shellContentSecurityPolicy: string;
    private readonly libsContentSecurityPolicy: string;
    private readonly pathOps: Pick<PlatformPath, 'isAbsolute' | 'relative' | 'resolve' | 'sep'>;
    private readonly assetsByHostAndPath = new Map<string, LocalAssetEntry>();

    constructor(
        options: LocalAssetProtocolOptions & {
            PathOps?: Pick<PlatformPath, 'isAbsolute' | 'relative' | 'resolve' | 'sep'>;
        } = {}
    ) {
        this.pathOps = options.PathOps ?? path;
        this.assetBaseUrl = options.AssetBaseUrl ?? DESKTOP_ASSET_BASE_URL;
        this.defaultAssetHost = extractDefaultHost(this.assetBaseUrl);
        const hosts = options.AllowedHosts ?? DEFAULT_ALLOWED_APP_HOSTS;
        this.allowedHosts = new Set(hosts.map((h) => h.trim().toLowerCase()).filter(Boolean));
        this.trustedRootDir = options.TrustedRootDir ? this.pathOps.resolve(options.TrustedRootDir) : undefined;
        this.shellContentSecurityPolicy =
            options.ShellContentSecurityPolicy ?? DEFAULT_SHELL_CONTENT_SECURITY_POLICY;
        this.libsContentSecurityPolicy =
            options.LibsContentSecurityPolicy ?? DEFAULT_LIBS_CONTENT_SECURITY_POLICY;
        if (options.Assets) {
            for (const entry of options.Assets) {
                this.RegisterAsset(entry);
            }
        }
    }

    /** Registers or updates a verified local asset entry after validating its host, path, and SRI token. */
    public RegisterAsset(entry: LocalAssetEntry): void {
        const sanitizedPath = SanitizeRelativeAssetPath(entry.RelativePath);
        ValidateSriHash(entry.Integrity, sanitizedPath);
        if (!entry.Bytes && !entry.FilePath) {
            throw new LocalAssetSecurityError(
                `Asset "${sanitizedPath}" must provide either in-memory Bytes or a FilePath.`,
                DEFAULT_HTTP_STATUS_BAD_REQUEST
            );
        }
        if (entry.FilePath) {
            this.assertPathInsideTrustedRoot(entry.FilePath);
        }
        const contentType = entry.ContentType || inferContentType(sanitizedPath);
        const host = this.resolveEntryHost(entry.Host, sanitizedPath, contentType);
        this.assetsByHostAndPath.set(formatHostPathKey(host, sanitizedPath), {
            ...entry,
            Host: host,
            RelativePath: sanitizedPath,
            ContentType: contentType,
        });
    }

    /** Convenience helper registering UTF-8 text content with computed SRI digest. */
    public async RegisterTextAsset(
        relativePath: string,
        content: string,
        contentType?: string,
        algorithm: SriAlgorithm = 'sha384',
        host?: string
    ): Promise<LocalAssetEntry> {
        const bytes = new TextEncoder().encode(content);
        const integrity = await ComputeSriDigest(bytes, algorithm);
        const entry: LocalAssetEntry = {
            RelativePath: relativePath,
            ...(host ? { Host: host } : {}),
            ContentType: contentType ?? inferContentType(relativePath),
            Integrity: integrity,
            Bytes: bytes,
        };
        this.RegisterAsset(entry);
        return entry;
    }

    /**
     * Recursively registers every compiled file under `rootDir` (for example the bundled Angular
     * renderer in `dist/renderer/`) with computed SHA-384 SRI digests backed by `FilePath` reads
     * so Electron serves the full desktop shell offline over `app://mj-shell` without pinning the
     * entire compiled bundle in main-process RAM.
     */
    public async RegisterDirectoryAssets(
        rootDir: string,
        options: {
            readonly Prefix?: string;
            readonly Algorithm?: SriAlgorithm;
            readonly Host?: string;
        } = {}
    ): Promise<number> {
        const resolvedRoot = this.pathOps.resolve(rootDir);
        if (this.trustedRootDir) {
            this.assertPathInsideTrustedRoot(resolvedRoot);
        }
        this.directoryTrustedRoots.add(resolvedRoot);

        const rawPrefix = options.Prefix ?? '';
        let prefixStart = 0;
        let prefixEnd = rawPrefix.length;
        while (prefixStart < prefixEnd && rawPrefix[prefixStart] === '/') {
            prefixStart++;
        }
        while (prefixEnd > prefixStart && rawPrefix[prefixEnd - 1] === '/') {
            prefixEnd--;
        }
        const prefix = rawPrefix.slice(prefixStart, prefixEnd);
        const algorithm = options.Algorithm ?? 'sha384';
        const targetHost = (options.Host ?? APP_SHELL_HOST).trim().toLowerCase();
        const files = await collectDirectoryFilesRecursive(resolvedRoot);
        let registeredCount = 0;

        for (const relativeFile of files) {
            const fullPath = join(resolvedRoot, relativeFile);
            const normalizedRel = relativeFile.split(path.sep).join('/');
            const assetPath = prefix ? `${prefix}/${normalizedRel}` : normalizedRel;
            const bytes = new Uint8Array(await readFile(fullPath));
            const integrity = await ComputeSriDigest(bytes, algorithm);
            this.RegisterAsset({
                RelativePath: assetPath,
                Host: targetHost,
                ContentType: inferContentType(assetPath),
                Integrity: integrity,
                FilePath: fullPath,
            });
            registeredCount += 1;
        }
        return registeredCount;
    }

    /** Registers this handler for the `app` scheme on the provided {@link ElectronProtocolHost}. */
    public AttachToProtocol(protocolHost: ElectronProtocolHost): void {
        protocolHost.Handle(APP_PROTOCOL_SCHEME, (request) => this.HandleRequest(request));
    }

    /** Resolves the full `app://` URL for a registered relative asset path. */
    public GetAssetUrl(relativePath: string): string {
        return ResolveDesktopAssetUrl(relativePath, this.assetBaseUrl);
    }

    /** Returns `true` when the normalized relative path is registered (optionally scoped to `host`). */
    public HasAsset(relativePath: string, host?: string): boolean {
        try {
            const sanitized = SanitizeRelativeAssetPath(relativePath);
            if (host) {
                return this.assetsByHostAndPath.has(formatHostPathKey(host.trim().toLowerCase(), sanitized));
            }
            for (const allowedHost of this.allowedHosts) {
                if (this.assetsByHostAndPath.has(formatHostPathKey(allowedHost, sanitized))) {
                    return true;
                }
            }
            return false;
        } catch {
            return false;
        }
    }

    /**
     * Handles a single `app://` protocol request, returning verified bytes or a fail-closed
     * 400/403/404 response. Never falls back to external CDNs or network requests.
     */
    public async HandleRequest(request: ElectronProtocolRequest): Promise<ElectronProtocolResponse> {
        try {
            const target = this.extractSafeRequestTarget(request.Url);
            const cspHeader = this.getCspForHost(target.Host);
            const entry = this.assetsByHostAndPath.get(formatHostPathKey(target.Host, target.RelativePath));
            if (!entry) {
                return buildErrorResponse(
                    DEFAULT_HTTP_STATUS_NOT_FOUND,
                    `Asset not found: ${target.RelativePath}`,
                    cspHeader
                );
            }

            const bytes = await this.loadAssetBytes(entry);
            await AssertLibraryAssetIntegrity(bytes, entry.Integrity, entry.RelativePath);

            const headers: Record<string, string> = {
                'Content-Type': entry.ContentType,
                'X-Content-Type-Options': 'nosniff',
                'Cache-Control': 'public, max-age=31536000, immutable',
                'X-MJ-SRI-Verified': entry.Integrity,
                'Content-Security-Policy': cspHeader,
            };

            return {
                StatusCode: DEFAULT_HTTP_STATUS_OK,
                Headers: headers,
                Body: bytes,
            };
        } catch (err) {
            if (err instanceof LocalAssetSecurityError) {
                return buildErrorResponse(err.StatusCode, err.message, this.libsContentSecurityPolicy);
            }
            const message = err instanceof Error ? err.message : 'Asset verification failed';
            return buildErrorResponse(DEFAULT_HTTP_STATUS_FORBIDDEN, message, this.libsContentSecurityPolicy);
        }
    }

    /**
     * Verifies a candidate buffer against a registered asset's expected SRI digest without
     * serving a response, useful for Gate G10 startup audits.
     */
    public async VerifyAssetBytes(relativePath: string, bytes: Uint8Array, host?: string): Promise<boolean> {
        const sanitizedPath = SanitizeRelativeAssetPath(relativePath);
        const entry = this.findRegisteredEntry(sanitizedPath, host);
        if (!entry) {
            return false;
        }
        const result = await VerifyLibraryAssetIntegrity(bytes, entry.Integrity);
        return result.verified;
    }

    private extractSafeRequestTarget(rawUrl: string): { readonly Host: string; readonly RelativePath: string } {
        if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
            throw new LocalAssetSecurityError('Empty protocol request URL.', DEFAULT_HTTP_STATUS_BAD_REQUEST);
        }
        const trimmed = rawUrl.trim();
        if (trimmed.includes('\\') || trimmed.includes('\0') || trimmed.includes('..') || /%2e/i.test(trimmed)) {
            throw new LocalAssetSecurityError(
                `Blocked path traversal sequence in protocol request "${trimmed}".`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }

        let parsed: URL;
        try {
            parsed = new URL(trimmed);
        } catch {
            throw new LocalAssetSecurityError(`Malformed app:// URL "${trimmed}".`, DEFAULT_HTTP_STATUS_BAD_REQUEST);
        }

        if (parsed.protocol !== `${APP_PROTOCOL_SCHEME}:`) {
            throw new LocalAssetSecurityError(
                `Disallowed protocol "${parsed.protocol}" in offline handler; expected "${APP_PROTOCOL_SCHEME}:".`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
        const host = parsed.hostname.toLowerCase();
        if (!this.allowedHosts.has(host)) {
            throw new LocalAssetSecurityError(
                `Disallowed app:// host "${parsed.hostname}".`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
        const disallowHash = host !== APP_SHELL_HOST;
        if (parsed.search || (disallowHash && parsed.hash) || parsed.username || parsed.password) {
            throw new LocalAssetSecurityError(
                `Protocol URL "${trimmed}" must not include query, fragment, or credential segments.`,
                DEFAULT_HTTP_STATUS_BAD_REQUEST
            );
        }

        const rawPath = decodeURIComponent(parsed.pathname).replace(/^\/+/, '');
        try {
            return {
                Host: host,
                RelativePath: SanitizeRelativeAssetPath(rawPath),
            };
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Invalid asset path';
            throw new LocalAssetSecurityError(msg, DEFAULT_HTTP_STATUS_FORBIDDEN);
        }
    }

    private async loadAssetBytes(entry: LocalAssetEntry): Promise<Uint8Array> {
        if (entry.Bytes) {
            return entry.Bytes;
        }
        if (entry.FilePath) {
            this.assertPathInsideTrustedRoot(entry.FilePath);
            return new Uint8Array(await readFile(entry.FilePath));
        }
        throw new LocalAssetSecurityError(
            `No readable source configured for asset "${entry.RelativePath}".`,
            DEFAULT_HTTP_STATUS_NOT_FOUND
        );
    }

    private assertPathInsideTrustedRoot(filePath: string): void {
        if (this.trustedRootDir) {
            if (!IsPathContainedInDirectory(this.trustedRootDir, filePath, this.pathOps, true)) {
                throw new LocalAssetSecurityError(
                    `Asset path "${filePath}" escapes trusted root "${this.trustedRootDir}".`,
                    DEFAULT_HTTP_STATUS_FORBIDDEN
                );
            }
            return;
        }
        if (this.directoryTrustedRoots.size > 0) {
            for (const dirRoot of this.directoryTrustedRoots) {
                if (IsPathContainedInDirectory(dirRoot, filePath, this.pathOps, true)) {
                    return;
                }
            }
            throw new LocalAssetSecurityError(
                `Asset path "${filePath}" escapes registered directory roots.`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
    }

    private resolveEntryHost(explicitHost: string | undefined, sanitizedPath: string, contentType: string): string {
        const normalizedExplicit = explicitHost?.trim().toLowerCase();
        const resolved = normalizedExplicit || (isHtmlDocument(sanitizedPath, contentType) ? APP_SHELL_HOST : this.defaultAssetHost);
        if (!this.allowedHosts.has(resolved)) {
            throw new LocalAssetSecurityError(
                `Disallowed app:// host "${resolved}" for asset "${sanitizedPath}".`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
        if (resolved === APP_LIBS_HOST && isHtmlDocument(sanitizedPath, contentType)) {
            throw new LocalAssetSecurityError(
                `HTML document "${sanitizedPath}" cannot be registered on static library host "${APP_LIBS_HOST}".`,
                DEFAULT_HTTP_STATUS_FORBIDDEN
            );
        }
        return resolved;
    }

    private findRegisteredEntry(sanitizedPath: string, host?: string): LocalAssetEntry | undefined {
        if (host) {
            return this.assetsByHostAndPath.get(formatHostPathKey(host.trim().toLowerCase(), sanitizedPath));
        }
        for (const allowedHost of this.allowedHosts) {
            const match = this.assetsByHostAndPath.get(formatHostPathKey(allowedHost, sanitizedPath));
            if (match) {
                return match;
            }
        }
        return undefined;
    }

    private getCspForHost(host: string): string {
        return host === APP_SHELL_HOST ? this.shellContentSecurityPolicy : this.libsContentSecurityPolicy;
    }
}

function formatHostPathKey(host: string, sanitizedPath: string): string {
    return `${host}:${sanitizedPath}`;
}

function extractDefaultHost(assetBaseUrl: string): string {
    try {
        return new URL(assetBaseUrl).hostname.toLowerCase() || APP_LIBS_HOST;
    } catch {
        return APP_LIBS_HOST;
    }
}

function isHtmlDocument(relativePath: string, contentType: string): boolean {
    return extname(relativePath).toLowerCase() === '.html' || contentType.toLowerCase().includes('text/html');
}

function inferContentType(relativePath: string): string {
    const ext = extname(relativePath).toLowerCase();
    return MIME_TYPES_BY_EXTENSION[ext] ?? 'application/octet-stream';
}

async function collectDirectoryFilesRecursive(rootDir: string, currentRelDir = ''): Promise<string[]> {
    const targetDir = currentRelDir ? join(rootDir, currentRelDir) : rootDir;
    const entries = await readdir(targetDir, { withFileTypes: true });
    const collected: string[] = [];
    for (const entry of entries) {
        const relPath = currentRelDir ? join(currentRelDir, entry.name) : entry.name;
        if (entry.isDirectory()) {
            collected.push(...(await collectDirectoryFilesRecursive(rootDir, relPath)));
        } else if (entry.isFile()) {
            collected.push(relPath);
        }
    }
    return collected;
}

function buildErrorResponse(statusCode: number, message: string, contentSecurityPolicy?: string): ElectronProtocolResponse {
    const headers: Record<string, string> = {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
    };
    if (contentSecurityPolicy) {
        headers['Content-Security-Policy'] = contentSecurityPolicy;
    }
    return {
        StatusCode: statusCode,
        Headers: headers,
        Body: new TextEncoder().encode(message),
    };
}
