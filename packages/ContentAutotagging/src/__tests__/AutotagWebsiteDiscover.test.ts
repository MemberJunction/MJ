import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Hoisted mocks — referenced in vi.mock factories (which are hoisted above imports)
// ============================================================================

const { mockEngineInstance, mockHttpGet, mockHttpHead } = vi.hoisted(() => ({
    mockEngineInstance: {
        getChecksumFromText: vi.fn().mockImplementation((text: string) => {
            // Deterministic fake hash: length-prefixed first 16 chars. The real
            // engine uses SHA-256 but for tests we just need stable values.
            return Promise.resolve(`fake-${text.length}-${text.slice(0, 16).replace(/\s+/g, '_')}`);
        }),
        // Engine hook surface used by Autotag's budget setup.
        OnAfterBatch: null as unknown,
        SetSubclassContentSourceType: vi.fn().mockReturnValue('source-type-website'),
        getAllContentSources: vi.fn().mockResolvedValue([]),
        getContentSourceParams: vi.fn().mockResolvedValue(new Map()),
        ExtractTextAndProcessWithLLM: vi.fn().mockResolvedValue(undefined),
    },
    mockHttpGet: vi.fn(),
    mockHttpHead: vi.fn(),
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    class MockMetadata { Entities: unknown[] = []; }
    class MockRunView { RunView = vi.fn(); RunViews = vi.fn(); }
    return {
        ...actual,
        RunView: MockRunView,
        Metadata: MockMetadata,
        LogStatus: vi.fn(),
        LogError: vi.fn(),
    };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return { ...actual };
});

// AutotagWebsite imports the engine via '../../Engine'. The same resolved
// module is referenced via the test-file-relative '../Engine' path.
vi.mock('../Engine', () => ({
    AutotagBaseEngine: { Instance: mockEngineInstance },
    ContentSourceParams: class {
        contentSourceID = '';
        name = '';
        ContentTypeID = '';
        ContentFileTypeID = '';
        ContentSourceTypeID = '';
        URL = '';
    },
}));

vi.mock('../Core', () => ({
    AutotagBase: class { async Autotag(): Promise<number> { return 0; } },
    AutotagProgressCallback: undefined,
}));

vi.mock('@memberjunction/network-utils', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/network-utils')>()),
    HttpGet: mockHttpGet,
    HttpHead: mockHttpHead,
}));

import { AutotagWebsite } from '../Websites/generic/AutotagWebsite';
import { CreateSingleOrgExternalDestinationOptions, ExternalDestinationOptions } from '../Websites/generic/ExternalDestinationPolicy';
import { ShallowCrawlOptions } from '../Websites/generic/PageSelectionStrategy';
import { RobotsPolicyOptions } from '../Websites/generic/RobotsPolicy';
import { CrawlFetchers, CrawlOptions, CrawlPage, ParsedPage, WebsiteCrawl } from '../Websites/generic/WebsiteCrawl';
import { MAX_SITEMAP_BYTES, ReadStreamText, WebsiteCrawlFetchers } from '../Websites/generic/WebsiteCrawlFetchers';
import { BasePageRenderer, BasePageRenderPolicy, DiscoverRequest, PageRenderRequest } from '@memberjunction/content-pipeline-base';
import { SSRFError } from '@memberjunction/network-utils';

/**
 * The driver's Discover over the crawl (5.9): pages through the source's page renderer with the session for
 * its own origin, and a walk in parts handing its token back and receiving it again. The renderer and HTTP
 * are stand-ins; the crawl's own rules are covered in WebsiteCrawl.test.ts.
 */
const PAGES: Record<string, string> = {
    'https://site.test/docs/start': '<a href="/docs/a">a</a><a href="/docs/b">b</a>',
    'https://site.test/docs/a': '<a href="/docs/a1">a1</a>',
    'https://site.test/docs/b': '',
    'https://site.test/docs/a1': '',
};
const renders: PageRenderRequest[] = [];
const renderer = {
    Key: 'FakeRenderer',
    Render: async (request: PageRenderRequest) => {
        renders.push(request);
        return { Html: `<html><body>${PAGES[request.URL] ?? ''}</body></html>`, FinalURL: request.URL, Status: PAGES[request.URL] === undefined ? 404 : 200 };
    },
} as unknown as BasePageRenderer;

