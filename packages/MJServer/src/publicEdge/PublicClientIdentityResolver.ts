/**
 * @fileoverview Trusted-proxy client IP, geographic header, User-Agent, and
 * allowlisted tracking-context resolver for public-edge HTTP requests.
 *
 * @module @memberjunction/server/publicEdge
 */

import { isIP } from 'node:net';
import {
    FilterAllowlistedRecord,
    type PublicClientIdentity,
    type PublicTrackingContext,
} from '@memberjunction/global';
import type { MJPublicEndpointEntity_IPublicEndpointConfiguration } from '@memberjunction/core-entities';
import { ReadRequestOrigin } from '../requestOrigin.js';

/**
 * Minimal HTTP request surface accepted by {@link PublicClientIdentityResolver},
 * satisfied by Express `Request` and lightweight unit-test fixtures.
 */
export interface PublicHttpRequestLike {
    /** HTTP headers (lowercased keys in Node HTTP / Express, or mixed-case in mocks). */
    headers?: Record<string, string | string[] | undefined>; // case-violation-ok-legacy-back-compat: mirrors Node/Express IncomingMessage#headers contract
    /** Express `req.get(name)` accessor when present. */
    get?(name: string): string | undefined; // case-violation-ok-legacy-back-compat: mirrors Express Request#get contract
    /** Socket peer address (`req.socket?.remoteAddress`). */
    socket?: { remoteAddress?: string | undefined }; // case-violation-ok-legacy-back-compat: mirrors Node IncomingMessage#socket contract
    /** Express `req.ip` fallback when socket address is absent. */
    ip?: string; // case-violation-ok-legacy-back-compat: matches Express Request#ip
    /** Parsed URL query parameters. */
    query?: Record<string, unknown>; // case-violation-ok-legacy-back-compat: mirrors Express Request#query contract
    /** Parsed request body (for hidden fields / envelope extraction). */
    body?: unknown; // case-violation-ok-legacy-back-compat: mirrors Express Request#body contract
    /** Request method (`GET`, `POST`, `OPTIONS`, ...). */
    method?: string; // case-violation-ok-legacy-back-compat: matches Express Request#method
    /** Request path. */
    path?: string; // case-violation-ok-legacy-back-compat: matches Express Request#path
    /** Request protocol (`http` | `https`). */
    protocol?: string; // case-violation-ok-legacy-back-compat: matches Express Request#protocol
    /** Request hostname. */
    hostname?: string; // case-violation-ok-legacy-back-compat: matches Express Request#hostname
}

/**
 * Configuration governing which proxy hops and edge geo headers
 * {@link PublicClientIdentityResolver} trusts.
 */
export interface PublicClientIdentityConfig {
    /**
     * Exact proxy IPs or CIDR ranges (e.g., `['10.0.0.0/8', '172.16.0.0/12', '127.0.0.1']`)
     * whose forwarded client-IP and geo headers are trusted.
     */
    TrustedProxyCIDRs?: readonly string[];
    /**
     * Explicit number of trusted reverse-proxy hops in front of MJAPI (when > 0, walks
     * `X-Forwarded-For` from right to left stripping at most `TrustedProxyCount` hops).
     * Defaults to `0` (trust no forwarded headers unless `TrustedProxyCIDRs` matches).
     */
    TrustedProxyCount?: number;
    /** Whether to honor Cloudflare headers (`CF-Connecting-IP` and `CF-IPCountry`) when the peer is a trusted proxy. Defaults to `false` (explicit opt-in only when terminating traffic behind Cloudflare). */
    TrustCloudflareHeaders?: boolean;
    /** Maximum User-Agent length preserved in resolved identity. */
    MaxUserAgentLength?: number;
}

const DEFAULT_CLIENT_IP = '0.0.0.0';
const DEFAULT_MAX_USER_AGENT_LENGTH = 512; // Tuning: caps stored User-Agent header length to bound audit/tracking payloads
const IPV4_BITS = 32; // ProtocolLimit: IPv4 address bit width for CIDR mask validation
const IPV4_OCTET_COUNT = 4; // ProtocolLimit: dotted-quad IPv4 octet count
const BITS_PER_OCTET = 8; // ProtocolLimit: bits per IPv4 octet
const OCTET_MAX = 255; // ProtocolLimit: maximum unsigned byte value in an IPv4 octet
const MAX_COOKIE_PAIRS = 128; // Tuning: upper bound on cookie pairs parsed from a single Cookie header
const MAX_LOCAL_IP_PORT_LENGTH = 64; // ProtocolLimit: max length for IPv6/IPv4 literal strings before port stripping
const MAX_VISITOR_KEY_LENGTH = 128; // ResourceGuard: bounds client-supplied visitorKey length for tracking and rate-limit buckets

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content'] as const;
const CLICK_ID_KEYS = ['gclid', 'fbclid', 'msclkid', 'li_fat_id', 'ttclid', 'wbraid', 'gbraid'] as const;

