/**
 * @fileoverview {@link WebsiteCrawl} — the website crawl behind `AutotagWebsite.Discover`: breadth-first over
 * in-scope links, optionally seeded from the site's sitemaps, RFC 9309 `robots.txt`-compliant, optionally
 * supporting bounded off-site destinations and two-stage shallow-to-deep decision-guided page selection,
 * and resumable across runs.
 *
 * **A page is reported only once it has been fetched and found alive.** A link is a candidate, not an item: the
 * crawl fetches it, and a page that answers with a lasting client error (a 4xx other than 408, 425 and 429) is
 * remembered as dead and never reported, so a site's broken links do not become items that fail in Extract. A
 * Cloudflare challenge (`cf-mitigated`) is not dead, nor is a server error or no answer at all: those are tried
 * once more at the end of the queue and then reported, for Extract (and its retry schedule) to decide. A page
 * that is not HTML (a PDF, a Word file) is reported without its links being read. An address the SSRF guard refuses
 * or `robots.txt` disallows is dropped like a dead one: never retried, never reported. A page that redirects out of
 * the crawl's scope (another site not permitted by {@link ExternalDestinationPolicy}, another path, an excluded URL)
 * is neither reported nor read for links.
 *
 * **Politely.** Every fetch attempt to a host goes through that host's rate limiter (network-utils `RateLimiter`)
 * and any `robots.txt` `Crawl-delay` (bounded by `MaxCrawlDelayMs`); a host that answers 429 (or 503 with
 * `Retry-After`) is slowed, and the fetch is retried after the longer of what it asks and an exponential backoff
 * (`WithRetry`), no wait (nor the host's pause) longer than `MaxBackoffMs`. Only a real answer (2xx or 3xx, not a
 * challenge) lets the host's pace recover. A page still limited after its retries goes to the back of the queue
 * once rather than losing its links. With `Concurrency` above 1, that many pages are fetched at a time.
 *
 * @module @memberjunction/content-autotagging
 */

import { gunzipSync, gzipSync } from 'node:zlib';
import * as cheerio from 'cheerio';
import { IsHtmlContentType } from '@memberjunction/content-pipeline-base';
import { AbortableDelay } from '@memberjunction/ai';
import { ParseRetryAfterValue, RateLimiter, RetryConfig, WithRetry } from '@memberjunction/network-utils';
import { CrawlScope, CrawlScopeOptions, NormalizeCrawlURL } from './CrawlScope';
import {
    ExternalDestinationContext,
    ExternalDestinationOptions,
    ExternalDestinationPolicy,
    ValidatePublicExternalUrlSyntax,
} from './ExternalDestinationPolicy';
import {
    CleanAnchorText,
    DEFAULT_SHALLOW_MAX_PAGES,
    DetectLinkSectionLandmark,
    DiscoveredLink,
    DiscoveredPageSummary,
    ExtractPageSummary,
    LinkSectionLandmark,
    PageSelectionContext,
    PageSelectionResult,
    ShallowCrawlOptions,
} from './PageSelectionStrategy';
import { RobotsHttpResponse, RobotsPolicyOptions, RobotsTxtPolicy } from './RobotsPolicy';

/** A page as the crawl needs it. */
export interface CrawlPage {
    /** The page's HTML; empty for a page that is not HTML or answered with an error. */
    Html: string;
    /** Where the page ended up after redirects; its links resolve against it. */
    FinalURL: string;
    /** 0 when there was no response. Only a 2xx HTML page has its links read. */
    Status: number;
    /** The server's `Content-Type`. Set and not HTML: the page is reported but its links are not read. Unset: HTML. */
    ContentType?: string;
    /** Response headers, lower-cased keys (`retry-after`, `cf-mitigated`, `last-modified`), when the caller has them. */
    Headers?: Readonly<Record<string, string>>;
    /** The address was refused before any request (the SSRF guard): it is dropped, never retried or reported. */
    Blocked?: boolean;
    /** Optional rendered screenshot bytes (e.g. PNG from Playwright) when screenshot capture is enabled. */
    Screenshot?: Uint8Array;
    /** MIME type of {@link Screenshot} (for example `'image/png'`). */
    ScreenshotMimeType?: string;
}

/** Per-request fetch options handed to {@link CrawlFetchers.Page}. */
export interface CrawlPageFetchOptions {
    /** Request a rendered screenshot of this page when the underlying fetcher supports it. */
    CaptureScreenshot?: boolean;
}

/** Whether an answer is the host asking the crawl to slow down: a 429, or a 503 with a readable `Retry-After`. */
export function IsRateLimitedAnswer(page: CrawlPage): boolean {
    return page.Status === 429 || (page.Status === 503 && ParseRetryAfterValue(page.Headers?.['retry-after']) !== undefined);
}

/** Whether an answer is the host holding the crawl off: rate-limiting it ({@link IsRateLimitedAnswer}) or challenging it (`cf-mitigated`). */
export function IsHoldingOff(page: CrawlPage): boolean {
    return IsRateLimitedAnswer(page) || !!page.Headers?.['cf-mitigated'];
}

/** How the crawl reads the web. Both return null when the address cannot be read at all. */
export interface CrawlFetchers {
    /** A page: fetched to know it is alive, and its links read when it is HTML. */
    Page(url: string, options?: CrawlPageFetchOptions): Promise<CrawlPage | null>;
    /**
     * A plain-text resource: robots.txt or a sitemap. A {@link CrawlPage} (its `Html` the text) lets the crawl see
     * the status, so a rate-limited sitemap is retried, and the content type, so an HTML page is not taken for a
     * sitemap; a bare string is taken as a 200 of no stated type.
     */
    Text(url: string): Promise<CrawlPage | string | null>;
}

export interface CrawlOptions extends CrawlScopeOptions {
    SeedURL: string;
    /** A link is in scope when it is under this: the same site, and this path or below it (see `CrawlScope.UnderRoot`). */
    RootURL: string;
    /** ...and matches this. */
    Pattern: RegExp;
    /** The deepest page whose links are read; the start page is 0. */
    MaxDepth: number;
    /** False reads no page's links: only the start page (and sitemap pages) are found. */
    FollowLinks: boolean;
    /** Also take the start page's links one level up (its sibling paths), without following them. */
    SiblingFanOut: boolean;
    /** Seed from the site's sitemaps: those listed, else robots.txt's and /sitemap.xml. */
    UseSitemaps: boolean;
    SitemapURLs?: readonly string[];
    /**
     * The most pages whose links one whole walk reads (across its parts). The pages already found when it is reached
     * are still fetched and reported; dead pages, files, duplicates and retries do not count. Unset, or 0 or less: no
     * limit.
     */
    MaxPages?: number | null;
    /** Pause after each batch of pages, to be polite to the site. */
    DelayMs: number;
    /** How many pages are fetched at a time. Default 1. */
    Concurrency?: number;
    /**
     * Fetch a page whose links will not be read (one level past `MaxDepth`, a sibling path, any page past `MaxPages`)
     * to know it is alive before reporting it. Default true: a dead link never becomes an item. `false` reports such
     * pages unfetched, as found, which saves the crawl one request per page (Extract fetches each one anyway) at the
     * cost of dead links becoming items that fail in Extract.
     */
    CheckLeafPages?: boolean;
    /** How a host that rate-limits the crawl is backed off and paced (`Website.RateLimit`). */
    Politeness?: CrawlRateLimitOptions;
    /** A page last modified at or before this (its sitemap `lastmod`, or its `Last-Modified`) is not reported; its links are still followed. */
    Since?: Date | null;
    /** Stop between pages at this time and return a resume token. */
    Deadline?: Date | null;
    Signal: AbortSignal;
    /** How the crawl waits (backoff, pacing, the delay). Default: a timer the signal cuts short. Tests pass a fake. */
    Sleep?: (ms: number) => Promise<void>;
    /** The clock the rate limiter paces by (epoch ms); tests pass a fake that {@link Sleep} advances. */
    Now?: () => number;
    /**
     * Fetch and enforce RFC 9309 `robots.txt` (`Allow`/`Disallow`/`Crawl-delay`) per origin.
     * Default: `true`. Pass `false` to explicitly opt out (e.g. authenticated internal crawls).
     */
    RespectRobotsTxt?: boolean;
    /** Fine-grained RFC 9309 `robots.txt` options (`UserAgent`, fail-closed behavior on 401/403/5xx, `MaxCrawlDelayMs`). */
    RobotsPolicy?: RobotsPolicyOptions;
    /** Optional bounded off-site destination policy (single-hop hosted portals, SSRF-hardened). */
    ExternalDestination?: ExternalDestinationOptions;
    /** Optional two-stage shallow discovery + decision-guided page selection hook. */
    PageSelection?: ShallowCrawlOptions;
    /** Capture rendered screenshots on shallow pages when a renderer is configured. Default: `false`. */
    CaptureScreenshot?: boolean;
}

/** One page the crawl found. */
export interface CrawlFound {
    URL: string;
    /** The sitemap's `lastmod`, or the page's `Last-Modified`, when known. */
    LastModified?: Date;
}

/** A page still to read: its URL, depth, {@link QueueFlags} and the sitemap's `lastmod` (epoch ms, 0 when none). */
type QueueEntry = [url: string, depth: number, flags: number, lastModified: number];

/** Bits of a {@link QueueEntry}'s flags. */
const QueueFlags = {
    /** Fetched (to know it is alive) but its links are not read: a sibling path. */
    NoLinks: 1,
    /** Not reported: a sitemap page unchanged since the last walk. Its links are still read. */
    Silent: 2,
    /** Already put back once after a failure; the next failure is final. */
    Retried: 4,
} as const;

/** External-hop scoping metadata tracked for a queued or settled off-site page. */
interface ExternalEntryMeta {
    Hops: number;
    RootURL: string;
}

/** Candidate link entry accumulated during Stage 1 shallow discovery (serializable for resume). */
interface ShallowCandidateEntry {
    Key: string;
    Link: DiscoveredLink;
    FromURL: string;
    CurrentMeta: ExternalEntryMeta | null;
    LastModifiedMs?: number;
}

