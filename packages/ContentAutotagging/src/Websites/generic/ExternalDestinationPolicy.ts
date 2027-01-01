/**
 * @fileoverview Bounded, SSRF-hardened off-site destination policy for {@link WebsiteCrawl}.
 *
 * Allows a crawl rooted on one origin to follow a bounded number of off-site host hops (by default,
 * at most 1 hop to 1 external host, scoped to the landing tenant's path prefix) so a crawler can
 * inspect a linked or embedded external portal without ever escaping onto the open web or reaching
 * private, loopback, link-local, or cloud-metadata network addresses.
 *
 * @module @memberjunction/content-autotagging
 */

import { isIP } from 'node:net';
import { AssertPublicUrl, IsBlockedIPAddress } from '@memberjunction/network-utils';

/** Default maximum off-site origin hops allowed from the crawl's root origin. */
export const DEFAULT_MAX_EXTERNAL_HOPS = 1; // single-hop bound: root origin -> one external portal, never a 2nd off-site jump

/** Default maximum distinct external origins admitted during one crawl. */
export const DEFAULT_MAX_EXTERNAL_HOSTS = 1; // prevents a single homepage from fanning out across many unrelated external hosts

/** Reserved internal hostnames and suffixes refused synchronously before DNS resolution. */
const BLOCKED_HOSTNAME_SUFFIXES: readonly string[] = ['.localhost', '.local', '.internal', '.home.arpa'];

/** File extensions treated as document endpoints when deriving a landing directory path prefix. */
const FILE_LEAF_EXTENSION = /\.(?:html?|xhtml|php|aspx?|jsp|cfm)$/i;

/**
 * Standard public applicant-tracking-system (ATS) host patterns commonly linked from an organization's
 * own careers page, where each organization's postings are isolated either by a dedicated subdomain
 * (`*.bamboohr.com`, `*.myworkdayjobs.com`, `*.applytojob.com`, etc.) or by a non-root tenant path
 * prefix on a shared host (`boards.greenhouse.io/<tenant>`, `jobs.lever.co/<tenant>`, etc.).
 *
 * Query-parameter-only multi-tenant portals are intentionally excluded from this default allowlist.
 * Intended for use with {@link CreateSingleOrgExternalDestinationOptions}.
 */
export const COMMON_PUBLIC_ATS_HOST_PATTERNS: readonly string[] = Object.freeze([
    'boards.greenhouse.io',
    'job-boards.greenhouse.io',
    'jobs.lever.co',
    'jobs.ashbyhq.com',
    'apply.workable.com',
    'jobs.smartrecruiters.com',
    'careers.smartrecruiters.com',
    'jobs.jobvite.com',
    '*.bamboohr.com',
    '*.myworkdayjobs.com',
    '*.icims.com',
    '*.applytojob.com',
    '*.breezy.hr',
    '*.recruitee.com',
    '*.applicantpro.com',
    '*.clearcompany.com',
]);

/**
 * Known same-vendor ATS host alias groups where two hostnames serve the exact same tenant
 * (e.g. `boards.greenhouse.io/<org>` ↔ `job-boards.greenhouse.io/<org>`,
 * `careers.smartrecruiters.com/<org>` ↔ `jobs.smartrecruiters.com/<org>`).
 * Alias equivalence applies across all transition kinds (`redirect`, `link`, `iframe`, `selection`)
 * and against already-admitted roots without consuming an extra origin or root slot (a transition
 * originating on the crawl's root site still counts as the first external hop).
 */
export const COMMON_PUBLIC_ATS_ALIAS_HOST_GROUPS: ReadonlyArray<readonly string[]> = Object.freeze([
    Object.freeze(['boards.greenhouse.io', 'job-boards.greenhouse.io']),
    Object.freeze(['jobs.smartrecruiters.com', 'careers.smartrecruiters.com']),
]);

/** Exact shared path-tenant hosts from {@link COMMON_PUBLIC_ATS_HOST_PATTERNS} (never scoped to `'/'` even under wildcard patterns). */
const KNOWN_SHARED_PATH_TENANT_HOSTS: ReadonlySet<string> = new Set(
    COMMON_PUBLIC_ATS_HOST_PATTERNS.filter((p) => !p.startsWith('*.')),
);

/**
 * Reserved non-tenant leftmost subdomain labels on wildcard ATS domains (such as vendor marketing,
 * support, or login hosts like `www.bamboohr.com` linked from "Powered by" footers). Rejected before
 * consuming the single external host/root slot so the organization's real tenant board is not starved.
 */
export const RESERVED_NON_TENANT_SUBDOMAINS: ReadonlySet<string> = new Set([
    'www',
    'app',
    'login',
    'auth',
    'help',
    'support',
    'docs',
    'blog',
    'status',
    'api',
    'developers',
    'developer',
    'marketing',
    'info',
    'mail',
    'static',
    'cdn',
    'assets',
]);

/** Valid tenant slug characters accepted in Greenhouse embed `?for=<tenant>` query parameters. */
const GREENHOUSE_TENANT_SLUG = /^[a-z0-9][a-z0-9_-]*$/i;

