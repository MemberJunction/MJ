import { AutotagBase, AutotagProgressCallback } from '../../Core';
import { AutotagBaseEngine, ContentSourceParams } from '../../Engine';
import { ContentSourceTypeParamValue } from '../../Engine/generic/content.types';
import { RunBudget } from '../../Engine/generic/RunBudget';
import { RegisterClass, NormalizeUUID, FilterByUUIDs, IsPlainObject } from '@memberjunction/global';
import { IMetadataProvider, UserInfo, Metadata, RunView, LogStatus, LogError } from '@memberjunction/core';
import {
    MJContentSourceEntity,
    MJContentItemEntity,
    MJContentSourceEntity_IContentSourceConfiguration,
    MJContentSourceEntity_IContentSourceWebsiteConfiguration,
} from '@memberjunction/core-entities';
import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import { HttpGet, HttpHead } from '@memberjunction/network-utils';
import {
    AccessHeadersFor,
    BasePageRenderer,
    BasePageRenderPolicy,
    DiscoverConfigurationLayers,
    DiscoverRequest,
    DiscoveredItem,
    DiscoverWalkEnd,
    MergedWebsiteConfiguration,
    ResolvedPipelineTuning,
    SourceConfigurationLayers,
    TuningFor,
    ResolveWebFetchSettings,
    WebFetchSettings,
} from '@memberjunction/content-pipeline-base';
import { CrawlFetchers, CrawlFound, CrawlOptions, DecodeCrawlState, WebsiteCrawl } from './WebsiteCrawl';
import { CrawlScopeOptions } from './CrawlScope';
import { ExternalDestinationOptions } from './ExternalDestinationPolicy';
import { ShallowCrawlOptions } from './PageSelectionStrategy';
import { RobotsPolicyOptions } from './RobotsPolicy';
import { WebsiteCrawlFetchers } from './WebsiteCrawlFetchers';
import { URL } from 'url';
import dotenv from 'dotenv';
dotenv.config({ quiet: true })

/** The `Website` settings a walk reads (`IContentSourceWebsiteConfiguration`), merged across the configuration layers. */
type WebsiteSettings = MJContentSourceEntity_IContentSourceWebsiteConfiguration;

/** The pause between pages when the source sets no `Website.CrawlDelayMs`: one request a second, to be polite. */
const DEFAULT_CRAWL_DELAY_MS = 1000;

/** The crawl settings a source may also set at the top of its settings (`SourceSpecificConfiguration`), not under `Website`. */
const FLAT_CRAWL_SETTINGS = ['MaxDepth', 'URLPattern', 'RootURL', 'CrawlSitesInLowerLevelDomain', 'CrawlOtherSitesInTopLevelDomain'] as const;

/** The HTTP options the crawl sends with a request to one URL. */
interface CrawlRequestHttpOptions {
    ValidateUrl?: boolean;
    StripHeadersOnCrossOriginRedirect?: boolean;
    Signal?: AbortSignal;
    Headers?: Record<string, string>;
    Query?: Record<string, string>;
}

@RegisterClass(AutotagBase, 'AutotagWebsite')
export class AutotagWebsite extends AutotagBase {
    public override readonly SupportsExhaustiveWalk = false;

    private contextUser: UserInfo;
    private engine: AutotagBaseEngine;
    private _onProgress?: AutotagProgressCallback;
    protected contentSourceTypeID: string
    // Sensible defaults — overridable per content source via ContentSourceParam rows.
    // CrawlSitesInLowerLevelDomain=true + MaxDepth=2 means we crawl the start URL
    // plus two levels of in-domain links by default (~root + sections + content pages).
    // CrawlOtherSitesInTopLevelDomain stays false to avoid accidentally fanning out
    // across sibling paths of the seed URL unless explicitly opted in.
    protected CrawlOtherSitesInTopLevelDomain: boolean = false;
    protected CrawlSitesInLowerLevelDomain: boolean = true;
    protected MaxDepth: number = 2;
    // RootURL / URLPattern are optional — when unset, `getAllLinksFromContentSource`
    // derives RootURL from the seed URL's parent and treats URLPattern as `.*`.
    protected RootURL: string | undefined;
    protected URLPattern: string | undefined;
    protected visitedURLs: Set<string>;

    /**
     * Per-source RunBudget tracker, keyed by normalized source ID. Items
     * processed in each batch are tallied against the budget of the source
     * they belong to; when any budget exhausts, the engine's OnAfterBatch
     * gate returns `continue:false` and the run pauses gracefully. Next
     * invocation will re-crawl, change-detection will skip the already-
     * processed pages, and the remaining ones get processed.
     */
    protected sourceBudgetMap: Map<string, RunBudget> = new Map();

    constructor() {
        super();
        this.engine = AutotagBaseEngine.Instance;
        this.visitedURLs = new Set<string>();
    }

    /**
     * Reset crawl-related instance fields back to the class defaults. Called at the
     * start of each content source so prior-source overrides don't leak forward.
     * URLPattern and RootURL default to undefined — derived later if unset.
     */
    protected applyDefaultCrawlSettings(): void {
        this.CrawlOtherSitesInTopLevelDomain = false;
        this.CrawlSitesInLowerLevelDomain = true;
        this.MaxDepth = 2;
        this.URLPattern = undefined;
        this.RootURL = undefined;
    }