/** Serializable summary of a shallowly fetched page persisted in {@link ShallowCrawlState}. */
interface SerializedShallowPage extends Omit<DiscoveredPageSummary, 'Screenshot'> {
    ScreenshotBase64?: string;
}

/** Resumable Stage 1 shallow discovery checkpoint persisted while `SelectionDone` is false. */
interface ShallowCrawlState {
    Fetched: number;
    Queued: number;
    DiscoveredPages: SerializedShallowPage[];
    Candidates: ShallowCandidateEntry[];
}

/** What a crawl that stopped early hands back, and gets again to carry on. */
interface CrawlState {
    v: 2;
    /** Pages still to read. */
    Queue: QueueEntry[];
    /** Every URL (identity) found so far, so nothing is fetched or reported twice across the walk's parts. */
    Seen: string[];
    /** How many pages have had their links read (what `MaxPages` limits). */
    Read: number;
    SitemapsDone: boolean;
    /** Identities reported (with their canonical and redirect aliases), kept only when dedup is on. */
    Identities?: string[];
    /** Distinct query strings followed per path, kept only with a `LoopLimit`. */
    QueryCounts?: Record<string, number>;
    /** The sitemaps still to read and those read, while a walk stopped part-way through reading them. */
    Sitemaps?: { Pending: string[]; Read: string[] };
    /** External hop & tenant-root metadata keyed by `scope.Key(url)` for off-site entries. */
    ExternalEntries?: Record<string, ExternalEntryMeta>;
    /** Distinct external origins already admitted during this crawl (enforces `MaxExternalHosts` across resume). */
    AdmittedExternalOrigins?: string[];
    /** Distinct external tenant root URLs already admitted during this crawl (enforces `MaxExternalRoots` across resume). */
    AdmittedExternalRoots?: string[];
    /** Per-entry maximum depth ceilings (from `SelectedPageTarget.MaxDepth`), keyed by `scope.Key(url)`. */
    EntryMaxDepths?: Record<string, number>;
    /** Effective deep `MaxDepth` persisted after Stage 2 selection. */
    EffectiveMaxDepth?: number;
    /** Effective deep `MaxPages` (`null` = unlimited, `>= 0` = cap) persisted after Stage 2 selection. */
    EffectiveMaxPages?: number | null;
    /** True once Stage 2 page selection has completed (present only when `PageSelection` is active). */
    SelectionDone?: boolean;
    /** Pending Stage 1 shallow discovery checkpoint when interrupted before Stage 2 completes. */
    Shallow?: ShallowCrawlState;
}

/** The token version this crawler writes; a token of any other version restarts the walk. */
const CRAWL_STATE_VERSION = 2; // bumped from v1 when frontier stopped reporting unread links

/** The most sitemap files one walk reads (an index can point at many). */
const MAX_SITEMAPS = 50; // caps nested sitemap-index fan-out per walk

/** What fetching one page came to. */
type PageOutcome =
    | { Kind: 'Alive'; Page: CrawlPage }
    | { Kind: 'Dead'; Status: number }
    | { Kind: 'Retry'; Reason: string }
    | { Kind: 'Unknown'; Reason: string };

/** One link parsed from an HTML page. */
export interface ParsedPageLink {
    URL: string;
    Follow: boolean;
    /** Visible anchor text (or iframe title), populated when shallow discovery or external links are active. */
    AnchorText?: string;
    /** Structural landmark containing the link (`nav`, `header`, `footer`, `main`, `unknown`). */
    Section?: LinkSectionLandmark;
    /** Element kind that produced the link (`anchor` or `iframe`). */
    Source?: 'anchor' | 'iframe';
    /** True when the target URL is on a different origin than the crawl's root origin. */
    IsExternal?: boolean;
}

/** What a live HTML page holds for the crawl. */
export interface ParsedPage {
    Links: ParsedPageLink[];
    Canonical: string | null;
}

/**
 * How the crawl backs off and paces a host that rate-limits it (`Website.RateLimit`). Every field is optional. The
 * pacing is network-utils' `RateLimiter`, one bucket per host; the retries are its `WithRetry`.
 */
export interface CrawlRateLimitOptions {
    /** How many times a rate-limited fetch is retried. Default 3. */
    MaxRetries?: number;
    /** The first backoff wait, in ms; it doubles with each retry (with jitter). Default 2000. */
    BackoffMs?: number;
    /** The longest any one wait may be, in ms. Default 60000. */
    MaxBackoffMs?: number;
    /** The most requests a second to one host; a host that rate-limits the crawl is halved, then recovers. Default 10. */
    RequestsPerSecond?: number;
    /** The slowest a rate-limited host is paced, in requests a second. Default 0.5. */
    MinRequestsPerSecond?: number;
}

/** Retries of a rate-limited fetch when the source sets none: enough to ride out a typical CDN window. */
const DEFAULT_CRAWL_MAX_RETRIES = 3; // rides out transient CDN rate-limit bursts
/** First backoff when the source sets none, in ms: 2s, doubled per retry (2s, 4s, 8s). */
const DEFAULT_CRAWL_BACKOFF_MS = 2_000; // initial 2s exponential backoff base
/** Cap on any one wait when the source sets none, in ms: a minute; longer than that and the walk's deadline is the better judge. */
const DEFAULT_CRAWL_MAX_BACKOFF_MS = 60_000; // 60s upper bound on single retry wait
/** Jitter added to each backoff, as a fraction of it, so parallel fetches do not retry in step. */
const CRAWL_BACKOFF_JITTER = 0.5; // +/-50% retry jitter to avoid synchronized thundering herds
/** Per-host ceiling when the source sets none, in requests a second: far above a polite crawl's pace, so an unlimited host is not slowed in practice. */
const DEFAULT_CRAWL_REQUESTS_PER_SECOND = 10; // high default ceiling for unthrottled hosts
/** The slowest a rate-limited host is paced when the source sets none: one request every two seconds. */
const DEFAULT_CRAWL_MIN_REQUESTS_PER_SECOND = 0.5; // floor of 1 req / 2s under throttling

/** Effective depth and page-read limits (`MaxPages === null` means unlimited; `0` means exhausted). */
interface EffectiveCrawlBounds {
    MaxDepth: number;
    MaxPages: number | null;
}

/** Mutable per-part progress counter shared across shallow and deep stages for deadline checks. */
interface WalkPartProgress {
    ReadThisPart: number;
}

/** Thrown inside a fetch attempt when the host asked the crawl to slow down, so `WithRetry` retries it. */
class RateLimitedAnswer extends Error {
    constructor(
        public readonly Status: number,
        public readonly RetryAfterMs: number | undefined,
    ) {
        super(`rate-limited (${Status})`);
    }
}

export class WebsiteCrawl {
    private readonly scope: CrawlScope;
    private readonly limiter: RateLimiter;
    private readonly externalPolicy: ExternalDestinationPolicy | null;
    private readonly sleep: (ms: number) => Promise<void>;
    private readonly now: () => number;
    private readonly seedKey: string;
    private readonly rootOriginSite: string;
    private readonly robotsPolicies = new Map<string, Promise<RobotsTxtPolicy>>();
    private readonly hostNextAllowedAt = new Map<string, number>();
    private readonly hostCrawlDelayChain = new Map<string, Promise<void>>();

    /**
     * A subclass changes what one page is and which pages are visited ({@link CreateScope}), how a host is paced
     * ({@link CreateRateLimiter}), how off-site hops are bounded ({@link CreateExternalDestinationPolicy}), or how
     * a page's links are read ({@link ParsePage}); the walk itself is the same.
     */
    constructor(
        protected readonly options: CrawlOptions,
        protected readonly fetchers: CrawlFetchers,
    ) {
        this.sleep = options.Sleep ?? ((ms) => AbortableDelay(ms, options.Signal));
        this.now = options.Now ?? (() => Date.now());
        this.scope = this.CreateScope(options);
        this.limiter = this.CreateRateLimiter(options, this.sleep);
        this.externalPolicy = this.CreateExternalDestinationPolicy(options);
        this.seedKey = this.scope.Key(this.scope.Clean(options.SeedURL));
        this.rootOriginSite = `${new URL(options.RootURL).origin}/`;
    }

    /** What one page is and which pages are visited. Called from the constructor: an override must not read its own fields. */
    protected CreateScope(options: CrawlOptions): CrawlScope {
        return new CrawlScope(options);
    }

    /** How each host is paced: one bucket per host. Called from the constructor, like {@link CreateScope}. */
    protected CreateRateLimiter(options: CrawlOptions, sleep: (ms: number) => Promise<void>): RateLimiter {
        return new RateLimiter({
            TokensPerSec: options.Politeness?.RequestsPerSecond ?? DEFAULT_CRAWL_REQUESTS_PER_SECOND,
            MinTokensPerSec: options.Politeness?.MinRequestsPerSecond ?? DEFAULT_CRAWL_MIN_REQUESTS_PER_SECOND,
            now: options.Now,
            sleep,
        });
    }

    /** Bounded external destination policy when configured. Called from the constructor, like {@link CreateScope}. */
    protected CreateExternalDestinationPolicy(options: CrawlOptions): ExternalDestinationPolicy | null {
        return options.ExternalDestination ? new ExternalDestinationPolicy(options.ExternalDestination) : null;
    }