function request(overrides: Partial<DiscoverRequest> = {}): DiscoverRequest {
    return {
        ContentSourceID: 'S1',
        URL: 'https://site.test/docs/start',
        Parameters: {},
        Configuration: { PageRenderer: 'FakeRenderer', Website: { MaxDepth: 2, CrawlDelayMs: 0 } },
        Access: { Headers: { Authorization: 'Bearer s' } },
        ContextUser: {} as never,
        Provider: {} as never,
        Signal: new AbortController().signal,
        ReportProgress: () => {},
        ...overrides,
    };
}

async function walk(req: DiscoverRequest): Promise<{ found: string[]; token?: string | null }> {
    const run = (new AutotagWebsite().Discover(req) as AsyncGenerator<{ URL: string }, { ResumeToken?: string | null } | void>);
    const found: string[] = [];
    for (;;) {
        const next = await run.next();
        if (next.done) {
            return { found, token: next.value ? next.value.ResumeToken : undefined };
        }
        found.push(next.value.URL);
    }
}

describe('AutotagWebsite.Discover', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        renders.length = 0;
        vi.spyOn(BasePageRenderer, 'Resolve').mockImplementation((key: string) => (key === 'FakeRenderer' ? renderer : null));
    });

    it("reads the site's pages through the source's renderer, with the session for the source's own origin", async () => {
        const { found, token } = await walk(request());

        expect(found).toEqual(['https://site.test/docs/start', 'https://site.test/docs/a', 'https://site.test/docs/b', 'https://site.test/docs/a1']);
        expect(token).toBeUndefined();
        expect(renders[0].AccessOrigins).toEqual(['https://site.test']);
        expect(renders[0].Access?.Headers?.Authorization).toBe('Bearer s');
        expect(mockHttpGet).not.toHaveBeenCalled();
    });

    it("reads its settings as Extract does: the source type's and the run's too, the run's first", async () => {
        const { found } = await walk(
            request({
                Configuration: {},
                TypeConfiguration: { PageRenderer: 'FakeRenderer', Website: { MaxDepth: 0, CrawlDelayMs: 0 } },
                RunConfiguration: { Website: { MaxDepth: 1 } },
            }),
        );
        // The type names the renderer; the run's MaxDepth (1) outranks the type's (0), so a's link a1 is reported too.
        expect(renders.length).toBeGreaterThan(0);
        expect(found).toEqual(['https://site.test/docs/start', 'https://site.test/docs/a', 'https://site.test/docs/b', 'https://site.test/docs/a1']);
    });

    it('lets a product run its own crawl: CreateCrawl and ParsePage are extension points', async () => {
        class ExtraLinkCrawl extends WebsiteCrawl {
            protected override ParsePage(page: CrawlPage, siblings: boolean): ParsedPage {
                const parsed = super.ParsePage(page, siblings);
                return page.FinalURL.endsWith('/start') ? { ...parsed, Links: [...parsed.Links, { URL: 'https://site.test/docs/from-script', Follow: false }] } : parsed;
            }
        }
        class ProductWebsite extends AutotagWebsite {
            protected override CreateCrawl(options: CrawlOptions, fetchers: CrawlFetchers): WebsiteCrawl {
                return new ExtraLinkCrawl(options, fetchers);
            }
        }
        PAGES['https://site.test/docs/from-script'] = '';
        try {
            const run = new ProductWebsite().Discover(request()) as AsyncGenerator<{ URL: string }, unknown>;
            const found: string[] = [];
            for await (const item of run) {
                found.push(item.URL);
            }
            expect(found).toContain('https://site.test/docs/from-script');
        } finally {
            delete PAGES['https://site.test/docs/from-script'];
        }
    });

    it('returns a resume token at its deadline and carries on from it', async () => {
        const first = await walk(request({ Deadline: new Date(0) }));
        expect(first.token).toBeTruthy();
        // A page is reported once it is read; its links wait in the token.
        expect(first.found).toEqual(['https://site.test/docs/start']);

        const rest = await walk(request({ ResumeToken: first.token }));
        expect(rest.found).toEqual(['https://site.test/docs/a', 'https://site.test/docs/b', 'https://site.test/docs/a1']);
        expect(rest.token).toBeUndefined();
    });

    it('starts again from the start page when the saved token is not one it wrote', async () => {
        const { found } = await walk(request({ ResumeToken: 'not-a-token' }));
        expect(found[0]).toBe('https://site.test/docs/start');
    });

    it('refuses a renderer nothing registered', async () => {
        await expect(walk(request({ Configuration: { PageRenderer: 'Nope' } }))).rejects.toThrow(/PageRenderer 'Nope' is not registered/);
    });
});

