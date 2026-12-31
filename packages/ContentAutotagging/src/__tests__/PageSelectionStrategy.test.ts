/**
 * @fileoverview Shallow-crawl + decision-guided page selection tests (`IPageSelectionStrategy`,
 * `PassThroughPageSelectionStrategy`, `DecisionGuidedPageSelector`, screenshot passthrough,
 * deep budget/depth caps, resume parity, transient error retries, and prompt-injection security).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockHttpHead } = vi.hoisted(() => ({
    mockHttpHead: vi.fn(),
}));

vi.mock('@memberjunction/network-utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/network-utils')>()),
    HttpHead: mockHttpHead,
}));

import { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import type { AIDecisionParams, AIDecisionRunResult } from '@memberjunction/ai-prompts';
import { BasePageRenderer, BasePageRenderPolicy, PageRenderRequest, PageRenderResult } from '@memberjunction/content-pipeline-base';
import {
    DecisionGuidedPageSelector,
    DiscoveredPageSummary,
    IDecisionExecutor,
    IPageSelectionStrategy,
    PageSelectionContext,
    PassThroughPageSelectionStrategy,
} from '../Websites/generic/PageSelectionStrategy';
import { CrawlFetchers, CrawlOptions, CrawlPage, CrawlPageFetchOptions, WebsiteCrawl } from '../Websites/generic/WebsiteCrawl';
import { WebsiteCrawlFetchers } from '../Websites/generic/WebsiteCrawlFetchers';

async function drain(crawl: WebsiteCrawl, token?: string | null): Promise<{ found: string[]; token?: string }> {
    const run = crawl.Run(token);
    const found: string[] = [];
    for (;;) {
        const next = await run.next();
        if (next.done === true) {
            return { found, token: next.value.ResumeToken };
        }
        found.push(next.value.URL);
    }
}

function makeOptions(overrides: Partial<CrawlOptions> = {}): CrawlOptions {
    return {
        SeedURL: 'https://org.test/',
        RootURL: 'https://org.test/',
        Pattern: /.*/,
        MaxDepth: 3,
        FollowLinks: true,
        SiblingFanOut: false,
        UseSitemaps: false,
        DelayMs: 0,
        RespectRobotsTxt: true,
        Signal: new AbortController().signal,
        ...overrides,
    };
}

function createPromptFixture(): MJAIPromptEntityExtended {
    const prompt: MJAIPromptEntityExtended = Object.create(MJAIPromptEntityExtended.prototype);
    Object.defineProperties(prompt, {
        ID: { value: 'prompt-1', enumerable: true },
        Name: { value: 'PageSelectionDecision', enumerable: true },
    });
    return prompt;
}

class FakeShotRenderer extends BasePageRenderer {
    public readonly Key = 'FakeShotRenderer';
    public readonly Requests: PageRenderRequest[] = [];

    constructor(private readonly screenshot: Uint8Array) {
        super();
    }

    public async Render(req: PageRenderRequest): Promise<PageRenderResult> {
        this.Requests.push(req);
        return {
            Html: '<html><body>rendered</body></html>',
            FinalURL: req.URL,
            Status: 200,
            ...(req.Options?.CaptureScreenshot ? { Screenshot: this.screenshot, ScreenshotMimeType: 'image/png' } : {}),
        };
    }
}

const FAKE_SCREENSHOT = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
const FAKE_PROMPT = createPromptFixture();