    /**
     * Crawl, yielding each live page as it is read. Returns `{ ResumeToken }` when it stopped at the deadline with
     * pages still to read, and nothing when it is finished (or stopped by the signal). Each
     * part reads at least one page before it stops for the deadline, so a walk always moves on.
     */
    public async *Run(resumeToken?: string | null): AsyncGenerator<CrawlFound, { ResumeToken?: string }, undefined> {
        const seed = this.scope.Clean(this.options.SeedURL);
        const state = resumeToken ? DecodeCrawlState(resumeToken) : this.freshState(seed);
        const seen = new Set(state.Seen);
        const identities = new Set(state.Identities ?? []);
        const bounds = this.initialBounds(state);
        const progress: WalkPartProgress = { ReadThisPart: 0 };

        if (this.options.PageSelection && !state.SelectionDone) {
            const shallowStop = yield* this.runShallowSelectionStage(state, seen, identities, bounds, progress);
            if (shallowStop) {
                return shallowStop;
            }
        } else if (this.options.UseSitemaps && !state.SitemapsDone) {
            if (!(await this.seedFromSitemaps(state, seen))) {
                return this.options.Signal.aborted ? {} : { ResumeToken: EncodeCrawlState(this.snapshot(state, seen, identities)) };
            }
            state.SitemapsDone = true;
            delete state.Sitemaps;
        }

        return yield* this.runBreadthFirstLoop(state, seen, identities, bounds, progress);
    }

    /** Resolves initial or restored depth and page-read limits (`MaxPages <= 0` normalizes to `null` = unlimited). */
    private initialBounds(state: CrawlState): EffectiveCrawlBounds {
        const optMax = this.options.MaxPages;
        const defaultMaxPages = typeof optMax === 'number' && Number.isFinite(optMax) && optMax > 0 ? Math.floor(optMax) : null;
        return {
            MaxDepth: state.EffectiveMaxDepth ?? this.options.MaxDepth,
            MaxPages: state.EffectiveMaxPages !== undefined ? state.EffectiveMaxPages : defaultMaxPages,
        };
    }

    /** Standard BFS crawl loop (also executes Stage 3 after Stage 1/2 page selection). */
    private async *runBreadthFirstLoop(
        state: CrawlState,
        seen: Set<string>,
        identities: Set<string>,
        bounds: EffectiveCrawlBounds,
        progress: WalkPartProgress,
    ): AsyncGenerator<CrawlFound, { ResumeToken?: string }, undefined> {
        while (state.Queue.length > 0) {
            if (this.options.Signal.aborted) {
                return {};
            }
            // Each part reads at least one page, so a walk whose budget is smaller than one page still moves on.
            if (progress.ReadThisPart > 0 && this.pastDeadline()) {
                return { ResumeToken: EncodeCrawlState(this.snapshot(state, seen, identities)) };
            }
            const batch = state.Queue.splice(0, this.concurrency());
            const outcomes = await this.fetchBatch(batch, state, bounds);
            if (this.options.Signal.aborted) {
                return {}; // what was in flight when the walk was stopped is not reported
            }
            progress.ReadThisPart += batch.length;
            for (const entry of batch) {
                const outcome = outcomes.get(entry);
                yield* outcome ? this.settle(entry, outcome, state, seen, identities, bounds) : this.reportUnchecked(entry, identities);
            }
            if (outcomes.size > 0 && this.options.DelayMs > 0 && state.Queue.length > 0) {
                await this.sleep(this.options.DelayMs).catch(() => undefined); // a stopped walk ends at the loop's check
            }
        }
        return {};
    }

    /**
     * Stage 1 (Shallow Discovery) + Stage 2 (Decision Hook) when {@link CrawlOptions.PageSelection} is set.
     * Checkpoints shallow progress cleanly across deadlines and shares retry/accounting rules with normal walks.
     */
    private async *runShallowSelectionStage(
        state: CrawlState,
        seen: Set<string>,
        identities: Set<string>,
        bounds: EffectiveCrawlBounds,
        progress: WalkPartProgress,
    ): AsyncGenerator<CrawlFound, { ResumeToken?: string } | null, undefined> {
        const shallowOpts = this.options.PageSelection!;
        const shallowMaxDepth = Math.min(NonNegativeInt(shallowOpts.ShallowMaxDepth, 0), bounds.MaxDepth);
        const shallowMaxPages = PositiveInt(shallowOpts.ShallowMaxPages, DEFAULT_SHALLOW_MAX_PAGES);
        const captureShot = shallowOpts.CaptureScreenshot === true || this.options.CaptureScreenshot === true;

        const candidates = new Map<string, ShallowCandidateEntry>();
        for (const item of state.Shallow?.Candidates ?? []) {
            candidates.set(item.Key, item);
        }
        const discoveredPages: DiscoveredPageSummary[] = (state.Shallow?.DiscoveredPages ?? []).map(
            ({ ScreenshotBase64, ...rest }) => ({
                ...rest,
                ...(ScreenshotBase64 ? { Screenshot: new Uint8Array(Buffer.from(ScreenshotBase64, 'base64')) } : {}),
            }),
        );
        let shallowFetched = state.Shallow?.Fetched ?? 0;
        let shallowQueued = state.Shallow?.Queued ?? state.Queue.length;

        const persistShallow = (): { ResumeToken: string } => {
            state.Shallow = {
                Fetched: shallowFetched,
                Queued: shallowQueued,
                DiscoveredPages: discoveredPages.map(({ Screenshot, ...rest }) => ({
                    ...rest,
                    ...(Screenshot ? { ScreenshotBase64: Buffer.from(Screenshot.buffer, Screenshot.byteOffset, Screenshot.byteLength).toString('base64') } : {}),
                })),
                Candidates: [...candidates.values()],
            };
            return { ResumeToken: EncodeCrawlState(this.snapshot(state, seen, identities)) };
        };

        if (this.options.UseSitemaps && !state.SitemapsDone) {
            if (!(await this.seedFromSitemaps(state, seen, candidates))) {
                return this.options.Signal.aborted ? {} : persistShallow();
            }
            state.SitemapsDone = true;
            delete state.Sitemaps;
        }

        const fetchOpts: CrawlPageFetchOptions | undefined = captureShot ? { CaptureScreenshot: true } : undefined;
        while (state.Queue.length > 0 && shallowFetched < shallowMaxPages) {
            if (this.options.Signal.aborted) {
                return {};
            }
            if (progress.ReadThisPart > 0 && this.wouldPassDeadlineForHost(state.Queue[0][0])) {
                return persistShallow();
            }
            const entry = state.Queue.shift()!;
            const outcome = await this.fetchPage(entry[0], fetchOpts);
            if (this.options.Signal.aborted) {
                return {};
            }
            progress.ReadThisPart++;
            const result = yield* this.settleShallowEntry(entry, outcome, state, seen, identities, bounds, {
                ShallowMaxDepth: shallowMaxDepth,
                ShallowMaxPages: shallowMaxPages,
                ShallowQueued: shallowQueued,
                Candidates: candidates,
                ShallowOpts: shallowOpts,
            });
            if (result.CountedFetch) {
                shallowFetched++;
            }
            if (result.Summary) {
                discoveredPages.push(result.Summary);
                shallowQueued = result.ShallowQueued;
            }
            if (this.options.DelayMs > 0 && state.Queue.length > 0 && shallowFetched < shallowMaxPages) {
                await this.sleep(this.options.DelayMs).catch(() => undefined);
            }
        }

        this.drainUnfetchedShallowQueueToCandidates(state, seen, candidates);
        if (this.options.Signal.aborted) {
            return {};
        }
        if (progress.ReadThisPart > 0 && this.pastDeadline()) {
            return persistShallow();
        }

        const selection = await this.invokePageSelection(shallowOpts, discoveredPages, candidates, shallowMaxDepth, state, bounds);
        if (this.options.Signal.aborted) {
            return {};
        }
        state.SelectionDone = true;
        delete state.Shallow;
        await this.applySelectionToQueue(selection, candidates, shallowMaxDepth, state, seen, bounds);
        return null;
    }

    /** Settles one Stage 1 shallow page using the same retry, reporting, and `state.Read` rules as normal walks. */
    private async *settleShallowEntry(
        entry: QueueEntry,
        outcome: PageOutcome,
        state: CrawlState,
        seen: Set<string>,
        identities: Set<string>,
        bounds: EffectiveCrawlBounds,
        ctx: {
            ShallowMaxDepth: number;
            ShallowMaxPages: number;
            ShallowQueued: number;
            Candidates: Map<string, ShallowCandidateEntry>;
            ShallowOpts: ShallowCrawlOptions;
        },
    ): AsyncGenerator<CrawlFound, { CountedFetch: boolean; Summary: DiscoveredPageSummary | null; ShallowQueued: number }, undefined> {
        const [url, depth, flags, lastModified] = entry;
        if (outcome.Kind === 'Dead') {
            return { CountedFetch: true, Summary: null, ShallowQueued: ctx.ShallowQueued };
        }
        if (outcome.Kind === 'Retry' || outcome.Kind === 'Unknown') {
            if (!(flags & QueueFlags.Retried)) {
                state.Queue.push([url, depth, flags | QueueFlags.Retried, lastModified]);
                return { CountedFetch: false, Summary: null, ShallowQueued: ctx.ShallowQueued };
            }
            yield* this.report(url, url, null, flags, lastModified ? new Date(lastModified) : undefined, identities);
            return { CountedFetch: true, Summary: null, ShallowQueued: ctx.ShallowQueued };
        }

        const landed = await this.resolveLandedPage(url, depth, outcome.Page, state);
        if (!landed) {
            return { CountedFetch: true, Summary: null, ShallowQueued: ctx.ShallowQueued };
        }
        const { FinalURL: finalURL, ReportURL: reportURL, EffectiveMeta: effectiveMeta } = landed;
        if ((this.scope.DedupRedirects && finalURL !== url) || reportURL !== url) {
            seen.add(this.scope.Key(finalURL));
        }
        const html = IsHtmlContentType(outcome.Page.ContentType);
        const parsed = html ? this.ParsePage(outcome.Page, depth === 0 && this.options.SiblingFanOut) : null;
        const modified = lastModified ? new Date(lastModified) : this.lastModifiedOf(outcome.Page);
        const reportFlags = this.isUnchanged(modified) ? flags | QueueFlags.Silent : flags;
        const duplicate = yield* this.report(reportURL, finalURL, parsed?.Canonical ?? null, reportFlags, modified, identities);
        if (duplicate || !parsed) {
            return { CountedFetch: true, Summary: null, ShallowQueued: ctx.ShallowQueued };
        }

        const canReadLinks = this.readsLinks(depth, flags, state, bounds, this.getEntryMaxDepth(state, this.scope.Key(url)));
        const linksForSummary = canReadLinks ? this.toDiscoveredLinks(parsed.Links) : [];
        const summary = ExtractPageSummary({
            URL: url,
            FinalURL: finalURL,
            Depth: depth,
            Status: outcome.Page.Status,
            Html: outcome.Page.Html,
            ExternalHopCount: effectiveMeta?.Hops ?? 0,
            Screenshot: outcome.Page.Screenshot,
            ScreenshotMimeType: outcome.Page.ScreenshotMimeType,
            Links: linksForSummary,
            MaxTextSnippetChars: ctx.ShallowOpts.MaxTextSnippetChars,
            MaxLinksPerPage: ctx.ShallowOpts.MaxLinksPerPage,
        });

        let shallowQueued = ctx.ShallowQueued;
        if (canReadLinks) {
            state.Read++;
            shallowQueued = this.collectShallowLinks(parsed.Links, finalURL, depth, effectiveMeta, state, seen, ctx);
        }
        return { CountedFetch: true, Summary: summary, ShallowQueued: shallowQueued };
    }

