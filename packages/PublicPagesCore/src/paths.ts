/**
 * @fileoverview Shared public-page path, slug, and URL helpers. `@memberjunction/ng-public-host`
 * (browser) and MJServer's `PagesEdgeRouter` (server) both use these, so the two sides can never
 * disagree on what a public address or a valid slug is.
 * @module @memberjunction/public-pages-core
 */

/** Every Open App public page lives under this path. Explorer never uses it. */
export const PUBLIC_PAGE_PATH_PREFIX = '/p/';

/** Longest accepted page slug. */
export const MAX_PAGE_SLUG_LENGTH = 128; // Matches the MJ: Pages.Slug column width (NVARCHAR(128))

/** The form of a slug: lower case letters and digits, words joined by single hyphens. */
const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** The parts of a public page address (`/p/<slug>/<sub-path>`). */
export interface PublicPagePath {
    /** The page slug in lower case, or null when the address has none or it cannot be decoded. */
    Slug: string | null;
    /** The path after the slug, without leading or trailing slashes. */
    SubPath: string;
}

/** The part of a host app's environment needed to find MJAPI before sign-in. */
export interface PublicHostEnvironmentLike {
    GRAPHQL_URI: string;
    MJAPI_URI?: string;
}

/** True when the path belongs to a public page and not to Explorer. */
export function IsPublicPagePath(pathname: string): boolean {
    return pathname.startsWith(PUBLIC_PAGE_PATH_PREFIX);
}

/** Decodes one URL segment and lower-cases it; null when empty, malformed, or longer than {@link MAX_PAGE_SLUG_LENGTH}. */
export function DecodeSlugSegment(segment: string): string | null {
    try {
        const decoded = decodeURIComponent(segment).toLowerCase();
        // A slug longer than the MJ: Pages.Slug column can never match a page.
        return decoded.length > 0 && decoded.length <= MAX_PAGE_SLUG_LENGTH ? decoded : null;
    } catch {
        return null;
    }
}

/** Reads the slug and the sub-path from a public page address. */
export function ParsePublicPagePath(pathname: string): PublicPagePath {
    if (!IsPublicPagePath(pathname)) {
        return { Slug: null, SubPath: '' };
    }
    const [first = '', ...rest] = pathname.slice(PUBLIC_PAGE_PATH_PREFIX.length).split('/');
    return { Slug: DecodeSlugSegment(first), SubPath: rest.filter(Boolean).join('/') };
}

/** True when the value is a well-formed page slug (lower-case words joined by single hyphens). */
export function IsValidPageSlug(slug: string | null | undefined): slug is string {
    return typeof slug === 'string' && slug.length > 0 && slug.length <= MAX_PAGE_SLUG_LENGTH && SLUG_PATTERN.test(slug);
}

/**
 * Normalizes free text into a slug (`"Spring Gala 2027!"` → `spring-gala-2027`). Returns null when
 * nothing slug-worthy remains.
 */
export function NormalizePageSlug(text: string | null | undefined): string | null {
    if (typeof text !== 'string') {
        return null;
    }
    const stripped = text.normalize('NFKD').toLowerCase();
    let slug = '';
    let pendingHyphen = false;
    for (let i = 0; i < stripped.length && slug.length < MAX_PAGE_SLUG_LENGTH; i++) {
        const ch = stripped[i];
        if (ch >= '\u0300' && ch <= '\u036f') {
            continue;
        }
        const isAsciiAlnum = (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9');
        if (isAsciiAlnum) {
            if (pendingHyphen && slug.length > 0) {
                if (slug.length + 1 >= MAX_PAGE_SLUG_LENGTH) {
                    break;
                }
                slug += '-';
            }
            slug += ch;
            pendingHyphen = false;
        } else if (slug.length > 0) {
            pendingHyphen = true;
        }
    }
    return IsValidPageSlug(slug) ? slug : null;
}

/**
 * The same address with its slug in lower case. Null when the slug is already lower case, or
 * when its lower case text is not a slug (no page can match it).
 */
export function BuildLowercaseSlugPath(pathname: string): string | null {
    if (!IsPublicPagePath(pathname)) {
        return null;
    }
    const [first = '', ...rest] = pathname.slice(PUBLIC_PAGE_PATH_PREFIX.length).split('/');
    const slug = DecodeSlugSegment(first);
    if (!slug || slug === first || !SLUG_PATTERN.test(slug)) {
        return null;
    }
    return PUBLIC_PAGE_PATH_PREFIX + [slug, ...rest].join('/');
}

/**
 * The MJAPI base URL, without a trailing slash: `MJAPI_URI` when set, otherwise the GraphQL
 * server's origin.
 */
export function ResolvePublicMJAPIURL(environment: PublicHostEnvironmentLike): string {
    let configured = environment.MJAPI_URI?.trim() ?? '';
    while (configured.endsWith('/')) {
        configured = configured.slice(0, -1);
    }
    if (configured) {
        return configured;
    }
    return new URL(environment.GRAPHQL_URI).origin;
}

/** The public route that returns the default theme's published sign-in page design. */
export function BuildLoginScreenURL(environment: PublicHostEnvironmentLike): string {
    return `${ResolvePublicMJAPIURL(environment)}/auth/login-screen`;
}

/** Explorer's root. A visitor with no session sees the sign-in screen there. */
export function BuildSignInURL(): string {
    return '/';
}

/** Longest accepted hostname (RFC 1035 total length). */
export const MAX_HOSTNAME_LENGTH = 253; // RFC 1035 §2.3.4 maximum fully-qualified domain name length

/**
 * Normalizes a `Host`/`X-Forwarded-Host` value to a bare lower-case hostname (port and trailing
 * dot removed). Returns null for anything that is not a syntactically valid DNS name or IPv4.
 */
export function NormalizePageHostname(raw: string | null | undefined): string | null {
    if (typeof raw !== 'string') {
        return null;
    }
    const first = raw.split(',')[0]?.trim().toLowerCase() ?? '';
    const withoutPort = first.replace(/:\d{1,5}$/, '').replace(/\.$/, '');
    if (withoutPort.length === 0 || withoutPort.length > MAX_HOSTNAME_LENGTH) {
        return null;
    }
    const label = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
    return new RegExp(`^${label}(?:\\.${label})*$`).test(withoutPort) ? withoutPort : null;
}