/** A plain HTTP answer as `HttpGet` with `ResponseType: 'stream'` returns it. */
function streamed(body: string, contentType = 'text/html', status = 200) {
    return {
        Data: new Response(body).body,
        Status: status,
        Ok: status >= 200 && status < 300,
        Url: '',
        Headers: { 'content-type': contentType },
    };
}

describe('AutotagWebsite.Discover rendering only what is HTML', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        renders.length = 0;
        vi.spyOn(BasePageRenderer, 'Resolve').mockImplementation((key: string) => (key === 'FakeRenderer' ? renderer : null));
    });

    it('fetches a file plainly, never rendering it, when a HEAD says it is not HTML', async () => {
        mockHttpHead.mockImplementation(async (url: string) =>
            url.endsWith('.pdf')
                ? { Ok: true, Status: 200, Url: url, Headers: { 'content-type': 'application/pdf' } }
                : { Ok: true, Status: 200, Url: url, Headers: { 'content-type': 'text/html' } },
        );
        PAGES['https://site.test/docs/start'] = '<a href="/docs/guide.pdf">pdf</a>';
        try {
            const { found } = await walk(request());
            expect(found).toEqual(['https://site.test/docs/start', 'https://site.test/docs/guide.pdf']);
            expect(renders.map((r) => r.URL)).toEqual(['https://site.test/docs/start']);
        } finally {
            PAGES['https://site.test/docs/start'] = '<a href="/docs/a">a</a><a href="/docs/b">b</a>';
        }
    });

    it('renders only the pages a plain fetch finds empty in WhenEmpty mode, with the renderer options', async () => {
        mockHttpGet.mockImplementation(async (url: string) =>
            url.endsWith('/start')
                ? streamed(`<html><body><p>${'Real words on the page. '.repeat(20)}</p><a href="/docs/a">a</a></body></html>`)
                : streamed('<html><body><div id="app"></div><script>boot()</script></body></html>'),
        );
        const { found } = await walk(
            request({
                Configuration: {
                    PageRenderer: 'FakeRenderer',
                    PageRenderMode: 'WhenEmpty',
                    PageRendererOptions: { WaitSelector: '#app' },
                    Website: { MaxDepth: 0, CrawlDelayMs: 0, UserAgent: 'MJ-Test' },
                },
            }),
        );
        expect(found).toEqual(['https://site.test/docs/start', 'https://site.test/docs/a']);
        expect(renders.map((r) => r.URL)).toEqual(['https://site.test/docs/a']);
        expect(renders[0].Options?.WaitSelector).toBe('#app');
        expect(mockHttpGet.mock.calls[0][1]).toMatchObject({ ResponseType: 'stream', UserAgent: 'MJ-Test' });
    });

    it('does not report a link whose page answers 404', async () => {
        PAGES['https://site.test/docs/b'] = undefined as unknown as string;
        try {
            const { found } = await walk(request());
            expect(found).not.toContain('https://site.test/docs/b');
        } finally {
            PAGES['https://site.test/docs/b'] = '';
        }
    });
});