    /** Routes links discovered on a shallow page either into Stage 1's shallow queue or Stage 2's candidate pool. */
    private collectShallowLinks(
        links: readonly ParsedPageLink[],
        finalURL: string,
        depth: number,
        effectiveMeta: ExternalEntryMeta | null,
        state: CrawlState,
        seen: Set<string>,
        ctx: { ShallowMaxDepth: number; ShallowMaxPages: number; ShallowQueued: number; Candidates: Map<string, ShallowCandidateEntry> },
    ): number {
        let shallowQueued = ctx.ShallowQueued;
        for (const link of links) {
            const key = this.scope.Key(link.URL);
            if (seen.has(key) || !this.scope.MayVisit(link.URL)) {
                continue;
            }
            const canFollowShallow =
                depth < ctx.ShallowMaxDepth &&
                shallowQueued < ctx.ShallowMaxPages &&
                !link.IsExternal &&
                effectiveMeta === null &&
                this.scope.UnderRoot(link.URL, this.options.RootURL) &&
                this.options.Pattern.test(link.URL);
            if (canFollowShallow && this.withinLoopLimit(link.URL, state)) {
                seen.add(key);
                const priorSitemap = ctx.Candidates.get(key);
                const lastModMs = priorSitemap?.LastModifiedMs ?? 0;
                const modified = lastModMs ? new Date(lastModMs) : undefined;
                const silentFlag = this.isUnchanged(modified) ? QueueFlags.Silent : 0;
                if (priorSitemap) {
                    ctx.Candidates.delete(key);
                }
                state.Queue.push([link.URL, depth + 1, (link.Follow ? 0 : QueueFlags.NoLinks) | silentFlag, lastModMs]);
                shallowQueued++;
            } else if (!ctx.Candidates.has(key)) {
                ctx.Candidates.set(key, {
                    Key: key,
                    Link: this.toDiscoveredLink(link),
                    FromURL: finalURL,
                    CurrentMeta: effectiveMeta,
                });
            }
        }
        return shallowQueued;
    }

    /** Moves unfetched shallow entries into the candidate pool and frees their `seen` entries so Stage 2 can pick them. */
    private drainUnfetchedShallowQueueToCandidates(
        state: CrawlState,
        seen: Set<string>,
        candidates: Map<string, ShallowCandidateEntry>,
    ): void {
        while (state.Queue.length > 0) {
            const [url, , , lastModified] = state.Queue.shift()!;
            const key = this.scope.Key(url);
            seen.delete(key);
            if (!candidates.has(key)) {
                candidates.set(key, {
                    Key: key,
                    Link: { URL: url, AnchorText: '', IsExternal: !this.isOnRootOrigin(url), Source: 'anchor' },
                    FromURL: this.options.SeedURL,
                    CurrentMeta: null,
                    ...(lastModified ? { LastModifiedMs: lastModified } : {}),
                });
            }
        }
    }

    /** Calls the configured {@link IPageSelectionStrategy} with Stage 1 summaries and candidate links. */
    private async invokePageSelection(
        shallowOpts: ShallowCrawlOptions,
        discoveredPages: readonly DiscoveredPageSummary[],
        candidates: Map<string, ShallowCandidateEntry>,
        shallowMaxDepth: number,
        state: CrawlState,
        bounds: EffectiveCrawlBounds,
    ): Promise<PageSelectionResult> {
        const remainingBudget = bounds.MaxPages !== null ? Math.max(0, bounds.MaxPages - state.Read) : null;
        const context: PageSelectionContext = {
            SeedURL: this.options.SeedURL,
            RootURL: this.options.RootURL,
            Stage: 'shallow-to-deep',
            CurrentDepth: shallowMaxDepth,
            MaxDepth: bounds.MaxDepth,
            RemainingPageBudget: remainingBudget,
            CandidateLinks: [...candidates.values()].map((c) => c.Link),
            Signal: this.options.Signal,
        };
        return shallowOpts.Strategy.SelectPagesToInvestigate(discoveredPages, context);
    }

    /**
     * Validates every URL returned by {@link IPageSelectionStrategy} through scope, SSRF/external-destination
     * policy, and `robots.txt`, then enqueues admitted targets ordered by priority with persisted deep limits.
     */
    private async applySelectionToQueue(
        selection: PageSelectionResult,
        candidates: Map<string, ShallowCandidateEntry>,
        shallowMaxDepth: number,
        state: CrawlState,
        seen: Set<string>,
        bounds: EffectiveCrawlBounds,
    ): Promise<void> {
        const baseDepth = shallowMaxDepth + 1;
        this.applyDeepBounds(selection, baseDepth, state, bounds);

        const ordered = selection.SelectedPages.map((target, index) => ({ Target: target, Index: index })).sort((a, b) => {
            const pa = a.Target.Priority ?? Number.NEGATIVE_INFINITY;
            const pb = b.Target.Priority ?? Number.NEGATIVE_INFINITY;
            return pb !== pa ? pb - pa : a.Index - b.Index;
        });

        for (const { Target } of ordered) {
            if (this.options.Signal.aborted) {
                return;
            }
            const cleanUrl = this.scope.Clean(Target.URL);
            const key = this.scope.Key(cleanUrl);
            if (seen.has(key) || !this.scope.MayVisit(cleanUrl)) {
                continue;
            }
            const provenance = candidates.get(key);
            // Enforce FollowLinks: false independently of strategy output — only eligible sitemap candidates may enter.
            if (!this.options.FollowLinks && provenance?.Link.Source !== 'sitemap') {
                continue;
            }
            const auth = await this.authorizeTransition(
                provenance?.FromURL ?? this.options.SeedURL,
                cleanUrl,
                provenance?.CurrentMeta ?? null,
                'selection',
                state,
            );
            if (!auth.Allowed) {
                continue;
            }
            const robots = await this.getRobotsPolicy(cleanUrl);
            if (!robots.IsAllowed(cleanUrl) || !this.withinLoopLimit(cleanUrl, state)) {
                continue;
            }
            seen.add(key);
            if (auth.Meta) {
                this.setExternalEntryMeta(state, key, auth.Meta);
            }
            this.applyTargetMaxDepth(state, key, baseDepth, Target.MaxDepth, bounds);
            const lastModifiedMs = provenance?.LastModifiedMs ?? 0;
            const modified = lastModifiedMs ? new Date(lastModifiedMs) : undefined;
            const silentFlag = this.isUnchanged(modified) ? QueueFlags.Silent : 0;
            const noLinksFlag = Target.MaxDepth === 0 ? QueueFlags.NoLinks : 0;
            state.Queue.push([cleanUrl, baseDepth, silentFlag | noLinksFlag, lastModifiedMs]);
        }
    }

    /** Clamps and persists effective `MaxDepth` and `MaxPages` from a {@link PageSelectionResult}'s deep budgets. */
    private applyDeepBounds(
        selection: PageSelectionResult,
        baseDepth: number,
        state: CrawlState,
        bounds: EffectiveCrawlBounds,
    ): void {
        if (typeof selection.DeepMaxDepth === 'number' && Number.isFinite(selection.DeepMaxDepth) && selection.DeepMaxDepth >= 0) {
            const deepDepthLimit = Math.floor(selection.DeepMaxDepth) === 0 ? baseDepth - 1 : baseDepth + Math.floor(selection.DeepMaxDepth) - 1;
            bounds.MaxDepth = Math.min(bounds.MaxDepth, deepDepthLimit);
        }
        if (typeof selection.DeepPageBudget === 'number' && Number.isFinite(selection.DeepPageBudget) && selection.DeepPageBudget >= 0) {
            const budgetTotal = state.Read + Math.floor(selection.DeepPageBudget);
            bounds.MaxPages = bounds.MaxPages !== null ? Math.min(bounds.MaxPages, budgetTotal) : budgetTotal;
        }
        state.EffectiveMaxDepth = bounds.MaxDepth;
        state.EffectiveMaxPages = bounds.MaxPages;
    }

    /** Records a per-target depth ceiling when `SelectedPageTarget.MaxDepth` is specified. */
    private applyTargetMaxDepth(
        state: CrawlState,
        key: string,
        baseDepth: number,
        targetMaxDepth: number | undefined,
        bounds: EffectiveCrawlBounds,
    ): void {
        if (typeof targetMaxDepth !== 'number' || !Number.isFinite(targetMaxDepth) || targetMaxDepth < 0) {
            return;
        }
        const floored = Math.floor(targetMaxDepth);
        const depthLimit = floored === 0 ? baseDepth - 1 : baseDepth + floored - 1;
        this.setEntryMaxDepth(state, key, Math.min(bounds.MaxDepth, depthLimit));
    }

