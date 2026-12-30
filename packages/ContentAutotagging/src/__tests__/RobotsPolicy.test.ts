/**
 * @fileoverview Comprehensive RFC 9309 `RobotsTxtPolicy` and `WebsiteCrawl` robots enforcement tests.
 */
import { describe, expect, it } from 'vitest';
import {
    DEFAULT_MAX_ROBOTS_CRAWL_DELAY_MS,
    ExtractProductToken,
    MatchRobotsPattern,
    NormalizeRobotsPath,
    RobotsTxtPolicy,
} from '../Websites/generic/RobotsPolicy';
import { CrawlFetchers, CrawlOptions, CrawlPage, WebsiteCrawl } from '../Websites/generic/WebsiteCrawl';

async function drain(crawl: WebsiteCrawl): Promise<string[]> {
    const run = crawl.Run();
    const found: string[] = [];
    for (;;) {
        const next = await run.next();
        if (next.done === true) {
            return found;
        }
        found.push(next.value.URL);
    }
}

function fakeTime(waits: number[] = []): { Sleep: (ms: number) => Promise<void>; Now: () => number } {
    let clock = 1_000_000;
    return {
        Sleep: async (ms: number) => {
            waits.push(ms);
            clock += ms;
        },
        Now: () => clock,
    };
}

function makeOptions(overrides: Partial<CrawlOptions> = {}): CrawlOptions {
    return {
        SeedURL: 'https://site.test/',
        RootURL: 'https://site.test/',
        Pattern: /.*/,
        MaxDepth: 2,
        FollowLinks: true,
        SiblingFanOut: false,
        UseSitemaps: false,
        DelayMs: 0,
        Signal: new AbortController().signal,
        ...overrides,
    };
}

