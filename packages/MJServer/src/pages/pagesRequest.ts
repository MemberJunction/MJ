/**
 * @fileoverview Pure request helpers for the MJ Pages edge: hostname resolution, cookies,
 * attribution capture, safe domain redirects, and sanitized domain response headers.
 * Everything here is synchronous and side-effect free so it can be unit-tested directly.
 * @module @memberjunction/server/pages
 */
import { NormalizePageHostname, SanitizeUrl, type IPageDomainRedirect } from '@memberjunction/public-pages-core';
import { ParseCookieHeader, ReadRequestHeader, type PublicHttpRequestLike } from '../publicEdge/PublicClientIdentityResolver.js';

/** Longest custom response header value applied from `PageDomain.Configuration.ResponseHeaders`. */
export const MAX_DOMAIN_HEADER_VALUE_LENGTH = 1024; // ResourceGuard: real policy headers are short; blocks header stuffing
/** Longest captured attribution value (UTM, click ID, campaign code). */
export const MAX_ATTRIBUTION_VALUE_LENGTH = 255; // Matches the NVARCHAR(255) attribution columns on MJ: Engagement Events

/** Headers a domain configuration may never override (security headers the edge owns). */
const PROTECTED_RESPONSE_HEADERS = new Set<string>([
    'content-security-policy',
    'content-security-policy-report-only',
    'x-frame-options',
    'x-content-type-options',
    'set-cookie',
    'content-type',
    'content-length',
    'cache-control',
    'vary',
    'location',
    'transfer-encoding',
    'connection',
    'access-control-allow-origin',
    'access-control-allow-credentials',
    'access-control-allow-methods',
    'access-control-allow-headers',
]);

/** Advertising click-ID query parameters, in priority order. */
const CLICK_ID_PARAMS: readonly string[] = ['gclid', 'gbraid', 'wbraid', 'fbclid', 'msclkid', 'li_fat_id', 'ttclid', 'twclid'];

/** Attribution captured from a page request. */
export interface PageRequestAttribution {
    UTMSource: string | null;
    UTMMedium: string | null;
    UTMCampaign: string | null;
    UTMTerm: string | null;
    UTMContent: string | null;
    ClickID: string | null;
    CampaignCode: string | null;
    ReferrerHost: string | null;
}

/** Reads a single string query parameter (first value when repeated). */
export function ReadQueryString(query: PublicHttpRequestLike['query'], name: string): string | null {
    const raw = query?.[name];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string') {
        return null;
    }
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : null;
}

