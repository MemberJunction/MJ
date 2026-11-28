import { AssertPublicUrl, IsBlockedIPAddress, SSRFError } from '@memberjunction/network-utils';

const MAX_SANDBOX_REDIRECTS = 5; // Cap HTTP redirect hops to prevent redirect loops and match SafeFetch defaults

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

const SENSITIVE_REDIRECT_HEADERS: readonly string[] = [
    'authorization',
    'cookie',
    'proxy-authorization',
    'x-api-key'
];

/**
 * Options controlling host-mediated `fetch()` execution for sandboxed code.
 */
export interface SandboxFetchOptions {
    /** Execution timeout in milliseconds applied to each request hop. */
    TimeoutMs: number;
    /** Optional destination host allowlist (exact hostnames or `*.domain` wildcards). */
    AllowedNetworkHosts?: readonly string[];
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
    assertPublicUrlImpl: typeof AssertPublicUrl = AssertPublicUrl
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

    if (allowedNetworkHosts && allowedNetworkHosts.length > 0) {
        if (!matchesAllowedNetworkHost(parsed.hostname, allowedNetworkHosts)) {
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

function copyResponseHeaders(headers: Headers): Record<string, string> {
    const copied: Record<string, string> = {};
    headers.forEach((value, key) => {
        copied[key] = value;
    });
    return copied;
}

function stripSensitiveHeaders(headersInit: RequestInit['headers']): Headers | undefined {
    if (!headersInit) {
        return undefined;
    }
    const headers = new Headers(headersInit);
    for (const headerName of SENSITIVE_REDIRECT_HEADERS) {
        headers.delete(headerName);
    }
    return headers;
}

/**
 * Executes a host-mediated `fetch()` for sandboxed code with SSRF validation, internal
 * hostname blocking, optional host allowlisting, and manual per-hop redirect validation.
 */
export async function ExecuteSandboxFetch(
    rawUrl: string,
    init: RequestInit | undefined,
    options: SandboxFetchOptions
): Promise<SandboxFetchResponse> {
    const fetchFn = options.FetchImpl ?? globalThis.fetch;
    const assertPublicUrlImpl = options.AssertPublicUrlImpl ?? AssertPublicUrl;

    let currentUrl = rawUrl;
    let redirectCount = 0;
    let originalOrigin: string | null = null;
    let currentHeaders = init?.headers;

    while (true) {
        const validated = await ValidateSandboxFetchUrl(
            currentUrl,
            options.AllowedNetworkHosts,
            assertPublicUrlImpl
        );
        originalOrigin ??= validated.origin;
        if (validated.origin !== originalOrigin) {
            currentHeaders = stripSensitiveHeaders(currentHeaders);
        }

        const response = await fetchFn(validated.href, {
            method: init?.method,
            headers: currentHeaders,
            body: init?.body,
            redirect: 'manual',
            signal: AbortSignal.timeout(options.TimeoutMs)
        });

        const location = response.headers.get('location');
        if (!REDIRECT_STATUS_CODES.has(response.status) || !location) {
            const bodyText = await response.text();
            return {
                Ok: response.ok,
                Status: response.status,
                StatusText: response.statusText,
                Headers: copyResponseHeaders(response.headers),
                BodyText: bodyText
            };
        }

        void response.body?.cancel();
        if (redirectCount >= MAX_SANDBOX_REDIRECTS) {
            throw new Error(`Security Error: Exceeded maximum of ${MAX_SANDBOX_REDIRECTS} redirects`);
        }
        redirectCount++;
        currentUrl = new URL(location, validated).href;
    }
}