describe('RobotsTxtPolicy — RFC 9309 parsing and matching', () => {
    it('extracts normalized product tokens from standard and compatible User-Agent strings', () => {
        expect(ExtractProductToken('MyCrawler/2.1 (+https://example.com/bot)')).toBe('mycrawler');
        expect(ExtractProductToken('Mozilla/5.0 (compatible; MemberJunction/1.0)')).toBe('memberjunction');
        expect(ExtractProductToken('Googlebot-News')).toBe('googlebot-news');
        expect(ExtractProductToken('')).toBe('memberjunction');
    });

    it('enforces longest-prefix Allow/Disallow specificity and lets Allow win ties (RFC 9309 §2.2.2)', () => {
        const robots = [
            'User-agent: *',
            'Disallow: /private/',
            'Allow: /private/public/',
            'Disallow: /private/public/secret',
            'Disallow: /tie',
            'Allow: /tie',
        ].join('\n');

        const policy = RobotsTxtPolicy.Parse(robots);
        expect(policy.IsAllowed('https://site.test/')).toBe(true);
        expect(policy.IsAllowed('https://site.test/private/notes')).toBe(false);
        expect(policy.IsAllowed('https://site.test/private/public/doc')).toBe(true);
        expect(policy.IsAllowed('https://site.test/private/public/secret/file')).toBe(false);
        // Equal-length Allow and Disallow: Allow wins.
        expect(policy.IsAllowed('https://site.test/tie')).toBe(true);
        expect(policy.Evaluate('https://site.test/tie').Reason).toBe('allowed-by-rule');
    });

    it('selects the most specific User-Agent group, merges duplicate groups, and falls back to *', () => {
        const robots = [
            'User-agent: *',
            'Disallow: /',
            '',
            'User-agent: ResearchBot',
            'Disallow: /admin',
            'Crawl-delay: 2',
            '',
            'User-agent: ResearchBot',
            'Disallow: /internal',
            'Crawl-delay: 4',
            '',
            'User-agent: ResearchBot-Jobs',
            'Disallow: /member-board',
            'Allow: /',
        ].join('\n');

        const specific = RobotsTxtPolicy.Parse(robots, { UserAgent: 'ResearchBot-Jobs/1.0' });
        expect(specific.MatchedUserAgent).toBe('researchbot-jobs');
        expect(specific.IsAllowed('/careers')).toBe(true);
        expect(specific.IsAllowed('/member-board/123')).toBe(false);
        expect(specific.IsAllowed('/admin')).toBe(true);

        // Prefix match ResearchBot-Other falls back to ResearchBot (merged both groups, max Crawl-delay 4s).
        const prefix = RobotsTxtPolicy.Parse(robots, { UserAgent: 'ResearchBot-Other/1.0' });
        expect(prefix.MatchedUserAgent).toBe('researchbot');
        expect(prefix.IsAllowed('/admin')).toBe(false);
        expect(prefix.IsAllowed('/internal')).toBe(false);
        expect(prefix.IsAllowed('/public')).toBe(true);
        expect(prefix.CrawlDelayMs).toBe(4_000);

        // Unmatched crawler falls back to *.
        const fallback = RobotsTxtPolicy.Parse(robots, { UserAgent: 'OtherCrawler/1.0' });
        expect(fallback.MatchedUserAgent).toBe('*');
        expect(fallback.IsAllowed('/anything')).toBe(false);
    });

    it('treats empty Disallow as allow-all and strips comments and UTF-8 BOM', () => {
        const robots = '\uFEFF# Top comment\nUser-agent: * # inline\nDisallow: # empty means allow all\nSitemap: https://site.test/sitemap.xml\n';
        const policy = RobotsTxtPolicy.Parse(robots);
        expect(policy.IsAllowed('/anything')).toBe(true);
        expect(policy.Sitemaps).toEqual(['https://site.test/sitemap.xml']);
    });

    it('supports wildcard * and end-anchor $ rules accurately', () => {
        const robots = [
            'User-agent: *',
            'Disallow: /*.pdf$',
            'Disallow: /search?*',
            'Disallow: /$',
            'Allow: /docs/*.pdf$',
        ].join('\n');

        const policy = RobotsTxtPolicy.Parse(robots);
        expect(policy.IsAllowed('/')).toBe(false);
        expect(policy.IsAllowed('/home')).toBe(true);
        expect(policy.IsAllowed('/files/report.pdf')).toBe(false);
        expect(policy.IsAllowed('/files/report.pdf?download=1')).toBe(true);
        expect(policy.IsAllowed('/docs/guide.pdf')).toBe(true);
        expect(policy.IsAllowed('/search?q=engineer')).toBe(false);
        expect(policy.IsAllowed('/search')).toBe(true);
    });

    it('normalizes percent-encoding, Unicode UTF-8 octets, and dot-segments to prevent traversal bypasses', () => {
        const robots = [
            'User-agent: *',
            'Disallow: /secret/',
            'Disallow: /a%2fb',
            'Disallow: /~user',
            'Disallow: /intl/',
            'Allow: /intl/café',
        ].join('\n');

        const policy = RobotsTxtPolicy.Parse(robots);
        expect(NormalizeRobotsPath('/%7euser/%2f')).toBe('/~user/%2F');
        expect(NormalizeRobotsPath('/intl/café')).toBe('/intl/caf%C3%A9');
        // Path traversal /public/../secret/data resolves to /secret/data and is blocked.
        expect(policy.IsAllowed('https://site.test/public/../secret/data')).toBe(false);
        // Case-insensitive hex in %2F vs %2f matches, while %2F is not collapsed into '/'.
        expect(policy.IsAllowed('https://site.test/a%2Fb')).toBe(false);
        expect(policy.IsAllowed('https://site.test/a/b')).toBe(true);
        // Percent-encoded unreserved '~' (%7E) matches literal '~'.
        expect(policy.IsAllowed('https://site.test/%7Euser/profile')).toBe(false);
        // Unicode rule matches both raw Unicode and percent-encoded URLs (RFC 9309 §2.2.2).
        expect(policy.IsAllowed('https://site.test/intl/café')).toBe(true);
        expect(policy.IsAllowed('https://site.test/intl/caf%c3%a9')).toBe(true);
        expect(policy.IsAllowed('https://site.test/intl/other')).toBe(false);
    });

    it('caps Crawl-delay at MaxCrawlDelayMs and supports disabling via 0', () => {
        const robots = 'User-agent: *\nCrawl-delay: 86400\n';
        const capped = RobotsTxtPolicy.Parse(robots);
        expect(capped.CrawlDelayMs).toBe(DEFAULT_MAX_ROBOTS_CRAWL_DELAY_MS);

        const customCap = RobotsTxtPolicy.Parse(robots, { MaxCrawlDelayMs: 5_000 });
        expect(customCap.CrawlDelayMs).toBe(5_000);

        const disabled = RobotsTxtPolicy.Parse(robots, { MaxCrawlDelayMs: 0 });
        expect(disabled.CrawlDelayMs).toBeNull();
    });

    it('handles HTTP status per RFC 9309: 404/HTML allow, 5xx fail-closed by default, and configurable 401/403/null', () => {
        // 404 always fails open (RFC 9309 §2.3.1.3).
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 404 }, { OnServerError: 'disallow', OnUnauthorized: 'disallow' }).IsAllowed('/x')).toBe(true);

        // 200 HTML soft-404 fails open.
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 200, ContentType: 'text/html', Body: '<html>Disallow: /</html>' }).IsAllowed('/x')).toBe(true);

        // 401/403 fail-open by default (RFC 9309 §2.3.1.3), fail-closed when OnUnauthorized: 'disallow'.
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 403 }).IsAllowed('/x')).toBe(true);
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 403 }, { OnUnauthorized: 'disallow' }).IsAllowed('/x')).toBe(false);
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 401 }, { OnUnauthorized: 'disallow' }).IsAllowed('/x')).toBe(false);

        // 5xx fails closed by default (RFC 9309 §2.3.1.4), opt-out with OnServerError: 'allow'.
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 503 }).IsAllowed('/x')).toBe(false);
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 503 }, { OnServerError: 'allow' }).IsAllowed('/x')).toBe(true);

        // Null/status 0 fails open by default (compat with fetcher mocks returning null), fail-closed via OnUnreachable: 'disallow'.
        expect(RobotsTxtPolicy.FromHttpResponse(null).IsAllowed('/x')).toBe(true);
        expect(RobotsTxtPolicy.FromHttpResponse(null, { OnUnreachable: 'disallow' }).IsAllowed('/x')).toBe(false);

        // SSRF-blocked robots.txt ALWAYS fails closed.
        expect(RobotsTxtPolicy.FromHttpResponse({ Status: 0, Blocked: true }).IsAllowed('/x')).toBe(false);
    });

    it('is immune to ReDoS on pathological wildcard patterns', () => {
        const evilPattern = `/${'a*'.repeat(60)}b`;
        const target = `/${'a'.repeat(500)}c`;
        const start = performance.now();
        const matched = MatchRobotsPattern(evilPattern, true, target);
        const elapsedMs = performance.now() - start;

        expect(matched).toBe(false);
        expect(elapsedMs).toBeLessThan(25);
    });
});