    /**
     * Apply per-source `ContentSourceParam` rows to this crawler instance. Values
     * stored in the DB are strings, so we coerce per-key to the right runtime type
     * instead of bulk-assigning (which previously stuffed strings into number /
     * boolean fields and relied on JS coercion at use sites).
     *
     * Unknown keys are silently ignored — same gate as the prior `if (key in this)`
     * check, just made explicit.
     */
    protected overlayCrawlParamsFromMap(params: Map<string, ContentSourceTypeParamValue>): void {
        const maxDepth = params.get('MaxDepth');
        if (maxDepth != null) {
            const n = this.coerceNumber(maxDepth);
            if (n != null) this.MaxDepth = n;
        }
        const lower = params.get('CrawlSitesInLowerLevelDomain');
        if (lower != null) this.CrawlSitesInLowerLevelDomain = this.coerceBoolean(lower);
        const other = params.get('CrawlOtherSitesInTopLevelDomain');
        if (other != null) this.CrawlOtherSitesInTopLevelDomain = this.coerceBoolean(other);
        const pattern = params.get('URLPattern');
        // RegExp values come pre-compiled by the engine — store the source text
        // so the crawler's `new RegExp(this.URLPattern)` call stays consistent.
        if (pattern instanceof RegExp) {
            this.URLPattern = pattern.source;
        } else if (typeof pattern === 'string' && pattern.length > 0) {
            this.URLPattern = pattern;
        }
        const root = params.get('RootURL');
        if (typeof root === 'string' && root.length > 0) this.RootURL = root;
    }

    private coerceBoolean(value: ContentSourceTypeParamValue): boolean {
        if (typeof value === 'boolean') return value;
        if (typeof value === 'string') {
            const trimmed = value.trim().toLowerCase();
            return trimmed === 'true' || trimmed === '1' || trimmed === 'yes';
        }
        return false;
    }

    protected applyWebsiteConfigFromSource(source: MJContentSourceEntity): void {
        this.applyWebsiteConfig(source.ConfigurationObject?.Website);
    }

    /** Apply a typed `Configuration.Website` object; unset fields keep their current value. */
    private applyWebsiteConfig(w: MJContentSourceEntity_IContentSourceConfiguration['Website'] | undefined): void {
        if (!w) return;
        if (typeof w.MaxDepth === 'number' && Number.isFinite(w.MaxDepth)) this.MaxDepth = w.MaxDepth;
        if (typeof w.CrawlSitesInLowerLevelDomain === 'boolean') this.CrawlSitesInLowerLevelDomain = w.CrawlSitesInLowerLevelDomain;
        if (typeof w.CrawlOtherSitesInTopLevelDomain === 'boolean') this.CrawlOtherSitesInTopLevelDomain = w.CrawlOtherSitesInTopLevelDomain;
        if (typeof w.URLPattern === 'string' && w.URLPattern.length > 0) this.URLPattern = w.URLPattern;
        if (typeof w.RootURL === 'string' && w.RootURL.length > 0) this.RootURL = w.RootURL;
    }

    /**
     * Build a per-source RunBudget map from each source's ConfigurationObject.
     * Sources with no budget knobs set still get a RunBudget entry (with all
     * limits = null) so the OnAfterBatch hook can update item counts uniformly.
     *
     * Per-source overrides via ContentSourceParam rows (e.g., MaxItemsPerRun
     * stored as a param) take precedence over the ConfigurationObject value.
     */
    protected async setupRunBudgets(contentSources: MJContentSourceEntity[]): Promise<void> {
        this.sourceBudgetMap = new Map();
        for (const source of contentSources) {
            const id = NormalizeUUID(source.ID);
            const cfg: MJContentSourceEntity_IContentSourceConfiguration | null = source.ConfigurationObject;
            const params = await this.engine.getContentSourceParams(source, this.contextUser);

            // ContentSourceParam override beats ConfigurationObject — that
            // lets the per-source-instance UI knob win over the global
            // ContentSource defaults.
            const paramMaxItems = params?.get('MaxItemsPerRun');
            const paramMaxTokens = params?.get('MaxTokensPerRun');
            const paramMaxCost = params?.get('MaxCostPerRun');

            this.sourceBudgetMap.set(id, new RunBudget({
                MaxItemsPerRun: this.coerceNumber(paramMaxItems) ?? this.readConfigNumber(cfg, 'MaxItemsPerRun'),
                MaxNewTagsPerRun: this.readConfigNumber(cfg, 'MaxNewTagsPerRun'),
                MaxNewTagsPerItem: this.readConfigNumber(cfg, 'MaxNewTagsPerItem'),
                MaxTokensPerRun: this.coerceNumber(paramMaxTokens) ?? this.readConfigNumber(cfg, 'MaxTokensPerRun'),
                MaxCostPerRun: this.coerceNumber(paramMaxCost) ?? this.readConfigNumber(cfg, 'MaxCostPerRun'),
            }));
        }
    }

    private coerceNumber(value: ContentSourceTypeParamValue | number | null | undefined): number | null {
        if (value == null) return null;
        if (typeof value === 'number') return Number.isFinite(value) ? value : null;
        if (typeof value === 'string') {
            const n = Number(value);
            return Number.isFinite(n) ? n : null;
        }
        return null;
    }

    /**
     * Safely read a numeric budget knob from the typed configuration object.
     * Returns null when the field is unset or not a finite number.
     */
    private readConfigNumber(
        cfg: MJContentSourceEntity_IContentSourceConfiguration | null,
        key: 'MaxItemsPerRun' | 'MaxNewTagsPerRun' | 'MaxNewTagsPerItem' | 'MaxTokensPerRun' | 'MaxCostPerRun'
    ): number | null {
        if (!cfg) return null;
        return this.coerceNumber(cfg[key]);
    }

    /**
     * Install the engine's OnAfterBatch hook so each batch's items are
     * counted against the budget of the source they belong to. Returns
     * `continue:false` from the gate when any source's budget exhausts,
     * which the engine then translates into a graceful pause.
     */
    protected installBudgetGate(): void {
        this.engine.OnAfterBatch = async (batch, _totalProcessed) => {
            // Tally items per source within this batch.
            const perSourceCounts = new Map<string, number>();
            for (const item of batch) {
                if (!item.ContentSourceID) continue;
                const id = NormalizeUUID(item.ContentSourceID);
                perSourceCounts.set(id, (perSourceCounts.get(id) ?? 0) + 1);
            }
            for (const [id, count] of perSourceCounts) {
                const budget = this.sourceBudgetMap.get(id);
                if (!budget) continue;
                budget.recordItemsProcessed(count);
                const verdict = budget.checkBudgets();
                if (!verdict.ok) {
                    return { continue: false, reason: `${verdict.reason}: ${verdict.details ?? ''}` };
                }
            }
            return { continue: true };
        };
    }

