/**
 * @fileoverview Pluggable shallow-crawl + decision-guided page selection interfaces and adapters for
 * {@link WebsiteCrawl}.
 *
 * Enables a two-stage crawl workflow:
 * 1. **Stage 1 (Shallow Discovery):** Fetch the seed page (and optional shallow links / sitemaps),
 *    capturing cleaned text snippets, link inventories with anchor text and landmarks, and optional
 *    rendered screenshots.
 * 2. **Stage 2 (Decision-Guided Selection):** Invoke {@link IPageSelectionStrategy.SelectPagesToInvestigate}
 *    — such as {@link DecisionGuidedPageSelector} backed by `AIDecisionRunner` — to choose the exact
 *    subset of URLs worth investigating deeply under bounded depth and page budgets.
 *
 * @module @memberjunction/content-autotagging
 */

import * as cheerio from 'cheerio';
import type { AnyNode } from 'domhandler';
import type { UserInfo } from '@memberjunction/core';
import type { DecisionMedia, DecisionQuestion, LikelihoodAnswer } from '@memberjunction/ai';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { AIDecisionParams, type AIDecisionRunResult } from '@memberjunction/ai-prompts';

/** Default maximum characters of cleaned visible body text stored per shallow page summary. */
export const DEFAULT_SHALLOW_TEXT_SNIPPET_CHARS = 4_000; // fits comfortably in a decision model prompt while preserving key content

/** Default maximum links captured per shallow page summary. */
export const DEFAULT_SHALLOW_MAX_LINKS_PER_PAGE = 100; // covers full site navigation + body links without unbounded bloat

/** Default maximum anchor text length retained per discovered link. */
export const DEFAULT_MAX_ANCHOR_TEXT_CHARS = 160; // concise link label for decision-model inspection

/** Default shallow discovery page cap when `PageSelection` is enabled. */
export const DEFAULT_SHALLOW_MAX_PAGES = 5; // bounds Stage 1 fetches before asking the decision strategy

/** Default minimum likelihood probability required by {@link DecisionGuidedPageSelector} to select a candidate. */
export const DEFAULT_DECISION_MIN_PROBABILITY = 0.5; // balanced precision/recall threshold for binary likelihood selection

/** Default maximum candidate URLs evaluated by {@link DecisionGuidedPageSelector} per selection pass. */
export const DEFAULT_DECISION_MAX_CANDIDATES = 25; // keeps decision calls fast and within typical single-call question budgets

/** Default maximum URLs selected for deep investigation by {@link DecisionGuidedPageSelector}. */
export const DEFAULT_DECISION_MAX_SELECTED_PAGES = 5; // focuses deep crawl budget on the highest-signal destinations

/** Default maximum page screenshots attached as multimodal `DecisionMedia` per selection pass. */
export const DEFAULT_DECISION_MAX_SCREENSHOTS = 2; // balances visual context against multimodal token cost

/** Structural landmark where a link appeared on a page. */
export type LinkSectionLandmark = 'nav' | 'header' | 'footer' | 'main' | 'unknown';

/** One candidate link discovered during shallow crawling. */
export interface DiscoveredLink {
    /** Cleaned target URL. */
    URL: string;
    /** Trimmed visible anchor text (or iframe title / aria-label). */
    AnchorText: string;
    /** Whether the target URL is on a different origin than the crawl's root URL. */
    IsExternal: boolean;
    /** Discovery mechanism that found this URL. */
    Source: 'anchor' | 'iframe' | 'sitemap' | 'redirect';
    /** Structural landmark containing the link, when known. */
    Section?: LinkSectionLandmark;
}

/** Compact summary of one shallowly fetched page handed to {@link IPageSelectionStrategy}. */
export interface DiscoveredPageSummary {
    /** Cleaned requested URL. */
    URL: string;
    /** Cleaned final URL after any redirects. */
    FinalURL: string;
    /** Crawl depth at which this page was fetched (0 = seed). */
    Depth: number;
    /** HTTP status code of the fetched page. */
    Status: number;
    /** Page `<title>` text, trimmed. */
    Title: string;
    /** Page `<meta name="description">` content, trimmed. */
    MetaDescription: string;
    /** Cleaned visible text snippet, truncated to `MaxTextSnippetChars`. */
    TextSnippet: string;
    /** Links discovered on this page with anchor text and external classification. */
    Links: readonly DiscoveredLink[];
    /** Optional rendered screenshot bytes (e.g. PNG from Playwright) when `CaptureScreenshot` is enabled. */
    Screenshot?: Uint8Array;
    /** MIME type of {@link Screenshot} (e.g. `'image/png'`). */
    ScreenshotMimeType?: string;
    /** External hop count of this page (0 on the root origin, >= 1 on an external destination). */
    ExternalHopCount: number;
}

