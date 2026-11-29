import { promises as dns } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import { isIP } from 'node:net';
import { AssertPublicUrl, IsBlockedIPAddress, SSRFError } from '@memberjunction/network-utils';

const MAX_SANDBOX_REDIRECTS = 5; // Cap HTTP redirect hops to prevent redirect loops and match SafeFetch defaults
/**
 * Maximum HTTP response body size buffered from a sandboxed `fetch()` call (5 MiB).
 * Prevents untrusted remote servers from exhausting host memory via unbounded response streams.
 */
export const MAX_SANDBOX_RESPONSE_BYTES = 5 * 1024 * 1024;

const PRIVATE_HOSTNAME_SUFFIXES: readonly string[] = [
    '.localhost',
    '.localdomain',
    '.internal',
    '.local',
    '.lan',
    '.corp',
    '.home',
    '.home.arpa',
    '.intranet',
    '.private',
    '.svc'
];

const BLOCKED_EXACT_HOSTNAMES = new Set<string>([
    'localhost',
    'metadata.google.internal',
    'metadata.goog',
    'host.docker.internal',
    'gateway.docker.internal'
]);

const REDIRECT_STATUS_CODES = new Set<number>([301, 302, 303, 307, 308]);
const METHOD_DOWNGRADE_REDIRECT_CODES = new Set<number>([301, 302, 303]);

const SENSITIVE_REDIRECT_HEADERS: readonly string[] = [
    'authorization',
    'cookie',
    'proxy-authorization',
    'x-api-key'
];

const BODY_HEADERS: readonly string[] = [
    'content-length',
    'content-type',
    'content-encoding',
    'transfer-encoding'
];

/**
 * Options controlling host-mediated `fetch()` execution for sandboxed code.
 */
export interface SandboxFetchOptions {
    /** Execution timeout in milliseconds applied to each request hop. */
    TimeoutMs: number;
    /** Optional destination host allowlist (exact hostnames or `*.domain` wildcards). */
    AllowedNetworkHosts?: readonly string[];
    /**
     * When `true`, refuses all outbound requests unless `AllowedNetworkHosts` contains at least
     * one non-empty entry.
     */
    RequireAllowlist?: boolean;
    /** Maximum response body size in bytes (defaults to {@link MAX_SANDBOX_RESPONSE_BYTES}). */
    MaxResponseBytes?: number;
    /** Optional fetch implementation override for deterministic testing. */
    FetchImpl?: typeof globalThis.fetch;
    /** Optional URL/DNS SSRF validator override for deterministic testing. */
    AssertPublicUrlImpl?: typeof AssertPublicUrl;
}

/**
 * Serialized HTTP response envelope returned across the isolate boundary.
 */
export interface SandboxFetchResponse {
    Ok: boolean;
    Status: number;
    StatusText: string;
    Headers: Record<string, string>;
    BodyText: string;
}

interface CheckedAddress {
    address: string;
    family: 4 | 6;
}

function normalizeHostname(hostname: string): string {
    return hostname.trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
}

/**
 * Checks whether a hostname targets localhost, a dotless internal host, a private/internal
 * DNS suffix (e.g. `.internal`, `.local`, `.svc`), or a blocked private/reserved IP literal.
 */
export function IsBlockedSandboxHostname(hostname: string): boolean {
    const normalized = normalizeHostname(hostname);
    if (!normalized) {
        return true;
    }

    // IP literals (v4 or v6) are checked directly against private/reserved CIDR ranges.
    if (normalized.includes(':') || /^\d+\.\d+\.\d+\.\d+$/.test(normalized)) {
        return IsBlockedIPAddress(normalized);
    }

    if (BLOCKED_EXACT_HOSTNAMES.has(normalized)) {
        return true;
    }

    if (!normalized.includes('.')) {
        return true;
    }

    return PRIVATE_HOSTNAME_SUFFIXES.some((suffix) => normalized.endsWith(suffix));
}