    protected getContextUser(): UserInfo {
        return this.contextUser;
    }

    /**
     * Implemented abstract method from the AutotagBase class. that runs the entire autotagging process. This method is the entry point for the autotagging process.
     * It initializes the connection, retrieves the content sources corresponding to the content source type, sets the content items that we want to process, 
     * extracts and processes the text, and sets the results in the database.
     */
    public async Autotag(contextUser: UserInfo, onProgress?: AutotagProgressCallback, contentSourceIDs?: string[], provider?: IMetadataProvider): Promise<number> {
        if (provider) this._provider = provider;
        this.contextUser = contextUser;
        this.contentSourceTypeID = this.engine.SetSubclassContentSourceType('Website');
        const allSources: MJContentSourceEntity[] = await this.engine.getAllContentSources(this.contextUser, this.contentSourceTypeID);
        const contentSources: MJContentSourceEntity[] = contentSourceIDs?.length
            ? FilterByUUIDs(allSources, contentSourceIDs)
            : allSources;
        this._onProgress = onProgress;

        // Per-source budget setup — produces a RunBudget for each content
        // source and installs the OnAfterBatch gate on the engine so the
        // run pauses gracefully when any source exhausts its MaxItemsPerRun /
        // tokens / cost / tag budget.
        await this.setupRunBudgets(contentSources);
        this.installBudgetGate();

        // Stream content items source-by-source into the LLM batcher. The
        // crawl phase produces items as soon as they pass change-detection,
        // and the LLM phase consumes them in batches without waiting for the
        // last source to finish crawling. Wall-clock time becomes
        // max(crawl, classify) + a small buffer instead of crawl + classify.
        let itemsYielded = 0;
        const streamSource = this;
        const itemStream: AsyncIterable<MJContentItemEntity> = (async function*() {
            for await (const item of streamSource.streamContentItemsToProcess(contentSources)) {
                itemsYielded++;
                yield item;
            }
        })();

        try {
            await this.engine.ExtractTextAndProcessWithLLM(itemStream, this.contextUser, undefined, undefined, onProgress);
        } finally {
            // Clean up engine state — leaving stale hooks around would leak
            // budget state into the next Autotag invocation on a shared
            // engine singleton.
            this.engine.OnAfterBatch = null;
            this._onProgress = undefined;
        }

        // Surface per-source budget pause reasons in the log so operators can
        // see why a run stopped short.
        for (const [sourceID, budget] of this.sourceBudgetMap) {
            const verdict = budget.checkBudgets();
            if (!verdict.ok) {
                LogStatus(`[autotag-website] Source ${sourceID} reached budget: ${verdict.reason} — ${verdict.details ?? ''}`);
            }
        }

        return itemsYielded;
    }


    /**
     * Streaming variant: yields each new/changed content item as soon as it
     * passes change detection. Lets the crawl and LLM phases overlap so total
     * wall-clock time is roughly max(crawl, classify) instead of crawl + classify.
     *
     * The canonical implementation lives here; the array-returning
     * `SetContentItemsToProcess` is a thin collector wrapper around this.
     */
    public async *streamContentItemsToProcess(contentSources: MJContentSourceEntity[]): AsyncIterable<MJContentItemEntity> {  // case-violation-ok-legacy-back-compat: generator — a delegating stub would return the generator, not yield from it
        for (const contentSource of contentSources) {
            this.configureCrawl(
                contentSource.ConfigurationObject?.Website,
                await this.engine.getContentSourceParams(contentSource, this.contextUser),
            );

            const contentSourceParams: ContentSourceParams = {
                contentSourceID: contentSource.ID,
                name: contentSource.Name,
                ContentTypeID: contentSource.ContentTypeID,
                ContentFileTypeID: contentSource.ContentFileTypeID,
                ContentSourceTypeID: contentSource.ContentSourceTypeID,
                URL: contentSource.URL
            };

            try {
                const startURL: string = contentSourceParams.URL;
                const rootURL: string = this.RootURL ? this.RootURL : this.getBasePath(startURL);
                const regex: RegExp = (this.URLPattern && new RegExp(this.URLPattern)) || new RegExp('.*');

                // Consume the URL stream lazily — each `link` arrives as the crawler
                // discovers it, NOT after the full recursive crawl completes. The
                // engine's LLM batcher accumulates items as they're yielded here, so
                // tagging starts firing as soon as the first BatchSize items are ready
                // (instead of waiting for the entire source to finish crawling).
                let yieldedForSource = 0;
                for await (const link of this.streamAllLinksFromContentSource(startURL, rootURL, regex)) {
                    try {
                        this._onProgress?.(yieldedForSource, 0, link);
                        const item = await this.processSingleURL(link, contentSourceParams);
                        if (item) {
                            yieldedForSource++;
                            yield item;
                        }
                    } catch (e) {
                        // Per-URL failures are isolated — log and keep going so a single
                        // bad page doesn't poison the rest of the source.
                        console.error(`[autotag-website] Failed to process URL ${link}:`, e);
                    }
                }

                if (yieldedForSource === 0) {
                    console.log(`No content items found to process for content source: ${contentSource.Name}`);
                }
            } catch (e) {
                console.error(`Failed to process content source: ${contentSource.Name}`);
            }
        }
    }

    /**
     * Reset the crawl settings to defaults, then apply `Configuration.Website`, then per-source
     * params (which win). Resetting first keeps one source's knobs from leaking into the next.
     */
    private configureCrawl(
        website: MJContentSourceEntity_IContentSourceConfiguration['Website'] | undefined,
        params: Map<string, ContentSourceTypeParamValue> | null | undefined,
    ): void {
        this.applyDefaultCrawlSettings();
        this.applyWebsiteConfig(website);
        if (params) {
            this.overlayCrawlParamsFromMap(params);
        }
    }