/** Context supplied alongside shallow page summaries to {@link IPageSelectionStrategy.SelectPagesToInvestigate}. */
export interface PageSelectionContext {
    SeedURL: string;
    RootURL: string;
    /** Stage transition at which selection was invoked. */
    Stage: 'shallow-to-deep' | 'per-batch';
    /** Deepest shallow level completed prior to selection. */
    CurrentDepth: number;
    /** Maximum crawl depth configured on the crawl. */
    MaxDepth: number;
    /** Remaining page-read budget (`null` when unbounded). */
    RemainingPageBudget: number | null;
    /** Deduplicated candidate links discovered across shallow pages and sitemaps. */
    CandidateLinks: readonly DiscoveredLink[];
    /** Cancellation signal for the crawl. */
    Signal: AbortSignal;
}

/** One target URL chosen for deep investigation. */
export interface SelectedPageTarget {
    URL: string;
    /** Higher priority targets are investigated first. */
    Priority?: number;
    /** Optional per-target depth override (bounded by the crawl's `MaxDepth`). */
    MaxDepth?: number;
    /** Optional rationale or score summary for telemetry. */
    Reason?: string;
}

/** Output returned by {@link IPageSelectionStrategy.SelectPagesToInvestigate}. */
export interface PageSelectionResult {
    /** Ordered subset of URLs to crawl deeply. */
    SelectedPages: readonly SelectedPageTarget[];
    /** Optional cap on total deep pages whose links will be read (clamped by `CrawlOptions.MaxPages`). */
    DeepPageBudget?: number;
    /** Optional cap on additional link depth explored from selected pages (clamped by `CrawlOptions.MaxDepth`). */
    DeepMaxDepth?: number;
}

/** Pluggable strategy deciding which shallowly discovered URLs warrant deep crawling. */
export interface IPageSelectionStrategy {
    SelectPagesToInvestigate(
        discoveredPages: readonly DiscoveredPageSummary[],
        context: PageSelectionContext,
    ): Promise<PageSelectionResult> | PageSelectionResult;
}

/** Configuration enabling two-stage shallow-to-deep page selection on {@link WebsiteCrawl}. */
export interface ShallowCrawlOptions {
    /** Strategy invoked after Stage 1 shallow discovery to choose Stage 2 deep targets. */
    Strategy: IPageSelectionStrategy;
    /**
     * Deepest level crawled in Stage 1 before calling `Strategy.SelectPagesToInvestigate`.
     * Default: `0` (fetch seed page + discover links/sitemaps, then select deep targets).
     */
    ShallowMaxDepth?: number;
    /** Maximum pages fetched during Stage 1 shallow discovery. Default: `5`. */
    ShallowMaxPages?: number;
    /** Maximum visible text characters retained per shallow page summary. Default: `4000`. */
    MaxTextSnippetChars?: number;
    /** Maximum links retained per shallow page summary. Default: `100`. */
    MaxLinksPerPage?: number;
    /** Request rendered screenshot capture on Stage 1 shallow pages when a renderer is configured. Default: `false`. */
    CaptureScreenshot?: boolean;
}

/** Minimal executor interface structurally satisfied by `AIDecisionRunner` from `@memberjunction/ai-prompts`. */
export interface IDecisionExecutor {
    ExecuteDecision(params: AIDecisionParams): Promise<AIDecisionRunResult>;
}

/** Custom request-builder output for {@link DecisionGuidedPageSelectorConfig.BuildDecisionRequest}. */
export interface DecisionSelectionRequestPayload {
    State: string | Record<string, unknown>;
    Questions: Record<string, DecisionQuestion>;
    Media?: DecisionMedia[];
}