describe('the crawl fetchers: what is rendered, and what a sitemap may weigh', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        renders.length = 0;
    });

    function fetchersFor(mode: 'Always' | 'WhenEmpty'): WebsiteCrawlFetchers {
        return new WebsiteCrawlFetchers({
            HttpOptions: () => ({}),
            Renderer: renderer,
            RenderPolicy: BasePageRenderPolicy.Resolve(mode),
            RenderAccess: () => ({ Access: null, AccessOrigins: [] }),
            UserAgent: 'MJ-Test',
            MaxResponseBytes: 100,
            Signal: new AbortController().signal,
        });
    }

    it("keeps the HEAD's Last-Modified on a rendered page, so the walk's Since filters it", async () => {
        mockHttpHead.mockResolvedValue({ Ok: true, Status: 200, Url: '', Headers: { 'content-type': 'text/html', 'last-modified': 'Tue, 01 Sep 2026 00:00:00 GMT' } });
        const page = await fetchersFor('Always').Page('https://site.test/docs/a');
        expect(renders).toHaveLength(1);
        expect(page?.Headers).toEqual({ 'last-modified': 'Tue, 01 Sep 2026 00:00:00 GMT' });
    });

    it('gives up on a body that never finishes arriving, or when the walk is cancelled, rather than hanging', async () => {
        const endless = () => new ReadableStream<Uint8Array>({ start: (c) => c.enqueue(new TextEncoder().encode('<html>')) });
        await expect(ReadStreamText(endless(), 'text/html', undefined, undefined, 50)).rejects.toThrow(/longer than 50 ms/);
        const walk = new AbortController();
        setTimeout(() => walk.abort(), 20);
        await expect(ReadStreamText(endless(), 'text/html', undefined, walk.signal)).rejects.toThrow(/cancelled/);
    });

    it('renders a page whose HEAD names a type servers also send for pages (octet-stream); fetches a PDF plainly', async () => {
        mockHttpHead.mockResolvedValue({ Ok: true, Status: 200, Url: '', Headers: { 'content-type': 'application/octet-stream' } });
        await fetchersFor('Always').Page('https://site.test/docs/a');
        expect(renders.map((r) => r.URL)).toEqual(['https://site.test/docs/a']);

        mockHttpHead.mockResolvedValue({ Ok: true, Status: 200, Url: '', Headers: { 'content-type': 'application/pdf' } });
        const pdf = await fetchersFor('Always').Page('https://site.test/docs/guide.pdf');
        expect(renders).toHaveLength(1);
        expect(pdf?.ContentType).toBe('application/pdf');
    });

    it('in WhenEmpty mode renders a page the site refused to a plain fetch (403), but not a missing one (404)', async () => {
        mockHttpGet.mockResolvedValue(streamed('Forbidden', 'text/html', 403));
        const refused = await fetchersFor('WhenEmpty').Page('https://site.test/docs/a');
        expect(renders.map((r) => r.URL)).toEqual(['https://site.test/docs/a']);
        expect(refused?.Status).toBe(200);

        mockHttpGet.mockResolvedValue(streamed('Not here', 'text/html', 404));
        const missing = await fetchersFor('WhenEmpty').Page('https://site.test/docs/gone');
        expect(renders).toHaveLength(1);
        expect(missing?.Status).toBe(404);
    });

    it("reads a sitemap up to the sitemap protocol's limit, not the source's page limit", async () => {
        mockHttpGet.mockResolvedValue({ Data: '<urlset/>', Status: 200, Ok: true, Url: '', Headers: {} });
        await fetchersFor('Always').Text('https://site.test/sitemap.xml');
        expect(mockHttpGet.mock.calls[0][1]).toMatchObject({ MaxResponseBytes: MAX_SITEMAP_BYTES });
    });
});

/** A plain answer with its own headers, as `HttpGet` (stream) or `HttpHead` returns it. */
function answered(status: number, headers: Record<string, string>, body = '') {
    return { Data: new Response(body).body, Status: status, Ok: status >= 200 && status < 300, Url: '', Headers: { 'content-type': 'text/html', ...headers } };
}