    /**
     * A walk's crawl settings: the defaults, then the source type's declared defaults, then the merged `Website` of
     * every layer (which wins; the source's flat settings are part of it, see {@link DiscoverCrawlLayers}).
     */
    private configureDiscoverCrawl(website: WebsiteSettings, typeDefaults: Map<string, ContentSourceTypeParamValue>): void {
        this.applyDefaultCrawlSettings();
        this.overlayCrawlParamsFromMap(typeDefaults);
        this.applyWebsiteConfig(website);
    }

    /**
     * Crawl the site for the pipeline, yielding each page found for Extract to fetch and hash (see
     * {@link WebsiteCrawl}): breadth-first within the root URL and pattern, optionally seeded from the site's
     * sitemaps, with pages loaded through the source's page renderer when it names one. A walk with a deadline
     * stops between pages and returns a resume token, and the next walk carries on from it.
     *
     * Everything a walk uses is resolved from its own request, never kept on the instance, so walks of different
     * sources on one instance cannot hand one another their session or settings.
     */
    public async *Discover(request: DiscoverRequest): AsyncGenerator<DiscoveredItem, DiscoverWalkEnd | void, undefined> {
        // Every setting resolves as Extract resolves it: run, then source, then its settings, then the source type.
        const layers = DiscoverCrawlLayers(request);
        const website = MergedWebsiteConfiguration(layers) as WebsiteSettings;
        this.configureDiscoverCrawl(website, this.typeDefaultCrawlParams(request));
        const tuning = TuningFor(layers);
        const crawl = this.CreateCrawl(this.crawlOptions(request, website), this.CreateCrawlFetchers(request, ResolveWebFetchSettings(layers), tuning));
        const run = crawl.Run(this.usableResumeToken(request));
        for (;;) {
            const next = await run.next();
            if (next.done) {
                const end = next.value as { ResumeToken?: string };
                return end.ResumeToken ? { ResumeToken: end.ResumeToken } : undefined;
            }
            // The crawl has fetched each page and left out those unchanged since `Since` (by `Last-Modified`, or a
            // sitemap's `lastmod`), so no page is asked about again here.
            const found = next.value as CrawlFound;
            yield { URL: found.URL };
        }
    }

    /**
     * The crawl settings the source type's declared defaults filled into `request.Parameters` (a setting the source
     * left empty): the lowest layer, below every `Website` setting. What the source's settings set themselves is a
     * layer of {@link DiscoverCrawlLayers}, ranked with the others.
     */
    private typeDefaultCrawlParams(request: DiscoverRequest): Map<string, ContentSourceTypeParamValue> {
        const own = SettingsOf(request);
        const defaults = new Map<string, ContentSourceTypeParamValue>();
        for (const key of FLAT_CRAWL_SETTINGS) {
            const value = request.Parameters[key];
            if (value !== undefined && IsUnset(own?.[key])) {
                defaults.set(key, value);
            }
        }
        return defaults;
    }

    /**
     * The crawl a walk runs. A product overrides it to run its own {@link WebsiteCrawl} subclass (its own link
     * reading, scope or politeness) with the options and fetchers this driver resolved.
     */
    protected CreateCrawl(options: CrawlOptions, fetchers: CrawlFetchers): WebsiteCrawl {
        return new WebsiteCrawl(options, fetchers);
    }

    /**
     * How the crawl reads pages and sitemaps (see {@link WebsiteCrawlFetchers}): through the source's page renderer as
     * its render policy decides, else over HTTP with the SSRF guard and the session applied to its own origins. A
     * product overrides it to read the web its own way (another fetcher, a proxy).
     */
    protected CreateCrawlFetchers(request: DiscoverRequest, web: WebFetchSettings, tuning: ResolvedPipelineTuning): CrawlFetchers {
        const renderer = web.PageRenderer ? BasePageRenderer.Resolve(web.PageRenderer) : null;
        if (web.PageRenderer && !renderer) {
            throw new Error(`PageRenderer '${web.PageRenderer}' is not registered. Check that the package registering it has been loaded.`);
        }
        const sourceOrigin = this.originOf(request.URL);
        return new WebsiteCrawlFetchers({
            HttpOptions: (url) => this.buildCrawlHttpOptions(url, request),
            Renderer: renderer,
            RenderPolicy: BasePageRenderPolicy.Resolve(web.PageRenderMode),
            EmptyPageTextChars: tuning.EmptyPageTextChars,
            RenderOptions: web.PageRendererOptions,
            RenderTimeoutMs: web.RenderTimeoutMs,
            RenderAccess: (url) => ({
                Access: this.sessionAppliesToUrl(request, url) ? request.Access : null,
                AccessOrigins: request.Access?.Origins?.length ? request.Access.Origins : sourceOrigin ? [sourceOrigin] : [],
            }),
            UserAgent: web.UserAgent,
            MaxResponseBytes: web.MaxResponseBytes,
            Signal: request.Signal,
        });
    }

    /**
     * Robots.txt enforcement settings for `Discover`. Defaults to `{ RespectRobotsTxt: false }` in
     * `AutotagWebsite` to preserve backwards-compatibility for authenticated Knowledge Hub crawls;
     * subclasses crawling public web properties can override this to enable RFC 9309 enforcement.
     */
    protected ResolveRobotsPolicy(
        _request: DiscoverRequest,
        _website: WebsiteSettings,
    ): { RespectRobotsTxt: boolean; RobotsPolicy?: RobotsPolicyOptions } {
        return { RespectRobotsTxt: false };
    }

    /** Optional bounded external destination policy for `Discover`. Default: undefined (same-origin only). */
    protected ResolveExternalDestination(
        _request: DiscoverRequest,
        _website: WebsiteSettings,
    ): ExternalDestinationOptions | undefined {
        return undefined;
    }

    /** Optional shallow-crawl + decision-guided page selection hook for `Discover`. Default: undefined. */
    protected ResolvePageSelection(
        _request: DiscoverRequest,
        _website: WebsiteSettings,
    ): ShallowCrawlOptions | undefined {
        return undefined;
    }