/**
 * Reads a single HTTP header case-insensitively from an Express or plain request object.
 */
export function ReadRequestHeader(req: PublicHttpRequestLike, headerName: string): string | undefined {
    if (typeof req.get === 'function') {
        const direct = req.get(headerName);
        if (typeof direct === 'string' && direct.trim().length > 0) {
            return direct.trim();
        }
    }
    const headers = req.headers;
    if (!headers) {
        return undefined;
    }
    const lowerTarget = headerName.toLowerCase();
    for (const [key, val] of Object.entries(headers)) {
        if (key.toLowerCase() !== lowerTarget) {
            continue;
        }
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
        if (Array.isArray(val) && val.length > 0) {
            const joined = val.filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(', ');
            return joined || undefined;
        }
    }
    return undefined;
}

/**
 * Normalizes a candidate IP literal (stripping `::ffff:` IPv4-mapped prefixes and optional ports)
 * and returns `undefined` if it is not a syntactically valid IPv4 or IPv6 address.
 */
export function NormalizeIpAddress(raw: string | null | undefined): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    let candidate = raw.trim();
    if (!candidate || candidate.length > MAX_LOCAL_IP_PORT_LENGTH) {
        return undefined;
    }

    // Handle bracketed IPv6 with optional port: `[::1]:8443`
    if (candidate.startsWith('[')) {
        const closeIdx = candidate.indexOf(']');
        if (closeIdx > 1) {
            candidate = candidate.slice(1, closeIdx);
        }
    } else if (candidate.includes('.') && candidate.includes(':')) {
        // Strip IPv4 port (`203.0.113.5:54321`) while leaving pure IPv6 intact
        const lastColon = candidate.lastIndexOf(':');
        const maybeIp = candidate.slice(0, lastColon);
        const maybePort = candidate.slice(lastColon + 1);
        if (/^\d+$/.test(maybePort) && isIP(maybeIp) === 4) {
            candidate = maybeIp;
        }
    }

    // Strip IPv6-mapped IPv4 prefix (`::ffff:192.0.2.1` -> `192.0.2.1`)
    if (candidate.toLowerCase().startsWith('::ffff:')) {
        const mapped = candidate.slice(7);
        if (isIP(mapped) === 4) {
            candidate = mapped;
        }
    }

    // Strip IPv6 zone ID if present (`fe80::1%eth0`)
    const pctIdx = candidate.indexOf('%');
    if (pctIdx > 0) {
        candidate = candidate.slice(0, pctIdx);
    }

    const version = isIP(candidate);
    if (version === 0) {
        return undefined;
    }
    return version === 6 ? candidate.toLowerCase() : candidate;
}

/**
 * Converts a valid IPv4 address string to an unsigned 32-bit integer, or `null` if not IPv4.
 */
function ipv4ToUint32(ip: string): number | null {
    if (isIP(ip) !== 4) {
        return null;
    }
    const parts = ip.split('.');
    if (parts.length !== IPV4_OCTET_COUNT) {
        return null;
    }
    let acc = 0;
    for (const part of parts) {
        const num = Number(part);
        if (!Number.isInteger(num) || num < 0 || num > OCTET_MAX) {
            return null;
        }
        acc = (acc << BITS_PER_OCTET) | num;
    }
    return acc >>> 0;
}

/**
 * Evaluates whether `ip` matches an exact IP address or IPv4 CIDR block (e.g. `10.0.0.0/8`).
 */