    /**
     * Fetch a batch's pages at once, each entry decided on its own: with `CheckLeafPages` off, a page whose links will
     * not be read is not fetched (it has no outcome, and is reported unchecked).
     */
    private async fetchBatch(
        batch: QueueEntry[],
        state: CrawlState,
        bounds: EffectiveCrawlBounds,
    ): Promise<Map<QueueEntry, PageOutcome>> {
        const fetched = batch.filter(([url, depth, flags]) =>
            this.options.CheckLeafPages !== false || this.readsLinks(depth, flags, state, bounds, this.getEntryMaxDepth(state, this.scope.Key(url))),
        );
        const outcomes = await Promise.all(fetched.map(([url]) => this.fetchPage(url)));
        return new Map(fetched.map((entry, i) => [entry, outcomes[i]]));
    }

    /**
     * A page whose links will not be read, reported as found, unfetched, for Extract to read (and fail, when it is
     * dead). One its sitemap dates at or before `Since` or `robots.txt` disallows is not reported.
     */
    private async *reportUnchecked(entry: QueueEntry, identities: Set<string>): AsyncGenerator<CrawlFound, void, undefined> {
        const [url, , flags, lastModified] = entry;
        const policy = await this.getRobotsPolicy(url);
        if (!policy.IsAllowed(url)) {
            return;
        }
        const modified = lastModified ? new Date(lastModified) : undefined;
        yield* this.report(url, url, null, this.isUnchanged(modified) ? flags | QueueFlags.Silent : flags, modified, identities);
    }

    /** Whether a page last modified at `modified` is unchanged since the walk's `Since`. */
    private isUnchanged(modified: Date | undefined): boolean {
        return !!(this.options.Since && modified && modified.getTime() <= this.options.Since.getTime());
    }

    private pastDeadline(): boolean {
        return !!this.options.Deadline && this.now() >= this.options.Deadline.getTime();
    }

    /** True when the deadline has passed or the host's pending `Crawl-delay` slot already meets/exceeds it. */
    private wouldPassDeadlineForHost(url: string): boolean {
        if (!this.options.Deadline) {
            return false;
        }
        const deadlineMs = this.options.Deadline.getTime();
        const nextAllowed = this.hostNextAllowedAt.get(this.hostOf(url)) ?? 0;
        return Math.max(this.now(), nextAllowed) >= deadlineMs;
    }

    private freshState(seed: string): CrawlState {
        return { v: CRAWL_STATE_VERSION, Queue: [[seed, 0, 0, 0]], Seen: [this.scope.Key(seed)], Read: 0, SitemapsDone: false };
    }

    private snapshot(state: CrawlState, seen: Set<string>, identities: Set<string>): CrawlState {
        return {
            ...state,
            Seen: [...seen],
            ...(identities.size > 0 ? { Identities: [...identities] } : {}),
        };
    }

    private concurrency(): number {
        const n = this.options.Concurrency;
        return typeof n === 'number' && Number.isFinite(n) && n >= 1 ? Math.floor(n) : 1;
    }

    /** What one page came to: what it reports, what it queues, and whether it goes back for another try. */
    private async *settle(
        entry: QueueEntry,
        outcome: PageOutcome,
        state: CrawlState,
        seen: Set<string>,
        identities: Set<string>,
        bounds: EffectiveCrawlBounds,
    ): AsyncGenerator<CrawlFound, void, undefined> {
        const [url, depth, flags, lastModified] = entry;
        if (outcome.Kind === 'Dead') {
            return;
        }
        if (outcome.Kind === 'Retry' || outcome.Kind === 'Unknown') {
            if (!(flags & QueueFlags.Retried)) {
                // Once more at the back of the queue, so a page limited or down for a moment keeps its links.
                state.Queue.push([url, depth, flags | QueueFlags.Retried, lastModified]);
                return;
            }
            // Not known dead: reported, for Extract (and its retry schedule) to decide.
            yield* this.report(url, url, null, flags, lastModified ? new Date(lastModified) : undefined, identities);
            return;
        }
        const page = outcome.Page;
        const landed = await this.resolveLandedPage(url, depth, page, state);
        if (!landed) {
            return;
        }
        const { FinalURL: finalURL, ReportURL: reportURL, EffectiveMeta: effectiveMeta } = landed;
        if ((this.scope.DedupRedirects && finalURL !== url) || reportURL !== url) {
            seen.add(this.scope.Key(finalURL));
        }
        const html = IsHtmlContentType(page.ContentType);
        const parsed = html ? this.ParsePage(page, depth === 0 && this.options.SiblingFanOut) : null;
        const modified = lastModified ? new Date(lastModified) : this.lastModifiedOf(page);
        const reportFlags = this.isUnchanged(modified) ? flags | QueueFlags.Silent : flags;
        const duplicate = yield* this.report(reportURL, finalURL, parsed?.Canonical ?? null, reportFlags, modified, identities);
        // A duplicate's links are the page it duplicates; it is not read, and does not count toward MaxPages.
        const entryMaxDepth = this.getEntryMaxDepth(state, this.scope.Key(url));
        if (!duplicate && parsed && this.readsLinks(depth, flags, state, bounds, entryMaxDepth)) {
            state.Read++;
            await this.enqueueLinks(parsed, finalURL, depth, effectiveMeta, entryMaxDepth, state, seen);
        }
    }

    /**
     * Validates where a fetched page landed after any redirects against `CrawlScope`, `ExternalDestinationPolicy`,
     * and `RobotsTxtPolicy`. Returns null when the landed page must be dropped.
     */
    private async resolveLandedPage(
        url: string,
        depth: number,
        page: CrawlPage,
        state: CrawlState,
    ): Promise<{ FinalURL: string; ReportURL: string; EffectiveMeta: ExternalEntryMeta | null } | null> {
        const finalURL = this.scope.Clean(page.FinalURL || url);
        const currentMeta = this.getExternalEntryMeta(state, this.scope.Key(url));
        let effectiveMeta = currentMeta;

        if (finalURL !== url) {
            const finalRobots = await this.getRobotsPolicy(finalURL);
            if (!finalRobots.IsAllowed(finalURL)) {
                return null;
            }
            if (depth === 0) {
                if (this.externalPolicy && !this.isOnRootOrigin(finalURL)) {
                    const auth = await this.authorizeTransition(url, finalURL, null, 'redirect', state);
                    if (!auth.Allowed) {
                        return null;
                    }
                    effectiveMeta = auth.Meta;
                }
            } else if (currentMeta === null) {
                if (!this.mayLandOn(finalURL)) {
                    if (!this.externalPolicy || this.isOnRootOrigin(finalURL) || !this.scope.MayVisit(finalURL)) {
                        return null;
                    }
                    const auth = await this.authorizeTransition(url, finalURL, null, 'redirect', state);
                    if (!auth.Allowed) {
                        return null;
                    }
                    effectiveMeta = auth.Meta;
                }
            } else {
                if (!this.scope.MayVisit(finalURL)) {
                    return null;
                }
                const auth = await this.authorizeTransition(url, finalURL, currentMeta, 'redirect', state);
                if (!auth.Allowed) {
                    return null;
                }
                effectiveMeta = auth.Meta;
            }
        }

        const crossedToExternal = finalURL !== url && currentMeta === null && effectiveMeta !== null;
        const startLandedInResults = depth === 0 && finalURL !== url && !this.scope.MayReport(url) && this.mayLandOn(finalURL);
        const reportURL = crossedToExternal || startLandedInResults ? finalURL : url;
        return { FinalURL: finalURL, ReportURL: reportURL, EffectiveMeta: effectiveMeta };
    }

    /** Whether a page may be where a link ended up after its redirects: in scope, matching the pattern, and visited. */
    private mayLandOn(finalURL: string): boolean {
        return this.options.Pattern.test(finalURL) && this.scope.MayVisit(finalURL) && (this.scope.UnderRoot(finalURL, this.options.RootURL) || this.underSiblingRoot(finalURL));
    }

    /** Whether a URL is one of the start page's sibling paths, when the crawl takes them. */
    private underSiblingRoot(url: string): boolean {
        return this.options.SiblingFanOut && this.scope.UnderRoot(url, SiblingRoot(this.options.SeedURL));
    }

    /** Whether `url` is on the crawl's root origin (respecting `MergeWwwAndScheme`). */
    private isOnRootOrigin(url: string): boolean {
        return this.scope.UnderRoot(url, this.rootOriginSite);
    }

    /**
     * Authorizes a transition from `fromUrl` to `targetUrl`, enforcing root scope, external hop limits,
     * tenant path-prefix scoping, host allowlists, and SSRF validation.
     */
    private async authorizeTransition(
        fromUrl: string,
        targetUrl: string,
        currentMeta: ExternalEntryMeta | null,
        transitionKind: ExternalDestinationContext['TransitionKind'],
        state: CrawlState,
    ): Promise<{ Allowed: boolean; Meta: ExternalEntryMeta | null }> {
        if (currentMeta === null) {
            if (this.scope.UnderRoot(targetUrl, this.options.RootURL) && this.options.Pattern.test(targetUrl)) {
                return { Allowed: true, Meta: null };
            }
            if (!this.externalPolicy || this.isOnRootOrigin(targetUrl)) {
                return { Allowed: false, Meta: null };
            }
            return this.evaluateExternalHop(fromUrl, targetUrl, 0, transitionKind, state);
        }

        // Currently on an external destination: stay within its tenant root prefix, return to original root, or request next hop.
        if (this.scope.UnderRoot(targetUrl, currentMeta.RootURL)) {
            const syntax = ValidatePublicExternalUrlSyntax(targetUrl);
            return syntax.Valid ? { Allowed: true, Meta: currentMeta } : { Allowed: false, Meta: null };
        }
        if (this.scope.UnderRoot(targetUrl, this.options.RootURL) && this.options.Pattern.test(targetUrl)) {
            return { Allowed: true, Meta: null };
        }
        if (!this.externalPolicy) {
            return { Allowed: false, Meta: null };
        }
        const currentOrigin = this.originOf(currentMeta.RootURL);
        const targetOrigin = this.originOf(targetUrl);
        if (!currentOrigin || !targetOrigin || targetOrigin === currentOrigin) {
            // Same external origin, outside the admitted tenant path prefix (e.g. sibling tenant): refuse.
            return { Allowed: false, Meta: null };
        }
        return this.evaluateExternalHop(fromUrl, targetUrl, currentMeta.Hops, transitionKind, state);
    }