    /** The crawl's options: this driver's crawl settings (after `configureCrawl`) and the walk's. */
    private crawlOptions(request: DiscoverRequest, website: WebsiteSettings): CrawlOptions {
        const robots = this.ResolveRobotsPolicy(request, website);
        const externalDestination = this.ResolveExternalDestination(request, website);
        const pageSelection = this.ResolvePageSelection(request, website);
        return {
            ...this.scopeOptions(website),
            Concurrency: website.Concurrency,
            CheckLeafPages: website.CheckLeafPages,
            Politeness: website.RateLimit,
            SeedURL: request.URL,
            RootURL: this.RootURL ?? this.getBasePath(request.URL),
            Pattern: this.URLPattern ? new RegExp(this.URLPattern) : /.*/,
            MaxDepth: this.MaxDepth,
            FollowLinks: this.CrawlSitesInLowerLevelDomain,
            SiblingFanOut: this.CrawlOtherSitesInTopLevelDomain,
            UseSitemaps: website.UseSitemaps === true,
            SitemapURLs: website.SitemapURLs,
            MaxPages: website.MaxPages ?? null,
            DelayMs: typeof website.CrawlDelayMs === 'number' && website.CrawlDelayMs >= 0 ? website.CrawlDelayMs : DEFAULT_CRAWL_DELAY_MS,
            Since: request.Since ?? null,
            Deadline: request.Deadline ?? null,
            Signal: request.Signal,
            RespectRobotsTxt: robots.RespectRobotsTxt,
            ...(robots.RobotsPolicy ? { RobotsPolicy: robots.RobotsPolicy } : {}),
            ...(externalDestination ? { ExternalDestination: externalDestination } : {}),
            ...(pageSelection ? { PageSelection: pageSelection } : {}),
        };
    }

    /** The resume token, when it is one this crawler wrote; otherwise the walk starts again from the seed. */
    private usableResumeToken(request: DiscoverRequest): string | null {
        if (!request.ResumeToken) {
            return null;
        }
        try {
            DecodeCrawlState(request.ResumeToken);
            return request.ResumeToken;
        } catch (error) {
            LogError(`AutotagWebsite: the saved crawl of '${request.URL}' cannot be resumed, so the walk starts again: ${error instanceof Error ? error.message : String(error)}`);
            return null;
        }
    }

    /** The crawl's URL-normalization, trap and include/exclude settings, as the source set them. */
    private scopeOptions(website: WebsiteSettings): CrawlScopeOptions {
        return {
            MergeWwwAndScheme: website.MergeWwwAndScheme,
            StripTrackingParams: website.StripTrackingParams,
            StripQueryParams: website.StripQueryParams,
            DedupCanonical: website.DedupCanonical,
            DedupRedirects: website.DedupRedirects,
            LoopLimit: website.LoopLimit,
            SkipCalendarPaths: website.SkipCalendarPaths,
            IncludePatterns: website.IncludePatterns,
            ExcludePatterns: website.ExcludePatterns,
        };
    }

    /**
     * The HTTP options a walk's request to `url` gets: SSRF-guarded, signal-aware, and with the walk's session only
     * for its own origins (its headers for that origin: `AccessHeadersFor`). Without a walk (the legacy `Autotag`
     * crawl), none.
     */
    private buildCrawlHttpOptions(url: string, request?: DiscoverRequest): CrawlRequestHttpOptions {
        if (!request) {
            return {};
        }
        const access = this.sessionAppliesToUrl(request, url) ? request.Access : null;
        return {
            ValidateUrl: true,
            StripHeadersOnCrossOriginRedirect: true,
            Signal: request.Signal,
            Headers: AccessHeadersFor(access, url),
            Query: access?.QueryParameters ? { ...access.QueryParameters } : undefined,
        };
    }

    private originOf(url: string): string | null {
        try {
            return new URL(url).origin;
        } catch {
            return null;
        }
    }

    private sessionAppliesToUrl(req: DiscoverRequest, targetUrl: string): boolean {
        if (!req.Access) {
            return false;
        }
        const allowed = req.Access.Origins?.length ? req.Access.Origins : req.URL ? [req.URL] : [];
        try {
            const targetOrigin = new URL(targetUrl).origin;
            return allowed.some((origin) => {
                try {
                    return new URL(origin).origin === targetOrigin;
                } catch {
                    return false;
                }
            });
        } catch {
            return false;
        }
    }

    /**
     * Given a content source, retrieve all content items associated with the content sources.
     * The content items are then processed to determine if they have been modified since the
     * last time they were processed or if they are new content items.
     *
     * Backwards-compatible array form. Internally drains the streaming variant
     * so there is exactly one implementation of the change-detection logic.
     */
    public async SetContentItemsToProcess(contentSources: MJContentSourceEntity[]): Promise<MJContentItemEntity[]> {
        const contentItemsToProcess: MJContentItemEntity[] = [];
        for await (const item of this.streamContentItemsToProcess(contentSources)) {
            contentItemsToProcess.push(item);
        }
        return contentItemsToProcess;
    }

    /**
     * Given a list of content item links, check if the content item already exists in the database. 
     * If the content item exists, check if the content item has been modified since the last time it was processed.
     * If the content item does not exist, create a new content item and add it to the list of content items to process.
     * @param contentItemLinks 
     * @param contentSourceParams 
     * @param contextUser 
     * @returns 
     */
    /**
     * Backwards-compatible batch form: process an explicit list of URLs and
     * return all new/changed content items as an array. New code should prefer
     * `streamContentItemsToProcess` which pipelines into the LLM batcher.
     */
    protected async SetNewAndModifiedContentItems(contentItemLinks: string[], contentSourceParams: ContentSourceParams, contextUser: UserInfo): Promise<MJContentItemEntity[]> {
        const addedContentItems: MJContentItemEntity[] = [];
        for (const link of contentItemLinks) {
            try {
                const item = await this.processSingleURL(link, contentSourceParams);
                if (item) addedContentItems.push(item);
            } catch (e) {
                console.log(e);
            }
        }
        return addedContentItems;
    }

