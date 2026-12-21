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

/** Query parameter that bypasses bare-root hostname routing to public pages so visitors can reach sign-in. */
export const PUBLIC_SIGN_IN_QUERY_PARAM = 'signin';

/** Options for {@link BuildSignInURL}. */
export interface BuildSignInURLOptions {
    /**
     * When true, appends `?signin=1` so a bare-root hostname route to `/p/<slug>` yields to
     * Explorer's sign-in screen instead of redirecting the visitor back to the public page.
     */
    readonly ForceSignIn?: boolean;
}

/** Explorer's root. A visitor with no session sees the sign-in screen there. */
export function BuildSignInURL(options?: BuildSignInURLOptions): string {
    return options?.ForceSignIn ? `/?${PUBLIC_SIGN_IN_QUERY_PARAM}=1` : '/';
}

/** Maps a hostname (exact or `*.` wildcard) to a public page slug for bare-root (`/`) visits. */
export interface HostnamePublicPageRoute {
    /** Exact hostname (e.g. `example.com`) or wildcard subdomain pattern (e.g. `*.example.com`). */
    readonly Hostname: string;
    /** Target public page slug (e.g. `catalog`, served at `/p/catalog`). */
    readonly Slug: string;
    /**
     * Optional Explorer path (e.g. `/app/catalog`) for a bare-root visit on this hostname that
     * goes to Explorer and not to the public page: an explicit `?signin`, or a cached session.
     * Without it such a visit stays on `/`, where Explorer opens the user's default landing.
     */
    readonly AppPath?: string;
}

/** Minimal location shape needed by {@link ResolveHostnamePublicPagePath}. */
export interface PublicPageLocationLike {
    readonly hostname: string;
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
}

/** Specificity of a hostname pattern match (`'exact'` outranks `'wildcard'`). */
export type PublicPageHostnameMatchKind = 'exact' | 'wildcard';

const AUTH_CALLBACK_PARAM_KEYS: ReadonlySet<string> = new Set([
    'code',
    'state',
    'error',
    'error_description',
    'id_token',
    'access_token',
    'session_state',
    'client_info',
]);

/**
 * Keys that mark a callback only in the URL fragment. MJAPI's magic-link redemption returns to
 * Explorer with `#token=<jwt>`; a `token` in the query string is left to the page.
 */
const AUTH_CALLBACK_FRAGMENT_PARAM_KEYS: ReadonlySet<string> = new Set([...AUTH_CALLBACK_PARAM_KEYS, 'token']);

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

/**
 * Tests whether `hostname` matches an exact or `*.`-prefixed wildcard pattern.
 * Wildcard patterns match subdomains only (not the apex domain or spoofed suffixes).
 */
export function MatchPublicPageHostname(
    hostname: string | null | undefined,
    pattern: string | null | undefined
): PublicPageHostnameMatchKind | null {
    const normalizedHost = NormalizePageHostname(hostname);
    if (!normalizedHost || typeof pattern !== 'string') {
        return null;
    }
    const trimmedPattern = pattern.trim().toLowerCase();
    if (trimmedPattern.startsWith('*.')) {
        const baseDomain = NormalizePageHostname(trimmedPattern.slice(2));
        if (!baseDomain) {
            return null;
        }
        return normalizedHost.endsWith(`.${baseDomain}`) ? 'wildcard' : null;
    }
    const exactDomain = NormalizePageHostname(trimmedPattern);
    if (!exactDomain) {
        return null;
    }
    return normalizedHost === exactDomain ? 'exact' : null;
}

function hasParamInQuery(raw: string, keys: ReadonlySet<string>): boolean {
    if (!raw) {
        return false;
    }
    const params = new URLSearchParams(raw);
    let found = false;
    params.forEach((_value, key) => {
        if (keys.has(key.toLowerCase())) {
            found = true;
        }
    });
    return found;
}

/**
 * True when `search` or `hash` contains OAuth/OIDC redirect callback parameters, or `hash` holds a
 * magic-link `token`, that Explorer's auth provider must consume before any bare-root public-page
 * redirect.
 */