function matchesAllowedNetworkHost(hostname: string, allowlist: readonly string[]): boolean {
    const normalized = normalizeHostname(hostname);
    for (const rawPattern of allowlist) {
        const pattern = normalizeHostname(rawPattern);
        if (!pattern) {
            continue;
        }
        if (pattern === '*') {
            return true;
        }
        if (pattern.startsWith('*.')) {
            const suffix = pattern.slice(1);
            const bareDomain = pattern.slice(2);
            if (normalized === bareDomain || normalized.endsWith(suffix)) {
                return true;
            }
            continue;
        }
        if (normalized === pattern) {
            return true;
        }
    }
    return false;
}

/**
 * Validates that a sandbox `fetch()` URL uses `http(s)`, does not target internal/private
 * hostnames or IP ranges (including DNS-resolved addresses), and satisfies any allowlist.
 */
export async function ValidateSandboxFetchUrl(
    rawUrl: string,
    allowedNetworkHosts?: readonly string[],
    assertPublicUrlImpl: typeof AssertPublicUrl = AssertPublicUrl,
    requireAllowlist = false
): Promise<URL> {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error(`Security Error: Invalid URL '${rawUrl}'`);
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        throw new Error(`Security Error: Unsupported URL scheme '${parsed.protocol}' — only http and https are allowed`);
    }

    if (IsBlockedSandboxHostname(parsed.hostname)) {
        throw new Error(`Security Error: Destination host '${parsed.hostname}' is blocked for sandboxed network access`);
    }

    const effectiveAllowlist = (allowedNetworkHosts ?? []).filter((h) => h.trim().length > 0);
    if (requireAllowlist && effectiveAllowlist.length === 0) {
        throw new Error('Security Error: Outbound network access requires a non-empty allowedNetworkHosts allowlist');
    }

    if (effectiveAllowlist.length > 0) {
        if (!matchesAllowedNetworkHost(parsed.hostname, effectiveAllowlist)) {
            throw new Error(`Security Error: Destination host '${parsed.hostname}' is not in the allowed network hosts list`);
        }
    }

    try {
        return await assertPublicUrlImpl(parsed.href);
    } catch (err) {
        if (err instanceof SSRFError) {
            throw new Error(`Security Error: ${err.message}`);
        }
        const message = err instanceof Error ? err.message : String(err);
        if (message.startsWith('Security Error:')) {
            throw new Error(message);
        }
        throw new Error(`Security Error: ${message}`);
    }
}

async function resolveAndVerifyPublicAddress(hostname: string): Promise<CheckedAddress> {
    const bareHost = hostname.replace(/^\[|\]$/g, '');
    const literalFamily = isIP(bareHost);
    if (literalFamily === 4 || literalFamily === 6) {
        if (IsBlockedIPAddress(bareHost)) {
            throw new Error('Security Error: URL resolves to a private or reserved address and was blocked');
        }
        return { address: bareHost, family: literalFamily };
    }

    const records = await dns.lookup(bareHost, { all: true });
    if (records.length === 0) {
        throw new Error(`Security Error: Hostname '${bareHost}' did not resolve to any address`);
    }
    for (const record of records) {
        if (IsBlockedIPAddress(record.address)) {
            throw new Error('Security Error: URL resolves to a private or reserved address and was blocked');
        }
    }
    const chosen = records[0];
    return {
        address: chosen.address,
        family: chosen.family === 6 ? 6 : 4
    };
}

function copyResponseHeaders(headers: Headers): Record<string, string> {
    const copied: Record<string, string> = {};
    headers.forEach((value, key) => {
        copied[key] = value;
    });
    return copied;
}

function stripHeaders(headersInit: RequestInit['headers'], namesToRemove: readonly string[]): Headers | undefined {
    if (!headersInit) {
        return undefined;
    }
    const headers = new Headers(headersInit);
    for (const headerName of namesToRemove) {
        headers.delete(headerName);
    }
    return headers;
}

async function readResponseTextCapped(response: Response, maxBytes: number): Promise<string> {
    const contentLengthHeader = response.headers.get('content-length');
    if (contentLengthHeader) {
        const declaredBytes = Number(contentLengthHeader);
        if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
            void response.body?.cancel();
            throw new Error(`Security Error: Response body exceeds maximum allowed size of ${maxBytes} bytes`);
        }
    }

    if (!response.body) {
        const text = await response.text();
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
            throw new Error(`Security Error: Response body exceeds maximum allowed size of ${maxBytes} bytes`);
        }
        return text;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
        while (true) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            if (value) {
                totalBytes += value.byteLength;
                if (totalBytes > maxBytes) {
                    await reader.cancel();
                    throw new Error(`Security Error: Response body exceeds maximum allowed size of ${maxBytes} bytes`);
                }
                chunks.push(value);
            }
        }
    } finally {
        reader.releaseLock();
    }

    return Buffer.concat(chunks, totalBytes).toString('utf8');
}