describe('WebsiteCrawl — two-stage shallow discovery + IPageSelectionStrategy', () => {
    it('crawls shallow first (with text snippets, anchor landmarks, and screenshots), then deeply crawls ONLY selected pages under budget caps', async () => {
        const fetchCalls: Array<{ url: string; captureScreenshot?: boolean }> = [];
        let capturedSummaries: readonly DiscoveredPageSummary[] = [];
        const capturedContexts: PageSelectionContext[] = [];

        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: [
                    '<html><head><title>Acme Organization</title><meta name="description" content="Official home"></head>',
                    '<body><nav><a href="/about">About Us</a><a href="/work-with-us">Work With Us</a><a href="/blog">Blog</a></nav>',
                    '<main><p>Welcome to Acme Organization.</p></main></body></html>',
                ].join(''),
                FinalURL: 'https://org.test/',
                Status: 200,
                Screenshot: FAKE_SCREENSHOT,
                ScreenshotMimeType: 'image/png',
            },
            'https://org.test/about': { Html: '<h1>About</h1>', FinalURL: 'https://org.test/about', Status: 200 },
            'https://org.test/blog': { Html: '<a href="/blog/post-1">Post 1</a>', FinalURL: 'https://org.test/blog', Status: 200 },
            'https://org.test/work-with-us': {
                Html: '<a href="/work-with-us/director-it">Director of IT</a><a href="/work-with-us/marketing-mgr">Marketing Manager</a>',
                FinalURL: 'https://org.test/work-with-us',
                Status: 200,
            },
            'https://org.test/work-with-us/director-it': {
                Html: '<a href="/work-with-us/director-it/apply">Apply</a>',
                FinalURL: 'https://org.test/work-with-us/director-it',
                Status: 200,
            },
            'https://org.test/work-with-us/marketing-mgr': {
                Html: '<h1>Marketing Manager</h1>',
                FinalURL: 'https://org.test/work-with-us/marketing-mgr',
                Status: 200,
            },
            'https://org.test/work-with-us/director-it/apply': {
                Html: '<h1>Apply Form</h1>',
                FinalURL: 'https://org.test/work-with-us/director-it/apply',
                Status: 200,
            },
        };

        const fetchers: CrawlFetchers = {
            Page: async (url: string, opts?: CrawlPageFetchOptions) => {
                fetchCalls.push({ url, captureScreenshot: opts?.CaptureScreenshot });
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };

        const strategy: IPageSelectionStrategy = {
            SelectPagesToInvestigate: (pages, context) => {
                capturedSummaries = pages;
                capturedContexts.push(context);
                return {
                    SelectedPages: [{ URL: 'https://org.test/work-with-us', Priority: 0.95, Reason: 'staff-careers' }],
                    DeepMaxDepth: 1,
                    DeepPageBudget: 1,
                };
            },
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    PageSelection: {
                        Strategy: strategy,
                        ShallowMaxDepth: 0,
                        ShallowMaxPages: 3,
                        CaptureScreenshot: true,
                    },
                }),
                fetchers,
            ),
        );

        // Stage 1 captured homepage summary + screenshot + nav anchor landmarks.
        expect(capturedSummaries).toHaveLength(1);
        expect(capturedSummaries[0].Title).toBe('Acme Organization');
        expect(capturedSummaries[0].MetaDescription).toBe('Official home');
        expect(capturedSummaries[0].TextSnippet).toContain('Welcome to Acme Organization.');
        expect(capturedSummaries[0].Screenshot).toEqual(FAKE_SCREENSHOT);
        expect(capturedSummaries[0].Links).toEqual(
            expect.arrayContaining([
                expect.objectContaining({ URL: 'https://org.test/work-with-us', AnchorText: 'Work With Us', Section: 'nav', IsExternal: false }),
            ]),
        );
        expect(capturedContexts[0]?.CandidateLinks.map((c) => c.URL)).toEqual([
            'https://org.test/about',
            'https://org.test/work-with-us',
            'https://org.test/blog',
        ]);

        // Only homepage requested screenshot; deep pages did not.
        expect(fetchCalls[0]).toEqual({ url: 'https://org.test/', captureScreenshot: true });
        expect(fetchCalls.slice(1).every((c) => c.captureScreenshot === undefined)).toBe(true);

        // Only /work-with-us + its depth-1 children were crawled; /about, /blog, and depth-2 /apply were skipped.
        expect(found).toEqual([
            'https://org.test/',
            'https://org.test/work-with-us',
            'https://org.test/work-with-us/director-it',
            'https://org.test/work-with-us/marketing-mgr',
        ]);
        expect(fetchCalls.map((c) => c.url)).not.toContain('https://org.test/about');
        expect(fetchCalls.map((c) => c.url)).not.toContain('https://org.test/blog');
        expect(fetchCalls.map((c) => c.url)).not.toContain('https://org.test/work-with-us/director-it/apply');
    });

    it('ships PassThroughPageSelectionStrategy preserving all discovered links cleanly', async () => {
        const site: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="/a">A</a><a href="/b">B</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://org.test/a': { Html: '', FinalURL: 'https://org.test/a', Status: 200 },
            'https://org.test/b': { Html: '', FinalURL: 'https://org.test/b', Status: 200 },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => site[url] ?? { Html: '', FinalURL: url, Status: 404 },
            Text: async () => null,
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    MaxDepth: 1,
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy() },
                }),
                fetchers,
            ),
        );
        expect(found).toEqual(['https://org.test/', 'https://org.test/a', 'https://org.test/b']);
    });

    it('strictly re-validates strategy-returned URLs: blocks prompt-injected SSRF, unallowlisted external hosts, and robots-disallowed URLs', async () => {
        const fetchedUrls: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="/careers">Careers</a><a href="/admin">Admin</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://org.test/careers': { Html: '<h1>Open Roles</h1>', FinalURL: 'https://org.test/careers', Status: 200 },
            'https://org.test/admin': { Html: '<h1>Admin</h1>', FinalURL: 'https://org.test/admin', Status: 200 },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                fetchedUrls.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => 'User-agent: *\nDisallow: /admin\n',
        };

        const hostileStrategy: IPageSelectionStrategy = {
            SelectPagesToInvestigate: () => ({
                SelectedPages: [
                    { URL: 'http://169.254.169.254/latest/meta-data/', Priority: 1.0 },
                    { URL: 'http://127.0.0.1:8080/internal', Priority: 0.99 },
                    { URL: 'https://evil.attacker.test/exfil', Priority: 0.98 },
                    { URL: 'https://org.test/admin', Priority: 0.97 },
                    { URL: 'https://org.test/careers', Priority: 0.9 },
                ],
            }),
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    ExternalDestination: {
                        AllowedHostPatterns: ['boards.greenhouse.io'],
                        UrlValidator: async () => undefined,
                    },
                    PageSelection: { Strategy: hostileStrategy },
                }),
                fetchers,
            ),
        );

        expect(found).toEqual(['https://org.test/', 'https://org.test/careers']);
        expect(fetchedUrls).toEqual(['https://org.test/', 'https://org.test/careers']);
    });
});