    /** Evaluates an off-site hop through {@link ExternalDestinationPolicy} and records admitted external origins. */
    private async evaluateExternalHop(
        fromUrl: string,
        targetUrl: string,
        currentHops: number,
        transitionKind: ExternalDestinationContext['TransitionKind'],
        state: CrawlState,
    ): Promise<{ Allowed: boolean; Meta: ExternalEntryMeta | null }> {
        if (!this.externalPolicy) {
            return { Allowed: false, Meta: null };
        }
        const admitted = state.AdmittedExternalOrigins ?? [];
        const admittedRoots = state.AdmittedExternalRoots ?? [];
        const decision = await this.externalPolicy.EvaluateTransition(fromUrl, targetUrl, {
            SeedURL: this.options.SeedURL,
            RootURL: this.options.RootURL,
            CurrentExternalHops: currentHops,
            NextExternalHops: currentHops + 1,
            TransitionKind: transitionKind,
            AdmittedExternalOrigins: admitted,
            AdmittedExternalRoots: admittedRoots,
        });
        if (!decision.Allowed || !decision.ExternalRootURL || decision.ExternalHops === undefined) {
            return { Allowed: false, Meta: null };
        }
        if (decision.TargetOrigin) {
            const nextOrigins = decision.ReplacesOrigin
                ? admitted.filter((o) => o !== decision.ReplacesOrigin)
                : [...admitted];
            if (!nextOrigins.includes(decision.TargetOrigin)) {
                nextOrigins.push(decision.TargetOrigin);
            }
            state.AdmittedExternalOrigins = nextOrigins;
        }
        const nextRoots = decision.ReplacesRoot
            ? admittedRoots.filter((r) => r !== decision.ReplacesRoot)
            : [...admittedRoots];
        if (!nextRoots.includes(decision.ExternalRootURL)) {
            nextRoots.push(decision.ExternalRootURL);
        }
        state.AdmittedExternalRoots = nextRoots;
        return { Allowed: true, Meta: { Hops: decision.ExternalHops, RootURL: decision.ExternalRootURL } };
    }

    private getExternalEntryMeta(state: CrawlState, key: string): ExternalEntryMeta | null {
        return state.ExternalEntries?.[key] ?? null;
    }

    private setExternalEntryMeta(state: CrawlState, key: string, meta: ExternalEntryMeta): void {
        state.ExternalEntries ??= {};
        state.ExternalEntries[key] = meta;
    }

    private getEntryMaxDepth(state: CrawlState, key: string): number | null {
        const val = state.EntryMaxDepths?.[key];
        return typeof val === 'number' ? val : null;
    }

    private setEntryMaxDepth(state: CrawlState, key: string, maxDepth: number): void {
        state.EntryMaxDepths ??= {};
        const existing = state.EntryMaxDepths[key];
        state.EntryMaxDepths[key] = existing !== undefined ? Math.min(existing, maxDepth) : maxDepth;
    }

    /**
     * Report a page, unless it is a duplicate of one already found, silent, or out of the results. Returns whether it
     * was a duplicate.
     */
    private *report(
        url: string,
        finalURL: string,
        canonical: string | null,
        flags: number,
        lastModified: Date | undefined,
        identities: Set<string>,
    ): Generator<CrawlFound, boolean, undefined> {
        const reportable = this.scope.MayReport(url);
        if (this.scope.Dedups && reportable && !this.claimIdentity(url, finalURL, canonical, identities)) {
            return true;
        }
        if (flags & QueueFlags.Silent || !reportable) {
            return false;
        }
        yield lastModified ? { URL: url, LastModified: lastModified } : { URL: url };
        return false;
    }

    /** Record a page's identities (itself, its redirect target, its canonical); false when one was already found. */
    private claimIdentity(url: string, finalURL: string, canonical: string | null, identities: Set<string>): boolean {
        const own = this.scope.Key(url);
        const aliases: string[] = [];
        if (this.scope.DedupRedirects && finalURL !== url) {
            aliases.push(this.scope.Key(finalURL));
        }
        if (this.scope.DedupCanonical && canonical) {
            const key = this.scope.Key(canonical);
            // A template that names the home page as every page's canonical would make every page a duplicate.
            if (!(key === this.seedKey && own !== this.seedKey)) {
                aliases.push(key);
            }
        }
        if ([own, ...aliases].some((k) => identities.has(k))) {
            return false;
        }
        identities.add(own);
        aliases.forEach((k) => identities.add(k));
        return true;
    }

    /**
     * Whether a live page has its links read: following links, within `MaxDepth` (and any per-target ceiling),
     * not a sibling path, and while the walk has read the links of fewer than `MaxPages` pages.
     */
    private readsLinks(
        depth: number,
        flags: number,
        state: CrawlState,
        bounds: EffectiveCrawlBounds,
        entryMaxDepth: number | null,
    ): boolean {
        const effectiveDepthLimit = entryMaxDepth !== null ? Math.min(bounds.MaxDepth, entryMaxDepth) : bounds.MaxDepth;
        const underLimit = bounds.MaxPages === null || state.Read < bounds.MaxPages;
        return this.options.FollowLinks && depth <= effectiveDepthLimit && !(flags & QueueFlags.NoLinks) && underLimit;
    }

    /** Queue a page's new links one level deeper; they are fetched in turn (and read, while within `MaxDepth`). */
    private async enqueueLinks(
        parsed: ParsedPage,
        fromUrl: string,
        depth: number,
        currentMeta: ExternalEntryMeta | null,
        parentMaxDepth: number | null,
        state: CrawlState,
        seen: Set<string>,
    ): Promise<void> {
        for (const link of parsed.Links) {
            const key = this.scope.Key(link.URL);
            if (seen.has(key) || !this.scope.MayVisit(link.URL)) {
                continue;
            }
            const nextMeta = await this.resolveLinkMeta(fromUrl, link, currentMeta, state);
            if (nextMeta === 'rejected' || !this.withinLoopLimit(link.URL, state)) {
                continue;
            }
            seen.add(key);
            if (nextMeta !== null) {
                this.setExternalEntryMeta(state, key, nextMeta);
            }
            if (parentMaxDepth !== null) {
                this.setEntryMaxDepth(state, key, parentMaxDepth);
            }
            state.Queue.push([link.URL, depth + 1, link.Follow ? 0 : QueueFlags.NoLinks, 0]);
        }
    }

    /** Resolves external-hop authorization for one parsed link, preserving sibling-path links on the root site. */
    private async resolveLinkMeta(
        fromUrl: string,
        link: ParsedPageLink,
        currentMeta: ExternalEntryMeta | null,
        state: CrawlState,
    ): Promise<ExternalEntryMeta | null | 'rejected'> {
        if (currentMeta === null && !link.IsExternal) {
            // In-scope root or unfollowed sibling link already checked in ParsePage (or custom subclass).
            return null;
        }
        const transitionKind = link.Source === 'iframe' ? 'iframe' : 'link';
        const auth = await this.authorizeTransition(fromUrl, link.URL, currentMeta, transitionKind, state);
        return auth.Allowed ? auth.Meta : 'rejected';
    }

    /** Count a new query string on its path; past `LoopLimit` distinct ones, the path is a generated listing. */
    private withinLoopLimit(url: string, state: CrawlState): boolean {
        const limit = this.scope.LoopLimit;
        const queryAt = url.indexOf('?');
        if (limit === null || queryAt < 0) {
            return true;
        }
        const path = this.scope.Key(url.slice(0, queryAt));
        const counts = (state.QueryCounts ??= {});
        const count = (counts[path] ?? 0) + 1;
        if (count > limit) {
            return false;
        }
        counts[path] = count;
        return true;
    }

    /** Enforce `robots.txt` + `Crawl-delay`, fetch a page politely (see `politely`), then classify it. */
    private async fetchPage(url: string, requestOptions?: CrawlPageFetchOptions): Promise<PageOutcome> {
        const policy = await this.getRobotsPolicy(url);
        if (!policy.IsAllowed(url)) {
            return { Kind: 'Dead', Status: 0 };
        }
        const page = await this.politely(url, () => this.fetchers.Page(url, requestOptions), policy.CrawlDelayMs);
        if (page === 'limited') {
            return { Kind: 'Retry', Reason: 'still rate-limited after its retries' };
        }
        return page ? this.classify(page) : { Kind: 'Unknown', Reason: 'no response' };
    }

    /** Serializes per-host request spacing to honor a host's `robots.txt` `Crawl-delay`, safe under `Concurrency > 1`. */
    private async waitForHostCrawlDelay(host: string, crawlDelayMs: number): Promise<void> {
        const previous = this.hostCrawlDelayChain.get(host) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const tail = previous.then(() => gate);
        this.hostCrawlDelayChain.set(host, tail);
        try {
            await previous;
            if (this.options.Signal.aborted) {
                return;
            }
            const now = this.now();
            const nextAllowed = this.hostNextAllowedAt.get(host) ?? 0;
            if (nextAllowed > now) {
                await this.sleep(nextAllowed - now).catch(() => undefined);
            }
            this.hostNextAllowedAt.set(host, this.now() + crawlDelayMs);
        } finally {
            release();
            if (this.hostCrawlDelayChain.get(host) === tail) {
                this.hostCrawlDelayChain.delete(host);
            }
        }
    }