/** Greenhouse shared hosts that support `/embed/job_board?for=<tenant>` iframe landings. */
function isGreenhouseBoardHost(hostname: string): boolean {
    const host = normalizeHostname(hostname);
    return host === 'boards.greenhouse.io' || host === 'job-boards.greenhouse.io';
}

/**
 * Extracts a validated Greenhouse tenant root URL (`https://<host>/<tenant>`) from an embed URL
 * such as `https://boards.greenhouse.io/embed/job_board?for=acme`. Returns `null` if the URL is not
 * a Greenhouse `/embed/` URL or does not carry a valid `?for=<tenant>` slug.
 */
function resolveGreenhouseEmbedRoot(rawUrl: string): string | null {
    try {
        const parsed = new URL(rawUrl);
        if (!isGreenhouseBoardHost(parsed.hostname)) {
            return null;
        }
        const pathLower = parsed.pathname.toLowerCase();
        if (pathLower !== '/embed' && !pathLower.startsWith('/embed/')) {
            return null;
        }
        const tenant = parsed.searchParams.get('for')?.trim() ?? '';
        if (!GREENHOUSE_TENANT_SLUG.test(tenant)) {
            return null;
        }
        return `${parsed.origin}/${tenant}`;
    } catch {
        return null;
    }
}

/** Returns true when `rawUrl` targets a Greenhouse `/embed/` path (which requires a valid `?for=` tenant). */
function isGreenhouseEmbedPath(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl);
        if (!isGreenhouseBoardHost(parsed.hostname)) {
            return false;
        }
        const pathLower = parsed.pathname.toLowerCase();
        return pathLower === '/embed' || pathLower.startsWith('/embed/');
    } catch {
        return false;
    }
}

/** Shared exact hosts where a known first path segment is a shared namespace preceding the tenant slug. */
const SHARED_HOST_FIXED_PREFIXES: Readonly<Record<string, readonly string[]>> = {
    'jobs.jobvite.com': ['careers'],
};

/** Shared exact hosts where a first path segment is a tenant-less short-link prefix (never a valid tenant slug). */
const SHARED_HOST_RESERVED_FIRST_SEGMENTS: Readonly<Record<string, readonly string[]>> = {
    'apply.workable.com': ['j'],
};

/**
 * Returns true when `rawUrl` matches a `*.domain` wildcard pattern in `allowedPatterns` (not an exact
 * host pattern) and its leftmost subdomain label is in {@link RESERVED_NON_TENANT_SUBDOMAINS} (e.g. `www.bamboohr.com`).
 */
function isReservedWildcardSubdomain(rawUrl: string, allowedPatterns: readonly string[]): boolean {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return false;
    }
    const host = normalizeHostname(parsed.hostname);
    if (KNOWN_SHARED_PATH_TENANT_HOSTS.has(host)) {
        return false;
    }
    const matchedPatterns = allowedPatterns.filter((pattern) => HostMatchesPattern(parsed, pattern));
    if (matchedPatterns.length === 0) {
        return false;
    }
    const matchedExact = matchedPatterns.some((pattern) => !pattern.trim().toLowerCase().startsWith('*.'));
    if (matchedExact) {
        return false;
    }
    const firstLabel = host.split('.')[0];
    return RESERVED_NON_TENANT_SUBDOMAINS.has(firstLabel);
}

/**
 * Derives the organization-level tenant root URL for a single-org external destination crawl:
 * - Greenhouse `/embed/job_board?for=<tenant>` → `https://<host>/<tenant>`
 * - Subdomain-tenant hosts (matched via `*.domain` wildcard patterns) → `https://<host>/` (returning `null` for reserved non-tenant subdomains such as `www`)
 * - Shared exact-match hosts (e.g. `boards.greenhouse.io/<tenant>/jobs/1`) → `https://<host>/<tenant>`
 *   (or `https://<host>/<fixed>/<tenant>` for hosts with a fixed namespace prefix like `jobs.jobvite.com/careers/<tenant>`)
 * Returns `null` when a shared exact-match host lacks a valid tenant segment (e.g. bare `/` or bare `/careers`)
 * or when a wildcard host uses a reserved non-tenant subdomain (e.g. `www.bamboohr.com`).
 */