describe('the crawl fetchers: refusals, rate limits and challenges (review #6, #7)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockHttpHead.mockReset();
        mockHttpGet.mockReset();
        renders.length = 0;
    });

    function fetchersFor(mode: 'Always' | 'WhenEmpty'): WebsiteCrawlFetchers {
        return new WebsiteCrawlFetchers({
            HttpOptions: () => ({ ValidateUrl: true }),
            Renderer: renderer,
            RenderPolicy: BasePageRenderPolicy.Resolve(mode),
            RenderAccess: () => ({ Access: null, AccessOrigins: [] }),
            UserAgent: 'MJ-Test',
            Signal: new AbortController().signal,
        });
    }

    it('never renders an address the SSRF guard refused, and says it was refused', async () => {
        mockHttpHead.mockRejectedValue(new SSRFError('URL resolves to a private or reserved address and was blocked'));
        const probed = await fetchersFor('Always').Page('https://internal.test/docs/a');
        expect(probed?.Blocked).toBe(true);

        mockHttpGet.mockRejectedValue(new SSRFError('URL resolves to a private or reserved address and was blocked'));
        const plain = await fetchersFor('WhenEmpty').Page('https://internal.test/docs/a');
        expect(plain?.Blocked).toBe(true);
        expect(renders).toHaveLength(0);
    });

    it('in Always mode backs off a HEAD that says 429, 503 with Retry-After, or a challenge, rather than sending a browser', async () => {
        for (const [status, headers] of [
            [429, {}],
            [503, { 'retry-after': '5' }],
            [403, { 'cf-mitigated': 'challenge' }],
        ] as const) {
            mockHttpHead.mockResolvedValueOnce({ Ok: false, Status: status, Url: '', Headers: headers });
            const page = await fetchersFor('Always').Page('https://site.test/docs/a');
            expect(page?.Status).toBe(status);
        }
        expect(renders).toHaveLength(0);
        // A server that does not answer HEAD (405) is rendered as before.
        mockHttpHead.mockResolvedValueOnce({ Ok: false, Status: 405, Url: '', Headers: {} });
        await fetchersFor('Always').Page('https://site.test/docs/a');
        expect(renders).toHaveLength(1);
    });

    it('in WhenEmpty mode backs off a plain fetch the host rate-limited, rather than rendering it', async () => {
        mockHttpGet.mockResolvedValue(answered(503, { 'retry-after': '5' }));
        const page = await fetchersFor('WhenEmpty').Page('https://site.test/docs/a');
        expect(renders).toHaveLength(0);
        expect(page?.Status).toBe(503);
    });

    it('carries a challenge onto a render the browser could not get past either, not onto one it could', async () => {
        mockHttpGet.mockResolvedValue(answered(403, { 'cf-mitigated': 'challenge', 'retry-after': '7' }));
        const walled = await fetchersFor('WhenEmpty').Page('https://site.test/docs/walled'); // the fake renderer gets 404 here
        expect(renders).toHaveLength(1);
        expect(walled?.Headers).toEqual({ 'cf-mitigated': 'challenge', 'retry-after': '7' });

        const passed = await fetchersFor('WhenEmpty').Page('https://site.test/docs/a'); // renders 200
        expect(passed?.Status).toBe(200);
        expect(passed?.Headers?.['cf-mitigated']).toBeUndefined();
    });
});

describe('AutotagWebsite.Discover: each walk its own session (review #8)', () => {
    const SITES: Record<string, string> = {
        'https://a.test/docs/start': '<a href="/docs/x">x</a>',
        'https://a.test/docs/x': '',
        'https://b.test/docs/start': '<a href="/docs/y">y</a>',
        'https://b.test/docs/y': '',
    };

    beforeEach(() => {
        vi.clearAllMocks();
        mockHttpGet.mockImplementation(async (url: string) =>
            SITES[url] === undefined ? answered(404, {}) : answered(200, {}, `<html><body>${SITES[url]}</body></html>`),
        );
    });

    function plain(url: string, access: DiscoverRequest['Access']): DiscoverRequest {
        return request({ URL: url, Configuration: { Website: { MaxDepth: 1, CrawlDelayMs: 0 } }, Access: access });
    }

    it('keeps the SSRF guard and its own session on every request, however two walks on one instance interleave', async () => {
        const driver = new AutotagWebsite();
        const first = driver.Discover(plain('https://a.test/docs/start', { Headers: { Authorization: 'A' } })) as AsyncGenerator<{ URL: string }, unknown>;
        const second = driver.Discover(plain('https://b.test/docs/start', { Headers: { Authorization: 'B' } })) as AsyncGenerator<{ URL: string }, unknown>;
        await first.next();
        for await (const _ of second) {
            /* drain the second walk while the first is part-way through */
        }
        for await (const _ of first) {
            /* finish the first */
        }
        const calls = mockHttpGet.mock.calls as [string, { ValidateUrl?: boolean; Headers?: Record<string, string> }][];
        expect(calls.map(([url]) => url)).toContain('https://a.test/docs/x');
        for (const [url, options] of calls) {
            expect(options.ValidateUrl).toBe(true);
            expect(options.Headers?.Authorization).toBe(url.startsWith('https://a.test') ? 'A' : 'B');
        }
    });

    it("sends a session's per-origin headers (a login's cookies) to that origin only", async () => {
        const access = { Headers: { 'X-Key': '1' }, OriginHeaders: { 'https://a.test': { Cookie: 'sid=a' }, 'https://other.test': { Cookie: 'sid=other' } } };
        for await (const _ of new AutotagWebsite().Discover(plain('https://a.test/docs/start', access)) as AsyncGenerator<unknown, unknown>) {
            /* drain */
        }
        const [, options] = mockHttpGet.mock.calls[0] as [string, { Headers?: Record<string, string> }];
        expect(options.Headers).toEqual({ 'X-Key': '1', Cookie: 'sid=a' });
    });
});

