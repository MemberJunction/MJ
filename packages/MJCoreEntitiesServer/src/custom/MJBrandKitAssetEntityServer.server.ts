import dns from 'node:dns/promises';
import https from 'node:https';
import { BaseEntity, ValidationErrorInfo, ValidationErrorType, ValidationResult } from '@memberjunction/core';
import { IsPrivateOrLoopbackIpAddress, MJBrandKitAssetEntity } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import type { DnsLookupAllFn, ResolvedDnsRecord } from './safeOAuthFetch';

/** Maximum permitted external brand asset size (5 MiB). */
export const MAX_BRAND_EXTERNAL_IMAGE_BYTES = 5 * 1024 * 1024;
/** Default network timeout for external brand image probes (10s). */
const DEFAULT_IMAGE_PROBE_TIMEOUT_MS = 10_000;
const HTTPS_PORT = 443;

const ALLOWED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
    'image/png',
    'image/jpeg',
    'image/jpg',
    'image/webp',
    'image/gif',
    'image/svg+xml',
    'image/avif',
    'image/x-icon',
    'image/vnd.microsoft.icon',
]);

export interface ExternalImageValidationOptions {
    /** Optional DNS resolver seam for unit tests. */
    readonly DnsLookupFn?: DnsLookupAllFn;
    /** Optional fetch seam for unit tests (when omitted, uses DNS-pinned `node:https` blocking redirects). */
    readonly FetchFn?: typeof fetch;
    readonly TimeoutMs?: number;
    /** When true, also returns the verified raw image bytes (used for copy-on-publish). */
    readonly ReturnBytes?: boolean;
}

export interface ExternalImageValidationResult {
    readonly Valid: boolean;
    readonly NormalizedUrl?: string;
    readonly ContentType?: string;
    readonly IsSvg?: boolean;
    readonly Warnings: string[];
    readonly ErrorMessage?: string;
    readonly Bytes?: Buffer;
}

async function defaultDnsLookup(hostname: string): Promise<ReadonlyArray<ResolvedDnsRecord>> {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    return records.map((r) => ({
        address: r.address,
        family: r.family === 6 ? 6 : 4,
    }));
}

/**
 * Performs synchronous syntax & SSRF pre-validation on an external Brand Kit image URL.
 * Rejects non-HTTPS schemes, userinfo credentials, non-443 ports, localhost, and private/loopback IPs.
 * Normalizes the URL scheme to lowercase `'https://'` for PostgreSQL case-sensitive CHECK parity.
 */
export function ValidateBrandExternalUrlSyntax(
    rawUrl: string | null | undefined,
): { Valid: true; NormalizedUrl: string; Hostname: string } | { Valid: false; ErrorMessage: string } {
    if (!rawUrl || typeof rawUrl !== 'string' || !rawUrl.trim()) {
        return { Valid: false, ErrorMessage: 'ExternalURL must be a non-empty HTTPS URL.' };
    }
    const trimmed = rawUrl.trim();
    if (trimmed.length > 2000) {
        return { Valid: false, ErrorMessage: 'ExternalURL exceeds maximum length of 2000 characters.' };
    }

    let parsed: URL;
    try {
        parsed = new URL(trimmed);
    } catch {
        return { Valid: false, ErrorMessage: 'ExternalURL is not a valid URL.' };
    }

    if (parsed.protocol !== 'https:') {
        return { Valid: false, ErrorMessage: 'ExternalURL must use the https:// scheme.' };
    }
    if (parsed.username || parsed.password) {
        return { Valid: false, ErrorMessage: 'ExternalURL must not contain embedded username or password credentials.' };
    }
    if (parsed.port && parsed.port !== '443') {
        return { Valid: false, ErrorMessage: 'ExternalURL must use the standard HTTPS port (443).' };
    }

    const cleanHost =
        parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
            ? parsed.hostname.slice(1, -1)
            : parsed.hostname;
    const lowerHost = cleanHost.toLowerCase();

    if (
        !lowerHost ||
        lowerHost === 'localhost' ||
        lowerHost.endsWith('.localhost') ||
        lowerHost.endsWith('.local') ||
        lowerHost.endsWith('.internal') ||
        IsPrivateOrLoopbackIpAddress(cleanHost)
    ) {
        return {
            Valid: false,
            ErrorMessage: `ExternalURL host '${parsed.hostname}' is blocked because it targets localhost or a private/internal network address.`,
        };
    }

    // Ensure lowercase scheme (URL.prototype.toString() normalizes protocol & host to lowercase).
    return {
        Valid: true,
        NormalizedUrl: parsed.toString(),
        Hostname: cleanHost,
    };
}

