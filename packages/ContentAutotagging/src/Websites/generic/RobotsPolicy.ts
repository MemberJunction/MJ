/**
 * @fileoverview RFC 9309 `robots.txt` parser and policy evaluator for {@link WebsiteCrawl}.
 *
 * Implements RFC 9309 group selection (most-specific `User-Agent` product token match with `*`
 * wildcard fallback and merging of multiple matching groups), longest-match `Allow`/`Disallow`
 * precedence with `Allow` winning ties, `*` wildcard and `$` end-anchor matching without regular
 * expressions (immune to catastrophic backtracking / ReDoS), percent-encoding normalization,
 * `Sitemap:` extraction, bounded `Crawl-delay` parsing, and configurable fail-open/fail-closed
 * behavior on HTTP error responses.
 *
 * @module @memberjunction/content-autotagging
 */

/** Maximum robots.txt payload parsed per RFC 9309 §2.5 (minimum 500 KiB; rounded to 512 KiB). */
export const MAX_ROBOTS_TXT_BYTES = 512 * 1024; // RFC 9309 §2.5 >= 500 KiB parsing floor; prevents memory DoS

/** Maximum length of one robots.txt path pattern honored during matching. */
export const MAX_ROBOTS_PATTERN_LENGTH = 2_048; // bounds per-rule matching work against pathological patterns

/** Maximum rules retained per User-Agent group to prevent CPU exhaustion on adversarial files. */
export const MAX_ROBOTS_RULES_PER_GROUP = 10_000; // far above real-world robots.txt files while bounding worst-case evaluation

/** Default maximum `Crawl-delay` honored from robots.txt, in milliseconds (30 seconds). */
export const DEFAULT_MAX_ROBOTS_CRAWL_DELAY_MS = 30_000; // caps hostile Crawl-delay directives from stalling a crawl

/** Default crawler product token matched against `User-agent:` groups when none is specified. */
export const DEFAULT_ROBOTS_USER_AGENT = 'MemberJunction';

/** Behavior when fetching `/robots.txt` fails with an authorization or server error. */
export type RobotsFailureAction = 'allow' | 'disallow';

/** Configuration for parsing and enforcing a host's `robots.txt`. */
export interface RobotsPolicyOptions {
    /** Crawler `User-Agent` header or product token used to select matching `robots.txt` groups. Default: `'MemberJunction'`. */
    UserAgent?: string;
    /**
     * Policy when `/robots.txt` answers HTTP 401 or 403.
     * - `'allow'`: fail-open (RFC 9309 §2.3.1.3 treats all 4xx as unavailable).
     * - `'disallow'`: fail-closed (treat unauthorized/forbidden robots.txt as disallow-all).
     * Default: `'allow'`.
     */
    OnUnauthorized?: RobotsFailureAction;
    /**
     * Policy when `/robots.txt` answers HTTP 5xx.
     * - `'disallow'`: fail-closed (default, per RFC 9309 §2.3.1.4).
     * - `'allow'`: fail-open.
     * Default: `'disallow'`.
     */
    OnServerError?: RobotsFailureAction;
    /**
     * Policy when `/robots.txt` cannot be reached (`null` or status `0` transport error).
     * - `'allow'`: fail-open (default, preserves backwards-compatibility when a custom fetcher returns `null` for absent files).
     * - `'disallow'`: fail-closed (strict RFC 9309 §2.3.1.4 unreachable semantics).
     * Default: `'allow'`.
     */
    OnUnreachable?: RobotsFailureAction;
    /** Maximum `Crawl-delay` honored from robots.txt, in ms. Set `0` to ignore `Crawl-delay`. Default: `30_000`. */
    MaxCrawlDelayMs?: number;
}

/** Minimal HTTP response shape accepted by {@link RobotsTxtPolicy.FromHttpResponse}. */
export interface RobotsHttpResponse {
    Status: number;
    Body?: string;
    ContentType?: string;
    Blocked?: boolean;
}