function resolveSingleOrgTenantRoot(
    landingUrl: string,
    allowedPatterns: readonly string[],
    scopeToLandingPathPrefix: boolean,
): string | null {
    const ghEmbedRoot = resolveGreenhouseEmbedRoot(landingUrl);
    if (ghEmbedRoot) {
        return ghEmbedRoot;
    }
    if (isReservedWildcardSubdomain(landingUrl, allowedPatterns)) {
        return null;
    }
    if (!scopeToLandingPathPrefix) {
        return DeriveExternalRootURL(landingUrl, false);
    }

    let parsed: URL;
    try {
        parsed = new URL(landingUrl);
    } catch {
        return null;
    }

    const host = normalizeHostname(parsed.hostname);
    const matchedPatterns = allowedPatterns.filter((pattern) => HostMatchesPattern(parsed, pattern));
    const isKnownSharedPathHost = KNOWN_SHARED_PATH_TENANT_HOSTS.has(host);
    const hasWildcardMatch = !isKnownSharedPathHost && matchedPatterns.some((pattern) => pattern.trim().toLowerCase().startsWith('*.'));
    if (hasWildcardMatch) {
        // Subdomain itself isolates the tenant (e.g. <tenant>.bamboohr.com, careers-<tenant>.icims.com).
        return `${parsed.origin}/`;
    }

    const isExactOnlyMatch =
        isKnownSharedPathHost ||
        (matchedPatterns.length > 0 && matchedPatterns.every((pattern) => !pattern.trim().toLowerCase().startsWith('*.')));
    if (!isExactOnlyMatch) {
        return DeriveExternalRootURL(landingUrl, true);
    }

    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    if (segments.length === 0) {
        return null;
    }
    const firstLower = segments[0].toLowerCase();
    const reservedSegments = SHARED_HOST_RESERVED_FIRST_SEGMENTS[host];
    if (reservedSegments && reservedSegments.includes(firstLower)) {
        return null;
    }
    const fixedPrefixes = SHARED_HOST_FIXED_PREFIXES[host];
    if (fixedPrefixes && fixedPrefixes.includes(firstLower)) {
        if (segments.length < 2) {
            return null;
        }
        return `${parsed.origin}/${segments[0]}/${segments[1]}`;
    }
    return `${parsed.origin}/${segments[0]}`;
}

/**
 * Builds bounded, SSRF-hardened {@link ExternalDestinationOptions} for crawling a single organization's
 * primary website plus at most one off-site hosted portal (such as an ATS career board).
 *
 * Defaults:
 * - `MaxExternalHops: 1` (never chains from the portal onto third-party sites)
 * - `MaxExternalHosts: 1` (at most one external portal origin per crawl)
 * - `MaxExternalRoots: 1` (at most one external tenant root per crawl, preventing sibling-tenant drift on shared ATS hosts)
 * - `ScopeToLandingPathPrefix: true` (derives the tenant root: `/<tenant>` on shared exact-match hosts, `/` on subdomain-tenant wildcard hosts)
 * - `RequireNonRootPathOnExactHosts: true` (shared exact-host boards like `jobs.lever.co/` must include a tenant path segment)
 * - `IncludeIframeSources: true` (discovers embedded `<iframe src="...">` job boards, normalizing Greenhouse `/embed/job_board?for=<tenant>` to `/<tenant>`)
 * - `EnforceSSRFGuard: true` (DNS-backed public IP validation on every external transition)
 *
 * Passing `undefined` for `allowedHostPatterns` uses {@link COMMON_PUBLIC_ATS_HOST_PATTERNS}; passing
 * an explicit empty array `[]` preserves fail-closed behavior unless `overrides.AllowExternalHost` or
 * `overrides.AllowAnyPublicExternalHost` is explicitly provided.
 */
export function CreateSingleOrgExternalDestinationOptions(
    allowedHostPatterns?: readonly string[],
    overrides?: Partial<ExternalDestinationOptions>,
): ExternalDestinationOptions {
    const resolvedPatterns =
        overrides?.AllowedHostPatterns !== undefined
            ? [...overrides.AllowedHostPatterns]
            : allowedHostPatterns !== undefined
              ? [...allowedHostPatterns]
              : [...COMMON_PUBLIC_ATS_HOST_PATTERNS];

    const callerAllow = overrides?.AllowExternalHost;
    const callerResolveRoot = overrides?.ResolveExternalRootURL;
    const scopeToPrefix = overrides?.ScopeToLandingPathPrefix ?? true;
    const requireNonRootOnExact = overrides?.RequireNonRootPathOnExactHosts ?? true;
    const hasAnyAuthorizedHostRule =
        resolvedPatterns.length > 0 || Boolean(callerAllow) || overrides?.AllowAnyPublicExternalHost === true;

    return {
        ...overrides,
        MaxExternalHops: overrides?.MaxExternalHops ?? 1,
        MaxExternalHosts: overrides?.MaxExternalHosts ?? 1,
        MaxExternalRoots: overrides?.MaxExternalRoots ?? 1,
        ScopeToLandingPathPrefix: scopeToPrefix,
        RequireNonRootPathOnExactHosts: requireNonRootOnExact,
        IncludeIframeSources: overrides?.IncludeIframeSources ?? true,
        EnforceSSRFGuard: overrides?.EnforceSSRFGuard ?? true,
        AliasHostGroups: overrides?.AliasHostGroups ?? COMMON_PUBLIC_ATS_ALIAS_HOST_GROUPS,
        AllowedHostPatterns: resolvedPatterns,
        ResolveExternalRootURL: (landingUrl: string) => {
            if (callerResolveRoot) {
                return callerResolveRoot(landingUrl);
            }
            const tenantRoot = resolveSingleOrgTenantRoot(landingUrl, resolvedPatterns, scopeToPrefix);
            return tenantRoot ?? DeriveExternalRootURL(landingUrl, scopeToPrefix);
        },
        ...(hasAnyAuthorizedHostRule
            ? {
                  AllowExternalHost: async (fromUrl, toUrl, context) => {
                      if (!callerResolveRoot) {
                          if (isReservedWildcardSubdomain(toUrl, resolvedPatterns)) {
                              return false;
                          }
                          if (isGreenhouseEmbedPath(toUrl) && !resolveGreenhouseEmbedRoot(toUrl)) {
                              return false;
                          }
                          if (scopeToPrefix && requireNonRootOnExact && resolveSingleOrgTenantRoot(toUrl, resolvedPatterns, true) === null) {
                              return false;
                          }
                      }
                      if (callerAllow) {
                          return callerAllow(fromUrl, toUrl, context);
                      }
                      return true;
                  },
              }
            : { AllowExternalHost: undefined }),
    };
}