/**
 * Inspects initial magic bytes to verify the fetched payload is genuinely an image matching
 * allowed formats (PNG, JPEG, WebP, GIF, ICO, AVIF, or SVG).
 */
export function DetectImageMagicType(bytes: Buffer): string | null {
    if (bytes.length < 4) {
        return null;
    }
    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes.length >= 8 &&
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4e &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0d &&
        bytes[5] === 0x0a &&
        bytes[6] === 0x1a &&
        bytes[7] === 0x0a
    ) {
        return 'image/png';
    }
    // JPEG: FF D8 FF
    if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
        return 'image/jpeg';
    }
    // GIF: GIF87a or GIF89a
    if (
        bytes.length >= 6 &&
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
    ) {
        return 'image/gif';
    }
    // WebP: RIFF....WEBP
    if (
        bytes.length >= 12 &&
        bytes.subarray(0, 4).toString('ascii') === 'RIFF' &&
        bytes.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
        return 'image/webp';
    }
    // ICO: 00 00 01 00
    if (bytes[0] === 0x00 && bytes[1] === 0x00 && bytes[2] === 0x01 && bytes[3] === 0x00) {
        return 'image/x-icon';
    }
    // AVIF: ....ftypavif / ftypavis
    if (
        bytes.length >= 12 &&
        bytes.subarray(4, 8).toString('ascii') === 'ftyp' &&
        (bytes.subarray(8, 12).toString('ascii') === 'avif' || bytes.subarray(8, 12).toString('ascii') === 'avis')
    ) {
        return 'image/avif';
    }
    // SVG: leading whitespace/BOM/XML decl/comments followed by <svg (linear O(n) scan, zero regex)
    const head = bytes.subarray(0, Math.min(bytes.length, 512)).toString('utf8');
    if (isSvgHeader(head)) {
        return 'image/svg+xml';
    }
    return null;
}

function isAsciiWhitespace(code: number): boolean {
    return code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d || code === 0x0c;
}

/**
 * Linear O(n) check for an SVG document header (optional UTF-8 BOM, whitespace,
 * optional `<?xml ...>` declaration, and zero or more `<!-- ... -->` comments followed by `<svg`).
 */
function isSvgHeader(head: string): boolean {
    const len = head.length;
    let pos = 0;

    if (pos < len && head.charCodeAt(pos) === 0xfeff) {
        pos++;
    }

    const skipWs = (): void => {
        while (pos < len && isAsciiWhitespace(head.charCodeAt(pos))) {
            pos++;
        }
    };

    skipWs();

    if (head.slice(pos, pos + 5).toLowerCase() === '<?xml') {
        const xmlEnd = head.indexOf('>', pos + 5);
        if (xmlEnd === -1) {
            return false;
        }
        pos = xmlEnd + 1;
        skipWs();
    }

    while (head.startsWith('<!--', pos)) {
        const commentEnd = head.indexOf('-->', pos + 4);
        if (commentEnd === -1) {
            return false;
        }
        pos = commentEnd + 3;
        skipWs();
    }

    if (head.slice(pos, pos + 4).toLowerCase() !== '<svg' || pos + 4 >= len) {
        return false;
    }
    const nextCode = head.charCodeAt(pos + 4);
    return isAsciiWhitespace(nextCode) || nextCode === 0x3e /* '>' */ || nextCode === 0x2f /* '/' */;
}