describe('AutotagWebsite.Discover: the crawl settings rank as the layers do (review #9)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockHttpHead.mockReset();
        mockHttpGet.mockReset();
        renders.length = 0;
        vi.spyOn(BasePageRenderer, 'Resolve').mockImplementation((key: string) => (key === 'FakeRenderer' ? renderer : null));
    });

    const DEPTH_0 = ['https://site.test/docs/start', 'https://site.test/docs/a', 'https://site.test/docs/b'];
    const DEPTH_1 = [...DEPTH_0, 'https://site.test/docs/a1'];

    it("ranks the source's Configuration.Website above its settings (SourceSpecificConfiguration)", async () => {
        const { found } = await walk(
            request({
                Configuration: { PageRenderer: 'FakeRenderer', Website: { MaxDepth: 0, CrawlDelayMs: 0 }, SourceSpecificConfiguration: { MaxDepth: '2' } },
                Parameters: { MaxDepth: '2' },
            }),
        );
        expect(found).toEqual(DEPTH_0);
    });

    it("ranks the run's Website above the source's settings", async () => {
        const { found } = await walk(
            request({
                Configuration: { PageRenderer: 'FakeRenderer', Website: { CrawlDelayMs: 0 }, SourceSpecificConfiguration: { MaxDepth: '2' } },
                Parameters: { MaxDepth: '2' },
                RunConfiguration: { Website: { MaxDepth: 0 } },
            }),
        );
        expect(found).toEqual(DEPTH_0);
    });

    it("ranks the source's settings above the source type's Website", async () => {
        const { found } = await walk(
            request({
                Configuration: { PageRenderer: 'FakeRenderer', Website: { CrawlDelayMs: 0 }, SourceSpecificConfiguration: { MaxDepth: '1' } },
                Parameters: { MaxDepth: '1' },
                TypeConfiguration: { Website: { MaxDepth: 0 } },
            }),
        );
        expect(found).toEqual(DEPTH_1);
    });

    it("lets a blank or null key in the settings' own Website fall through to the flat setting", async () => {
        const { found } = await walk(
            request({
                Configuration: {
                    PageRenderer: 'FakeRenderer',
                    Website: { CrawlDelayMs: 0 },
                    SourceSpecificConfiguration: { MaxDepth: '1', Website: { MaxDepth: '', MaxPages: null } },
                },
                Parameters: { MaxDepth: '1' },
                TypeConfiguration: { Website: { MaxDepth: 0 } },
            }),
        );
        expect(found).toEqual(DEPTH_1);
    });

    it("ranks a source type's declared default (filled into Parameters) lowest of all", async () => {
        const { found } = await walk(
            request({
                Configuration: { PageRenderer: 'FakeRenderer', Website: { CrawlDelayMs: 0 }, SourceSpecificConfiguration: {} },
                Parameters: { MaxDepth: '2' },
                TypeConfiguration: { Website: { MaxDepth: 0 } },
            }),
        );
        expect(found).toEqual(DEPTH_0);
    });
});