    /** Fetches (once per origin) and caches the RFC 9309 {@link RobotsTxtPolicy} for `url`'s origin. */
    private getRobotsPolicy(url: string): Promise<RobotsTxtPolicy> {
        if (this.options.RespectRobotsTxt === false) {
            return Promise.resolve(RobotsTxtPolicy.AllowAll());
        }
        const origin = this.originOf(url);
        if (!origin) {
            return Promise.resolve(RobotsTxtPolicy.DisallowAll());
        }
        let cached = this.robotsPolicies.get(origin);
        if (!cached) {
            cached = this.loadRobotsPolicy(origin);
            this.robotsPolicies.set(origin, cached);
        }
        return cached;
    }

    /** Fetches `${origin}/robots.txt` politely and compiles a {@link RobotsTxtPolicy}. */
    private async loadRobotsPolicy(origin: string): Promise<RobotsTxtPolicy> {
        const robotsUrl = `${origin}/robots.txt`;
        const answer = await this.politely(robotsUrl, async () => {
            const text = await this.fetchers.Text(robotsUrl);
            return typeof text === 'string' ? { Html: text, FinalURL: robotsUrl, Status: 200 } : text;
        });
        let httpResponse: RobotsHttpResponse | null;
        if (answer === 'limited') {
            httpResponse = { Status: 503 };
        } else if (!answer) {
            httpResponse = null;
        } else {
            httpResponse = {
                Status: answer.Status,
                Body: answer.Html,
                ContentType: answer.ContentType,
                Blocked: answer.Blocked,
            };
        }
        return RobotsTxtPolicy.FromHttpResponse(httpResponse, this.options.RobotsPolicy);
    }

    /**
     * One fetch through the host's rate limiter and optional `robots.txt` `Crawl-delay` (enforced on every physical
     * attempt, including retries), with 429 / 503+`Retry-After` retried via `WithRetry`.
     */
    private async politely(
        url: string,
        fetch: () => Promise<CrawlPage | null>,
        crawlDelayMs?: number | null,
    ): Promise<CrawlPage | null | 'limited'> {
        const host = this.hostOf(url);
        const maxBackoffMs = this.retryConfig().MaxBackoffMs;
        try {
            return await WithRetry(
                async () => {
                    await this.limiter.Acquire(host);
                    if (crawlDelayMs && crawlDelayMs > 0) {
                        await this.waitForHostCrawlDelay(host, crawlDelayMs);
                        if (this.options.Signal.aborted) {
                            return null;
                        }
                    }
                    const answer = await fetch();
                    if (answer && IsRateLimitedAnswer(answer)) {
                        throw new RateLimitedAnswer(answer.Status, ParseRetryAfterValue(answer.Headers?.['retry-after']));
                    }
                    if (answer && IsRealAnswer(answer)) {
                        this.limiter.ReportSuccess(host); // a timeout, a server error or a challenge is no sign the host has recovered
                    }
                    return answer;
                },
                this.retryConfig(),
                (error) => error instanceof RateLimitedAnswer && !this.options.Signal.aborted,
                (_attempt, error) => this.limiter.ReportThrottle(host, CappedWait((error as RateLimitedAnswer).RetryAfterMs, maxBackoffMs)),
                {
                    // Never sooner than the backoff, even when Retry-After says 0: the burst is what got the crawl limited.
                    DelayForError: (error, _attempt, backoffMs) => Math.min(maxBackoffMs, Math.max((error as RateLimitedAnswer).RetryAfterMs ?? 0, backoffMs)),
                    Sleep: this.sleep,
                },
            );
        } catch (error) {
            if (error instanceof RateLimitedAnswer) {
                this.limiter.ReportThrottle(host, CappedWait(error.RetryAfterMs, maxBackoffMs));
                return 'limited';
            }
            if (this.options.Signal.aborted) {
                return null;
            }
            throw error;
        }
    }

    /** `Website.RateLimit` as `WithRetry`'s configuration. */
    private retryConfig(): RetryConfig {
        const limits = this.options.Politeness ?? {};
        return {
            MaxAttempts: NonNegative(limits.MaxRetries, DEFAULT_CRAWL_MAX_RETRIES) + 1,
            InitialBackoffMs: NonNegative(limits.BackoffMs, DEFAULT_CRAWL_BACKOFF_MS),
            MaxBackoffMs: NonNegative(limits.MaxBackoffMs, DEFAULT_CRAWL_MAX_BACKOFF_MS),
            JitterFraction: CRAWL_BACKOFF_JITTER,
        };
    }

    /** Alive (2xx), dead (a lasting client error, or refused by the SSRF guard), or not known (a challenge, a server error, a timeout). */
    private classify(page: CrawlPage): PageOutcome {
        const status = page.Status;
        if (page.Blocked) {
            return { Kind: 'Dead', Status: status };
        }
        if (page.Headers?.['cf-mitigated']) {
            return { Kind: 'Unknown', Reason: `a bot challenge (cf-mitigated: ${page.Headers['cf-mitigated']})` };
        }
        if (status >= 200 && status < 300) {
            return { Kind: 'Alive', Page: page };
        }
        if (status >= 400 && status < 500 && status !== 408 && status !== 425 && status !== 429) {
            return { Kind: 'Dead', Status: status };
        }
        return { Kind: 'Unknown', Reason: `status ${status}` };
    }

    private hostOf(url: string): string {
        try {
            return new URL(url).host;
        } catch {
            return url;
        }
    }

    private originOf(url: string): string | null {
        try {
            return new URL(url).origin;
        } catch {
            return null;
        }
    }

    /** The page's `Last-Modified`, when it sent a readable one. */
    private lastModifiedOf(page: CrawlPage): Date | undefined {
        const header = page.Headers?.['last-modified'];
        const parsed = header ? new Date(header) : undefined;
        return parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined;
    }