    /**
     * Process one URL through the change-detection pipeline. Returns the
     * MJContentItem if the page is new or changed (caller should hand it off
     * to the LLM stage), or `null` if the page is unchanged.
     *
     * One HTTP GET per URL: the same response body provides both the
     * change-detection hash and the page text. Compare with `byChecksum`
     * scoped to the current ContentSource so identical boilerplate (404 pages,
     * shared error templates) from a *different* source can't silently mask
     * legitimate pages here.
     */
    protected async processSingleURL(url: string, contentSourceParams: ContentSourceParams): Promise<MJContentItemEntity | null> {
        const { text, checksum: newHash } = await this.FetchAndExtract(url);

        const rv = new RunView();
        const results = await rv.RunViews<MJContentItemEntity>([
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: `ContentSourceID = '${contentSourceParams.contentSourceID}' AND Checksum = '${newHash}'`,
                ResultType: 'entity_object'
            },
            {
                EntityName: 'MJ: Content Items',
                ExtraFilter: `ContentSourceID = '${contentSourceParams.contentSourceID}' AND URL = '${url}'`,
                ResultType: 'entity_object'
            }
        ], this.contextUser);

        const byChecksum = results[0];
        const byURL = results[1];

        // Same content already in DB for this source — unchanged, skip.
        if (byChecksum.Success && byChecksum.Results.length) {
            return null;
        }

        // URL exists for this source but content has drifted — update in place.
        if (byURL.Success && byURL.Results.length) {
            const existing: MJContentItemEntity = byURL.Results[0];
            if (existing.Checksum === newHash) {
                return null;
            }
            const md = this.ProviderToUse;
            const contentItem = await md.GetEntityObject<MJContentItemEntity>('MJ: Content Items', this.contextUser);
            await contentItem.Load(existing.ID);
            contentItem.Checksum = newHash;
            contentItem.Text = text;
            if (!await contentItem.Save()) {
                console.error(`[autotag-website] Failed to update content item for ${url}: ${contentItem.LatestResult?.Message ?? 'unknown error'}`);
                return null;
            }
            return contentItem;
        }