describe('WebsiteCrawl — RFC 9309 robots.txt enforcement', () => {
    it('blocks disallowed pages before fetching, respects Allow overrides, and honors RespectRobotsTxt: false opt-out', async () => {
        const fetchedPages: string[] = [];
        const robotsFetches: string[] = [];
        const pages: Record<string, CrawlPage> = {
            'https://site.test/': { Html: '<a href="/public">p</a><a href="/private/a">a</a><a href="/private/open">o</a>', FinalURL: 'https://site.test/', Status: 200 },
            'https://site.test/public': { Html: '', FinalURL: 'https://site.test/public', Status: 200 },
            'https://site.test/private/a': { Html: '<a href="/private/b">b</a>', FinalURL: 'https://site.test/private/a', Status: 200 },
            'https://site.test/private/open': { Html: '', FinalURL: 'https://site.test/private/open', Status: 200 },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                fetchedPages.push(url);
                return pages[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async (url) => {
                robotsFetches.push(url);
                return 'User-agent: *\nDisallow: /private/\nAllow: /private/open\n';
            },
        };

        // RespectRobotsTxt defaults to true.
        const found = await drain(new WebsiteCrawl(makeOptions(), fetchers));
        expect(found).toEqual(['https://site.test/', 'https://site.test/public', 'https://site.test/private/open']);
        expect(fetchedPages).not.toContain('https://site.test/private/a');
        expect(robotsFetches).toEqual(['https://site.test/robots.txt']);

        // Explicit opt-out crawls /private/a without reading robots.txt.
        fetchedPages.length = 0;
        robotsFetches.length = 0;
        const optOutFound = await drain(new WebsiteCrawl(makeOptions({ RespectRobotsTxt: false }), fetchers));
        expect(optOutFound).toContain('https://site.test/private/a');
        expect(robotsFetches).toEqual([]);
    });

    it('drops a link that redirects onto a robots-disallowed path and skips disallowed unchecked leaf pages', async () => {
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                if (url === 'https://site.test/') {
                    return { Html: '<a href="/redir">r</a><a href="/secret">s</a><a href="/ok">ok</a>', FinalURL: url, Status: 200 };
                }
                if (url === 'https://site.test/redir') {
                    return { Html: '<a href="/ok2">ok2</a>', FinalURL: 'https://site.test/secret/landed', Status: 200 };
                }
                return { Html: '', FinalURL: url, Status: 200 };
            },
            Text: async () => 'User-agent: *\nDisallow: /secret\n',
        };

        const found = await drain(new WebsiteCrawl(makeOptions({ MaxDepth: 1 }), fetchers));
        expect(found).toEqual(['https://site.test/', 'https://site.test/ok']);

        // With CheckLeafPages: false, /secret leaf is still filtered out before reporting.
        const leafFound = await drain(new WebsiteCrawl(makeOptions({ MaxDepth: 0, CheckLeafPages: false }), fetchers));
        expect(leafFound).not.toContain('https://site.test/secret');
    });

    it('enforces Crawl-delay spacing on every physical request attempt including retries and concurrent batches, fetching robots.txt once', async () => {
        const waits: number[] = [];
        const time = fakeTime(waits);
        const startTimes: number[] = [];
        const textReads: string[] = [];
        let aAttempts = 0;

        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                startTimes.push(time.Now());
                if (url === 'https://site.test/a' && aAttempts++ === 0) {
                    return { Html: '', FinalURL: url, Status: 429 };
                }
                return {
                    Html: url === 'https://site.test/' ? '<a href="/a">a</a><a href="/b">b</a>' : '',
                    FinalURL: url,
                    Status: 200,
                };
            },
            Text: async (url) => {
                textReads.push(url);
                if (url.endsWith('/robots.txt')) {
                    return 'User-agent: *\nCrawl-delay: 5\nSitemap: https://site.test/sitemap.xml\n';
                }
                return '<urlset><url><loc>https://site.test/from-sitemap</loc></url></urlset>';
            },
        };

        const found = await drain(
            new WebsiteCrawl(
                makeOptions({
                    UseSitemaps: true,
                    Concurrency: 2,
                    Politeness: { BackoffMs: 1, MaxBackoffMs: 1, MaxRetries: 1 },
                    RobotsPolicy: { MaxCrawlDelayMs: 1_500 },
                    ...time,
                }),
                fetchers,
            ),
        );

        expect(found).toEqual(['https://site.test/', 'https://site.test/from-sitemap', 'https://site.test/a', 'https://site.test/b']);
        // robots.txt fetched ONCE and reused for both sitemap discovery and rule enforcement.
        expect(textReads.filter((u) => u.endsWith('/robots.txt'))).toHaveLength(1);
        // Every consecutive physical attempt (including retry of /a) is spaced by at least the capped 1500ms Crawl-delay!
        expect(startTimes.length).toBe(5);
        for (let i = 1; i < startTimes.length; i++) {
            expect(startTimes[i] - startTimes[i - 1]).toBeGreaterThanOrEqual(1_500);
        }
    });

    it('fails closed on 503 robots.txt by default per RFC 9309 §2.3.1.4 and allows opting out with OnServerError: allow', async () => {
        const fetchedPages: string[] = [];
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                fetchedPages.push(url);
                return { Html: '', FinalURL: url, Status: 200 };
            },
            Text: async () => ({ Html: 'Service Unavailable', FinalURL: 'https://site.test/robots.txt', Status: 503 }),
        };

        const closedFound = await drain(new WebsiteCrawl(makeOptions({ ...fakeTime() }), fetchers));
        expect(closedFound).toEqual([]);
        expect(fetchedPages).toEqual([]);

        const openFound = await drain(
            new WebsiteCrawl(makeOptions({ RobotsPolicy: { OnServerError: 'allow' }, ...fakeTime() }), fetchers),
        );
        expect(openFound).toEqual(['https://site.test/']);
    });

    it('skips sitemap discovery after a 503 robots.txt and enforces Crawl-delay across consecutive discovered sitemaps', async () => {
        // 503 on robots.txt -> never fetches /sitemap.xml.
        const textReads503: string[] = [];
        await drain(
            new WebsiteCrawl(
                makeOptions({ UseSitemaps: true, ...fakeTime() }),
                {
                    Page: async (url) => ({ Html: '', FinalURL: url, Status: 200 }),
                    Text: async (url) => {
                        textReads503.push(url);
                        return { Html: 'Service Unavailable', FinalURL: url, Status: 503 };
                    },
                },
            ),
        );
        expect(textReads503).toEqual(['https://site.test/robots.txt']);

        // Consecutive discovered sitemaps honor Crawl-delay spacing.
        const time = fakeTime();
        const sitemapTimes: number[] = [];
        await drain(
            new WebsiteCrawl(
                makeOptions({ UseSitemaps: true, FollowLinks: false, RobotsPolicy: { MaxCrawlDelayMs: 2_000 }, ...time }),
                {
                    Page: async (url) => ({ Html: '', FinalURL: url, Status: 200 }),
                    Text: async (url) => {
                        if (url.endsWith('/robots.txt')) {
                            return 'User-agent: *\nCrawl-delay: 2\nSitemap: https://site.test/s1.xml\nSitemap: https://site.test/s2.xml\n';
                        }
                        sitemapTimes.push(time.Now());
                        return '<urlset></urlset>';
                    },
                },
            ),
        );
        expect(sitemapTimes).toHaveLength(2);
        expect(sitemapTimes[1] - sitemapTimes[0]).toBeGreaterThanOrEqual(2_000);
    });
});