describe('WebsiteCrawl — PageSelection resume parity, crawl contract, and retry resilience', () => {
    const ROOT = 'https://site.test/docs';
    const GRAPH: Record<string, string[]> = {
        '/docs/start': ['/docs/a', '/docs/b'],
        '/docs/a': ['/docs/a1', '/docs/start'],
        '/docs/b': ['/docs/b1'],
        '/docs/a1': ['/docs/a2'],
        '/docs/b1': [],
        '/docs/a2': ['/docs/a3'],
        '/docs/a3': [],
    };
    const makeGraphFetchers = (text: Record<string, string> = {}, reads: string[] = []): CrawlFetchers => ({
        Page: async (url) => {
            reads.push(url);
            const path = new URL(url).pathname;
            const links = GRAPH[path];
            return links
                ? { Html: `<html><body>${links.map((l) => `<a href="${l}">${l}</a>`).join('')}</body></html>`, FinalURL: url, Status: 200 }
                : { Html: '', FinalURL: url, Status: 404 };
        },
        Text: async (url) => text[url] ?? null,
    });
    const graphOpts = (overrides: Partial<CrawlOptions> = {}): CrawlOptions =>
        makeOptions({ SeedURL: `${ROOT}/start`, RootURL: ROOT, MaxDepth: 4, ...overrides });

    const boundedSelect: NonNullable<CrawlOptions['PageSelection']> = {
        Strategy: {
            SelectPagesToInvestigate: (_, context) => ({
                SelectedPages: context.CandidateLinks.map(({ URL }) => ({ URL })),
                DeepPageBudget: 1,
                DeepMaxDepth: 1,
            }),
        },
    };

    it.each([false, true])('preserves deep budgets and sitemap candidates across resume (sitemaps=%s)', async (useSitemaps) => {
        const urls = ['https://site.test/one.xml', 'https://site.test/two.xml'];
        const text: Record<string, string> = {
            [urls[0]]: `<urlset><url><loc>${ROOT}/a2</loc></url></urlset>`,
            [urls[1]]: `<urlset><url><loc>${ROOT}/b1</loc></url></urlset>`,
        };

        const runWalk = (deadline?: Date, token?: string | null) =>
            drain(
                new WebsiteCrawl(
                    graphOpts({
                        PageSelection: boundedSelect,
                        Deadline: deadline ?? null,
                        UseSitemaps: useSitemaps,
                        SitemapURLs: urls,
                    }),
                    makeGraphFetchers(text),
                ),
                token,
            );

        const uninterrupted = await runWalk();
        const collected: string[] = [];
        let token: string | undefined | null = null;
        let parts = 0;
        do {
            const part = await runWalk(new Date(0), token);
            collected.push(...part.found);
            token = part.token;
            parts++;
        } while (token && parts < 20);

        expect(parts).toBeGreaterThan(1);
        expect(token).toBeUndefined();
        expect(collected).toEqual(uninterrupted.found);
    });

    it('honors MaxPages (counting the seed), MaxPages: 0 as unlimited, FollowLinks: false, and MaxDepth clamp', async () => {
        const capped = await drain(new WebsiteCrawl(graphOpts({ PageSelection: boundedSelect, MaxPages: 1 }), makeGraphFetchers()));
        expect(capped.found).not.toContain(`${ROOT}/a1`);

        const unlimited = await drain(
            new WebsiteCrawl(
                graphOpts({
                    MaxPages: 0,
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy() },
                }),
                makeGraphFetchers(),
            ),
        );
        expect(unlimited.found).toContain(`${ROOT}/a1`);

        const noFollow = await drain(
            new WebsiteCrawl(
                graphOpts({
                    FollowLinks: false,
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy() },
                }),
                makeGraphFetchers(),
            ),
        );
        expect(noFollow.found).toEqual([`${ROOT}/start`]);

        const depthZero = await drain(
            new WebsiteCrawl(
                graphOpts({
                    MaxDepth: 0,
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy(), ShallowMaxDepth: 2 },
                }),
                makeGraphFetchers(),
            ),
        );
        expect(depthZero.found).toEqual([`${ROOT}/start`, `${ROOT}/a`, `${ROOT}/b`]);
    });

    it('retries a transient Stage 1 shallow fetch outage instead of finishing with zero results', async () => {
        const base = makeGraphFetchers();
        const paged = vi.fn(base.Page).mockResolvedValueOnce(null);
        const { found } = await drain(
            new WebsiteCrawl(graphOpts({ PageSelection: boundedSelect }), { ...base, Page: paged }),
        );
        expect(found).toContain(`${ROOT}/start`);
    });

    it('enforces walk deadline between shallow fetches before running deep batches', async () => {
        const reads: string[] = [];
        const first = await drain(
            new WebsiteCrawl(
                graphOpts({
                    Deadline: new Date(0),
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy(), ShallowMaxDepth: 2, ShallowMaxPages: 5 },
                }),
                makeGraphFetchers({}, reads),
            ),
        );
        expect(reads).toEqual([`${ROOT}/start`]);
        expect(first.found).toEqual([`${ROOT}/start`]);
        expect(first.token).toBeTruthy();
    });

    it('enforces positive per-target SelectedPageTarget.MaxDepth overrides', async () => {
        const { found } = await drain(
            new WebsiteCrawl(
                graphOpts({
                    MaxDepth: 4,
                    PageSelection: {
                        Strategy: {
                            SelectPagesToInvestigate: () => ({
                                SelectedPages: [{ URL: `${ROOT}/a`, MaxDepth: 1 }],
                            }),
                        },
                    },
                }),
                makeGraphFetchers(),
            ),
        );
        // /a (depth 1) reads links -> fetches /a1 (depth 2, leaf), does NOT visit /a2!
        expect(found).toEqual([`${ROOT}/start`, `${ROOT}/a`, `${ROOT}/a1`]);
        expect(found).not.toContain(`${ROOT}/a2`);
    });

    it('preserves sitemap LastModified and Since filtering through Stage 1/2 candidate selection', async () => {
        const sitemapUrl = 'https://site.test/sitemap.xml';
        const text = {
            [sitemapUrl]:
                '<urlset>' +
                `<url><loc>${ROOT}/a2</loc><lastmod>2020-01-01</lastmod></url>` +
                `<url><loc>${ROOT}/b1</loc><lastmod>2026-06-01</lastmod></url>` +
                '</urlset>',
        };
        const { found } = await drain(
            new WebsiteCrawl(
                graphOpts({
                    UseSitemaps: true,
                    SitemapURLs: [sitemapUrl],
                    Since: new Date('2026-01-01'),
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy() },
                }),
                makeGraphFetchers(text),
            ),
        );
        expect(found).toContain(`${ROOT}/b1`);
        expect(found).not.toContain(`${ROOT}/a2`);
        // Unchanged /a2 still had its links followed so /a3 was discovered!
        expect(found).toContain(`${ROOT}/a3`);
    });

    it('keeps FollowLinks: false enforced even when a custom strategy returns a non-sitemap URL', async () => {
        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    FollowLinks: false,
                    PageSelection: {
                        Strategy: {
                            SelectPagesToInvestigate: () => ({
                                SelectedPages: [{ URL: 'https://org.test/a' }],
                            }),
                        },
                    },
                }),
                {
                    Text: async () => null,
                    Page: async (url) => ({ FinalURL: url, Status: 200, Html: '<a href="/a">A</a>' }),
                },
            ),
        );
        expect(found).toEqual(['https://org.test/']);
    });

    it('preserves shallow page Screenshot and ScreenshotMimeType across resume checkpoints', async () => {
        const screenshotStrategy: IPageSelectionStrategy = {
            SelectPagesToInvestigate: (pages) => ({
                SelectedPages: pages[0]?.Screenshot && pages[0].Screenshot.byteLength > 0 ? [{ URL: 'https://org.test/a' }] : [],
            }),
        };
        const shotFetchers: CrawlFetchers = {
            Text: async () => null,
            Page: async (url) => ({
                FinalURL: url,
                Status: 200,
                Html: url === 'https://org.test/' ? '<a href="/a">A</a>' : '<h1>A</h1>',
                ...(url === 'https://org.test/' ? { Screenshot: FAKE_SCREENSHOT, ScreenshotMimeType: 'image/png' } : {}),
            }),
        };
        const walk = (deadline?: Date, token?: string | null) =>
            drain(
                new WebsiteCrawl(
                    makeOptions({
                        Deadline: deadline ?? null,
                        PageSelection: { Strategy: screenshotStrategy, CaptureScreenshot: true },
                    }),
                    shotFetchers,
                ),
                token,
            );

        const whole = await walk();
        const part1 = await walk(new Date(0));
        expect(part1.token).toBeTruthy();
        const part2 = await walk(undefined, part1.token);
        expect([...part1.found, ...part2.found]).toEqual(whole.found);
        expect(whole.found).toEqual(['https://org.test/', 'https://org.test/a']);
    });

    it('retains sitemap lastmod and Since filtering when the seed links to the same URL during shallow discovery', async () => {
        const sitemapUrl = 'https://org.test/sitemap.xml';
        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    UseSitemaps: true,
                    SitemapURLs: [sitemapUrl],
                    Since: new Date('2026-01-01'),
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy(), ShallowMaxDepth: 1, ShallowMaxPages: 5 },
                }),
                {
                    Text: async (url) =>
                        url === sitemapUrl ? '<urlset><url><loc>https://org.test/a</loc><lastmod>2020-01-01</lastmod></url></urlset>' : null,
                    Page: async (url) => ({
                        FinalURL: url,
                        Status: 200,
                        Html: url === 'https://org.test/' ? '<a href="/a">A</a>' : '<h1>A</h1>',
                    }),
                },
            ),
        );
        expect(found).toEqual(['https://org.test/']);
    });

    it('does not start a second shallow fetch when pending Crawl-delay pacing would pass the walk deadline', async () => {
        let clock = 1_000_000;
        const startTimes: number[] = [];
        const deadline = new Date(clock + 1_000);
        const result = await drain(
            new WebsiteCrawl(
                makeOptions({
                    Deadline: deadline,
                    Sleep: async (ms: number) => {
                        clock += ms;
                    },
                    Now: () => clock,
                    PageSelection: { Strategy: new PassThroughPageSelectionStrategy(), ShallowMaxDepth: 1, ShallowMaxPages: 5 },
                }),
                {
                    Text: async () => 'User-agent: *\nCrawl-delay: 2\n',
                    Page: async (url) => {
                        startTimes.push(clock);
                        return { FinalURL: url, Status: 200, Html: url === 'https://org.test/' ? '<a href="/a">A</a>' : '' };
                    },
                },
            ),
        );
        expect(startTimes).toEqual([1_000_000]);
        expect(result.token).toBeTruthy();
    });
});