/** Configuration for {@link DecisionGuidedPageSelector}. */
export interface DecisionGuidedPageSelectorConfig {
    /** `AIDecisionRunner` instance (or test double implementing {@link IDecisionExecutor}). */
    DecisionRunner: IDecisionExecutor;
    /** `MJ: AI Prompts` entity configured with Decision model bindings. */
    Prompt: MJAIPromptEntityExtended;
    /** User context forwarded to `AIDecisionRunner` for run logging and permissions. */
    ContextUser?: UserInfo;
    /** Optional AI configuration ID forwarded to `AIDecisionParams`. */
    ConfigurationId?: string;
    /** Natural-language selection goal evaluated by the decision model. */
    SelectionGoal: string;
    /** Minimum likelihood probability in `[0, 1]` required to select a candidate. Default: `0.5`. */
    MinProbabilityThreshold?: number;
    /** Maximum candidate links evaluated in the decision call. Default: `25`. */
    MaxCandidatesToEvaluate?: number;
    /** Maximum candidate pages returned for deep investigation. Default: `5`. */
    MaxSelectedPages?: number;
    /** Optional deep page-read budget applied to the selected subset. */
    DeepPageBudget?: number;
    /** Optional additional deep crawl depth applied to the selected subset. */
    DeepMaxDepth?: number;
    /** Attach available shallow-page screenshots as `DecisionMedia` (`Type: 'image'`). Default: `true`. */
    IncludeScreenshots?: boolean;
    /** Maximum screenshots attached to a single decision request. Default: `2`. */
    MaxScreenshots?: number;
    /** Fallback behavior if the decision call fails: `'none'` (fail-closed, default) or `'top-candidates'`. */
    OnDecisionError?: 'none' | 'top-candidates';
    /** Optional custom builder for the decision `State`, `Questions`, and `Media`. */
    BuildDecisionRequest?: (
        discoveredPages: readonly DiscoveredPageSummary[],
        candidates: readonly DiscoveredLink[],
        context: PageSelectionContext,
    ) => DecisionSelectionRequestPayload;
}

/** Default pass-through strategy selecting all discovered candidate links without filtering. */
export class PassThroughPageSelectionStrategy implements IPageSelectionStrategy {
    public SelectPagesToInvestigate(
        _discoveredPages: readonly DiscoveredPageSummary[],
        context: PageSelectionContext,
    ): PageSelectionResult {
        return {
            SelectedPages: context.CandidateLinks.map((link) => ({ URL: link.URL })),
        };
    }
}

/**
 * Reusable `AIDecisionRunner`-backed {@link IPageSelectionStrategy} that inspects shallow page text,
 * link anchors, and optional rendered screenshots to pick the highest-signal pages for deep crawling.
 */
export class DecisionGuidedPageSelector implements IPageSelectionStrategy {
    private readonly minProbability: number;
    private readonly maxCandidates: number;
    private readonly maxSelected: number;
    private readonly includeScreenshots: boolean;
    private readonly maxScreenshots: number;
    private readonly onDecisionError: 'none' | 'top-candidates';

    constructor(private readonly config: DecisionGuidedPageSelectorConfig) {
        this.minProbability = clampUnit(config.MinProbabilityThreshold, DEFAULT_DECISION_MIN_PROBABILITY);
        this.maxCandidates = positiveInt(config.MaxCandidatesToEvaluate, DEFAULT_DECISION_MAX_CANDIDATES);
        this.maxSelected = positiveInt(config.MaxSelectedPages, DEFAULT_DECISION_MAX_SELECTED_PAGES);
        this.includeScreenshots = config.IncludeScreenshots !== false;
        this.maxScreenshots = nonNegativeInt(config.MaxScreenshots, DEFAULT_DECISION_MAX_SCREENSHOTS);
        this.onDecisionError = config.OnDecisionError ?? 'none';
    }