describe('AutotagWebsite.Discover: robots.txt obedience and single-org off-site ATS hook', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockHttpHead.mockReset();
        mockHttpGet.mockReset();
        renders.length = 0;
    });

    function streamOf(html: string): ReadableStream<Uint8Array> {
        return new ReadableStream({
            start(controller) {
                controller.enqueue(new TextEncoder().encode(html));
                controller.close();
            },
        });
    }

    it('enforces ResolveRobotsPolicy on both root and off-site ATS origins, scopes to the single org tenant prefix, and never leaks root session headers', async () => {
        const requestedUrls: Array<{ url: string; headers?: Record<string, string> }> = [];
        const htmlPages: Record<string, string> = {
            'https://assoc.test/careers':
                '<html><body>' +
                '<a href="/careers/private-draft">Private Draft</a>' +
                '<a href="/careers/benefits">Benefits</a>' +
                '<a href="https://boards.greenhouse.io/assoc-one">Open Positions</a>' +
                '</body></html>',
            'https://assoc.test/careers/private-draft': '<html><body>Secret</body></html>',
            'https://assoc.test/careers/benefits': '<html><body>Benefits</body></html>',
            'https://boards.greenhouse.io/assoc-one':
                '<html><body>' +
                '<a href="/assoc-one/jobs/101">Director of Membership</a>' +
                '<a href="/assoc-one/admin/internal">Blocked ATS Path</a>' +
                '<a href="/other-org/jobs/999">Sibling Tenant</a>' +
                '<a href="https://jobs.lever.co/assoc-one">Second Hop Escape</a>' +
                '</body></html>',
            'https://boards.greenhouse.io/assoc-one/jobs/101': '<html><body><h1>Director of Membership</h1></body></html>',
            'https://boards.greenhouse.io/assoc-one/admin/internal': '<html><body>Internal</body></html>',
            'https://boards.greenhouse.io/other-org/jobs/999': '<html><body>Other Org</body></html>',
            'https://jobs.lever.co/assoc-one': '<html><body>Second Hop</body></html>',
        };
        const textFiles: Record<string, string> = {
            'https://assoc.test/robots.txt': 'User-agent: *\nDisallow: /careers/private-draft\n',
            'https://boards.greenhouse.io/robots.txt': 'User-agent: *\nDisallow: /assoc-one/admin/\n',
        };

        mockHttpGet.mockImplementation(async (url: string, opts?: { ResponseType?: string; Headers?: Record<string, string> }) => {
            requestedUrls.push({ url, headers: opts?.Headers });
            if (opts?.ResponseType === 'text') {
                const body = textFiles[url];
                return body !== undefined
                    ? { Ok: true, Status: 200, Url: url, Headers: { 'content-type': 'text/plain' }, Data: body }
                    : { Ok: false, Status: 404, Url: url, Headers: { 'content-type': 'text/plain' }, Data: '' };
            }
            const html = htmlPages[url];
            if (html === undefined) {
                return { Ok: false, Status: 404, Url: url, Headers: { 'content-type': 'text/html' }, Data: null };
            }
            return { Ok: true, Status: 200, Url: url, Headers: { 'content-type': 'text/html; charset=utf-8' }, Data: streamOf(html) };
        });

        class CareersPortalWebsiteDriver extends AutotagWebsite {
            protected override ResolveRobotsPolicy(): { RespectRobotsTxt: boolean; RobotsPolicy?: RobotsPolicyOptions } {
                return { RespectRobotsTxt: true, RobotsPolicy: { UserAgent: 'MJBot/1.0' } };
            }

            protected override ResolveExternalDestination(): ExternalDestinationOptions {
                return CreateSingleOrgExternalDestinationOptions(undefined, {
                    UrlValidator: async () => undefined,
                });
            }
        }

        const driver = new CareersPortalWebsiteDriver();
        const found: string[] = [];
        const walkReq: DiscoverRequest = request({
            ContentSourceID: 'S-CAREERS',
            URL: 'https://assoc.test/careers',
            Parameters: {},
            Configuration: { Website: { MaxDepth: 3, CrawlDelayMs: 0 } },
            Access: { Headers: { Authorization: 'Bearer root-secret', Cookie: 'sid=root-secret' } },
        });
        for await (const item of driver.Discover(walkReq) as AsyncGenerator<{ URL: string }, unknown>) {
            found.push(item.URL);
        }

        expect(found).toEqual([
            'https://assoc.test/careers',
            'https://assoc.test/careers/benefits',
            'https://boards.greenhouse.io/assoc-one',
            'https://boards.greenhouse.io/assoc-one/jobs/101',
        ]);

        // Root & external robots.txt disallowed paths, sibling tenant, and 2nd hop must NEVER be fetched.
        const fetchedUrlList = requestedUrls.map((r) => r.url);
        expect(fetchedUrlList).not.toContain('https://assoc.test/careers/private-draft');
        expect(fetchedUrlList).not.toContain('https://boards.greenhouse.io/assoc-one/admin/internal');
        expect(fetchedUrlList).not.toContain('https://boards.greenhouse.io/other-org/jobs/999');
        expect(fetchedUrlList).not.toContain('https://jobs.lever.co/assoc-one');

        // Root-origin requests MUST carry the session Authorization and Cookie headers.
        const rootRequests = requestedUrls.filter((r) => r.url.startsWith('https://assoc.test'));
        expect(rootRequests.length).toBeGreaterThan(0);
        for (const req of rootRequests) {
            expect(req.headers?.Authorization).toBe('Bearer root-secret');
            expect(req.headers?.Cookie).toBe('sid=root-secret');
        }

        // Root session Authorization & Cookie headers must NEVER leak to the external ATS host (pages or robots.txt).
        const externalRequests = requestedUrls.filter((r) => r.url.startsWith('https://boards.greenhouse.io'));
        expect(externalRequests.length).toBeGreaterThan(0);
        for (const req of externalRequests) {
            expect(req.headers?.Authorization).toBeUndefined();
            expect(req.headers?.Cookie).toBeUndefined();
        }
    });

    it('wires ResolvePageSelection through AutotagWebsite.Discover to filter deep crawl targets', async () => {
        const htmlPages: Record<string, string> = {
            'https://assoc.test/': '<html><body><a href="/careers">Careers</a><a href="/blog">Blog</a></body></html>',
            'https://assoc.test/careers': '<html><body><a href="/careers/ceo">CEO Role</a></body></html>',
            'https://assoc.test/careers/ceo': '<html><body><h1>Chief Executive Officer</h1></body></html>',
            'https://assoc.test/blog': '<html><body><a href="/blog/post-1">Post 1</a></body></html>',
            'https://assoc.test/blog/post-1': '<html><body>Blog Post</body></html>',
        };
        mockHttpGet.mockImplementation(async (url: string, opts?: { ResponseType?: string }) => {
            if (opts?.ResponseType === 'text') {
                return { Ok: false, Status: 404, Url: url, Headers: { 'content-type': 'text/plain' }, Data: '' };
            }
            const html = htmlPages[url];
            return html !== undefined
                ? { Ok: true, Status: 200, Url: url, Headers: { 'content-type': 'text/html; charset=utf-8' }, Data: streamOf(html) }
                : { Ok: false, Status: 404, Url: url, Headers: { 'content-type': 'text/html' }, Data: null };
        });

        class CareersSelectiveDriver extends AutotagWebsite {
            protected override ResolvePageSelection(): ShallowCrawlOptions {
                return {
                    ShallowMaxDepth: 0,
                    ShallowMaxPages: 5,
                    Strategy: {
                        SelectPagesToInvestigate: async () => ({
                            SelectedPages: [{ URL: 'https://assoc.test/careers', MaxDepth: 2 }],
                            DeepMaxDepth: 2,
                            DeepPageBudget: 5,
                        }),
                    },
                };
            }
        }

        const found: string[] = [];
        for await (const item of new CareersSelectiveDriver().Discover(
            request({
                ContentSourceID: 'S-SELECT',
                URL: 'https://assoc.test/',
                Parameters: {},
                Configuration: { Website: { MaxDepth: 3, CrawlDelayMs: 0 } },
                Access: undefined,
            }),
        ) as AsyncGenerator<{ URL: string }, unknown>) {
            found.push(item.URL);
        }

        expect(found).toContain('https://assoc.test/careers');
        expect(found).toContain('https://assoc.test/careers/ceo');
        expect(found).not.toContain('https://assoc.test/blog/post-1');
    });
});