/**
 * Executes a single HTTP(S) hop pinned directly to the validated IP address via Node's native
 * `http`/`https` `lookup` hook, eliminating the TOCTOU DNS-rebinding window while preserving
 * TLS SNI and certificate hostname verification.
 */
async function executePinnedNodeRequest(
    url: URL,
    checked: CheckedAddress,
    method: string | undefined,
    headersInit: RequestInit['headers'],
    body: RequestInit['body'],
    timeoutMs: number,
    maxBytes: number
): Promise<{ status: number; statusText: string; headers: Headers; bodyText: string; isRedirect: boolean }> {
    const transport = url.protocol === 'https:' ? https : http;
    const rawHeaders: Record<string, string> = {};
    if (headersInit) {
        new Headers(headersInit).forEach((value, key) => {
            rawHeaders[key] = value;
        });
    }
    if (!Object.keys(rawHeaders).some((k) => k.toLowerCase() === 'host')) {
        rawHeaders['Host'] = url.host;
    }

    let bodyBuffer: Buffer | undefined;
    if (body != null) {
        if (typeof body === 'string') {
            bodyBuffer = Buffer.from(body, 'utf8');
        } else if (body instanceof Uint8Array) {
            bodyBuffer = Buffer.from(body);
        } else if (body instanceof ArrayBuffer) {
            bodyBuffer = Buffer.from(body);
        } else {
            bodyBuffer = Buffer.from(String(body), 'utf8');
        }
    }

    return new Promise((resolve, reject) => {
        const reqOptions: https.RequestOptions = {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port ? Number(url.port) : url.protocol === 'https:' ? 443 : 80,
            path: `${url.pathname}${url.search}`,
            method: method || 'GET',
            headers: rawHeaders,
            timeout: timeoutMs,
            servername: url.protocol === 'https:' ? url.hostname : undefined,
            lookup: (_host, opts, cb) => {
                if (typeof opts === 'object' && opts !== null && opts.all) {
                    cb(null, [{ address: checked.address, family: checked.family }]);
                } else {
                    cb(null, checked.address, checked.family);
                }
            }
        };

        const req = transport.request(reqOptions, (res) => {
            const status = res.statusCode ?? 0;
            const statusText = res.statusMessage ?? '';
            const headers = new Headers();
            for (const [k, v] of Object.entries(res.headers)) {
                if (Array.isArray(v)) {
                    headers.set(k, v.join(', '));
                } else if (v !== undefined) {
                    headers.set(k, v);
                }
            }

            const location = headers.get('location');
            if (REDIRECT_STATUS_CODES.has(status) && location) {
                res.resume();
                resolve({ status, statusText, headers, bodyText: '', isRedirect: true });
                return;
            }

            const declaredLength = Number(headers.get('content-length'));
            if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
                res.destroy();
                reject(new Error(`Security Error: Response body exceeds maximum allowed size of ${maxBytes} bytes`));
                return;
            }

            const chunks: Buffer[] = [];
            let totalBytes = 0;
            res.on('data', (chunk: Buffer) => {
                totalBytes += chunk.byteLength;
                if (totalBytes > maxBytes) {
                    res.destroy();
                    reject(new Error(`Security Error: Response body exceeds maximum allowed size of ${maxBytes} bytes`));
                    return;
                }
                chunks.push(chunk);
            });
            res.on('end', () => {
                resolve({
                    status,
                    statusText,
                    headers,
                    bodyText: Buffer.concat(chunks, totalBytes).toString('utf8'),
                    isRedirect: false
                });
            });
            res.on('error', reject);
        });

        req.on('timeout', () => {
            req.destroy(new Error(`Request timed out after ${timeoutMs}ms`));
        });
        req.on('error', reject);

        if (bodyBuffer) {
            req.write(bodyBuffer);
        }
        req.end();
    });
}

