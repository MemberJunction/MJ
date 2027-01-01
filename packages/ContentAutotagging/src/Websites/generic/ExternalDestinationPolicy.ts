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
 * own careers page. Intended for use with {@link CreateSingleOrgExternalDestinationOptions} so a
 * single-organization website crawl can follow one hop onto a hosted careers portal while staying
 * strictly scoped to that organization's tenant path prefix (`ScopeToLandingPathPrefix: true`).
 */
export const COMMON_PUBLIC_ATS_HOST_PATTERNS: readonly string[] = Object.freeze([
    'boards.greenhouse.io',
    'job-boards.greenhouse.io',
    'jobs.lever.co',
    '*.bamboohr.com',
    '*.myworkdayjobs.com',
    'jobs.ashbyhq.com',
    '*.icims.com',
    '*.jazzhr.com',
    'apply.workable.com',
    'jobs.smartrecruiters.com',
    'jobs.jobvite.com',
    '*.breezy.hr',
    '*.recruitee.com',
    'recruiting.paylocity.com',
    '*.paycomonline.net',
    '*.ultipro.com',
    '*.dayforcehcm.com',
    '*.applicantpro.com',
    '*.clearcompany.com',
]);

/**
 * Builds bounded, SSRF-hardened {@link ExternalDestinationOptions} for crawling a single organization's
 * primary website plus at most one off-site hosted portal (such as an ATS career board).
 *
 * Defaults:
 * - `MaxExternalHops: 1` (never chains from the portal onto third-party sites)
 * - `MaxExternalHosts: 1` (at most one external portal origin per crawl)
 * - `ScopeToLandingPathPrefix: true` (multi-tenant portals stay locked to the landing tenant's prefix)
 * - `IncludeIframeSources: true` (discovers embedded `<iframe src="...">` job boards)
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

    return {
        MaxExternalHops: 1,
        MaxExternalHosts: 1,
        ScopeToLandingPathPrefix: true,
        IncludeIframeSources: true,
        EnforceSSRFGuard: true,
        ...overrides,
        AllowedHostPatterns: resolvedPatterns,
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
    public readonly IncludeIframeSources: boolean;
    private readonly allowedHostPatterns: readonly string[];
    private readonly allowExternalHost?: ExternalDestinationOptions['AllowExternalHost'];
    private readonly allowAnyPublicExternalHost: boolean;
    private readonly scopeToLandingPathPrefix: boolean;
    private readonly resolveExternalRootURL?: (landingUrl: string) => string;
    private readonly enforceSSRFGuard: boolean;
    private readonly urlValidator: (url: string) => Promise<void> | void;

    constructor(options: ExternalDestinationOptions = {}) {
        this.MaxExternalHops = nonNegativeInt(options.MaxExternalHops, DEFAULT_MAX_EXTERNAL_HOPS);
        this.MaxExternalHosts = nonNegativeInt(options.MaxExternalHosts, DEFAULT_MAX_EXTERNAL_HOSTS);
        this.IncludeIframeSources = options.IncludeIframeSources === true;
        this.allowedHostPatterns = (options.AllowedHostPatterns ?? []).filter((p) => typeof p === 'string' && p.trim().length > 0);
        this.allowExternalHost = options.AllowExternalHost;
        this.allowAnyPublicExternalHost = options.AllowAnyPublicExternalHost === true;
        this.scopeToLandingPathPrefix = options.ScopeToLandingPathPrefix !== false;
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

        if (context.NextExternalHops > this.MaxExternalHops) {
            return {
                Allowed: false,
                TargetOrigin: targetOrigin,
                Reason: `external hop count ${context.NextExternalHops} exceeds MaxExternalHops (${this.MaxExternalHops})`,
            };
        }

        const alreadyAdmitted = context.AdmittedExternalOrigins.includes(targetOrigin);
        if (!alreadyAdmitted && context.AdmittedExternalOrigins.length >= this.MaxExternalHosts) {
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

        const externalRootURL = this.resolveRootForLanding(syntax.Parsed.href);
        return {
            Allowed: true,
            ExternalRootURL: externalRootURL,
            ExternalHops: context.NextExternalHops,
            TargetOrigin: targetOrigin,
        };
    }

    /** Checks whether `parsedUrl` is permitted by `AllowedHostPatterns` or explicit opt-in flags. */
    private isHostAllowedByConfig(parsedUrl: URL): boolean {
        if (this.allowedHostPatterns.length > 0) {
            return this.allowedHostPatterns.some((pattern) => HostMatchesPattern(parsedUrl, pattern));
        }
        return Boolean(this.allowExternalHost) || this.allowAnyPublicExternalHost;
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