/** Context supplied to {@link ExternalDestinationOptions.AllowExternalHost}. */
export interface ExternalDestinationContext {
    /** Seed URL of the crawl. */
    SeedURL: string;
    /** Root URL of the crawl. */
    RootURL: string;
    /** Current external hop count of `fromUrl` (0 on the root origin, 1 on the first external host). */
    CurrentExternalHops: number;
    /** External hop count if this transition is accepted. */
    NextExternalHops: number;
    /** How the link/transition was discovered (`link`, `iframe`, `redirect`, `selection`). */
    TransitionKind: 'link' | 'iframe' | 'redirect' | 'selection';
    /** Origins already admitted during this crawl. */
    AdmittedExternalOrigins: readonly string[];
    /** External tenant root URLs already admitted during this crawl (used with `MaxExternalRoots`). */
    AdmittedExternalRoots?: readonly string[];
}

/** Configuration for bounded external destination following in {@link WebsiteCrawl}. */
export interface ExternalDestinationOptions {
    /**
     * Maximum off-site origin hops allowed from the root origin. Default: `1`.
     * Set `0` to disallow all off-site transitions.
     */
    MaxExternalHops?: number;
    /**
     * Maximum distinct external origins that may be admitted across one crawl. Default: `1`.
     */
    MaxExternalHosts?: number;
    /**
     * Optional maximum number of distinct external tenant root URLs that may be admitted across one crawl
     * (e.g. `1` ensures a crawl cannot admit both `boards.greenhouse.io/org-a` and `boards.greenhouse.io/org-b`).
     * Unset: unlimited within `MaxExternalHosts`.
     */
    MaxExternalRoots?: number;
    /**
     * When true, transitions matching only exact (non-wildcard) host patterns in `AllowedHostPatterns`
     * must resolve to a non-root tenant path prefix (rejecting bare shared hosts such as `https://jobs.lever.co/`),
     * while subdomain-wildcard hosts (`*.bamboohr.com`) remain allowed at `/`. Default: `false`.
     */
    RequireNonRootPathOnExactHosts?: boolean;
    /**
     * Optional groups of same-vendor alias hostnames (e.g. `[['boards.greenhouse.io', 'job-boards.greenhouse.io']]`).
     * Applies across all transition kinds (`redirect`, `link`, `iframe`, `selection`) and against already-admitted
     * roots: two hosts in the same group with an identical non-root tenant path are treated as the same destination
     * without consuming an extra origin or root slot (a transition from the crawl's root site still counts as hop 1;
     * SSRF, allowlist, and `robots.txt` checks still run).
     */
    AliasHostGroups?: ReadonlyArray<readonly string[]>;
    /**
     * Hostname patterns permitted as external destinations. Supports:
     * - Exact hostnames: `'boards.greenhouse.io'` (standard port only unless `host:port` is specified).
     * - Subdomain wildcards: `'*.bamboohr.com'` (requires at least one subdomain label; never matches the apex or suffix spoofs).
     * Bare `'*'` is rejected; use {@link AllowAnyPublicExternalHost} to explicitly permit any public host.
     */
    AllowedHostPatterns?: readonly string[];
    /**
     * Optional predicate called after scheme, SSRF, hop-cap, and `AllowedHostPatterns` checks succeed.
     * Returning `false` rejects the external transition.
     */
    AllowExternalHost?: (fromUrl: string, toUrl: string, context: ExternalDestinationContext) => boolean | Promise<boolean>;
    /**
     * Explicitly allow any public external host (still bounded by `MaxExternalHops`, `MaxExternalHosts`,
     * and SSRF validation) even when neither `AllowedHostPatterns` nor `AllowExternalHost` is configured.
     * Default: `false` (fail-closed).
     */
    AllowAnyPublicExternalHost?: boolean;
    /**
     * Scope subsequent links on an admitted external origin to the landing URL's path prefix (e.g.
     * `https://boards.example.com/org-a` cannot crawl `/org-b`). Default: `true`.
     */
    ScopeToLandingPathPrefix?: boolean;
    /**
     * Optional hook returning the external root URL used to scope links after landing on `landingUrl`.
     * Overrides the default derived from {@link ScopeToLandingPathPrefix}.
     */
    ResolveExternalRootURL?: (landingUrl: string) => string;
    /**
     * Also discover off-site `<iframe src="...">` URLs on crawled HTML pages when evaluating external
     * destinations. Default: `false`.
     */
    IncludeIframeSources?: boolean;
    /**
     * Run full DNS-backed SSRF validation ({@link AssertPublicUrl}) before admitting any external URL.
     * Default: `true`. Only disable in isolated offline test harnesses where DNS is unavailable.
     */
    EnforceSSRFGuard?: boolean;
    /**
     * Optional custom URL validator replacing {@link AssertPublicUrl} (intended for deterministic unit tests).
     * Must throw on unsafe URLs.
     */
    UrlValidator?: (url: string) => Promise<void> | void;
}