        // New URL — create the content item, reusing the already-fetched body.
        const md = this.ProviderToUse;
        const contentItem = await md.GetEntityObject<MJContentItemEntity>('MJ: Content Items', this.contextUser);
        contentItem.ContentSourceID = contentSourceParams.contentSourceID;
        contentItem.Name = this.getPathName(url); // Will get overwritten by title later if it exists
        contentItem.Description = this.engine.GetContentItemDescription(contentSourceParams);
        contentItem.ContentTypeID = contentSourceParams.ContentTypeID;
        contentItem.ContentFileTypeID = contentSourceParams.ContentFileTypeID;
        contentItem.ContentSourceTypeID = contentSourceParams.ContentSourceTypeID;
        contentItem.Checksum = newHash;
        contentItem.URL = url;
        contentItem.Text = text;
        if (!await contentItem.Save()) {
            console.error(`[autotag-website] Failed to save content item for ${url}: ${contentItem.LatestResult?.Message ?? 'unknown error'}`);
            return null;
        }
        return contentItem;
    }

    public async FetchPageContent(url: string): Promise<string> {
        const { Data: data } = await HttpGet<string>(url, { ResponseType: 'text' });
        return data;
    }

    /** @deprecated Use {@link FetchPageContent}. */
    public async fetchPageContent(url: string): Promise<string> {
        return this.FetchPageContent(url);
    }

    public GetTextWithLineBreaks(element: AnyNode, $: cheerio.CheerioAPI): string {
        let text = '';
        const children = $(element).contents();

        for (let i = 0; i < children.length; i++) {
            const el = children[i];
            if (el.type === 'text') {
                text += $(el).text().trim() + ' ';
            } else if (el.type === 'tag') {
                text += '\n' + this.GetTextWithLineBreaks(el, $) + '\n';
            }
        }

        return text;
    }

    /** @deprecated Use {@link GetTextWithLineBreaks}. */
    public getTextWithLineBreaks(element: AnyNode, $: cheerio.CheerioAPI): string {
        return this.GetTextWithLineBreaks(element, $);
    }

    /**
     * Pure helper: extract clean body text from raw HTML. No IO. Exposed as
     * a protected method so subclasses and unit tests can exercise it without
     * monkey-patching the HTTP layer.
     */
    protected extractTextFromHTML(html: string): string {
        const $ = cheerio.load(html);
        const body = $('body')[0];
        if (!body) return '';
        return this.GetTextWithLineBreaks(body, $);
    }

    /**
     * Fetch a URL once, extract clean text, and compute a stable checksum
     * over that text. Returns both so callers don't have to fetch twice for
     * "is this changed?" + "what's the content?".
     *
     * The checksum is computed over the EXTRACTED body text, NOT the raw
     * HTML, because raw HTML routinely contains incidental changes (server
     * timestamps, CSRF tokens, build hashes, ad rotators) that would
     * falsely report a page as "changed" on every crawl. Hashing the
     * extracted text is what users actually mean by "did the content
     * change?"
     */
    public async FetchAndExtract(url: string): Promise<{ text: string; checksum: string }> {
        const { Data: data } = await HttpGet<string>(url, { ResponseType: 'text' });
        const text = this.extractTextFromHTML(String(data));
        const checksum = await this.engine.getChecksumFromText(text);
        return { text, checksum };
    }

    /** @deprecated Use {@link FetchAndExtract}. */
    public async fetchAndExtract(url: string): Promise<{ text: string; checksum: string }> {
        return this.FetchAndExtract(url);
    }

    /**
     * Given a URL, extracts text from a webpage. Kept for external callers
     * that just want the text — internal change-detection now uses
     * `fetchAndExtract` to avoid redundant fetches.
     */
    public async ParseWebPage(url: string): Promise<string> {
        try {
            const pageContent: string = await this.FetchPageContent(url);
            return this.extractTextFromHTML(pageContent);
        }
        catch (error) {
            console.error(`Error processing ${url}:`, error);
            return '';
        }
    }

    /** @deprecated Use {@link ParseWebPage}. */
    public async parseWebPage(url: string): Promise<string> {
        return this.ParseWebPage(url);
    }

    /**
     * Streaming variant: yields each newly-discovered URL as the crawler finds it,
     * so downstream consumers (the content-item streamer that feeds the LLM
     * batcher) can start working before discovery completes. This is the
     * canonical implementation; `getAllLinksFromContentSource` below is a
     * backwards-compatible array-collecting wrapper.
     */
    protected async *streamAllLinksFromContentSource(url: string, rootURL: string, regex: RegExp): AsyncIterable<string> {
        // Start each content source with a clean visited set — otherwise URLs
        // found for one source silently get deduped away when the next source
        // is crawled.
        this.visitedURLs = new Set<string>();

        // Normalize the seed URL once so all downstream comparisons share the same form.
        const seedURL = this.normalizeURL(url);

        try {
            yield* this.streamLowerLevelLinks(seedURL, rootURL, this.MaxDepth, new Set<string>(), regex);
            yield* this.streamTopLevelLinks(seedURL, this.getBasePath(seedURL), regex);
        } catch (e) {
            console.error(`Failed to get links from ${url}`);
        }
    }

    /**
     * Backwards-compatible array form. Drains the streaming variant.
     */
    protected async getAllLinksFromContentSource(url: string, rootURL: string, regex: RegExp): Promise<string[]> {
        const collected: string[] = [];
        for await (const link of this.streamAllLinksFromContentSource(url, rootURL, regex)) {
            collected.push(link);
        }
        return collected;
    }

    /**
     * Streaming variant of getTopLevelLinks — yields each URL it adds to the
     * visited set so the LLM batcher gets fed in real time.
     */
    protected async *streamTopLevelLinks(url: string, rootURL: string, regex: RegExp): AsyncIterable<string> {
        if (!this.CrawlOtherSitesInTopLevelDomain) {
            // Seed URL still gets yielded so the processSingleURL pipeline runs on it.
            if (!this.visitedURLs.has(url)) {
                this.visitedURLs.add(url);
                yield url;
            }
            return;
        }

        // If we have already visited this URL, nothing to do.
        if (this.visitedURLs.has(url) || !await this.urlIsValid(url) || this.isHighestDomain(url)) {
            return;
        }

        this.visitedURLs.add(url);
        yield url;

        const discovered: string[] = [];
        try {
            const { Data: data } = await HttpGet<string>(url, { ResponseType: 'text', ...this.buildCrawlHttpOptions(url) });
            const $ = cheerio.load(data);
            $('a').each((_, element) => {
                const link = $(element).attr('href');
                if (link) {
                    const newURL = this.normalizeURL(new URL(link, url).href);
                    if (newURL.startsWith(rootURL) && !this.visitedURLs.has(newURL) && regex.test(newURL)) {
                        this.visitedURLs.add(newURL);
                        discovered.push(newURL);
                    }
                }
            });
            await this.delay(1000); // Delay to prevent rate limiting
        }
        catch (e) {
            console.error(`Failed to get links from ${url}`);
            return;
        }

        // Yield the page's links AFTER the await/delay completes so they're emitted
        // outside the cheerio sync callback (which can't yield).
        for (const newURL of discovered) {
            yield newURL;
        }
    }

    /**
     * Backwards-compatible void form. Drains the streaming variant (links go
     * into `visitedURLs` as a side effect of streamTopLevelLinks).
     */
    protected async getTopLevelLinks(url: string, rootURL: string, regex: RegExp): Promise<void> {
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        for await (const _ of this.streamTopLevelLinks(url, rootURL, regex)) { /* drain */ }
    }

    /**
     * Simple check to see if the URL is at the highest level domain.
     * @param url 
     * @returns 
     */
    protected isHighestDomain(url: string): boolean {
        try {
            const parsedURL: URL = new URL(url);
            return parsedURL.pathname === '/' || parsedURL.pathname === '';
        }
        catch (e) {
            console.error(`Invalid URL for same level parsing: ${url}`);
            throw e;
        }
    }

    protected getBasePath(url: string): string {
        const parsedURL: URL = new URL(url);
        const pathSegments: string[] = parsedURL.pathname.split('/').filter(segment => segment);
        if (pathSegments.length > 0) {
            pathSegments.pop(); //Remove last segment so that we are in the same level domain
        }
        const basePath = parsedURL.origin + '/' + pathSegments.join('/');
        return basePath;
    }
    
    // Creates a URL from input string and returns the path name in the form abc.com/xyz
    protected getPathName(url: string): string {
        try {
            const parsedURL: URL = new URL(url);
            const pathSegments: string[] = parsedURL.pathname.split('/').filter(segment => segment);
            const path = parsedURL.origin + '/' + pathSegments.join('/');
            return path
        }
        catch (e) {
            console.error(`Invalid URL for same level parsing: ${url}`);
            throw e;
        }
    }

    /**
     * Normalize a URL for use as a dedup key in `visitedURLs`. Conservative
     * normalization that catches the common variations without risking the merge
     * of two semantically distinct pages:
     *   - drops the fragment (always client-side per RFC 3986)
     *   - collapses trailing slash on the path (except the root "/")
     *   - sorts query parameters for stable equality
     *   - host is already lower-cased by URL parser
     * Path case is intentionally preserved — RFC 3986 says paths are case-sensitive
     * and some servers (wikis, certain Linux file fronts) actually treat them that way.
     */
    protected normalizeURL(href: string): string {
        try {
            const u = new URL(href);
            u.hash = '';
            if (u.pathname.length > 1 && u.pathname.endsWith('/')) {
                u.pathname = u.pathname.slice(0, -1);
            }
            u.searchParams.sort();
            return u.href;
        }
        catch {
            return href;
        }
    }

    protected async urlIsValid(url: string): Promise<boolean> {
        try { 
            const response = await HttpHead(url, { ThrowOnError: false, ...this.buildCrawlHttpOptions(url) });
            return response.Status === 200;
        }
        catch (e) {
            console.error(`Invalid URL: ${url}`);
            return false;
        }
    }

    /**
     * Streaming variant of getLowerLevelLinks. Yields each newly-discovered URL
     * the moment it's added to the visited set, then recurses depth-first into
     * children. This is the canonical implementation — the LLM batcher gets
     * fed in real time during crawl instead of having to wait for the entire
     * recursive discovery to complete.
     *
     * `getLowerLevelLinks` below is a thin backwards-compatible wrapper that
     * drains the stream into a Set.
     */
    protected async *streamLowerLevelLinks(url: string, rootURL: string, crawlDepth: number, scrapedURLs: Set<string>, regex: RegExp): AsyncIterable<string> {
        try {
            console.log(`Scraping ${url}`);
            // The Number.isFinite guard protects against accidental NaN/undefined
            // arriving as crawlDepth — without it, `undefined < 0` is false and the
            // recursion runs without a depth ceiling.
            if (scrapedURLs.has(url) || await this.urlIsValid(url) === false || !Number.isFinite(crawlDepth) || crawlDepth < 0 || !this.CrawlSitesInLowerLevelDomain) {
                return;
            }

            const extractedLinks: string[] = [];

            const { Data: data } = await HttpGet<string>(url, { ResponseType: 'text', ...this.buildCrawlHttpOptions(url) });
            const $ = cheerio.load(data);

            $('a').each((_, element) => {
                const link = $(element).attr('href');
                if (link) {
                    const newURL = this.normalizeURL(new URL(link, url).href);
                    if (newURL.startsWith(rootURL) && newURL !== url && !this.visitedURLs.has(newURL) && regex.test(newURL)) {
                        extractedLinks.push(newURL);
                        this.visitedURLs.add(newURL);
                    }
                }
            });
            await this.delay(1000); // Delay to prevent rate limiting
            scrapedURLs.add(url);

            // Yield each newly-discovered URL outside the (sync) cheerio callback.
            // Consumers start processing these immediately while we recurse.
            for (const newURL of extractedLinks) {
                yield newURL;
            }

            // Depth limit — discover this page's links but don't recurse.
            if (crawlDepth === 0) return;

            for (const subLink of extractedLinks) {
                yield* this.streamLowerLevelLinks(subLink, rootURL, crawlDepth - 1, scrapedURLs, regex);
            }
        }
        catch (e) {
            console.error(`Failed to get links from ${url}`);
        }
    }

    /**
     * Backwards-compatible Set form. Drains the streaming variant; URLs end up
     * in `this.visitedURLs` as a side effect of streamLowerLevelLinks.
     */
    protected async getLowerLevelLinks(url: string, rootURL: string, crawlDepth: number, scrapedURLs: Set<string>, regex: RegExp): Promise<Set<string>> {
        const out = new Set<string>();
        for await (const link of this.streamLowerLevelLinks(url, rootURL, crawlDepth, scrapedURLs, regex)) {
            out.add(link);
        }
        return out;
    }

    protected async delay(ms: number) {
        return new Promise( resolve => setTimeout(resolve, ms) );
    }
}