describe('DecisionGuidedPageSelector — AIDecisionRunner adapter', () => {
    it('evaluates candidates with Likelihood questions + screenshot DecisionMedia and ranks by probability', async () => {
        let receivedParams: AIDecisionParams | null = null;
        const mockDecisionRunner: IDecisionExecutor = {
            ExecuteDecision: vi.fn(async (params: AIDecisionParams): Promise<AIDecisionRunResult> => {
                receivedParams = params;
                return {
                    success: true,
                    status: 'Completed',
                    executionTimeMS: 42,
                    Answers: {
                        candidate_0: { Kind: 'Likelihood', Probability: 0.12 },
                        candidate_1: { Kind: 'Likelihood', Probability: 0.91 },
                        candidate_2: { Kind: 'Likelihood', Probability: 0.78 },
                    },
                };
            }),
        };

        const selector = new DecisionGuidedPageSelector({
            DecisionRunner: mockDecisionRunner,
            Prompt: FAKE_PROMPT,
            SelectionGoal: 'Find pages listing open internal staff job opportunities',
            MinProbabilityThreshold: 0.5,
            MaxSelectedPages: 2,
            DeepPageBudget: 10,
            DeepMaxDepth: 2,
            IncludeScreenshots: true,
        });

        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="/privacy">Privacy</a><a href="/careers">Careers</a><a href="https://boards.greenhouse.io/acme">Apply Now</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
                Screenshot: FAKE_SCREENSHOT,
                ScreenshotMimeType: 'image/png',
            },
            'https://org.test/careers': { Html: '<h1>Careers</h1>', FinalURL: 'https://org.test/careers', Status: 200 },
            'https://boards.greenhouse.io/acme': { Html: '<h1>Jobs</h1>', FinalURL: 'https://boards.greenhouse.io/acme', Status: 200 },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => site[url] ?? { Html: '', FinalURL: url, Status: 404 },
            Text: async () => null,
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    ExternalDestination: {
                        AllowedHostPatterns: ['boards.greenhouse.io'],
                        UrlValidator: async () => undefined,
                    },
                    PageSelection: {
                        Strategy: selector,
                        CaptureScreenshot: true,
                    },
                }),
                fetchers,
            ),
        );

        expect(mockDecisionRunner.ExecuteDecision).toHaveBeenCalledTimes(1);
        expect(receivedParams!.prompt).toBe(FAKE_PROMPT);
        expect(Object.keys(receivedParams!.Questions)).toEqual(['candidate_0', 'candidate_1', 'candidate_2']);
        expect(receivedParams!.Media).toEqual([
            {
                Type: 'image',
                MimeType: 'image/png',
                Data: Buffer.from(FAKE_SCREENSHOT).toString('base64'),
            },
        ]);

        expect(found).toEqual([
            'https://org.test/',
            'https://org.test/careers',
            'https://boards.greenhouse.io/acme',
        ]);
    });

    it('fails closed on decision error by default, and supports top-candidates fallback when configured', async () => {
        const failingRunner: IDecisionExecutor = {
            ExecuteDecision: vi.fn(async (): Promise<AIDecisionRunResult> => ({
                success: false,
                status: 'Failed',
                errorMessage: 'provider timeout',
                executionTimeMS: 100,
                Answers: {},
            })),
        };
        const context: PageSelectionContext = {
            SeedURL: 'https://org.test/',
            RootURL: 'https://org.test/',
            Stage: 'shallow-to-deep',
            CurrentDepth: 0,
            MaxDepth: 2,
            RemainingPageBudget: null,
            CandidateLinks: [
                { URL: 'https://org.test/a', AnchorText: 'A', IsExternal: false, Source: 'anchor' },
                { URL: 'https://org.test/b', AnchorText: 'B', IsExternal: false, Source: 'anchor' },
            ],
            Signal: new AbortController().signal,
        };

        const failClosed = new DecisionGuidedPageSelector({
            DecisionRunner: failingRunner,
            Prompt: FAKE_PROMPT,
            SelectionGoal: 'Find target pages',
        });
        expect((await failClosed.SelectPagesToInvestigate([], context)).SelectedPages).toEqual([]);

        const fallback = new DecisionGuidedPageSelector({
            DecisionRunner: failingRunner,
            Prompt: FAKE_PROMPT,
            SelectionGoal: 'Find target pages',
            MaxSelectedPages: 1,
            OnDecisionError: 'top-candidates',
        });
        const res = await fallback.SelectPagesToInvestigate([], context);
        expect(res.SelectedPages.map((p) => p.URL)).toEqual(['https://org.test/a']);
    });
});