/** Result of evaluating an external transition. */
export interface ExternalDestinationDecision {
    Allowed: boolean;
    /** External root URL scoping subsequent pages on this external origin when allowed. */
    ExternalRootURL?: string;
    /** External hop count of the target URL when allowed. */
    ExternalHops?: number;
    /** Normalized target origin (`scheme://host[:port]`) when parsed. */
    TargetOrigin?: string;
    /**
     * True when the transition matched an already-admitted external destination via `AliasHostGroups`
     * with the identical non-root tenant path (so no extra origin or root slot is consumed).
     */
    AliasEquivalent?: boolean;
    /** Diagnostic reason when rejected. */
    Reason?: string;
}

/** Strips brackets from an IPv6 literal hostname (`[::1]` → `::1`). */
function unbracketIPv6(hostname: string): string {
    return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

/** Normalizes a hostname for pattern comparison: lowercase with a single trailing FQDN dot removed. */
function normalizeHostname(hostname: string): string {
    const lower = unbracketIPv6(hostname).toLowerCase();
    return lower.endsWith('.') ? lower.slice(0, -1) : lower;
}

/**
 * Synchronously checks whether a URL is syntactically safe as a public HTTP(S) external destination:
 * - Parses cleanly with `http:` or `https:` scheme
 * - Contains no embedded `username` or `password`
 * - Hostname is non-empty, contains no empty labels (`..`), is not `localhost` / `*.localhost` /
 *   `*.local` / `*.internal` / `*.home.arpa`, and if it is an IPv4 or IPv6 literal, is not in any
 *   private, loopback, link-local, multicast, or reserved CIDR ({@link IsBlockedIPAddress}).
 */
export function ValidatePublicExternalUrlSyntax(rawUrl: string): { Valid: true; Parsed: URL } | { Valid: false; Reason: string } {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        return { Valid: false, Reason: 'malformed URL' };
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return { Valid: false, Reason: `unsupported scheme '${parsed.protocol}'` };
    }
    if (parsed.username || parsed.password) {
        return { Valid: false, Reason: 'embedded credentials in URL are not allowed' };
    }
    const rawHost = unbracketIPv6(parsed.hostname);
    if (!rawHost) {
        return { Valid: false, Reason: 'missing hostname' };
    }
    const host = normalizeHostname(rawHost);
    if (!host || host.includes('..') || host.startsWith('.')) {
        return { Valid: false, Reason: 'invalid hostname syntax' };
    }
    if (host === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
        return { Valid: false, Reason: 'reserved local hostname is blocked' };
    }
    if (isIP(rawHost) !== 0 && IsBlockedIPAddress(rawHost)) {
        return { Valid: false, Reason: 'private or reserved IP address is blocked' };
    }
    return { Valid: true, Parsed: parsed };
}

/**
 * Checks whether a parsed URL matches an allowlist host pattern (`'example.com'`, `'example.com:8443'`,
 * or `'*.example.com'`). Bare `'*'` always returns `false`.
 */
export function HostMatchesPattern(parsedUrl: URL, rawPattern: string): boolean {
    const trimmed = rawPattern.trim().toLowerCase();
    if (!trimmed || trimmed === '*' || trimmed.includes('/') || trimmed.includes('?') || trimmed.includes('#')) {
        return false;
    }

    let patternHost = trimmed;
    let patternPort = '';
    const lastColon = trimmed.lastIndexOf(':');
    if (lastColon > 0 && !trimmed.startsWith('[')) {
        patternHost = trimmed.slice(0, lastColon);
        patternPort = trimmed.slice(lastColon + 1);
        if (!/^\d+$/.test(patternPort)) {
            return false;
        }
    }

    // Standard port check: if pattern specifies no port, require default port (empty in WHATWG URL).
    if (patternPort) {
        const effectivePort = parsedUrl.port || (parsedUrl.protocol === 'https:' ? '443' : '80');
        if (effectivePort !== patternPort) {
            return false;
        }
    } else if (parsedUrl.port !== '') {
        return false;
    }

    const host = normalizeHostname(parsedUrl.hostname);
    const normalizedPatternHost = patternHost.endsWith('.') ? patternHost.slice(0, -1) : patternHost;
    if (!normalizedPatternHost || normalizedPatternHost === '*') {
        return false;
    }

    if (normalizedPatternHost.startsWith('*.')) {
        const baseDomain = normalizedPatternHost.slice(2);
        if (!baseDomain || baseDomain.includes('*') || !baseDomain.includes('.')) {
            return false;
        }
        return host.endsWith(`.${baseDomain}`) && host.length > baseDomain.length + 1;
    }

    if (normalizedPatternHost.includes('*')) {
        return false;
    }
    return host === normalizedPatternHost;
}