/**
 * Validates and fetches an external Brand Kit image URL with full SSRF protection:
 * 1. Syntax + HTTPS-only + port-443 + no-userinfo + no-private-IP check.
 * 2. Up-front DNS resolution rejecting any private, loopback, link-local, metadata, or reserved IP.
 * 3. DNS-pinned `node:https` socket request blocking all HTTP 3xx redirects and enforcing a 5 MiB cap.
 * 4. Content-Type allowlist + magic-byte verification (flags SVG with email compatibility warning).
 */
export async function ValidateAndFetchExternalBrandImage(
    rawUrl: string,
    options?: ExternalImageValidationOptions,
): Promise<ExternalImageValidationResult> {
    const warnings: string[] = [];
    const syntax = ValidateBrandExternalUrlSyntax(rawUrl);
    if (syntax.Valid === false) {
        return { Valid: false, Warnings: warnings, ErrorMessage: syntax.ErrorMessage };
    }

    // Always verify DNS against private/loopback/metadata ranges — even when a test FetchFn is supplied.
    let resolved: ReadonlyArray<ResolvedDnsRecord> = [];
    try {
        const lookupFn = options?.DnsLookupFn ?? defaultDnsLookup;
        resolved = await lookupFn(syntax.Hostname);
    } catch (err) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: `ExternalURL DNS lookup failed for '${syntax.Hostname}': ${err instanceof Error ? err.message : String(err)}`,
        };
    }
    if (!resolved || resolved.length === 0) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: `ExternalURL DNS lookup for '${syntax.Hostname}' returned no IP addresses.`,
        };
    }
    for (const entry of resolved) {
        if (IsPrivateOrLoopbackIpAddress(entry.address)) {
            return {
                Valid: false,
                Warnings: warnings,
                ErrorMessage: `ExternalURL '${syntax.Hostname}' resolved to private or loopback IP '${entry.address}' and is blocked for security.`,
            };
        }
    }

    let status: number;
    let contentTypeHeader: string;
    let bytes: Buffer;

    try {
        if (options?.FetchFn) {
            const response = await options.FetchFn(syntax.NormalizedUrl, {
                method: 'GET',
                redirect: 'error',
                headers: { Accept: 'image/*,*/*;q=0.5' },
            });
            status = response.status;
            if (status >= 300 && status < 400) {
                return {
                    Valid: false,
                    Warnings: warnings,
                    ErrorMessage: `ExternalURL redirects are blocked for security (received HTTP ${status}).`,
                };
            }
            contentTypeHeader = response.headers.get('content-type') ?? '';
            const buf = Buffer.from(await response.arrayBuffer());
            if (buf.length > MAX_BRAND_EXTERNAL_IMAGE_BYTES) {
                return {
                    Valid: false,
                    Warnings: warnings,
                    ErrorMessage: `ExternalURL image exceeds maximum allowed size (${MAX_BRAND_EXTERNAL_IMAGE_BYTES} bytes).`,
                };
            }
            bytes = buf;
        } else {
            const fetched = await fetchPinnedHttpsImage(
                new URL(syntax.NormalizedUrl),
                syntax.Hostname,
                resolved,
                options?.TimeoutMs ?? DEFAULT_IMAGE_PROBE_TIMEOUT_MS,
            );
            status = fetched.Status;
            contentTypeHeader = fetched.ContentType;
            bytes = fetched.Bytes;
        }
    } catch (err) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: `ExternalURL fetch failed: ${err instanceof Error ? err.message : String(err)}`,
        };
    }

    if (status < 200 || status >= 300) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: `ExternalURL must be publicly reachable without authentication (received HTTP ${status}).`,
        };
    }

    const normalizedMime = contentTypeHeader.split(';')[0]?.trim().toLowerCase() ?? '';
    const detectedMagic = DetectImageMagicType(bytes);
    if (!detectedMagic) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: 'ExternalURL response payload is not a supported image format (PNG, JPEG, WebP, GIF, ICO, AVIF, or SVG).',
        };
    }
    if (normalizedMime && !ALLOWED_IMAGE_MIME_TYPES.has(normalizedMime)) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage: `ExternalURL returned disallowed Content-Type '${normalizedMime}'. Expected an image MIME type.`,
        };
    }

    const isSvg = detectedMagic === 'image/svg+xml' || normalizedMime === 'image/svg+xml';
    if (isSvg && options?.ReturnBytes) {
        return {
            Valid: false,
            Warnings: warnings,
            ErrorMessage:
                'Copy-on-publish refuses raw SVG files to prevent stored XSS on the application origin. Provide a raster image (PNG, WebP, JPEG, GIF, or AVIF).',
        };
    }
    if (isSvg) {
        warnings.push(
            'SVG images are not reliably supported by major email clients (Outlook, Gmail). Prefer PNG or WebP for Brand Kit logos used in email notifications.',
        );
    }

    return {
        Valid: true,
        NormalizedUrl: syntax.NormalizedUrl,
        ContentType: detectedMagic,
        IsSvg: isSvg,
        Warnings: warnings,
        ...(options?.ReturnBytes ? { Bytes: bytes } : {}),
    };
}

