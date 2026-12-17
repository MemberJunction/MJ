import dns from 'node:dns/promises';
import https from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { IsPrivateOrLoopbackIpAddress, ValidateConnectedAccountOAuthUrl } from '@memberjunction/core-entities';

/** Maximum wall-clock timeout in milliseconds for outbound OAuth token/profile HTTPS requests. */
const DEFAULT_OAUTH_FETCH_TIMEOUT_MS = 15_000;
/** Maximum OAuth JSON response payload size in bytes (1 MiB) to guard against memory exhaustion. */
const MAX_OAUTH_RESPONSE_BYTES = 1024 * 1024;
/** Default HTTPS port used for pinned OAuth requests. */
const HTTPS_DEFAULT_PORT = 443;

// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ResolvedDnsRecord {
    readonly address: string;
    readonly family: 4 | 6;
}

export type DnsLookupAllFn = (hostname: string) => Promise<ReadonlyArray<ResolvedDnsRecord>>;

export interface SafeOAuthFetchOptions {
    /** Optional test/caller fetch seam; when omitted, executes via DNS-pinned `node:https` with redirect blocking. */
    readonly FetchFn?: typeof fetch;
    /** Optional DNS resolver seam for testing DNS-rebinding rejections without live DNS lookups. */
    readonly DnsLookupFn?: DnsLookupAllFn;
    readonly TimeoutMs?: number;
}

async function defaultDnsLookup(hostname: string): Promise<ReadonlyArray<ResolvedDnsRecord>> {
    const records = await dns.lookup(hostname, { all: true, verbatim: true });
    return records.map((r) => ({
        address: r.address,
        family: r.family === 6 ? 6 : 4,
    }));
}

function buildWebHeaders(nodeHeaders: IncomingHttpHeaders): Headers {
    const headers = new Headers();
    for (const [key, val] of Object.entries(nodeHeaders)) {
        if (val === undefined) {
            continue;
        }
        if (Array.isArray(val)) {
            for (const item of val) {
                headers.append(key, item);
            }
        } else {
            headers.set(key, val);
        }
    }
    return headers;
}

function normalizeRequestHeaders(initHeaders: RequestInit['headers']): Record<string, string> {
    const out: Record<string, string> = {};
    if (!initHeaders) {
        return out;
    }
    if (initHeaders instanceof Headers) {
        initHeaders.forEach((value, key) => {
            out[key] = value;
        });
        return out;
    }
    if (Array.isArray(initHeaders)) {
        for (const [key, value] of initHeaders) {
            out[key] = value;
        }
        return out;
    }
    for (const [key, value] of Object.entries(initHeaders)) {
        if (typeof value === 'string') {
            out[key] = value;
        }
    }
    return out;
}

/**
 * Executes an outbound OAuth HTTPS request (`tokenUrl`, `userInfoUrl`, `revokeUrl`, or token refresh)
 * with layered SSRF defenses:
 * 1. Validates the URL template/target via {@link ValidateConnectedAccountOAuthUrl} (HTTPS port 443 only).
 * 2. When no unit-test mock `FetchFn` is supplied, resolves DNS up front, rejects any private,
 *    loopback, link-local, metadata, or reserved IP (`IsPrivateOrLoopbackIpAddress`), and pins the TCP
 *    socket lookup exclusively to the verified public IP(s) to eliminate TOCTOU DNS rebinding.
 * 3. Blocks all HTTP 3xx redirects (`redirect: 'error'` and explicit socket rejection on 3xx) so OAuth
 *    credentials can never be forwarded to an attacker redirect target.
 */