/**
 * Derives the scoping root URL for an admitted external destination from its landing URL.
 *
 * When `scopeToLandingPathPrefix` is true, strips any file-like trailing leaf (`index.html`, etc.)
 * and keeps the landing path segment prefix so multi-tenant portals (`https://boards.example.com/org-a`)
 * cannot escape into sibling tenants (`/org-b`). When false, scopes to the external origin root.
 */
export function DeriveExternalRootURL(landingUrl: string, scopeToLandingPathPrefix: boolean): string {
    const parsed = new URL(landingUrl);
    if (!scopeToLandingPathPrefix) {
        return `${parsed.origin}/`;
    }
    const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
    if (segments.length > 0 && FILE_LEAF_EXTENSION.test(segments[segments.length - 1])) {
        segments.pop();
    }
    return segments.length > 0 ? `${parsed.origin}/${segments.join('/')}` : `${parsed.origin}/`;
}

/** Resolves a non-negative integer option with fallback. */
function nonNegativeInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/**
 * Policy controller enforcing bounded off-site hops, tenant path-prefix scoping, host allowlists,
 * and SSRF validation for {@link WebsiteCrawl}.
 */
export class ExternalDestinationPolicy {
    public readonly MaxExternalHops: number;
    public readonly MaxExternalHosts: number;
    public readonly MaxExternalRoots: number | null;
    public readonly IncludeIframeSources: boolean;
    private readonly allowedHostPatterns: readonly string[];
    private readonly allowExternalHost?: ExternalDestinationOptions['AllowExternalHost'];
    private readonly allowAnyPublicExternalHost: boolean;
    private readonly scopeToLandingPathPrefix: boolean;
    private readonly requireNonRootPathOnExactHosts: boolean;
    private readonly aliasHostGroups: ReadonlyArray<ReadonlySet<string>>;
    private readonly resolveExternalRootURL?: (landingUrl: string) => string;
    private readonly enforceSSRFGuard: boolean;
    private readonly urlValidator: (url: string) => Promise<void> | void;

    constructor(options: ExternalDestinationOptions = {}) {
        this.MaxExternalHops = nonNegativeInt(options.MaxExternalHops, DEFAULT_MAX_EXTERNAL_HOPS);
        this.MaxExternalHosts = nonNegativeInt(options.MaxExternalHosts, DEFAULT_MAX_EXTERNAL_HOSTS);
        this.MaxExternalRoots =
            options.MaxExternalRoots === undefined
                ? null
                : typeof options.MaxExternalRoots === 'number' && Number.isFinite(options.MaxExternalRoots) && options.MaxExternalRoots >= 0
                  ? Math.floor(options.MaxExternalRoots)
                  : 0;
        this.IncludeIframeSources = options.IncludeIframeSources === true;
        this.allowedHostPatterns = (options.AllowedHostPatterns ?? []).filter((p) => typeof p === 'string' && p.trim().length > 0);
        this.allowExternalHost = options.AllowExternalHost;
        this.allowAnyPublicExternalHost = options.AllowAnyPublicExternalHost === true;
        this.scopeToLandingPathPrefix = options.ScopeToLandingPathPrefix !== false;
        this.requireNonRootPathOnExactHosts = options.RequireNonRootPathOnExactHosts === true;
        this.aliasHostGroups = (options.AliasHostGroups ?? [])
            .map((group) => new Set(group.map((h) => normalizeHostname(h.trim())).filter((h) => h.length > 0)))
            .filter((set) => set.size > 1);
        this.resolveExternalRootURL = options.ResolveExternalRootURL;
        this.enforceSSRFGuard = options.EnforceSSRFGuard !== false;
        this.urlValidator = options.UrlValidator ?? (async (url) => { await AssertPublicUrl(url); });
    }