/**
 * Executes a host-mediated `fetch()` for sandboxed code with SSRF validation, DNS-pinned
 * connection handling, internal hostname blocking, optional/required host allowlisting,
 * capped response size, and manual per-hop redirect validation.
 */
export async function ExecuteSandboxFetch(
    rawUrl: string,
    init: RequestInit | undefined,
    options: SandboxFetchOptions
): Promise<SandboxFetchResponse> {
    const assertPublicUrlImpl = options.AssertPublicUrlImpl ?? AssertPublicUrl;
    const maxBytes = options.MaxResponseBytes ?? MAX_SANDBOX_RESPONSE_BYTES;

    let currentUrl = rawUrl;
    let redirectCount = 0;
    let originalOrigin: string | null = null;
    let currentMethod = init?.method;
    let currentHeaders = init?.headers;
    let currentBody = init?.body;

    while (true) {
        const validated = await ValidateSandboxFetchUrl(
            currentUrl,
            options.AllowedNetworkHosts,
            assertPublicUrlImpl,
            options.RequireAllowlist === true
        );
        originalOrigin ??= validated.origin;
        const isCrossOrigin = validated.origin !== originalOrigin;
        if (isCrossOrigin) {
            currentHeaders = stripHeaders(currentHeaders, SENSITIVE_REDIRECT_HEADERS);
        }

        let status: number;
        let statusText: string;
        let headers: Headers;
        let bodyText: string;
        let isRedirect: boolean;

        if (options.FetchImpl) {
            const response = await options.FetchImpl(validated.href, {
                method: currentMethod,
                headers: currentHeaders,
                body: currentBody,
                redirect: 'manual',
                signal: AbortSignal.timeout(options.TimeoutMs)
            });
            status = response.status;
            statusText = response.statusText;
            headers = response.headers;
            isRedirect = REDIRECT_STATUS_CODES.has(status) && Boolean(headers.get('location'));
            if (isRedirect) {
                void response.body?.cancel();
                bodyText = '';
            } else {
                bodyText = await readResponseTextCapped(response, maxBytes);
            }
        } else {
            const checkedAddress = await resolveAndVerifyPublicAddress(validated.hostname);
            const hopResult = await executePinnedNodeRequest(
                validated,
                checkedAddress,
                currentMethod,
                currentHeaders,
                currentBody,
                options.TimeoutMs,
                maxBytes
            );
            status = hopResult.status;
            statusText = hopResult.statusText;
            headers = hopResult.headers;
            bodyText = hopResult.bodyText;
            isRedirect = hopResult.isRedirect;
        }

        const location = headers.get('location');
        if (!isRedirect || !location) {
            return {
                Ok: status >= 200 && status < 300,
                Status: status,
                StatusText: statusText,
                Headers: copyResponseHeaders(headers),
                BodyText: bodyText
            };
        }

        if (redirectCount >= MAX_SANDBOX_REDIRECTS) {
            throw new Error(`Security Error: Exceeded maximum of ${MAX_SANDBOX_REDIRECTS} redirects`);
        }
        redirectCount++;
        const nextUrl = new URL(location, validated);
        const nextIsCrossOrigin = nextUrl.origin !== originalOrigin;

        // Per Fetch / RFC 9110: 303 always switches non-GET/HEAD to GET without body;
        // 301/302 downgrade POST to GET; and on any cross-origin redirect (including 307/308),
        // never resend a request body or non-GET/HEAD method to another origin.
        const upperMethod = (currentMethod ?? 'GET').toUpperCase();
        const shouldDowngradeToGet =
            (status === 303 && upperMethod !== 'GET' && upperMethod !== 'HEAD') ||
            (METHOD_DOWNGRADE_REDIRECT_CODES.has(status) && upperMethod === 'POST') ||
            (nextIsCrossOrigin && upperMethod !== 'GET' && upperMethod !== 'HEAD');

        if (shouldDowngradeToGet) {
            currentMethod = 'GET';
            currentBody = undefined;
            currentHeaders = stripHeaders(currentHeaders, BODY_HEADERS);
        } else if (nextIsCrossOrigin && currentBody !== undefined) {
            currentBody = undefined;
            currentHeaders = stripHeaders(currentHeaders, BODY_HEADERS);
        }

        currentUrl = nextUrl.href;
    }
}