export function IsIpInCidr(ip: string, cidrOrIp: string): boolean {
    const normalizedIp = NormalizeIpAddress(ip);
    if (!normalizedIp) {
        return false;
    }
    const trimmed = cidrOrIp.trim();
    if (!trimmed) {
        return false;
    }

    const slashIdx = trimmed.indexOf('/');
    if (slashIdx === -1) {
        const normalizedTarget = NormalizeIpAddress(trimmed);
        return normalizedTarget !== undefined && normalizedIp === normalizedTarget;
    }

    const baseIp = NormalizeIpAddress(trimmed.slice(0, slashIdx));
    const prefixLen = Number(trimmed.slice(slashIdx + 1));
    if (!baseIp || !Number.isInteger(prefixLen)) {
        return false;
    }

    const ipInt = ipv4ToUint32(normalizedIp);
    const baseInt = ipv4ToUint32(baseIp);
    if (ipInt !== null && baseInt !== null && prefixLen >= 0 && prefixLen <= IPV4_BITS) {
        if (prefixLen === 0) {
            return true;
        }
        const mask = (~((1 << (IPV4_BITS - prefixLen)) - 1)) >>> 0;
        return (ipInt & mask) === (baseInt & mask);
    }

    // Exact match fallback for IPv6 CIDR /128
    if (isIP(normalizedIp) === 6 && isIP(baseIp) === 6 && prefixLen === 128) {
        return normalizedIp === baseIp;
    }

    return false;
}

/**
 * Parses an HTTP `Cookie` header into a plain key-value map.
 */
export function ParseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
    if (!cookieHeader) {
        return {};
    }
    const result: Record<string, string> = {};
    const pairs = cookieHeader.split(';');
    const limit = Math.min(pairs.length, MAX_COOKIE_PAIRS);
    for (let i = 0; i < limit; i++) {
        const pair = pairs[i];
        const eqIdx = pair.indexOf('=');
        if (eqIdx <= 0) {
            continue;
        }
        const name = pair.slice(0, eqIdx).trim();
        const rawVal = pair.slice(eqIdx + 1).trim();
        if (!name) {
            continue;
        }
        try {
            result[name] = decodeURIComponent(rawVal);
        } catch {
            result[name] = rawVal;
        }
    }
    return result;
}

/**
 * Resolves client IP address, trusted edge geolocation headers, User-Agent,
 * locale, and allowlisted tracking context while defending against spoofed
 * forwarding headers.
 */
export class PublicClientIdentityResolver {
    private readonly trustedProxyCidrs: readonly string[];
    private readonly trustedProxyCount: number;
    private readonly trustCloudflareHeaders: boolean;
    private readonly maxUserAgentLength: number;

    constructor(config: PublicClientIdentityConfig = {}) {
        this.trustedProxyCidrs = config.TrustedProxyCIDRs ?? [];
        this.trustedProxyCount = Math.max(0, Math.floor(config.TrustedProxyCount ?? 0));
        this.trustCloudflareHeaders = config.TrustCloudflareHeaders ?? false;
        this.maxUserAgentLength = Math.max(32, Math.floor(config.MaxUserAgentLength ?? DEFAULT_MAX_USER_AGENT_LENGTH));
    }

    /**
     * Extracts {@link PublicClientIdentity} from `req`, honoring forwarding and
     * geo headers only when the immediate peer is a configured trusted proxy.
     */
    public Resolve(req: PublicHttpRequestLike): PublicClientIdentity {
        const peerIp = NormalizeIpAddress(req.socket?.remoteAddress) ?? NormalizeIpAddress(req.ip);
        const peerIsTrustedProxy = this.isPeerTrustedProxy(peerIp);

        let clientIp = peerIp ?? DEFAULT_CLIENT_IP;
        let resolvedFromProxy = false;
        let trustedProxyHops = 0;

        if (peerIsTrustedProxy) {
            const resolved = this.resolveFromTrustedProxyHeaders(req, peerIp);
            clientIp = resolved.ClientIp;
            resolvedFromProxy = resolved.ResolvedFromProxy;
            trustedProxyHops = resolved.TrustedProxyHops;
        }

        const rawUserAgent = ReadRequestHeader(req, 'user-agent');
        const userAgent = rawUserAgent ? rawUserAgent.slice(0, this.maxUserAgentLength) : undefined;
        const locale = this.parsePrimaryLocale(ReadRequestHeader(req, 'accept-language'));

        const identity: PublicClientIdentity = {
            ClientIp: clientIp,
            UserAgent: userAgent,
            Locale: locale,
            TrustedProxyHops: trustedProxyHops,
            ResolvedFromProxy: resolvedFromProxy,
        };

        if (peerIsTrustedProxy) {
            const geo = this.extractTrustedGeoHeaders(req);
            if (geo.CountryCode) identity.CountryCode = geo.CountryCode;
            if (geo.Region) identity.Region = geo.Region;
            if (geo.City) identity.City = geo.City;
        }

        return identity;
    }