    /**
     * Evaluates whether transitioning from `fromUrl` to `toUrl` (on a different origin) is allowed,
     * enforcing hop limits, external host caps, host allowlists, custom predicates, and SSRF checks.
     */
    public async EvaluateTransition(
        fromUrl: string,
        toUrl: string,
        context: ExternalDestinationContext,
    ): Promise<ExternalDestinationDecision> {
        const syntax = ValidatePublicExternalUrlSyntax(toUrl);
        if (syntax.Valid === false) {
            return { Allowed: false, Reason: syntax.Reason };
        }
        const targetOrigin = syntax.Parsed.origin;
        const derivedRootURL = this.resolveRootForLanding(syntax.Parsed.href);
        const admittedRoots = context.AdmittedExternalRoots ?? [];

        // Same-vendor alias equivalence (e.g. boards.greenhouse.io <-> job-boards.greenhouse.io,
        // careers.smartrecruiters.com <-> jobs.smartrecruiters.com) AND same-host http->https upgrades
        // for the exact same tenant:
        // - Preserves CurrentExternalHops when transitioning from an already-external page.
        // - Reuses the already-admitted origin & root slot from either an external page or a root-site page.
        const isSameTenantAliasHop =
            context.CurrentExternalHops > 0 && this.isEquivalentSameTenantTransition(fromUrl, derivedRootURL);
        const matchesAdmittedAliasTenant =
            isSameTenantAliasHop ||
            admittedRoots.some((admitted) => this.isEquivalentSameTenantRoot(admitted, derivedRootURL));
        const effectiveNextHops = isSameTenantAliasHop ? context.CurrentExternalHops : context.NextExternalHops;

        if (effectiveNextHops > this.MaxExternalHops) {
            return {
                Allowed: false,
                TargetOrigin: targetOrigin,
                Reason: `external hop count ${effectiveNextHops} exceeds MaxExternalHops (${this.MaxExternalHops})`,
            };
        }

        const alreadyAdmitted = context.AdmittedExternalOrigins.includes(targetOrigin);
        if (!matchesAdmittedAliasTenant && !alreadyAdmitted && context.AdmittedExternalOrigins.length >= this.MaxExternalHosts) {
            return {
                Allowed: false,
                TargetOrigin: targetOrigin,
                Reason: `external host cap (${this.MaxExternalHosts}) already reached`,
            };
        }

        const hostAuthorized = this.isHostAllowedByConfig(syntax.Parsed);
        if (!hostAuthorized) {
            return {
                Allowed: false,
                TargetOrigin: targetOrigin,
                Reason: `host '${syntax.Parsed.host}' is not authorized by AllowedHostPatterns`,
            };
        }

        if (this.enforceSSRFGuard) {
            const ssrfFailure = await this.runSSRFValidation(syntax.Parsed.href);
            if (ssrfFailure) {
                return { Allowed: false, TargetOrigin: targetOrigin, Reason: ssrfFailure };
            }
        }

        if (this.allowExternalHost) {
            const permitted = await this.allowExternalHost(fromUrl, syntax.Parsed.href, context);
            if (!permitted) {
                return { Allowed: false, TargetOrigin: targetOrigin, Reason: 'rejected by AllowExternalHost predicate' };
            }
        }

        if (this.requireNonRootPathOnExactHosts && this.matchedOnlyExactHostPatterns(syntax.Parsed) && isRootPathOnly(derivedRootURL)) {
            return {
                Allowed: false,
                TargetOrigin: targetOrigin,
                Reason: `shared multi-tenant host '${syntax.Parsed.host}' requires a non-root tenant path prefix`,
            };
        }

        let effectiveRootURL = derivedRootURL;
        if (!matchesAdmittedAliasTenant && this.MaxExternalRoots !== null) {
            const matchingAdmittedRoot = admittedRoots.find((admitted) => isSameOrSubRoot(derivedRootURL, admitted));
            if (matchingAdmittedRoot) {
                effectiveRootURL = matchingAdmittedRoot;
            } else if (admittedRoots.length >= this.MaxExternalRoots) {
                return {
                    Allowed: false,
                    TargetOrigin: targetOrigin,
                    Reason: `external tenant root cap (${this.MaxExternalRoots}) already reached`,
                };
            }
        }

        return {
            Allowed: true,
            ExternalRootURL: effectiveRootURL,
            ExternalHops: effectiveNextHops,
            TargetOrigin: targetOrigin,
            ...(matchesAdmittedAliasTenant ? { AliasEquivalent: true } : {}),
        };
    }

    /**
     * Returns true when `fromUrl` and `targetRootURL` represent the same tenant via either a same-vendor
     * alias host group or a same-host `http:` -> `https:` upgrade.
     */
    private isEquivalentSameTenantTransition(fromUrl: string, targetRootURL: string): boolean {
        const fromRoot = this.resolveRootForLanding(fromUrl);
        return this.isEquivalentSameTenantRoot(fromRoot, targetRootURL);
    }

    /**
     * Returns true when `targetRoot` is equivalent to `priorRoot` for the same tenant via:
     * 1. A same-host `http:` → `https:` upgrade on default ports with an identical tenant root path
     *    (including `'/'` on subdomain-tenant hosts; never `https:` → `http:` downgrades), OR
     * 2. Two distinct hostnames in the same `AliasHostGroups` group with an identical non-root tenant path.
     */
    private isEquivalentSameTenantRoot(priorRoot: string, targetRoot: string): boolean {
        return isSameHostHttpToHttpsUpgrade(priorRoot, targetRoot) || this.areAliasSameTenantRoots(priorRoot, targetRoot);
    }