/** One normalized `Allow` or `Disallow` rule in a parsed `robots.txt` group. */
export interface RobotsRule {
    Type: 'allow' | 'disallow';
    /** Normalized path pattern (collapsed `**`, without trailing `$`). */
    Pattern: string;
    /** Whether the original rule ended with `$` (exact end match). */
    AnchoredEnd: boolean;
    /** UTF-8 octet length of the normalized rule pattern used for RFC 9309 §2.2.2 longest-match precedence. */
    Specificity: number;
}

/** Detailed result of evaluating a URL or path against a {@link RobotsTxtPolicy}. */
export interface RobotsEvaluationResult {
    Allowed: boolean;
    MatchedRule: RobotsRule | null;
    Reason: 'allowed-by-rule' | 'disallowed-by-rule' | 'no-matching-rule' | 'allow-all' | 'disallow-all';
}

interface ParsedRobotsGroup {
    Agents: string[];
    Rules: RobotsRule[];
    CrawlDelayMs: number | null;
}

/** Unreserved ASCII characters per RFC 3986 §2.3 that RFC 9309 §2.2.2 normalizes out of percent-encoding. */
function isUnreservedAsciiByte(byte: number): boolean {
    return (
        (byte >= 0x41 && byte <= 0x5a) || // A-Z
        (byte >= 0x61 && byte <= 0x7a) || // a-z
        (byte >= 0x30 && byte <= 0x39) || // 0-9
        byte === 0x2d || // -
        byte === 0x2e || // .
        byte === 0x5f || // _
        byte === 0x7e // ~
    );
}

/**
 * Extracts a normalized product token from a `User-Agent` header value for RFC 9309 matching.
 *
 * Examples:
 * - `'MyCrawler/1.0 (+https://example.com)'` → `'mycrawler'`
 * - `'Mozilla/5.0 (compatible; MemberJunction/1.0)'` → `'memberjunction'`
 * - `'Googlebot-News'` → `'googlebot-news'`
 */