    /**
     * Builds a sanitized {@link PublicTrackingContext} from the HTTP request,
     * strictly filtering cookies and hidden fields against the endpoint's allowlists.
     */
    public ExtractTrackingContext(
        req: PublicHttpRequestLike,
        endpointConfig?: MJPublicEndpointEntity_IPublicEndpointConfiguration | null,
        endpointKey?: string,
        clientIdentity?: PublicClientIdentity,
    ): PublicTrackingContext {
        const identity = clientIdentity ?? this.Resolve(req);
        const rawCookies = ParseCookieHeader(ReadRequestHeader(req, 'cookie'));
        const capturedCookies = FilterAllowlistedRecord(rawCookies, endpointConfig?.CookieCaptureAllowlist);

        const queryAndBodyStrings = this.collectStringInputs(req);
        const hiddenFields = FilterAllowlistedRecord(queryAndBodyStrings, endpointConfig?.HiddenFieldAllowlist);

        const clickIds: Record<string, string> = {};
        for (const clickKey of CLICK_ID_KEYS) {
            const val = queryAndBodyStrings[clickKey];
            if (val) {
                clickIds[clickKey] = val;
            }
        }

        const referrer = ReadRequestHeader(req, 'referer') ?? queryAndBodyStrings['referrer'];
        const origin = ReadRequestOrigin(ReadRequestHeader(req, 'origin'));
        const pageUrl = queryAndBodyStrings['pageUrl'] ?? (origin && req.path ? `${origin}${req.path}` : undefined);

        const rawVisitorKey = queryAndBodyStrings['visitorKey'] ?? capturedCookies?.['mj_visitor_key'];
        const sanitizedVisitorKey = sanitizeVisitorKey(rawVisitorKey);

        return {
            EndpointKey: endpointKey,
            VisitorKey: sanitizedVisitorKey,
            PageUrl: pageUrl,
            Referrer: referrer,
            UtmSource: queryAndBodyStrings[UTM_KEYS[0]],
            UtmMedium: queryAndBodyStrings[UTM_KEYS[1]],
            UtmCampaign: queryAndBodyStrings[UTM_KEYS[2]],
            UtmTerm: queryAndBodyStrings[UTM_KEYS[3]],
            UtmContent: queryAndBodyStrings[UTM_KEYS[4]],
            ClickIds: Object.keys(clickIds).length > 0 ? clickIds : undefined,
            CapturedCookies: capturedCookies,
            HiddenFields: hiddenFields,
            UserAgent: identity.UserAgent,
            Locale: identity.Locale,
            ClientIdentity: identity,
            CapturedAtIso: new Date().toISOString(),
        };
    }

    private isPeerTrustedProxy(peerIp: string | undefined): boolean {
        if (!peerIp) {
            return false;
        }
        if (this.trustedProxyCidrs.length > 0) {
            return this.trustedProxyCidrs.some((cidr) => IsIpInCidr(peerIp, cidr));
        }
        return this.trustedProxyCount > 0;
    }

    private isIpInTrustedList(ip: string): boolean {
        return this.trustedProxyCidrs.some((cidr) => IsIpInCidr(ip, cidr));
    }