/**
 * A walk's configuration layers ({@link DiscoverConfigurationLayers}) with the crawl settings a source writes at the top
 * of its settings (`SourceSpecificConfiguration.MaxDepth`, not `.Website.MaxDepth`) moved under the settings layer's
 * `Website`, so they rank where that layer ranks: below the run's and the source's own `Configuration.Website`, above
 * the source type's. A value under the settings' own `Website` wins over the same flat one.
 */
export function DiscoverCrawlLayers(request: DiscoverRequest): SourceConfigurationLayers {
    const layers = DiscoverConfigurationLayers(request);
    const settings = layers.Settings;
    if (!settings) {
        return layers;
    }
    const flat: Record<string, unknown> = {};
    for (const key of FLAT_CRAWL_SETTINGS) {
        const value = CoerceCrawlSetting(key, settings[key]);
        if (value !== undefined) {
            flat[key] = value;
        }
    }
    // Only what the settings' own `Website` sets wins over a flat value: a blank or null key there falls through.
    const nested = IsPlainObject(settings.Website)
        ? Object.fromEntries(Object.entries(settings.Website as Record<string, unknown>).filter(([, value]) => !IsUnset(value)))
        : {};
    return { ...layers, Settings: { ...settings, Website: { ...flat, ...nested } } };
}

/** The source's own settings (`SourceSpecificConfiguration`), before any type default was filled in. */
function SettingsOf(request: DiscoverRequest): Readonly<Record<string, unknown>> | undefined {
    return DiscoverConfigurationLayers(request).Settings;
}

/** A flat crawl setting as `Website` types it (a form saves numbers and booleans as strings); undefined when unset or unreadable. */
function CoerceCrawlSetting(key: (typeof FLAT_CRAWL_SETTINGS)[number], value: unknown): number | boolean | string | undefined {
    if (IsUnset(value)) {
        return undefined;
    }
    if (key === 'MaxDepth') {
        const n = typeof value === 'number' ? value : Number(String(value).trim());
        return Number.isFinite(n) ? n : undefined;
    }
    if (key === 'CrawlSitesInLowerLevelDomain' || key === 'CrawlOtherSitesInTopLevelDomain') {
        if (typeof value === 'boolean') {
            return value;
        }
        const text = String(value).trim().toLowerCase();
        return text === 'true' || text === '1' || text === 'yes';
    }
    return typeof value === 'string' ? value.trim() : undefined;
}

/** Unset as the configuration layers read it: null, undefined or a blank string. */
function IsUnset(value: unknown): boolean {
    return value === undefined || value === null || (typeof value === 'string' && value.trim().length === 0);
}