    /**
     * The page's in-scope links (with its sibling paths, unfollowed, for the start page when asked, plus off-site
     * links and `<iframe src>` embeds when {@link ExternalDestinationPolicy} is configured) and its canonical.
     * A subclass reads links its own way (links a script builds, a form's action) and may call this for the rest.
     */
    protected ParsePage(page: CrawlPage, siblings: boolean): ParsedPage {
        const $ = cheerio.load(page.Html);
        const base = page.FinalURL;
        const self = this.scope.Key(this.scope.Clean(base));
        const baseOrigin = this.originOf(base);
        const pageIsExternal = !this.isOnRootOrigin(base);
        const captureRichMetadata = Boolean(this.options.PageSelection || this.externalPolicy);
        const links: ParsedPageLink[] = [];

        $('a[href]').each((_, element) => {
            const url = this.Resolve($(element).attr('href'), base);
            if (!url || this.scope.Key(url) === self || !/^https?:/i.test(url)) {
                return;
            }
            const rich = captureRichMetadata
                ? { AnchorText: CleanAnchorText($(element).text()), Section: DetectLinkSectionLandmark($, $(element)), Source: 'anchor' as const }
                : {};
            this.collectParsedLink(url, siblings, pageIsExternal, baseOrigin, rich, links);
        });

        if (this.externalPolicy?.IncludeIframeSources) {
            $('iframe[src]').each((_, element) => {
                const url = this.Resolve($(element).attr('src'), base);
                if (!url || this.scope.Key(url) === self || !/^https?:/i.test(url)) {
                    return;
                }
                const rich = {
                    AnchorText: CleanAnchorText($(element).attr('title') || $(element).attr('aria-label')),
                    Section: DetectLinkSectionLandmark($, $(element)),
                    Source: 'iframe' as const,
                };
                this.collectParsedLink(url, false, pageIsExternal, baseOrigin, rich, links);
            });
        }

        const canonicalHref = $('link[rel]')
            .filter((_, el) => ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'))
            .first()
            .attr('href');
        return { Links: links, Canonical: this.Resolve(canonicalHref, base) };
    }

    /** Classifies one resolved link from `ParsePage` as root-scoped, sibling, or external candidate. */
    private collectParsedLink(
        url: string,
        siblings: boolean,
        pageIsExternal: boolean,
        baseOrigin: string | null,
        rich: Partial<ParsedPageLink>,
        out: ParsedPageLink[],
    ): void {
        const isExternal = !this.isOnRootOrigin(url);
        if (!isExternal) {
            if (!this.options.Pattern.test(url)) {
                return;
            }
            if (this.scope.UnderRoot(url, this.options.RootURL)) {
                out.push({ URL: url, Follow: true, ...rich, ...(Object.keys(rich).length > 0 ? { IsExternal: false } : {}) });
            } else if (siblings && this.underSiblingRoot(url)) {
                out.push({ URL: url, Follow: false, ...rich, ...(Object.keys(rich).length > 0 ? { IsExternal: false } : {}) });
            }
            return;
        }
        if (this.externalPolicy || (pageIsExternal && this.originOf(url) === baseOrigin)) {
            out.push({ URL: url, Follow: true, ...rich, IsExternal: true });
        }
    }

    private toDiscoveredLink(link: ParsedPageLink): DiscoveredLink {
        return {
            URL: link.URL,
            AnchorText: link.AnchorText ?? '',
            IsExternal: link.IsExternal ?? !this.isOnRootOrigin(link.URL),
            Source: link.Source ?? 'anchor',
            ...(link.Section ? { Section: link.Section } : {}),
        };
    }

    private toDiscoveredLinks(links: readonly ParsedPageLink[]): DiscoveredLink[] {
        return links.map((l) => this.toDiscoveredLink(l));
    }

    /** An href resolved against the page and cleaned, or null when it is not a URL. */
    protected Resolve(href: string | undefined, base: string): string | null {
        if (!href) {
            return null;
        }
        try {
            return this.scope.Clean(new URL(href, base).href);
        } catch {
            return null;
        }
    }

    /**
     * Queue each in-scope page the site's sitemaps list; each is fetched and reported like any other page (or added
     * to `shallowCandidates` during Stage 1 when `PageSelection` is active). Returns false when stopped before reading
     * them all.
     */
    private async seedFromSitemaps(
        state: CrawlState,
        seen: Set<string>,
        shallowCandidates?: Map<string, ShallowCandidateEntry>,
    ): Promise<boolean> {
        const progress = (state.Sitemaps ??= { Pending: await this.firstSitemaps(), Read: [] });
        let readThisPart = 0;
        while (progress.Pending.length > 0 && progress.Read.length < MAX_SITEMAPS) {
            if (this.options.Signal.aborted || (readThisPart > 0 && this.pastDeadline())) {
                return false;
            }
            const sitemapURL = progress.Pending.shift()!;
            if (progress.Read.includes(sitemapURL)) {
                continue;
            }
            progress.Read.push(sitemapURL);
            readThisPart++;
            const xml = await this.readSitemapText(sitemapURL);
            if (!xml) {
                continue;
            }
            const parsed = ParseSitemap(xml);
            progress.Pending.push(...this.sameSiteSitemaps(parsed.Sitemaps));
            for (const entry of parsed.Pages) {
                this.enqueueSitemapPage(entry, state, seen, shallowCandidates);
            }
        }
        return !this.options.Signal.aborted;
    }

    /** The sitemaps to start from: those the source lists (wherever they are), else those the site names. */
    private async firstSitemaps(): Promise<string[]> {
        const listed = this.options.SitemapURLs?.filter((u) => typeof u === 'string' && u.trim().length > 0) ?? [];
        return listed.length > 0 ? listed.map((u) => NormalizeCrawlURL(u.trim())) : this.discoverSitemaps();
    }

    /** The sitemap URLs a site named that are on the start page's own site, normalized (no fragment). */
    private sameSiteSitemaps(urls: readonly string[]): string[] {
        const site = `${new URL(this.options.SeedURL).origin}/`;
        return urls.map((u) => NormalizeCrawlURL(u)).filter((u) => this.scope.UnderRoot(u, site));
    }

    private enqueueSitemapPage(
        entry: { URL: string; LastModified?: Date },
        state: CrawlState,
        seen: Set<string>,
        shallowCandidates?: Map<string, ShallowCandidateEntry>,
    ): void {
        const url = this.scope.Clean(entry.URL);
        const key = this.scope.Key(url);
        if (seen.has(key) || !this.scope.UnderRoot(url, this.options.RootURL) || !this.options.Pattern.test(url) || !this.scope.MayVisit(url)) {
            return;
        }
        if (shallowCandidates) {
            if (!shallowCandidates.has(key)) {
                shallowCandidates.set(key, {
                    Key: key,
                    Link: { URL: url, AnchorText: '', IsExternal: false, Source: 'sitemap' },
                    FromURL: this.options.SeedURL,
                    CurrentMeta: null,
                    ...(entry.LastModified ? { LastModifiedMs: entry.LastModified.getTime() } : {}),
                });
            }
            return;
        }
        if (!this.withinLoopLimit(url, state)) {
            return;
        }
        seen.add(key);
        state.Queue.push([url, 1, this.isUnchanged(entry.LastModified) ? QueueFlags.Silent : 0, entry.LastModified?.getTime() ?? 0]);
    }

    /**
     * Reads a sitemap obeying `RobotsTxtPolicy` (allow/disallow and `Crawl-delay`) whenever robots enforcement is
     * active via discovery, cached origin policy, or explicit `RobotsPolicy` configuration.
     */
    private async readSitemapText(sitemapURL: string): Promise<string | null> {
        let crawlDelayMs: number | null = null;
        const origin = this.originOf(sitemapURL);
        const hasExplicitSitemaps = (this.options.SitemapURLs?.filter((u) => typeof u === 'string' && u.trim().length > 0).length ?? 0) > 0;
        const shouldConsultRobots =
            this.options.RespectRobotsTxt !== false &&
            (!hasExplicitSitemaps || Boolean(this.options.RobotsPolicy) || (origin !== null && this.robotsPolicies.has(origin)));
        if (shouldConsultRobots) {
            const policy = await this.getRobotsPolicy(sitemapURL);
            if (policy.Mode === 'disallow-all' || !policy.IsAllowed(sitemapURL)) {
                return null;
            }
            crawlDelayMs = policy.CrawlDelayMs;
        }
        return this.readText(sitemapURL, IsSitemapContentType, crawlDelayMs);
    }

    /**
     * A text resource, politely: a rate-limited answer is retried like a page. Null unless it answered 200 with a
     * content type `accepts` takes.
     */
    private async readText(
        url: string,
        accepts: (contentType: string | undefined) => boolean,
        crawlDelayMs?: number | null,
    ): Promise<string | null> {
        const answer = await this.politely(
            url,
            async () => {
                const text = await this.fetchers.Text(url);
                return typeof text === 'string' ? { Html: text, FinalURL: url, Status: 200 } : text;
            },
            crawlDelayMs,
        );
        if (!answer || answer === 'limited' || answer.Blocked || answer.Status !== 200) {
            return null;
        }
        return accepts(answer.ContentType) ? answer.Html : null;
    }

    /** The sitemaps robots.txt names on the start page's own site, else the conventional /sitemap.xml. */
    private async discoverSitemaps(): Promise<string[]> {
        const origin = new URL(this.options.SeedURL).origin;
        let listed: readonly string[];
        if (this.options.RespectRobotsTxt !== false) {
            // Reuses the cached RFC 9309 RobotsTxtPolicy so /robots.txt is fetched at most once per origin.
            const policy = await this.getRobotsPolicy(this.options.SeedURL);
            if (policy.Mode === 'disallow-all') {
                return [];
            }
            listed = policy.Sitemaps;
        } else {
            const robots = await this.readText(`${origin}/robots.txt`, (type) => !IsHtmlType(type));
            listed = (robots ?? '')
                .split(/\r?\n/)
                .map((line) => /^\s*sitemap\s*:\s*(\S+)/i.exec(line)?.[1])
                .filter((url): url is string => !!url);
        }
        const sameSite = this.sameSiteSitemaps(listed);
        return sameSite.length > 0 ? sameSite : [`${origin}/sitemap.xml`];
    }
}

/** The pages and nested sitemaps a sitemap (or sitemap index) lists. */
export function ParseSitemap(xml: string): { Pages: { URL: string; LastModified?: Date }[]; Sitemaps: string[] } {
    const $ = cheerio.load(xml, { xmlMode: true });
    const sitemaps = $('sitemapindex > sitemap > loc')
        .map((_, el) => $(el).text().trim())
        .get()
        .filter((u: string) => u.length > 0);
    const pages = $('urlset > url')
        .map((_, el) => {
            const loc = $(el).find('loc').first().text().trim();
            const lastmod = $(el).find('lastmod').first().text().trim();
            const parsed = lastmod ? new Date(lastmod) : undefined;
            return { URL: loc, LastModified: parsed && !Number.isNaN(parsed.getTime()) ? parsed : undefined };
        })
        .get()
        .filter((p: { URL: string }) => p.URL.length > 0);
    return { Pages: pages, Sitemaps: sitemaps };
}

/**
 * A URL as a dedup key: no fragment, no trailing slash on the path (except the root), query parameters sorted.
 * Path case is kept: paths are case-sensitive.
 */
export function NormalizeURL(href: string): string {
    return NormalizeCrawlURL(href);
}

/** The start page's parent path: its sibling paths start with this. */
function SiblingRoot(url: string): string {
    const parsed = new URL(url);
    const segments = parsed.pathname.split('/').filter((s) => s);
    segments.pop();
    return `${parsed.origin}/${segments.join('/')}`;
}

/** The crawl's state as a compact token (gzip, base64). */
export function EncodeCrawlState(state: CrawlState): string {
    return gzipSync(Buffer.from(JSON.stringify(state), 'utf8')).toString('base64');
}

/**
 * A token back to the crawl's state.
 * @throws When it is not one this crawl wrote, including a token from an earlier version of the crawler (whose
 *   queue held pages already reported unread); the caller starts the walk again.
 */
export function DecodeCrawlState(token: string): CrawlState {
    const state = JSON.parse(gunzipSync(Buffer.from(token, 'base64')).toString('utf8')) as CrawlState;
    if (!state || typeof state !== 'object' || !Array.isArray(state.Queue) || !Array.isArray(state.Seen)) {
        throw new Error('the website crawl resume token is not one this crawler wrote');
    }
    if (state.v !== CRAWL_STATE_VERSION) {
        throw new Error(`the website crawl resume token is version ${String(state.v)}, written by an earlier crawler; this one writes version ${CRAWL_STATE_VERSION}`);
    }
    return state;
}

/** Whether an answer is the host really answering (2xx or 3xx, not a challenge or a refusal): what lets its pace recover. */
function IsRealAnswer(page: CrawlPage): boolean {
    return !page.Blocked && page.Status >= 200 && page.Status < 400 && !page.Headers?.['cf-mitigated'];
}

/** A host's requested wait, no longer than `maxMs`; undefined when it asked none. */
function CappedWait(ms: number | undefined, maxMs: number): number | undefined {
    return ms === undefined ? undefined : Math.min(ms, maxMs);
}

/** The media type of a `Content-Type`, lower-cased, without its parameters; '' when unset. */
function MediaType(contentType: string | undefined): string {
    return (contentType ?? '').split(';')[0].trim().toLowerCase();
}

/** Whether a `Content-Type` names an HTML page (an unset one does not). */
function IsHtmlType(contentType: string | undefined): boolean {
    const type = MediaType(contentType);
    return type === 'text/html' || type === 'application/xhtml+xml';
}

/** Whether a `Content-Type` may be a sitemap: unset, XML of any kind (not XHTML), or plain text. */
function IsSitemapContentType(contentType: string | undefined): boolean {
    const type = MediaType(contentType);
    return type.length === 0 || type === 'text/plain' || (!IsHtmlType(type) && (type.endsWith('/xml') || type.endsWith('+xml')));
}

/** A non-negative number, else `fallback`. */
function NonNegative(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** A non-negative integer, else `fallback`. */
function NonNegativeInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}

/** A positive integer (>= 1), else `fallback`. */
function PositiveInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}