    private resolveFromTrustedProxyHeaders(
        req: PublicHttpRequestLike,
        peerIp: string | undefined,
    ): { ClientIp: string; ResolvedFromProxy: boolean; TrustedProxyHops: number } {
        if (this.trustCloudflareHeaders) {
            const cfIp = NormalizeIpAddress(ReadRequestHeader(req, 'cf-connecting-ip'));
            if (cfIp) {
                return { ClientIp: cfIp, ResolvedFromProxy: true, TrustedProxyHops: 1 };
            }
        }

        const xffRaw = ReadRequestHeader(req, 'x-forwarded-for');
        if (xffRaw) {
            const hops = xffRaw
                .split(',')
                .map((part) => NormalizeIpAddress(part))
                .filter((ip): ip is string => Boolean(ip));

            if (hops.length > 0) {
                if (this.trustedProxyCidrs.length > 0) {
                    // Walk right-to-left skipping trusted proxy CIDRs; first untrusted IP is the client
                    let skipped = 1; // the direct socket peer
                    for (let i = hops.length - 1; i >= 0; i--) {
                        if (this.isIpInTrustedList(hops[i])) {
                            skipped++;
                            continue;
                        }
                        return { ClientIp: hops[i], ResolvedFromProxy: true, TrustedProxyHops: skipped };
                    }
                    // All XFF hops matched trusted CIDRs; return the left-most hop
                    return { ClientIp: hops[0], ResolvedFromProxy: true, TrustedProxyHops: skipped };
                }

                // Count-based right-to-left hop walking (`TrustedProxyCount` includes socket peer = 1)
                const xffHopsToStrip = Math.max(0, this.trustedProxyCount - 1);
                const targetIndex = Math.max(0, hops.length - 1 - xffHopsToStrip);
                return {
                    ClientIp: hops[targetIndex],
                    ResolvedFromProxy: true,
                    TrustedProxyHops: Math.min(this.trustedProxyCount, hops.length),
                };
            }
        }

        const xRealIp = NormalizeIpAddress(ReadRequestHeader(req, 'x-real-ip'));
        if (xRealIp) {
            return { ClientIp: xRealIp, ResolvedFromProxy: true, TrustedProxyHops: 1 };
        }

        return { ClientIp: peerIp ?? DEFAULT_CLIENT_IP, ResolvedFromProxy: false, TrustedProxyHops: 0 };
    }

    private extractTrustedGeoHeaders(req: PublicHttpRequestLike): {
        CountryCode?: string;
        Region?: string;
        City?: string;
    } {
        const rawCountry =
            (this.trustCloudflareHeaders ? ReadRequestHeader(req, 'cf-ipcountry') : undefined) ??
            ReadRequestHeader(req, 'cloudfront-viewer-country') ??
            ReadRequestHeader(req, 'x-vercel-ip-country') ??
            ReadRequestHeader(req, 'x-geo-country');
        const normalizedCountry = rawCountry && /^[A-Za-z]{2}$/.test(rawCountry) && rawCountry.toUpperCase() !== 'XX'
            ? rawCountry.toUpperCase()
            : undefined;

        const region =
            ReadRequestHeader(req, 'cloudfront-viewer-country-region') ??
            ReadRequestHeader(req, 'x-vercel-ip-country-region') ??
            ReadRequestHeader(req, 'x-geo-region');

        const city =
            ReadRequestHeader(req, 'cloudfront-viewer-city') ??
            ReadRequestHeader(req, 'x-vercel-ip-city') ??
            ReadRequestHeader(req, 'x-geo-city');

        return {
            CountryCode: normalizedCountry,
            Region: region ? decodeSafeHeaderValue(region) : undefined,
            City: city ? decodeSafeHeaderValue(city) : undefined,
        };
    }

    private parsePrimaryLocale(acceptLanguage: string | undefined): string | undefined {
        if (!acceptLanguage) {
            return undefined;
        }
        const firstTag = acceptLanguage.split(',')[0]?.split(';')[0]?.trim();
        return firstTag && /^[A-Za-z]{1,8}(-[A-Za-z0-9]{1,8})*$/.test(firstTag) ? firstTag : undefined;
    }

    private collectStringInputs(req: PublicHttpRequestLike): Record<string, string | undefined> {
        const combined: Record<string, string | undefined> = {};
        if (req.query && typeof req.query === 'object') {
            for (const [k, v] of Object.entries(req.query)) {
                if (typeof v === 'string') {
                    combined[k] = v;
                }
            }
        }
        if (req.body && typeof req.body === 'object' && !Array.isArray(req.body)) {
            for (const [k, v] of Object.entries(req.body as Record<string, unknown>)) {
                if (typeof v === 'string') {
                    combined[k] = v;
                }
            }
        }
        return combined;
    }
}

function decodeSafeHeaderValue(value: string): string {
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

function sanitizeVisitorKey(raw: string | undefined): string | undefined {
    if (typeof raw !== 'string') {
        return undefined;
    }
    const cleaned = raw.trim().replace(/[\x00-\x1F\x7F\s]+/g, '');
    if (!cleaned) {
        return undefined;
    }
    return cleaned.slice(0, MAX_VISITOR_KEY_LENGTH);
}