    public async SelectPagesToInvestigate(
        discoveredPages: readonly DiscoveredPageSummary[],
        context: PageSelectionContext,
    ): Promise<PageSelectionResult> {
        if (context.Signal.aborted || context.CandidateLinks.length === 0) {
            return this.buildResult([]);
        }
        const candidates = context.CandidateLinks.slice(0, this.maxCandidates);
        const payload = this.config.BuildDecisionRequest
            ? this.config.BuildDecisionRequest(discoveredPages, candidates, context)
            : this.buildDefaultPayload(discoveredPages, candidates, context);

        const params = this.buildDecisionParams(payload, context);
        const runResult = await this.config.DecisionRunner.ExecuteDecision(params);
        if (!runResult.success) {
            return this.handleDecisionFailure(candidates);
        }

        const selected = this.rankSelectedCandidates(candidates, runResult);
        return this.buildResult(selected);
    }

    private buildDecisionParams(payload: DecisionSelectionRequestPayload, context: PageSelectionContext): AIDecisionParams {
        const params = new AIDecisionParams();
        params.prompt = this.config.Prompt;
        params.contextUser = this.config.ContextUser;
        params.configurationId = this.config.ConfigurationId;
        params.cancellationToken = context.Signal;
        params.State = payload.State;
        params.Questions = payload.Questions;
        if (payload.Media && payload.Media.length > 0) {
            params.Media = payload.Media;
        }
        return params;
    }

    private buildDefaultPayload(
        discoveredPages: readonly DiscoveredPageSummary[],
        candidates: readonly DiscoveredLink[],
        context: PageSelectionContext,
    ): DecisionSelectionRequestPayload {
        const state = {
            Goal: this.config.SelectionGoal,
            SeedURL: context.SeedURL,
            RootURL: context.RootURL,
            DiscoveredPages: discoveredPages.map((p) => ({
                URL: p.FinalURL,
                Title: p.Title,
                MetaDescription: p.MetaDescription,
                TextSnippet: p.TextSnippet,
            })),
            Candidates: candidates.map((c, index) => ({
                Index: index,
                URL: c.URL,
                AnchorText: c.AnchorText,
                Section: c.Section ?? 'unknown',
                IsExternal: c.IsExternal,
                Source: c.Source,
            })),
        };

        const questions: Record<string, DecisionQuestion> = {};
        for (let i = 0; i < candidates.length; i++) {
            const candidate = candidates[i];
            const anchorNote = candidate.AnchorText ? ` (link text: "${candidate.AnchorText}")` : '';
            const externalNote = candidate.IsExternal ? ' [external host]' : '';
            questions[`candidate_${i}`] = {
                Kind: 'Likelihood',
                Instructions: `Given the selection goal "${this.config.SelectionGoal}", should the crawler deeply investigate candidate #${i}: ${candidate.URL}${anchorNote}${externalNote}?`,
            };
        }

        const media = this.collectScreenshotMedia(discoveredPages);
        return { State: state, Questions: questions, ...(media.length > 0 ? { Media: media } : {}) };
    }

    private collectScreenshotMedia(discoveredPages: readonly DiscoveredPageSummary[]): DecisionMedia[] {
        if (!this.includeScreenshots || this.maxScreenshots <= 0) {
            return [];
        }
        const media: DecisionMedia[] = [];
        for (const page of discoveredPages) {
            if (!page.Screenshot || page.Screenshot.byteLength === 0) {
                continue;
            }
            media.push({
                Type: 'image',
                MimeType: page.ScreenshotMimeType ?? 'image/png',
                Data: Buffer.from(page.Screenshot.buffer, page.Screenshot.byteOffset, page.Screenshot.byteLength).toString('base64'),
            });
            if (media.length >= this.maxScreenshots) {
                break;
            }
        }
        return media;
    }

    private rankSelectedCandidates(
        candidates: readonly DiscoveredLink[],
        runResult: AIDecisionRunResult,
    ): SelectedPageTarget[] {
        const scored: Array<{ Link: DiscoveredLink; Probability: number }> = [];
        for (let i = 0; i < candidates.length; i++) {
            const answer = runResult.Answers[`candidate_${i}`];
            if (answer && answer.Kind === 'Likelihood') {
                const likelihood: LikelihoodAnswer = answer;
                if (likelihood.Probability >= this.minProbability) {
                    scored.push({ Link: candidates[i], Probability: likelihood.Probability });
                }
            }
        }
        scored.sort((a, b) => b.Probability - a.Probability);
        return scored.slice(0, this.maxSelected).map(({ Link, Probability }) => ({
            URL: Link.URL,
            Priority: Probability,
            Reason: `decision-likelihood=${Probability.toFixed(3)}`,
        }));
    }