export function ExtractProductToken(userAgent: string | undefined): string {
    const trimmed = (userAgent ?? '').trim();
    if (!trimmed) {
        return DEFAULT_ROBOTS_USER_AGENT.toLowerCase();
    }
    const compatibleMatch = /\(\s*compatible\s*;\s*([a-zA-Z0-9_-]+)/i.exec(trimmed);
    if (compatibleMatch && /^mozilla\b/i.test(trimmed)) {
        return compatibleMatch[1].toLowerCase();
    }
    const primaryMatch = /^([a-zA-Z0-9_-]+)/.exec(trimmed);
    return primaryMatch ? primaryMatch[1].toLowerCase() : DEFAULT_ROBOTS_USER_AGENT.toLowerCase();
}

/**
 * Normalizes percent-encoding and non-ASCII UTF-8 characters in a robots.txt rule or URL path per RFC 9309 §2.2.2:
 * - Decodes percent-encoded RFC 3986 unreserved ASCII characters (`A-Z`, `a-z`, `0-9`, `-`, `.`, `_`, `~`).
 * - Uppercases hex digits for all remaining `%XX` escapes (e.g. `%2f` → `%2F`) without decoding reserved delimiters.
 * - Percent-encodes raw non-ASCII UTF-8 characters (e.g. `é` → `%C3%A9`) so Unicode rules match serialized URLs.
 */
export function NormalizeRobotsPath(rawPath: string): string {
    let out = '';
    for (let i = 0; i < rawPath.length; i++) {
        if (rawPath[i] === '%' && i + 2 < rawPath.length) {
            const hex = rawPath.slice(i + 1, i + 3);
            if (/^[0-9a-fA-F]{2}$/.test(hex)) {
                const code = parseInt(hex, 16);
                out += isUnreservedAsciiByte(code) ? String.fromCharCode(code) : `%${hex.toUpperCase()}`;
                i += 2;
                continue;
            }
        }
        const codePoint = rawPath.codePointAt(i)!;
        const char = String.fromCodePoint(codePoint);
        if (codePoint > 0x7f) {
            for (const byte of Buffer.from(char, 'utf8')) {
                out += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`;
            }
        } else {
            out += char;
        }
        if (codePoint > 0xffff) {
            i++; // advance past trailing UTF-16 surrogate
        }
    }
    return out;
}

/**
 * Matches a normalized robots.txt pattern against a normalized path+query target without regular expressions.
 *
 * Uses a single-bookmark iterative two-pointer algorithm, which is mathematically exact for `*` wildcards and
 * runs in O(N × M) worst-case time (immune to ReDoS catastrophic backtracking).
 */
export function MatchRobotsPattern(pattern: string, anchoredEnd: boolean, targetPath: string): boolean {
    const effective = anchoredEnd ? pattern : `${pattern}*`;
    let pi = 0;
    let ti = 0;
    let starPi = -1;
    let starTi = 0;

    while (ti < targetPath.length) {
        if (pi < effective.length && effective[pi] === '*') {
            starPi = pi;
            starTi = ti;
            pi++;
        } else if (pi < effective.length && effective[pi] === targetPath[ti]) {
            pi++;
            ti++;
        } else if (starPi !== -1) {
            pi = starPi + 1;
            starTi++;
            ti = starTi;
        } else {
            return false;
        }
    }

    while (pi < effective.length && effective[pi] === '*') {
        pi++;
    }
    return pi === effective.length;
}

/** Truncates a robots.txt string to {@link MAX_ROBOTS_TXT_BYTES} UTF-8 bytes without splitting code points. */
function truncateToRobotsByteLimit(content: string): string {
    if (Buffer.byteLength(content, 'utf8') <= MAX_ROBOTS_TXT_BYTES) {
        return content;
    }
    return Buffer.from(content, 'utf8').subarray(0, MAX_ROBOTS_TXT_BYTES).toString('utf8');
}

/** Resolves a URL or path to a dot-segment-normalized, percent-normalized `pathname + search` string. */
function extractNormalizedTargetPath(urlOrPath: string): string {
    try {
        const parsed = /^https?:/i.test(urlOrPath)
            ? new URL(urlOrPath)
            : new URL(urlOrPath.startsWith('/') ? urlOrPath : `/${urlOrPath}`, 'http://robots.invalid');
        return NormalizeRobotsPath(`${parsed.pathname || '/'}${parsed.search}`);
    } catch {
        const withoutFragment = urlOrPath.split('#')[0] ?? '/';
        return NormalizeRobotsPath(withoutFragment.startsWith('/') ? withoutFragment : `/${withoutFragment}`);
    }
}

/** Strips comments and extracts `[directive, value]` from one robots.txt line, or null when blank/malformed. */
function parseRobotsLine(rawLine: string): [directive: string, value: string] | null {
    const commentIdx = rawLine.indexOf('#');
    const clean = (commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine).trim();
    if (!clean) {
        return null;
    }
    const colonIdx = clean.indexOf(':');
    if (colonIdx <= 0) {
        return null;
    }
    const directive = clean.slice(0, colonIdx).trim().toLowerCase();
    const value = clean.slice(colonIdx + 1).trim();
    return directive ? [directive, value] : null;
}

/** Compiles one non-empty Allow/Disallow rule value into a {@link RobotsRule}, or null if invalid/empty. */
function buildRobotsRule(type: 'allow' | 'disallow', rawValue: string): RobotsRule | null {
    if (!rawValue || rawValue.length > MAX_ROBOTS_PATTERN_LENGTH) {
        return null;
    }
    // RFC 9309 §2.2.2: valid path patterns start with '/' (or '*' in extended wildcard syntax).
    if (!rawValue.startsWith('/') && !rawValue.startsWith('*')) {
        return null;
    }
    const normalizedRaw = NormalizeRobotsPath(rawValue);
    const anchoredEnd = normalizedRaw.endsWith('$');
    const body = anchoredEnd ? normalizedRaw.slice(0, -1) : normalizedRaw;
    const collapsed = body.replace(/\*+/g, '*');
    const specificity = Buffer.byteLength(normalizedRaw, 'utf8');
    return { Type: type, Pattern: collapsed, AnchoredEnd: anchoredEnd, Specificity: specificity };
}

/** Parses a `Crawl-delay` value in seconds into bounded milliseconds, or null when invalid/disabled. */
function parseCrawlDelayMs(rawValue: string, maxCrawlDelayMs: number): number | null {
    if (maxCrawlDelayMs <= 0) {
        return null;
    }
    const seconds = Number(rawValue);
    if (!Number.isFinite(seconds) || seconds <= 0) {
        return null;
    }
    return Math.min(maxCrawlDelayMs, Math.round(seconds * 1000));
}

/** Normalizes a `User-agent:` token from robots.txt (`*` stays `*`; product tokens lowercased). */
function normalizeAgentDirective(rawValue: string): string | null {
    const trimmed = rawValue.trim().toLowerCase();
    if (!trimmed) {
        return null;
    }
    if (trimmed === '*') {
        return '*';
    }
    const tokenMatch = /^([a-z0-9_-]+)/.exec(trimmed);
    return tokenMatch ? tokenMatch[1] : null;
}

/**
 * Returns the match specificity of a robots.txt `User-agent` directive against the crawler's product token:
 * - Exact token match: `agent.length + 1` (outranks prefix matches of equal length).
 * - Boundary-delimited prefix match (e.g. `googlebot` matching `googlebot-news`): `agent.length`.
 * - Non-match (or `*`): `0`.
 */
function agentMatchSpecificity(agentDirective: string, productToken: string): number {
    if (agentDirective === '*') {
        return 0;
    }
    if (agentDirective === productToken) {
        return agentDirective.length + 1;
    }
    if (productToken.startsWith(agentDirective) && /^[-_/.]/.test(productToken.slice(agentDirective.length))) {
        return agentDirective.length;
    }
    return 0;
}

/** Selects and merges matching groups per RFC 9309 §2.2.1 (highest specificity specific UA, else `*`). */
function selectEffectiveGroups(
    groups: readonly ParsedRobotsGroup[],
    productToken: string,
): { Rules: RobotsRule[]; CrawlDelayMs: number | null; MatchedUserAgent: string | null } {
    let bestScore = 0;
    let bestAgent: string | null = null;
    for (const group of groups) {
        for (const agent of group.Agents) {
            const score = agentMatchSpecificity(agent, productToken);
            if (score > bestScore) {
                bestScore = score;
                bestAgent = agent;
            }
        }
    }

    const matchingGroups =
        bestScore > 0
            ? groups.filter((g) => g.Agents.some((a) => agentMatchSpecificity(a, productToken) === bestScore))
            : groups.filter((g) => g.Agents.includes('*'));

    if (matchingGroups.length === 0) {
        return { Rules: [], CrawlDelayMs: null, MatchedUserAgent: null };
    }

    const rules: RobotsRule[] = [];
    let crawlDelayMs: number | null = null;
    for (const group of matchingGroups) {
        for (const rule of group.Rules) {
            if (rules.length < MAX_ROBOTS_RULES_PER_GROUP) {
                rules.push(rule);
            }
        }
        if (group.CrawlDelayMs !== null) {
            crawlDelayMs = crawlDelayMs === null ? group.CrawlDelayMs : Math.max(crawlDelayMs, group.CrawlDelayMs);
        }
    }
    return { Rules: rules, CrawlDelayMs: crawlDelayMs, MatchedUserAgent: bestScore > 0 ? bestAgent : '*' };
}

/** Parses all groups and global `Sitemap:` directives from a robots.txt string. */
function parseRobotsDocument(content: string, maxCrawlDelayMs: number): { Groups: ParsedRobotsGroup[]; Sitemaps: string[] } {
    const stripped = content.startsWith('\uFEFF') ? content.slice(1) : content;
    const bounded = truncateToRobotsByteLimit(stripped);
    const lines = bounded.split(/\r\n|\n|\r/);
    const groups: ParsedRobotsGroup[] = [];
    const sitemaps: string[] = [];

    let current: ParsedRobotsGroup | null = null;
    let sawRuleInCurrent = false;

    for (const line of lines) {
        const parsed = parseRobotsLine(line);
        if (!parsed) {
            continue;
        }
        const [directive, value] = parsed;
        if (directive === 'sitemap') {
            if (value) {
                sitemaps.push(value);
            }
            continue;
        }
        if (directive === 'user-agent') {
            const agent = normalizeAgentDirective(value);
            if (!agent) {
                continue;
            }
            if (!current || sawRuleInCurrent) {
                current = { Agents: [], Rules: [], CrawlDelayMs: null };
                groups.push(current);
                sawRuleInCurrent = false;
            }
            current.Agents.push(agent);
            continue;
        }
        if (!current) {
            continue;
        }
        if (directive === 'allow' || directive === 'disallow') {
            sawRuleInCurrent = true;
            const rule = buildRobotsRule(directive, value);
            if (rule && current.Rules.length < MAX_ROBOTS_RULES_PER_GROUP) {
                current.Rules.push(rule);
            }
        } else if (directive === 'crawl-delay') {
            sawRuleInCurrent = true;
            const delayMs = parseCrawlDelayMs(value, maxCrawlDelayMs);
            if (delayMs !== null) {
                current.CrawlDelayMs = current.CrawlDelayMs === null ? delayMs : Math.max(current.CrawlDelayMs, delayMs);
            }
        }
    }
    return { Groups: groups, Sitemaps: sitemaps };
}

/** Whether a `Content-Type` header indicates an HTML response (soft-404 on `/robots.txt`). */
function isHtmlContentTypeHeader(contentType: string | undefined): boolean {
    const mediaType = (contentType ?? '').split(';')[0].trim().toLowerCase();
    return mediaType === 'text/html' || mediaType === 'application/xhtml+xml';
}

/** Resolves a finite non-negative number or falls back to `fallback`. */
function resolveMaxCrawlDelayMs(value: number | undefined): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : DEFAULT_MAX_ROBOTS_CRAWL_DELAY_MS;
}

/**
 * Compiled RFC 9309 `robots.txt` policy for a single origin and crawler `User-Agent`.
 */
export class RobotsTxtPolicy {
    public readonly Rules: readonly RobotsRule[];
    public readonly Sitemaps: readonly string[];
    public readonly CrawlDelayMs: number | null;
    public readonly MatchedUserAgent: string | null;
    public readonly Mode: 'rules' | 'allow-all' | 'disallow-all';

    private constructor(
        mode: 'rules' | 'allow-all' | 'disallow-all',
        rules: readonly RobotsRule[],
        sitemaps: readonly string[],
        crawlDelayMs: number | null,
        matchedUserAgent: string | null,
    ) {
        this.Mode = mode;
        this.Rules = rules;
        this.Sitemaps = sitemaps;
        this.CrawlDelayMs = crawlDelayMs;
        this.MatchedUserAgent = matchedUserAgent;
    }

    /** Policy allowing all URLs on the origin (e.g. HTTP 404 on `/robots.txt`). */
    public static AllowAll(sitemaps: readonly string[] = []): RobotsTxtPolicy {
        return new RobotsTxtPolicy('allow-all', [], [...sitemaps], null, null);
    }

    /** Policy disallowing all URLs on the origin (e.g. fail-closed 5xx/403 or SSRF-blocked host). */
    public static DisallowAll(sitemaps: readonly string[] = []): RobotsTxtPolicy {
        return new RobotsTxtPolicy('disallow-all', [], [...sitemaps], null, null);
    }

    /** Parses a `robots.txt` document for the configured `UserAgent`. */
    public static Parse(content: string, options: RobotsPolicyOptions = {}): RobotsTxtPolicy {
        const maxCrawlDelayMs = resolveMaxCrawlDelayMs(options.MaxCrawlDelayMs);
        const productToken = ExtractProductToken(options.UserAgent);
        const { Groups, Sitemaps } = parseRobotsDocument(content, maxCrawlDelayMs);
        const selected = selectEffectiveGroups(Groups, productToken);
        return new RobotsTxtPolicy('rules', selected.Rules, Sitemaps, selected.CrawlDelayMs, selected.MatchedUserAgent);
    }

    /**
     * Builds a {@link RobotsTxtPolicy} from the HTTP fetch result of `/robots.txt`, applying RFC 9309
     * status handling and the caller's fail-open / fail-closed preferences.
     */
    public static FromHttpResponse(response: RobotsHttpResponse | null, options: RobotsPolicyOptions = {}): RobotsTxtPolicy {
        if (response?.Blocked) {
            return RobotsTxtPolicy.DisallowAll();
        }
        if (!response || response.Status === 0) {
            return options.OnUnreachable === 'disallow' ? RobotsTxtPolicy.DisallowAll() : RobotsTxtPolicy.AllowAll();
        }
        if (response.Status >= 500) {
            // RFC 9309 §2.3.1.4: HTTP 5xx defaults to disallow-all unless caller explicitly opts into 'allow'.
            return options.OnServerError === 'allow' ? RobotsTxtPolicy.AllowAll() : RobotsTxtPolicy.DisallowAll();
        }
        if (response.Status === 401 || response.Status === 403) {
            return options.OnUnauthorized === 'disallow' ? RobotsTxtPolicy.DisallowAll() : RobotsTxtPolicy.AllowAll();
        }
        if (response.Status >= 400 && response.Status < 500) {
            return RobotsTxtPolicy.AllowAll();
        }
        if (response.Status >= 200 && response.Status < 300) {
            if (isHtmlContentTypeHeader(response.ContentType)) {
                return RobotsTxtPolicy.AllowAll();
            }
            return RobotsTxtPolicy.Parse(response.Body ?? '', options);
        }
        return RobotsTxtPolicy.AllowAll();
    }

    /** Returns true when `urlOrPath` is permitted by this policy. */
    public IsAllowed(urlOrPath: string): boolean {
        return this.Evaluate(urlOrPath).Allowed;
    }

    /**
     * Evaluates `urlOrPath` against the selected rule group using RFC 9309 §2.2.2 longest-match
     * precedence (`Allow` wins on equal specificity).
     */
    public Evaluate(urlOrPath: string): RobotsEvaluationResult {
        if (this.Mode === 'allow-all') {
            return { Allowed: true, MatchedRule: null, Reason: 'allow-all' };
        }
        if (this.Mode === 'disallow-all') {
            return { Allowed: false, MatchedRule: null, Reason: 'disallow-all' };
        }
        const targetPath = extractNormalizedTargetPath(urlOrPath);
        let winner: RobotsRule | null = null;
        for (const rule of this.Rules) {
            if (!MatchRobotsPattern(rule.Pattern, rule.AnchoredEnd, targetPath)) {
                continue;
            }
            if (
                !winner ||
                rule.Specificity > winner.Specificity ||
                (rule.Specificity === winner.Specificity && rule.Type === 'allow' && winner.Type === 'disallow')
            ) {
                winner = rule;
            }
        }
        if (!winner) {
            return { Allowed: true, MatchedRule: null, Reason: 'no-matching-rule' };
        }
        return {
            Allowed: winner.Type === 'allow',
            MatchedRule: winner,
            Reason: winner.Type === 'allow' ? 'allowed-by-rule' : 'disallowed-by-rule',
        };
    }
}