export function HasPublicAuthCallbackParams(search: string, hash: string): boolean {
    return (
        hasParamInQuery(search.replace(/^\?/, ''), AUTH_CALLBACK_PARAM_KEYS) ||
        hasParamInQuery(hash.replace(/^#/, ''), AUTH_CALLBACK_FRAGMENT_PARAM_KEYS)
    );
}

/** True when `search` includes the explicit `?signin` opt-out parameter. */
export function HasExplicitSignInIntent(search: string): boolean {
    return hasParamInQuery(search.replace(/^\?/, ''), new Set([PUBLIC_SIGN_IN_QUERY_PARAM]));
}

/**
 * Resolves a bare-root (`/`) visit on a configured hostname to its `/p/<slug>` path (preserving
 * query string and hash), or returns `null` when the visit should proceed to Explorer instead
 * (non-root path, OAuth callback, explicit `?signin`, or no matching route).
 *
 * Exact hostname matches outrank `*.` wildcard matches.
 */
export function ResolveHostnamePublicPagePath(
    location: PublicPageLocationLike,
    routes: readonly HostnamePublicPageRoute[]
): string | null {
    const isBareRoot = location.pathname === '/' || location.pathname === '';
    if (!isBareRoot || routes.length === 0) {
        return null;
    }
    if (HasPublicAuthCallbackParams(location.search, location.hash) || HasExplicitSignInIntent(location.search)) {
        return null;
    }

    const route = FindHostnamePublicPageRoute(location.hostname, routes);
    if (!route) {
        return null;
    }
    return `${PUBLIC_PAGE_PATH_PREFIX}${route.Slug.trim().toLowerCase()}${location.search}${location.hash}`;
}

/**
 * The route that answers `hostname`, or null. Routes with an invalid slug are skipped. An exact
 * hostname match outranks a `*.` wildcard match; among equals the first listed wins.
 */
export function FindHostnamePublicPageRoute(
    hostname: string | null | undefined,
    routes: readonly HostnamePublicPageRoute[]
): HostnamePublicPageRoute | null {
    let wildcardRoute: HostnamePublicPageRoute | null = null;
    for (const route of routes) {
        const normalizedSlug = typeof route.Slug === 'string' ? route.Slug.trim().toLowerCase() : '';
        if (!IsValidPageSlug(normalizedSlug)) {
            continue;
        }
        const match = MatchPublicPageHostname(hostname, route.Hostname);
        if (match === 'exact') {
            return route;
        }
        if (match === 'wildcard' && !wildcardRoute) {
            wildcardRoute = route;
        }
    }
    return wildcardRoute;
}

/** True for a same-origin Explorer path: one leading slash, no query or hash, and not a public page. */
function isValidHostnameAppPath(appPath: string | undefined): appPath is string {
    return typeof appPath === 'string' && /^\/[^/\\?#][^\\?#]*$/.test(appPath) && !IsPublicPagePath(appPath);
}

/** `search` without the `?signin` parameter, with its leading `?`, or `''` when nothing is left. */
function removeSignInParam(search: string): string {
    const params = new URLSearchParams(search.replace(/^\?/, ''));
    for (const key of Array.from(params.keys())) {
        if (key.toLowerCase() === PUBLIC_SIGN_IN_QUERY_PARAM) {
            params.delete(key);
        }
    }
    const remaining = params.toString();
    return remaining ? `?${remaining}` : '';
}

/**
 * Resolves a bare-root (`/`) visit that goes to Explorer on a configured hostname to the route's
 * {@link HostnamePublicPageRoute.AppPath} (keeping the query string, minus `?signin`, and the
 * hash). Returns `null` when the address must stay as it is: a non-root path, an OAuth callback
 * (the auth provider reads it at `/`), no matching route, or a route with no valid `AppPath`.
 */
export function ResolveHostnameAppPath(
    location: PublicPageLocationLike,
    routes: readonly HostnamePublicPageRoute[]
): string | null {
    const isBareRoot = location.pathname === '/' || location.pathname === '';
    if (!isBareRoot || HasPublicAuthCallbackParams(location.search, location.hash)) {
        return null;
    }
    const route = FindHostnamePublicPageRoute(location.hostname, routes);
    if (!route || !isValidHostnameAppPath(route.AppPath)) {
        return null;
    }
    return `${route.AppPath}${removeSignInParam(location.search)}${location.hash}`;
}