describe('WebsiteCrawlFetchers — screenshot passthrough', () => {
    beforeEach(() => {
        mockHttpHead.mockReset();
        mockHttpHead.mockImplementation(async (url: string) => ({
            Ok: true,
            Status: 200,
            Url: url,
            Headers: { 'content-type': 'text/html' },
        }));
    });

    it('forwards CaptureScreenshot to the page renderer and surfaces Screenshot bytes on CrawlPage', async () => {
        const renderer = new FakeShotRenderer(FAKE_SCREENSHOT);
        const fetchers = new WebsiteCrawlFetchers({
            HttpOptions: () => ({}),
            Renderer: renderer,
            RenderPolicy: BasePageRenderPolicy.Resolve('Always'),
            RenderAccess: () => ({ Access: null, AccessOrigins: [] }),
            UserAgent: 'MJ-Test',
            Signal: new AbortController().signal,
        });

        const withShot = await fetchers.Page('https://org.test/', { CaptureScreenshot: true });
        expect(renderer.Requests[0].Options?.CaptureScreenshot).toBe(true);
        expect(withShot?.Screenshot).toEqual(FAKE_SCREENSHOT);
        expect(withShot?.ScreenshotMimeType).toBe('image/png');

        const withoutShot = await fetchers.Page('https://org.test/deep');
        expect(renderer.Requests[1].Options?.CaptureScreenshot).toBeUndefined();
        expect(withoutShot?.Screenshot).toBeUndefined();
    });
});