function fetchPinnedHttpsImage(
    parsed: URL,
    cleanHost: string,
    resolved: ReadonlyArray<ResolvedDnsRecord>,
    timeoutMs: number,
): Promise<{ Status: number; ContentType: string; Bytes: Buffer }> {
    return new Promise((resolve, reject) => {
        let settled = false;
        let overallTimer: ReturnType<typeof setTimeout> | null = null;
        const cleanup = () => {
            if (overallTimer !== null) {
                clearTimeout(overallTimer);
                overallTimer = null;
            }
        };
        const fail = (err: Error) => {
            if (!settled) {
                settled = true;
                cleanup();
                reject(err);
            }
        };

        const req = https.request(
            {
                protocol: 'https:',
                hostname: cleanHost,
                port: HTTPS_PORT,
                path: `${parsed.pathname}${parsed.search}`,
                method: 'GET',
                headers: { Accept: 'image/*,*/*;q=0.5' },
                rejectUnauthorized: true,
                lookup: (_hostname, lookupOpts, callback) => {
                    if (typeof lookupOpts === 'object' && lookupOpts !== null && 'all' in lookupOpts && lookupOpts.all) {
                        callback(
                            null,
                            resolved.map((r) => ({ address: r.address, family: r.family })),
                        );
                        return;
                    }
                    callback(null, resolved[0].address, resolved[0].family);
                },
            },
            (res) => {
                const status = res.statusCode ?? 0;
                if (status >= 300 && status < 400) {
                    res.destroy();
                    req.destroy();
                    fail(new Error(`ExternalURL redirects are blocked for security (received HTTP ${status}).`));
                    return;
                }
                const chunks: Buffer[] = [];
                let totalBytes = 0;
                res.on('data', (chunk: Buffer) => {
                    totalBytes += chunk.length;
                    if (totalBytes > MAX_BRAND_EXTERNAL_IMAGE_BYTES) {
                        res.destroy();
                        req.destroy();
                        fail(new Error(`ExternalURL image exceeds maximum allowed size (${MAX_BRAND_EXTERNAL_IMAGE_BYTES} bytes).`));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => {
                    if (settled) return;
                    settled = true;
                    cleanup();
                    const rawCt = res.headers['content-type'];
                    const contentType = Array.isArray(rawCt) ? (rawCt[0] ?? '') : (rawCt ?? '');
                    resolve({
                        Status: status,
                        ContentType: contentType,
                        Bytes: Buffer.concat(chunks),
                    });
                });
                res.on('error', (err) => fail(err));
            },
        );

        // Enforce a hard total wall-clock deadline (not just idle socket timeout) to defeat slow-drip DoS.
        overallTimer = setTimeout(() => {
            req.destroy();
            fail(new Error(`ExternalURL fetch exceeded total deadline of ${timeoutMs}ms.`));
        }, timeoutMs);
        req.setTimeout(timeoutMs, () => {
            req.destroy();
            fail(new Error(`ExternalURL fetch timed out after ${timeoutMs}ms.`));
        });
        req.on('error', (err) => fail(err));
        req.end();
    });
}

/**
 * Server-side entity subclass for `MJ: Brand Kit Assets` enforcing:
 * 1. At least one of `FileID` or `ExternalURL` must be populated.
 * 2. When `ExternalURL` is set/modified, validates HTTPS syntax, blocks SSRF/internal IPs via
 *    DNS pinning, blocks redirects, verifies public image Content-Type + magic bytes, and normalizes
 *    the URL scheme to lowercase `'https://'` for PostgreSQL CHECK parity.
 */
@RegisterClass(BaseEntity, 'MJ: Brand Kit Assets')
export class MJBrandKitAssetEntityServer extends MJBrandKitAssetEntity {
    /** @internal Test-only validator override (ignored outside test environments). */
    private static _testValidatorOverride?: (url: string) => Promise<ExternalImageValidationResult>;

    /** @internal Registers a validator seam strictly in test environments (`NODE_ENV=test` / `VITEST=true`). */
    public static SetExternalImageValidatorForTest(
        fn: ((url: string) => Promise<ExternalImageValidationResult>) | undefined,
    ): void {
        if (process.env.NODE_ENV !== 'test' && process.env.VITEST !== 'true') {
            throw new Error('SetExternalImageValidatorForTest is permitted only in test environments.');
        }
        MJBrandKitAssetEntityServer._testValidatorOverride = fn;
    }

    public override get DefaultSkipAsyncValidation(): boolean {
        return false;
    }

    public override Validate(): ValidationResult {
        const result = super.Validate();
        const hasFile = Boolean(this.FileID && this.FileID.trim());
        const hasExternalUrl = Boolean(this.ExternalURL && this.ExternalURL.trim());

        if (!hasFile && !hasExternalUrl) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ExternalURL',
                    'A Brand Kit Asset must specify either a FileID or a public HTTPS ExternalURL.',
                    this.ExternalURL,
                    ValidationErrorType.Failure,
                ),
            );
        }

        if (hasExternalUrl) {
            const syntax = ValidateBrandExternalUrlSyntax(this.ExternalURL);
            if (syntax.Valid === false) {
                result.Errors.push(
                    new ValidationErrorInfo(
                        'ExternalURL',
                        syntax.ErrorMessage,
                        this.ExternalURL,
                        ValidationErrorType.Failure,
                    ),
                );
            } else if (this.ExternalURL !== syntax.NormalizedUrl) {
                this.ExternalURL = syntax.NormalizedUrl;
            }
        }

        result.Success = result.Success && result.Errors.length === 0;
        return result;
    }

    public override async ValidateAsync(): Promise<ValidationResult> {
        const result = await super.ValidateAsync();
        if (!result.Success) {
            return result;
        }

        const externalUrl = this.ExternalURL?.trim();
        if (!externalUrl) {
            return result;
        }

        const urlDirty = !this.IsSaved || (this.GetFieldByName('ExternalURL')?.Dirty ?? false);
        if (!urlDirty) {
            return result;
        }

        const isTestEnv = process.env.NODE_ENV === 'test' || process.env.VITEST === 'true';
        const probe =
            isTestEnv && MJBrandKitAssetEntityServer._testValidatorOverride
                ? await MJBrandKitAssetEntityServer._testValidatorOverride(externalUrl)
                : await ValidateAndFetchExternalBrandImage(externalUrl);

        if (!probe.Valid) {
            result.Errors.push(
                new ValidationErrorInfo(
                    'ExternalURL',
                    probe.ErrorMessage ?? 'ExternalURL failed image/SSRF validation.',
                    this.ExternalURL,
                    ValidationErrorType.Failure,
                ),
            );
            result.Success = false;
            return result;
        }

        if (probe.NormalizedUrl && this.ExternalURL !== probe.NormalizedUrl) {
            this.ExternalURL = probe.NormalizedUrl;
        }
        for (const warning of probe.Warnings) {
            result.Errors.push(
                new ValidationErrorInfo('ExternalURL', warning, this.ExternalURL, ValidationErrorType.Warning),
            );
        }

        return result;
    }
}