    private handleDecisionFailure(candidates: readonly DiscoveredLink[]): PageSelectionResult {
        if (this.onDecisionError === 'top-candidates') {
            return this.buildResult(
                candidates.slice(0, this.maxSelected).map((link) => ({
                    URL: link.URL,
                    Reason: 'fallback-after-decision-error',
                })),
            );
        }
        return this.buildResult([]);
    }

    private buildResult(selectedPages: readonly SelectedPageTarget[]): PageSelectionResult {
        return {
            SelectedPages: selectedPages,
            ...(this.config.DeepPageBudget !== undefined ? { DeepPageBudget: this.config.DeepPageBudget } : {}),
            ...(this.config.DeepMaxDepth !== undefined ? { DeepMaxDepth: this.config.DeepMaxDepth } : {}),
        };
    }
}

/**
 * Extracts a compact {@link DiscoveredPageSummary} from raw HTML, resolving links with anchor text
 * and structural landmark hints without mutating caller data.
 */
export function ExtractPageSummary(input: {
    URL: string;
    FinalURL: string;
    Depth: number;
    Status: number;
    Html: string;
    ExternalHopCount: number;
    Screenshot?: Uint8Array;
    ScreenshotMimeType?: string;
    Links: readonly DiscoveredLink[];
    MaxTextSnippetChars?: number;
    MaxLinksPerPage?: number;
}): DiscoveredPageSummary {
    const maxText = positiveInt(input.MaxTextSnippetChars, DEFAULT_SHALLOW_TEXT_SNIPPET_CHARS);
    const maxLinks = positiveInt(input.MaxLinksPerPage, DEFAULT_SHALLOW_MAX_LINKS_PER_PAGE);
    const $ = cheerio.load(input.Html);
    const title = $('title').first().text().replace(/\s+/g, ' ').trim();
    const metaDescription = ($('meta[name="description"]').first().attr('content') ?? '').replace(/\s+/g, ' ').trim();

    $('script, style, noscript, template, svg').remove();
    const rawBodyText = ($('body').text() || $.root().text()).replace(/\s+/g, ' ').trim();
    const textSnippet = rawBodyText.length > maxText ? rawBodyText.slice(0, maxText) : rawBodyText;

    return {
        URL: input.URL,
        FinalURL: input.FinalURL,
        Depth: input.Depth,
        Status: input.Status,
        Title: title,
        MetaDescription: metaDescription,
        TextSnippet: textSnippet,
        Links: input.Links.slice(0, maxLinks),
        ExternalHopCount: input.ExternalHopCount,
        ...(input.Screenshot ? { Screenshot: input.Screenshot, ScreenshotMimeType: input.ScreenshotMimeType ?? 'image/png' } : {}),
    };
}

/** Determines the structural landmark (`nav`, `header`, `footer`, `main`, or `unknown`) surrounding a Cheerio element. */
export function DetectLinkSectionLandmark(
    _cheerioApi: cheerio.CheerioAPI,
    element: cheerio.Cheerio<AnyNode>,
): LinkSectionLandmark {
    if (element.closest('nav, [role="navigation"]').length > 0) {
        return 'nav';
    }
    if (element.closest('header, [role="banner"]').length > 0) {
        return 'header';
    }
    if (element.closest('footer, [role="contentinfo"]').length > 0) {
        return 'footer';
    }
    if (element.closest('main, [role="main"]').length > 0) {
        return 'main';
    }
    return 'unknown';
}

/** Trims and bounds link anchor text to {@link DEFAULT_MAX_ANCHOR_TEXT_CHARS}. */
export function CleanAnchorText(raw: string | undefined): string {
    const cleaned = (raw ?? '').replace(/\s+/g, ' ').trim();
    return cleaned.length > DEFAULT_MAX_ANCHOR_TEXT_CHARS ? cleaned.slice(0, DEFAULT_MAX_ANCHOR_TEXT_CHARS) : cleaned;
}

function clampUnit(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1 ? value : fallback;
}

function positiveInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 1 ? Math.floor(value) : fallback;
}

function nonNegativeInt(value: number | undefined, fallback: number): number {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
}