export async function SafeOAuthHttpsFetch(
    rawUrl: string,
    init: RequestInit = {},
    options?: SafeOAuthFetchOptions
): Promise<Response> {
    const urlError = ValidateConnectedAccountOAuthUrl(rawUrl, 'OAuth endpoint URL');
    if (urlError) {
        throw new Error(`Blocked unsafe OAuth endpoint URL: ${urlError}`);
    }
    if (/\{tenantId\}/i.test(rawUrl)) {
        throw new Error('Blocked OAuth endpoint URL containing unresolved {tenantId} template.');
    }

    const parsed = new URL(rawUrl);
    const cleanHost =
        parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
            ? parsed.hostname.slice(1, -1)
            : parsed.hostname;
    const shouldVerifyDns = Boolean(options?.DnsLookupFn) || !options?.FetchFn;
    let resolved: ReadonlyArray<ResolvedDnsRecord> = [];
    if (shouldVerifyDns) {
        const lookupFn = options?.DnsLookupFn ?? defaultDnsLookup;
        resolved = await lookupFn(cleanHost);
        if (!resolved || resolved.length === 0) {
            throw new Error(`OAuth endpoint DNS lookup for '${parsed.hostname}' returned no addresses.`);
        }
        for (const entry of resolved) {
            if (IsPrivateOrLoopbackIpAddress(entry.address)) {
                throw new Error(
                    `Blocked OAuth request to '${parsed.hostname}' because DNS resolved to private or loopback address '${entry.address}'.`
                );
            }
        }
    }

    if (options?.FetchFn) {
        const response = await options.FetchFn(rawUrl, {
            ...init,
            redirect: 'error',
        });
        if (response.status >= 300 && response.status < 400) {
            throw new Error(`OAuth HTTP redirects are blocked for security (received HTTP ${response.status}).`);
        }
        return response;
    }

    const timeoutMs = options?.TimeoutMs ?? DEFAULT_OAUTH_FETCH_TIMEOUT_MS;
    const headers = normalizeRequestHeaders(init.headers);
    const bodyString = typeof init.body === 'string' ? init.body : undefined;
    const method = (init.method ?? 'GET').toUpperCase();

    return new Promise<Response>((resolve, reject) => {
        let settled = false;
        const fail = (err: Error) => {
            if (!settled) {
                settled = true;
                reject(err);
            }
        };

        const req = https.request(
            {
                protocol: parsed.protocol,
                hostname: cleanHost,
                port: HTTPS_DEFAULT_PORT,
                path: `${parsed.pathname}${parsed.search}`,
                method,
                headers,
                rejectUnauthorized: true,
                lookup: (_hostname, lookupOpts, callback) => {
                    if (typeof lookupOpts === 'object' && lookupOpts !== null && 'all' in lookupOpts && lookupOpts.all) {
                        callback(
                            null,
                            resolved.map((r) => ({ address: r.address, family: r.family }))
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
                    fail(new Error(`OAuth HTTP redirects are blocked for security (received HTTP ${status}).`));
                    return;
                }

                const chunks: Buffer[] = [];
                let totalBytes = 0;
                res.on('data', (chunk: Buffer) => {
                    totalBytes += chunk.length;
                    if (totalBytes > MAX_OAUTH_RESPONSE_BYTES) {
                        res.destroy();
                        req.destroy();
                        fail(new Error('OAuth response body exceeded maximum permitted size (1 MiB).'));
                        return;
                    }
                    chunks.push(chunk);
                });
                res.on('end', () => {
                    if (settled) {
                        return;
                    }
                    settled = true;
                    const nullBodyStatus = status === 204 || status === 205 || status === 304;
                    const bodyBuffer = Buffer.concat(chunks);
                    resolve(
                        new Response(nullBodyStatus ? null : bodyBuffer, {
                            status,
                            headers: buildWebHeaders(res.headers),
                        })
                    );
                });
                res.on('error', (err) => fail(err));
            }
        );

        req.setTimeout(timeoutMs, () => {
            req.destroy();
            fail(new Error(`OAuth HTTPS request timed out after ${timeoutMs}ms.`));
        });
        req.on('error', (err) => fail(err));

        if (bodyString !== undefined) {
            req.write(bodyString);
        }
        req.end();
    });
}