function clampAttribution(value: string | null): string | null {
    if (!value) {
        return null;
    }
    const cleaned = value.replace(/[\u0000-\u001f\u007f<>"'`]/g, '').trim();
    return cleaned.length > 0 ? cleaned.slice(0, MAX_ATTRIBUTION_VALUE_LENGTH) : null;
}

/** Captures UTM parameters, the first click ID, campaign code, and referrer host. */
export function ExtractPageAttribution(req: PublicHttpRequestLike): PageRequestAttribution {
    const query = req.query;
    const clickParam = CLICK_ID_PARAMS.find((name) => ReadQueryString(query, name));
    return {
        UTMSource: clampAttribution(ReadQueryString(query, 'utm_source')),
        UTMMedium: clampAttribution(ReadQueryString(query, 'utm_medium')),
        UTMCampaign: clampAttribution(ReadQueryString(query, 'utm_campaign')),
        UTMTerm: clampAttribution(ReadQueryString(query, 'utm_term')),
        UTMContent: clampAttribution(ReadQueryString(query, 'utm_content')),
        ClickID: clickParam ? clampAttribution(ReadQueryString(query, clickParam)) : null,
        CampaignCode: clampAttribution(ReadQueryString(query, 'mj_cc') ?? ReadQueryString(query, 'utm_id')),
        ReferrerHost: ReadReferrerHost(ReadRequestHeader(req, 'referer')),
    };
}

/** Hostname of a `Referer` header (http/https only), or null. */
export function ReadReferrerHost(referer: string | undefined): string | null {
    if (!referer) {
        return null;
    }
    try {
        const url = new URL(referer);
        return url.protocol === 'http:' || url.protocol === 'https:' ? NormalizePageHostname(url.host) : null;
    } catch {
        return null;
    }
}

/**
 * The request hostname. `X-Forwarded-Host` is honored only when the deployment opts in (MJAPI
 * behind a trusted reverse proxy that overwrites it); otherwise only `Host` is read. Both are
 * validated as DNS names, so header injection or path smuggling never reaches a lookup.
 */
export function ResolveRequestHostname(req: PublicHttpRequestLike, trustForwardedHost: boolean): string | null {
    const forwarded = trustForwardedHost ? ReadRequestHeader(req, 'x-forwarded-host') : undefined;
    return NormalizePageHostname(forwarded ?? ReadRequestHeader(req, 'host') ?? req.hostname);
}

/** Request cookies (empty object when none). */
export function ReadRequestCookies(req: PublicHttpRequestLike): Record<string, string> {
    return ParseCookieHeader(ReadRequestHeader(req, 'cookie'));
}

/** True when `Sec-GPC: 1` or `DNT: 1` is present. */
export function HasPrivacySignal(req: PublicHttpRequestLike): boolean {
    return ReadRequestHeader(req, 'sec-gpc')?.trim() === '1' || ReadRequestHeader(req, 'dnt')?.trim() === '1';
}

/** Domain redirect decision. */
export interface DomainRedirectDecision {
    Location: string;
    StatusCode: 301 | 302;
}

/**
 * Matches `PageDomain.Configuration.Redirects` against a request path (exact match, trailing
 * slash and case insensitive). Targets must be http(s) or site-relative; CR/LF, `javascript:`,
 * protocol-relative `//host`, and other schemes are rejected.
 */
export function MatchDomainRedirect(redirects: readonly IPageDomainRedirect[] | undefined, requestPath: string): DomainRedirectDecision | null {
    const normalized = normalizeRedirectPath(requestPath);
    for (const redirect of redirects ?? []) {
        if (!redirect || typeof redirect.FromPath !== 'string' || normalizeRedirectPath(redirect.FromPath) !== normalized) {
            continue;
        }
        const location = SanitizeUrl(redirect.ToURL, { AllowContactSchemes: false });
        if (!location || location.startsWith('#') || location.startsWith('?')) {
            return null;
        }
        return { Location: location, StatusCode: redirect.StatusCode === 302 ? 302 : 301 };
    }
    return null;
}

function normalizeRedirectPath(path: string): string {
    const trimmed = (path ?? '').trim().toLowerCase().split('?')[0];
    const withSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
    return withSlash.length > 1 ? withSlash.replace(/\/+$/, '') : withSlash;
}

/**
 * Filters `PageDomain.Configuration.ResponseHeaders` down to safe custom headers: RFC 7230
 * token names, no protected security headers, no CR/LF, bounded length.
 */
export function SanitizeDomainResponseHeaders(headers: Record<string, string> | undefined): Record<string, string> {
    const safe: Record<string, string> = {};
    for (const [name, value] of Object.entries(headers ?? {})) {
        if (!/^[A-Za-z0-9-]{1,64}$/.test(name) || PROTECTED_RESPONSE_HEADERS.has(name.toLowerCase())) {
            continue;
        }
        if (typeof value !== 'string' || /[\r\n\u0000]/.test(value) || value.length > MAX_DOMAIN_HEADER_VALUE_LENGTH) {
            continue;
        }
        safe[name] = value;
    }
    return safe;
}

/** Splits a wildcard tail (`agenda/day-1`) into lower-cased path segments. */
export function SplitPageSegments(path: string | readonly string[] | undefined): string[] {
    const raw = Array.isArray(path) ? path.join('/') : typeof path === 'string' ? path : '';
    return raw
        .split('/')
        .map((segment) => {
            try {
                return decodeURIComponent(segment).trim().toLowerCase();
            } catch {
                return '';
            }
        })
        .filter((segment) => segment.length > 0);
}

/** Builds a canonical absolute page URL (no query string). */
export function BuildPageURL(protocol: string | undefined, hostname: string | null, path: string): string | null {
    if (!hostname) {
        return null;
    }
    const scheme = protocol === 'http' ? 'http' : 'https';
    const cleanPath = path.startsWith('/') ? path : `/${path}`;
    return `${scheme}://${hostname}${cleanPath.split('?')[0]}`;
}

/** Serializes a `Set-Cookie` value with safe defaults. */
export interface PageCookieOptions {
    MaxAgeSeconds?: number;
    Secure: boolean;
    Path?: string;
}

/** Builds a `Set-Cookie` header value (HttpOnly; SameSite=Lax; optional Secure / Max-Age). */
export function BuildPageCookie(name: string, value: string, options: PageCookieOptions): string {
    const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${options.Path ?? '/'}`, 'HttpOnly', 'SameSite=Lax'];
    if (options.Secure) parts.push('Secure');
    if (options.MaxAgeSeconds !== undefined) parts.push(`Max-Age=${Math.max(0, Math.floor(options.MaxAgeSeconds))}`);
    return parts.join('; ');
}