    /**
     * Returns true when `rootA` and `rootB` sit on two hostnames in the same configured `AliasHostGroups`
     * group and share the exact same non-root tenant path (case-insensitive, never matching `'/'` or sibling tenants).
     */
    private areAliasSameTenantRoots(rootA: string, rootB: string): boolean {
        if (this.aliasHostGroups.length === 0) {
            return false;
        }
        let parsedA: URL;
        let parsedB: URL;
        try {
            parsedA = new URL(rootA);
            parsedB = new URL(rootB);
        } catch {
            return false;
        }
        const hostA = normalizeHostname(parsedA.hostname);
        const hostB = normalizeHostname(parsedB.hostname);
        if (hostA === hostB) {
            return false;
        }
        const sameVendorGroup = this.aliasHostGroups.some((group) => group.has(hostA) && group.has(hostB));
        if (!sameVendorGroup) {
            return false;
        }
        const pathA = normalizedRootPath(rootA);
        const pathB = normalizedRootPath(rootB);
        return Boolean(pathA && pathB && pathA !== '/' && pathA.toLowerCase() === pathB.toLowerCase());
    }

    /** Checks whether `parsedUrl` is permitted by `AllowedHostPatterns` or explicit opt-in flags. */
    private isHostAllowedByConfig(parsedUrl: URL): boolean {
        if (this.allowedHostPatterns.length > 0) {
            return this.allowedHostPatterns.some((pattern) => HostMatchesPattern(parsedUrl, pattern));
        }
        return Boolean(this.allowExternalHost) || this.allowAnyPublicExternalHost;
    }

    /** Returns true when `parsedUrl` matched `AllowedHostPatterns` solely via exact (non-wildcard) host patterns. */
    private matchedOnlyExactHostPatterns(parsedUrl: URL): boolean {
        if (this.allowedHostPatterns.length === 0) {
            return false;
        }
        const matched = this.allowedHostPatterns.filter((pattern) => HostMatchesPattern(parsedUrl, pattern));
        return matched.length > 0 && matched.every((pattern) => !pattern.trim().toLowerCase().startsWith('*.'));
    }

    /** Runs async DNS/SSRF validation, returning an error message if blocked or null when safe. */
    private async runSSRFValidation(url: string): Promise<string | null> {
        try {
            await this.urlValidator(url);
            return null;
        } catch (error) {
            return error instanceof Error ? error.message : String(error);
        }
    }

    /** Computes the scoping root URL for an admitted external landing page, enforcing same-origin safety. */
    private resolveRootForLanding(landingUrl: string): string {
        if (this.resolveExternalRootURL) {
            const custom = this.resolveExternalRootURL(landingUrl);
            try {
                const customParsed = new URL(custom);
                const landingParsed = new URL(landingUrl);
                if (customParsed.origin === landingParsed.origin) {
                    return customParsed.href;
                }
            } catch {
                // Fall back to safe default below when custom callback returns invalid or cross-origin URL.
            }
        }
        return DeriveExternalRootURL(landingUrl, this.scopeToLandingPathPrefix);
    }
}

/**
 * Returns true when `targetRoot` is a same-host `http:` → `https:` upgrade of `priorRoot` on standard
 * default ports with the exact same normalized tenant root path (including `'/'` for subdomain-tenant hosts).
 * Never matches `https:` → `http:` downgrades or sibling tenants.
 */
function isSameHostHttpToHttpsUpgrade(priorRoot: string, targetRoot: string): boolean {
    try {
        const prior = new URL(priorRoot);
        const target = new URL(targetRoot);
        if (prior.protocol !== 'http:' || target.protocol !== 'https:') {
            return false;
        }
        const priorDefaultPort = prior.port === '' || prior.port === '80';
        const targetDefaultPort = target.port === '' || target.port === '443';
        if (!priorDefaultPort || !targetDefaultPort) {
            return false;
        }
        if (normalizeHostname(prior.hostname) !== normalizeHostname(target.hostname)) {
            return false;
        }
        const priorPath = normalizedRootPath(priorRoot);
        const targetPath = normalizedRootPath(targetRoot);
        return Boolean(priorPath && targetPath && priorPath.toLowerCase() === targetPath.toLowerCase());
    } catch {
        return false;
    }
}

/** Returns the normalized pathname of `rootUrl` without trailing slashes (except `'/'`). */
function normalizedRootPath(rootUrl: string): string | null {
    try {
        const parsed = new URL(rootUrl);
        return parsed.pathname.replace(/\/+$/, '') || '/';
    } catch {
        return null;
    }
}

/** Returns true when `rootUrl` has no path segments (e.g. `https://jobs.lever.co/`). */
function isRootPathOnly(rootUrl: string): boolean {
    try {
        const parsed = new URL(rootUrl);
        return parsed.pathname.split('/').filter((s) => s.length > 0).length === 0;
    } catch {
        return true;
    }
}

/**
 * Returns true when `candidateRoot` equals `admittedRoot` or is a deeper path under `admittedRoot`
 * on the exact same origin, respecting path-segment boundaries.
 */
function isSameOrSubRoot(candidateRoot: string, admittedRoot: string): boolean {
    try {
        const cand = new URL(candidateRoot);
        const adm = new URL(admittedRoot);
        if (cand.origin !== adm.origin) {
            return false;
        }
        const candPath = cand.pathname.replace(/\/+$/, '') || '/';
        const admPath = adm.pathname.replace(/\/+$/, '') || '/';
        if (admPath === '/') {
            return true;
        }
        return candPath === admPath || candPath.startsWith(`${admPath}/`);
    } catch {
        return false;
    }
}
