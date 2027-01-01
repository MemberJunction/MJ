/**
 * @fileoverview Bounded single-hop `ExternalDestinationPolicy` and SSRF-hardening tests for `WebsiteCrawl`.
 */
import { describe, expect, it, vi } from 'vitest';
import {
    COMMON_PUBLIC_ATS_HOST_PATTERNS,
    CreateSingleOrgExternalDestinationOptions,
    DeriveExternalRootURL,
    ExternalDestinationPolicy,
    HostMatchesPattern,
    ValidatePublicExternalUrlSyntax,
} from '../Websites/generic/ExternalDestinationPolicy';
import { CrawlFetchers, CrawlOptions, CrawlPage, WebsiteCrawl } from '../Websites/generic/WebsiteCrawl';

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

/** Deterministic offline URL validator simulating public DNS while rejecting known private/rebinding test hosts. */
const mockPublicValidator = vi.fn(async (rawUrl: string) => {
    const host = new URL(rawUrl).hostname.toLowerCase();
    if (host.includes('rebind') || host.includes('internal-dns')) {
        throw new Error('URL resolves to a private or reserved address and was blocked');
    }
});

describe('ExternalDestinationPolicy — SSRF & host pattern hardening', () => {
    it('blocks non-http(s) schemes, embedded credentials, localhost, private/loopback/link-local/metadata IPv4 & IPv6', () => {
        const blocked = [
            'file:///etc/passwd',
            'ftp://boards.greenhouse.io/acme',
            'gopher://127.0.0.1:6379/_INFO',
            'javascript:alert(1)',
            'https://user:pass@boards.greenhouse.io/acme',
            'http://localhost/admin',
            'http://sub.localhost/admin',
            'http://service.internal/metrics',
            'http://printer.local/',
            'http://127.0.0.1/secret',
            'http://10.0.0.1/metadata',
            'http://172.16.0.5/api',
            'http://192.168.1.1/router',
            'http://169.254.169.254/latest/meta-data/',
            'http://0.0.0.0/',
            'http://[::1]/',
            'http://[::ffff:127.0.0.1]/',
            'http://[::ffff:169.254.169.254]/latest/meta-data/',
            'http://[fe80::1]/',
            'http://[fc00::1]/',
        ];
        for (const url of blocked) {
            expect(ValidatePublicExternalUrlSyntax(url).Valid, `expected ${url} to be blocked`).toBe(false);
        }
        expect(ValidatePublicExternalUrlSyntax('https://boards.greenhouse.io/acme').Valid).toBe(true);
    });

    it('matches exact hosts and subdomain wildcards safely while rejecting suffix spoofs, unexpected ports, and bare *', () => {
        expect(HostMatchesPattern(new URL('https://boards.greenhouse.io/acme'), 'boards.greenhouse.io')).toBe(true);
        expect(HostMatchesPattern(new URL('https://BOARDS.GREENHOUSE.IO./acme'), 'boards.greenhouse.io')).toBe(true);
        expect(HostMatchesPattern(new URL('https://boards.greenhouse.io:8443/acme'), 'boards.greenhouse.io')).toBe(false);
        expect(HostMatchesPattern(new URL('https://boards.greenhouse.io:8443/acme'), 'boards.greenhouse.io:8443')).toBe(true);

        expect(HostMatchesPattern(new URL('https://acme.bamboohr.com/careers'), '*.bamboohr.com')).toBe(true);
        expect(HostMatchesPattern(new URL('https://jobs.acme.bamboohr.com/careers'), '*.bamboohr.com')).toBe(true);
        // Must NOT match apex or suffix spoof!
        expect(HostMatchesPattern(new URL('https://bamboohr.com/careers'), '*.bamboohr.com')).toBe(false);
        expect(HostMatchesPattern(new URL('https://evilbamboohr.com/careers'), '*.bamboohr.com')).toBe(false);
        // Bare '*' is always refused.
        expect(HostMatchesPattern(new URL('https://anything.example/'), '*')).toBe(false);
    });

    it('derives tenant path prefixes cleanly when ScopeToLandingPathPrefix is enabled', () => {
        expect(DeriveExternalRootURL('https://boards.greenhouse.io/acme', true)).toBe('https://boards.greenhouse.io/acme');
        expect(DeriveExternalRootURL('https://boards.greenhouse.io/acme/index.html', true)).toBe('https://boards.greenhouse.io/acme');
        expect(DeriveExternalRootURL('https://boards.greenhouse.io/acme', false)).toBe('https://boards.greenhouse.io/');
    });

    it('fails closed when neither AllowedHostPatterns, AllowExternalHost, nor AllowAnyPublicExternalHost is set', async () => {
        const policy = new ExternalDestinationPolicy({ UrlValidator: mockPublicValidator });
        const decision = await policy.EvaluateTransition('https://org.test/careers', 'https://boards.greenhouse.io/acme', {
            SeedURL: 'https://org.test/',
            RootURL: 'https://org.test/',
            CurrentExternalHops: 0,
            NextExternalHops: 1,
            TransitionKind: 'link',
            AdmittedExternalOrigins: [],
        });
        expect(decision.Allowed).toBe(false);
    });

    it('invokes DNS/SSRF validator and rejects hosts resolving to private addresses (DNS rebinding guard)', async () => {
        const policy = new ExternalDestinationPolicy({
            AllowedHostPatterns: ['*.example.test'],
            UrlValidator: mockPublicValidator,
        });
        const decision = await policy.EvaluateTransition('https://org.test/', 'https://rebind.example.test/jobs', {
            SeedURL: 'https://org.test/',
            RootURL: 'https://org.test/',
            CurrentExternalHops: 0,
            NextExternalHops: 1,
            TransitionKind: 'link',
            AdmittedExternalOrigins: [],
        });
        expect(decision.Allowed).toBe(false);
        expect(decision.Reason).toMatch(/private or reserved/i);
    });
});

describe('WebsiteCrawl — bounded single-hop external destination crawling', () => {
    it('follows 1 off-site hop to an allowlisted portal, stays within the tenant prefix, and blocks sibling tenants and 2nd hops', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="/careers">Careers</a><a href="https://unlisted.test/ad">Ad</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://org.test/careers': {
                Html: '<a href="https://boards.greenhouse.io/acme">View Openings</a><a href="http://169.254.169.254/latest/meta-data/">IMDS</a>',
                FinalURL: 'https://org.test/careers',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme': {
                Html: [
                    '<a href="/acme/jobs/101">Engineer</a>',
                    '<a href="/other-tenant/jobs/999">Other Company Job</a>',
                    '<a href="https://jobs.lever.co/acme">Second Hop Portal</a>',
                ].join(''),
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/101': {
                Html: '<h1>Engineer</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/101',
                Status: 200,
            },
            'https://boards.greenhouse.io/other-tenant/jobs/999': {
                Html: '<h1>Sibling Tenant</h1>',
                FinalURL: 'https://boards.greenhouse.io/other-tenant/jobs/999',
                Status: 200,
            },
            'https://jobs.lever.co/acme': {
                Html: '<h1>Second Hop</h1>',
                FinalURL: 'https://jobs.lever.co/acme',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async (url) => {
                if (url === 'https://boards.greenhouse.io/robots.txt') {
                    return 'User-agent: *\nAllow: /acme/\nDisallow: /acme/private/\n';
                }
                return null;
            },
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    ExternalDestination: {
                        MaxExternalHops: 1,
                        MaxExternalHosts: 1,
                        AllowedHostPatterns: ['boards.greenhouse.io', 'jobs.lever.co'],
                        UrlValidator: mockPublicValidator,
                    },
                }),
                fetchers,
            ),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://org.test/careers',
            'https://boards.greenhouse.io/acme',
            'https://boards.greenhouse.io/acme/jobs/101',
        ]);
        expect(reads).not.toContain('https://unlisted.test/ad');
        expect(reads).not.toContain('http://169.254.169.254/latest/meta-data/');
        expect(reads).not.toContain('https://boards.greenhouse.io/other-tenant/jobs/999');
        expect(reads).not.toContain('https://jobs.lever.co/acme');
    });

    it('allows a single off-site HTTP redirect from root to an allowlisted portal, but blocks a 2nd-hop redirect chain or SSRF redirect', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="/go-careers">Careers</a><a href="/go-ssrf">Bad</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            // Root -> 1st external hop redirect (allowed!)
            'https://org.test/go-careers': {
                Html: '<a href="/acme/jobs/1">Role 1</a><a href="/acme/bounce">Bounce</a>',
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            // Root -> redirect to private IP (BLOCKED!)
            'https://org.test/go-ssrf': {
                Html: 'secret metadata',
                FinalURL: 'http://169.254.169.254/latest/meta-data/',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Role 1</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            // 1st external host -> redirect to 2nd external host (hop 2: BLOCKED!)
            'https://boards.greenhouse.io/acme/bounce': {
                Html: '<a href="https://jobs.lever.co/acme/secret">Hidden</a>',
                FinalURL: 'https://jobs.lever.co/acme',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    ExternalDestination: {
                        MaxExternalHops: 1,
                        MaxExternalHosts: 2,
                        AllowedHostPatterns: ['boards.greenhouse.io', 'jobs.lever.co'],
                        UrlValidator: mockPublicValidator,
                    },
                }),
                fetchers,
            ),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://boards.greenhouse.io/acme',
            'https://boards.greenhouse.io/acme/jobs/1',
        ]);
        expect(found).not.toContain('http://169.254.169.254/latest/meta-data/');
        expect(found).not.toContain('https://jobs.lever.co/acme');
        expect(reads).not.toContain('https://jobs.lever.co/acme/secret');
    });

    it('discovers embedded external portals via <iframe src> when IncludeIframeSources is true and honors AllowExternalHost predicate', async () => {
        const predicate = vi.fn((_from: string, to: string) => to.includes('/acme'));
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<iframe title="Open Positions" src="https://acme.bamboohr.com/careers/list"></iframe><iframe src="https://other.bamboohr.com/careers"></iframe>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://acme.bamboohr.com/careers/list': {
                Html: '<a href="/careers/list/42">Director of IT</a>',
                FinalURL: 'https://acme.bamboohr.com/careers/list',
                Status: 200,
            },
            'https://acme.bamboohr.com/careers/list/42': {
                Html: '<h1>Director of IT</h1>',
                FinalURL: 'https://acme.bamboohr.com/careers/list/42',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => site[url] ?? { Html: '', FinalURL: url, Status: 404 },
            Text: async () => null,
        };

        const { found } = await drain(
            new WebsiteCrawl(
                makeOptions({
                    ExternalDestination: {
                        MaxExternalHops: 1,
                        AllowedHostPatterns: ['*.bamboohr.com'],
                        AllowExternalHost: predicate,
                        IncludeIframeSources: true,
                        UrlValidator: mockPublicValidator,
                    },
                }),
                fetchers,
            ),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://acme.bamboohr.com/careers/list',
            'https://acme.bamboohr.com/careers/list/42',
        ]);
        expect(predicate).toHaveBeenCalled();
    });

    it('preserves external hop counts and admitted host limits across resume tokens (no hop reset after resume)', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="https://boards.greenhouse.io/acme">Jobs</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/1">Job 1</a><a href="https://jobs.lever.co/acme">Escape Hop 2</a>',
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Job 1</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            'https://jobs.lever.co/acme': {
                Html: '<h1>Should never be crawled</h1>',
                FinalURL: 'https://jobs.lever.co/acme',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };
        const extOpts = {
            MaxExternalHops: 1,
            MaxExternalHosts: 2,
            AllowedHostPatterns: ['boards.greenhouse.io', 'jobs.lever.co'],
            UrlValidator: mockPublicValidator,
        };

        const found: string[] = [];
        let token: string | undefined | null = null;
        for (let step = 0; step < 10; step++) {
            const part = await drain(
                new WebsiteCrawl(makeOptions({ Deadline: new Date(0), ExternalDestination: extOpts }), fetchers),
                token,
            );
            found.push(...part.found);
            token = part.token;
            if (!token) {
                break;
            }
        }

        expect(found).toEqual([
            'https://org.test/',
            'https://boards.greenhouse.io/acme',
            'https://boards.greenhouse.io/acme/jobs/1',
        ]);
        expect(reads).not.toContain('https://jobs.lever.co/acme');
    });

    it('CreateSingleOrgExternalDestinationOptions defaults to bounded single-org public ATS crawling and preserves fail-closed empty allowlists', async () => {
        const defaultOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });
        expect(defaultOpts.MaxExternalHops).toBe(1);
        expect(defaultOpts.MaxExternalHosts).toBe(1);
        expect(defaultOpts.MaxExternalRoots).toBe(1);
        expect(defaultOpts.ScopeToLandingPathPrefix).toBe(true);
        expect(defaultOpts.RequireNonRootPathOnExactHosts).toBe(true);
        expect(defaultOpts.IncludeIframeSources).toBe(true);
        expect(defaultOpts.EnforceSSRFGuard).toBe(true);
        expect(defaultOpts.AllowedHostPatterns).toEqual(COMMON_PUBLIC_ATS_HOST_PATTERNS);

        const defaultPolicy = new ExternalDestinationPolicy(defaultOpts);
        const allowedGreenhouse = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://boards.greenhouse.io/org-acme',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(allowedGreenhouse.Allowed).toBe(true);
        expect(allowedGreenhouse.ExternalRootURL).toBe('https://boards.greenhouse.io/org-acme');

        const allowedWorkday = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://orgacme.wd5.myworkdayjobs.com/External_Careers',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(allowedWorkday.Allowed).toBe(true);
        expect(allowedWorkday.ExternalRootURL).toBe('https://orgacme.wd5.myworkdayjobs.com/');

        // F-5: JazzHR public boards live on *.applytojob.com and subdomain hosts scope to origin '/'.
        const allowedJazzHR = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://orgacme.applytojob.com/apply',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(allowedJazzHR.Allowed).toBe(true);
        expect(allowedJazzHR.ExternalRootURL).toBe('https://orgacme.applytojob.com/');

        // Jobvite fixed prefix '/careers' requires a tenant slug as second segment; bare '/careers' is rejected.
        const rejectedBareJobvite = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://jobs.jobvite.com/careers',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedBareJobvite.Allowed).toBe(false);

        const allowedJobvite = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://jobs.jobvite.com/careers/acme/job/42',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(allowedJobvite.Allowed).toBe(true);
        expect(allowedJobvite.ExternalRootURL).toBe('https://jobs.jobvite.com/careers/acme');

        const allowedSubdomainRoot = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://orgacme.bamboohr.com/',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(allowedSubdomainRoot.Allowed).toBe(true);
        expect(allowedSubdomainRoot.ExternalRootURL).toBe('https://orgacme.bamboohr.com/');

        // F-1(b): Bare shared path-tenant hosts without a tenant path prefix MUST be rejected.
        const rejectedBareSharedHost = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://jobs.lever.co/',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedBareSharedHost.Allowed).toBe(false);

        // F-2(a): Query-string multi-tenant portals (e.g. Paycom ?clientkey=) are excluded from default allowlist.
        const rejectedPaycom = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://www.paycomonline.net/v4/ats/web.php/jobs?clientkey=ACME',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedPaycom.Allowed).toBe(false);

        // F-2(b): Greenhouse /embed/job_board without valid ?for= tenant is rejected.
        const rejectedBareGhEmbed = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://boards.greenhouse.io/embed/job_board',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'iframe',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedBareGhEmbed.Allowed).toBe(false);

        const rejectedUnlisted = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://evil-greenhouse.io/org-acme',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedUnlisted.Allowed).toBe(false);

        // Explicit empty allowlist MUST fail closed rather than silently falling back to defaults.
        const emptyPolicy = new ExternalDestinationPolicy(
            CreateSingleOrgExternalDestinationOptions([], { UrlValidator: mockPublicValidator }),
        );
        const rejectedWhenEmpty = await emptyPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://boards.greenhouse.io/org-acme',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(rejectedWhenEmpty.Allowed).toBe(false);
    });

    it('F-1 & F-7 regression: MaxExternalRoots: 1 persists across resume tokens when a second page links a sibling tenant', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html:
                    '<a href="https://boards.greenhouse.io/acme">Our Jobs</a>' +
                    '<a href="/about">About Partners</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://org.test/about': {
                Html: '<a href="https://boards.greenhouse.io/partner">Partner Org Jobs</a>',
                FinalURL: 'https://org.test/about',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/1">Acme Job 1</a>',
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Acme Job 1</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            'https://boards.greenhouse.io/partner': {
                Html: '<a href="/partner/jobs/9">Partner Job 9</a>',
                FinalURL: 'https://boards.greenhouse.io/partner',
                Status: 200,
            },
            'https://boards.greenhouse.io/partner/jobs/9': {
                Html: '<h1>Should never be crawled</h1>',
                FinalURL: 'https://boards.greenhouse.io/partner/jobs/9',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, {
            UrlValidator: mockPublicValidator,
        });

        const found: string[] = [];
        let token: string | undefined | null = null;
        let resumeCount = 0;
        for (let step = 0; step < 12; step++) {
            const part = await drain(
                new WebsiteCrawl(makeOptions({ Deadline: new Date(0), ExternalDestination: extOpts }), fetchers),
                token,
            );
            found.push(...part.found);
            token = part.token;
            if (!token) {
                break;
            }
            resumeCount++;
        }

        expect(resumeCount).toBeGreaterThanOrEqual(2);
        expect(found).toContain('https://org.test/');
        expect(found).toContain('https://org.test/about');
        expect(found).toContain('https://boards.greenhouse.io/acme');
        expect(found).toContain('https://boards.greenhouse.io/acme/jobs/1');
        expect(reads).not.toContain('https://boards.greenhouse.io/partner');
        expect(reads).not.toContain('https://boards.greenhouse.io/partner/jobs/9');
    });

    it('F-6 regression: landing on a deep job posting first still crawls sibling postings and board root for the same tenant while blocking other tenants', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html:
                    '<a href="https://boards.greenhouse.io/acme/jobs/1">Featured Role</a>' +
                    '<a href="https://boards.greenhouse.io/acme/jobs/2">Second Role</a>' +
                    '<a href="https://boards.greenhouse.io/acme">View All Jobs</a>' +
                    '<a href="https://boards.greenhouse.io/partner/jobs/9">Partner Role</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Featured Role</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/2': {
                Html: '<h1>Second Role</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/2',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/3">Third Role</a>',
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/3': {
                Html: '<h1>Third Role</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/3',
                Status: 200,
            },
            'https://boards.greenhouse.io/partner/jobs/9': {
                Html: '<h1>Should never be crawled</h1>',
                FinalURL: 'https://boards.greenhouse.io/partner/jobs/9',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, {
            UrlValidator: mockPublicValidator,
        });

        const { found } = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), fetchers),
        );

        expect(found).toContain('https://boards.greenhouse.io/acme/jobs/1');
        expect(found).toContain('https://boards.greenhouse.io/acme/jobs/2');
        expect(found).toContain('https://boards.greenhouse.io/acme');
        expect(found).toContain('https://boards.greenhouse.io/acme/jobs/3');
        expect(reads).not.toContain('https://boards.greenhouse.io/partner/jobs/9');
    });

    it('F-6 regression: subdomain-tenant host landing on a search path can follow job postings under sibling paths on the same subdomain', async () => {
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="https://careers-acme.icims.com/jobs/search">Careers</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://careers-acme.icims.com/jobs/search': {
                Html: '<a href="/jobs/1234/ceo/job">Chief Executive Officer</a>',
                FinalURL: 'https://careers-acme.icims.com/jobs/search',
                Status: 200,
            },
            'https://careers-acme.icims.com/jobs/1234/ceo/job': {
                Html: '<h1>Chief Executive Officer</h1>',
                FinalURL: 'https://careers-acme.icims.com/jobs/1234/ceo/job',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => site[url] ?? { Html: '', FinalURL: url, Status: 404 },
            Text: async () => null,
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, {
            UrlValidator: mockPublicValidator,
        });

        const { found } = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), fetchers),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://careers-acme.icims.com/jobs/search',
            'https://careers-acme.icims.com/jobs/1234/ceo/job',
        ]);
    });

    it('F-2 regression: Greenhouse embed iframe normalizes ?for=acme to /acme root, allows /acme/jobs/1, and blocks ?for=other', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<iframe src="https://boards.greenhouse.io/embed/job_board?for=acme"></iframe>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://boards.greenhouse.io/embed/job_board?for=acme': {
                Html:
                    '<a href="https://boards.greenhouse.io/acme/jobs/1">Acme Job 1</a>' +
                    '<a href="https://boards.greenhouse.io/embed/job_board?for=other">Other Tenant Embed</a>',
                FinalURL: 'https://boards.greenhouse.io/embed/job_board?for=acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Acme Job 1</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            'https://boards.greenhouse.io/embed/job_board?for=other': {
                Html: '<h1>Other Tenant</h1>',
                FinalURL: 'https://boards.greenhouse.io/embed/job_board?for=other',
                Status: 200,
            },
        };
        const fetchers: CrawlFetchers = {
            Page: async (url) => {
                reads.push(url);
                return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
            },
            Text: async () => null,
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, {
            UrlValidator: mockPublicValidator,
        });

        const { found } = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), fetchers),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://boards.greenhouse.io/embed/job_board?for=acme',
            'https://boards.greenhouse.io/acme/jobs/1',
        ]);
        expect(reads).not.toContain('https://boards.greenhouse.io/embed/job_board?for=other');
    });

    it('F-8 regression: same-vendor ATS alias redirects (boards.greenhouse.io -> job-boards.greenhouse.io & SmartRecruiters) keep crawling same tenant while blocking other tenants and cross-vendor redirects', async () => {
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });

        // (a) Board-root 301 redirect boards.greenhouse.io/acme -> job-boards.greenhouse.io/acme then crawls /acme/jobs/1
        const boardReads: string[] = [];
        const boardSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="https://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/1">Acme Job 1</a><a href="/partner/jobs/9">Sibling</a>',
                FinalURL: 'https://job-boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://job-boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Acme Job 1</h1>',
                FinalURL: 'https://job-boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
        };
        const boardRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => {
                    boardReads.push(url);
                    return boardSite[url] ?? { Html: '', FinalURL: url, Status: 404 };
                },
                Text: async () => null,
            }),
        );
        expect(boardRes.found).toEqual([
            'https://org.test/',
            'https://boards.greenhouse.io/acme',
            'https://job-boards.greenhouse.io/acme/jobs/1',
        ]);
        expect(boardReads).not.toContain('https://job-boards.greenhouse.io/partner/jobs/9');

        // (b) Redirected /embed/job_board?for=acme iframe -> job-boards.greenhouse.io/embed/job_board?for=acme
        const embedSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<iframe src="https://boards.greenhouse.io/embed/job_board?for=acme"></iframe>', FinalURL: 'https://org.test/', Status: 200 },
            'https://boards.greenhouse.io/embed/job_board?for=acme': {
                Html: '<a href="https://job-boards.greenhouse.io/acme/jobs/2">Acme Job 2</a>',
                FinalURL: 'https://job-boards.greenhouse.io/embed/job_board?for=acme',
                Status: 200,
            },
            'https://job-boards.greenhouse.io/acme/jobs/2': {
                Html: '<h1>Acme Job 2</h1>',
                FinalURL: 'https://job-boards.greenhouse.io/acme/jobs/2',
                Status: 200,
            },
        };
        const embedRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => embedSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(embedRes.found).toEqual([
            'https://org.test/',
            'https://boards.greenhouse.io/embed/job_board?for=acme',
            'https://job-boards.greenhouse.io/acme/jobs/2',
        ]);

        // (c) Alias redirect to a DIFFERENT tenant (/acme -> /other) MUST be blocked
        const otherTenantSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="https://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/other/jobs/1">Other Job</a>',
                FinalURL: 'https://job-boards.greenhouse.io/other',
                Status: 200,
            },
        };
        const otherRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => otherTenantSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(otherRes.found).toEqual(['https://org.test/']);

        // (d) Cross-vendor redirect (Greenhouse -> Lever) MUST still be blocked
        const crossVendorSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="https://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://boards.greenhouse.io/acme': {
                Html: '<h1>Lever</h1>',
                FinalURL: 'https://jobs.lever.co/acme',
                Status: 200,
            },
        };
        const crossRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => crossVendorSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(crossRes.found).toEqual(['https://org.test/']);

        // (e) SmartRecruiters alias redirect (jobs.smartrecruiters.com -> careers.smartrecruiters.com) works for same tenant
        const srSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="https://jobs.smartrecruiters.com/AcmeOrg">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://jobs.smartrecruiters.com/AcmeOrg': {
                Html: '<a href="/AcmeOrg/12345">Role</a>',
                FinalURL: 'https://careers.smartrecruiters.com/AcmeOrg',
                Status: 200,
            },
            'https://careers.smartrecruiters.com/AcmeOrg/12345': {
                Html: '<h1>Role</h1>',
                FinalURL: 'https://careers.smartrecruiters.com/AcmeOrg/12345',
                Status: 200,
            },
        };
        const srRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => srSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(srRes.found).toEqual([
            'https://org.test/',
            'https://jobs.smartrecruiters.com/AcmeOrg',
            'https://careers.smartrecruiters.com/AcmeOrg/12345',
        ]);
    });

    it('F-9, F-10, F-11, F-12 regressions: dedicated exact host override, undefined isolation overrides, wildcard shared host guard, and Workable /j/ short-link rejection', async () => {
        // F-9: dedicated exact host with RequireNonRootPathOnExactHosts: false allows landing at '/'
        const dedicatedPolicy = new ExternalDestinationPolicy(
            CreateSingleOrgExternalDestinationOptions(['careers.acme.test'], {
                RequireNonRootPathOnExactHosts: false,
                UrlValidator: mockPublicValidator,
            }),
        );
        const dedicatedRes = await dedicatedPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://careers.acme.test/',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(dedicatedRes.Allowed).toBe(true);
        expect(dedicatedRes.ExternalRootURL).toBe('https://careers.acme.test/');

        // F-10: explicit undefined overrides do NOT erase isolation defaults; negative MaxExternalRoots fails closed
        const undefOpts = CreateSingleOrgExternalDestinationOptions(undefined, {
            MaxExternalRoots: undefined,
            RequireNonRootPathOnExactHosts: undefined,
            UrlValidator: mockPublicValidator,
        });
        expect(undefOpts.MaxExternalRoots).toBe(1);
        expect(undefOpts.RequireNonRootPathOnExactHosts).toBe(true);
        const negativeRootPolicy = new ExternalDestinationPolicy({
            AllowedHostPatterns: ['boards.greenhouse.io'],
            MaxExternalRoots: -1,
            UrlValidator: mockPublicValidator,
        });
        expect(negativeRootPolicy.MaxExternalRoots).toBe(0);
        const negRes = await negativeRootPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://boards.greenhouse.io/acme',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
                AdmittedExternalRoots: [],
            },
        );
        expect(negRes.Allowed).toBe(false);

        // F-11: wildcard pattern covering a known shared path-tenant host (*.greenhouse.io) still scopes to /<tenant>
        const wildcardGhPolicy = new ExternalDestinationPolicy(
            CreateSingleOrgExternalDestinationOptions(['*.greenhouse.io'], { UrlValidator: mockPublicValidator }),
        );
        const wildcardGhRes = await wildcardGhPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://boards.greenhouse.io/acme/jobs/1',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(wildcardGhRes.Allowed).toBe(true);
        expect(wildcardGhRes.ExternalRootURL).toBe('https://boards.greenhouse.io/acme');

        // F-12: Workable tenant-less /j/<code> short link is rejected rather than consuming root slot '/j'
        const defaultPolicy = new ExternalDestinationPolicy(
            CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator }),
        );
        const workableShort = await defaultPolicy.EvaluateTransition(
            'https://org.test/careers',
            'https://apply.workable.com/j/ABC12345',
            {
                SeedURL: 'https://org.test/careers',
                RootURL: 'https://org.test/',
                CurrentExternalHops: 0,
                NextExternalHops: 1,
                TransitionKind: 'link',
                AdmittedExternalOrigins: [],
            },
        );
        expect(workableShort.Allowed).toBe(false);
    });

    it('F-13 regression: SmartRecruiters board linking absolutely to alias host jobs.smartrecruiters.com crawls same tenant and blocks sibling tenants', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html: '<a href="https://careers.smartrecruiters.com/AcmeOrg">Careers</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://careers.smartrecruiters.com/AcmeOrg': {
                Html:
                    '<a href="https://jobs.smartrecruiters.com/AcmeOrg/123-director-role">Director</a>' +
                    '<a href="https://jobs.smartrecruiters.com/OtherOrg/9">Sibling Org</a>',
                FinalURL: 'https://careers.smartrecruiters.com/AcmeOrg',
                Status: 200,
            },
            'https://jobs.smartrecruiters.com/AcmeOrg/123-director-role': {
                Html: '<h1>Director</h1>',
                FinalURL: 'https://jobs.smartrecruiters.com/AcmeOrg/123-director-role',
                Status: 200,
            },
            'https://jobs.smartrecruiters.com/OtherOrg/9': {
                Html: '<h1>Should never be crawled</h1>',
                FinalURL: 'https://jobs.smartrecruiters.com/OtherOrg/9',
                Status: 200,
            },
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });
        const { found } = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => {
                    reads.push(url);
                    return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
                },
                Text: async () => null,
            }),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://careers.smartrecruiters.com/AcmeOrg',
            'https://jobs.smartrecruiters.com/AcmeOrg/123-director-role',
        ]);
        expect(reads).not.toContain('https://jobs.smartrecruiters.com/OtherOrg/9');
    });

    it('F-14 regression: featured-job-first alias redirect still admits board link on /careers (including across resume) while blocking partner tenant', async () => {
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html:
                    '<a href="https://boards.greenhouse.io/acme/jobs/1">Featured Job</a>' +
                    '<a href="/careers">All Careers</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Featured Job</h1>',
                FinalURL: 'https://job-boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
            'https://org.test/careers': {
                Html:
                    '<a href="https://boards.greenhouse.io/acme">All Acme Jobs</a>' +
                    '<a href="https://boards.greenhouse.io/partner">Partner Board</a>',
                FinalURL: 'https://org.test/careers',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/2">Job 2</a>',
                FinalURL: 'https://job-boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://job-boards.greenhouse.io/acme/jobs/2': {
                Html: '<h1>Job 2</h1>',
                FinalURL: 'https://job-boards.greenhouse.io/acme/jobs/2',
                Status: 200,
            },
            'https://boards.greenhouse.io/partner': {
                Html: '<h1>Should never be crawled</h1>',
                FinalURL: 'https://job-boards.greenhouse.io/partner',
                Status: 200,
            },
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });

        // (1) Single continuous crawl
        const readsSingle: string[] = [];
        const singleRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => {
                    readsSingle.push(url);
                    return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
                },
                Text: async () => null,
            }),
        );
        expect(singleRes.found).toContain('https://boards.greenhouse.io/acme/jobs/1');
        expect(singleRes.found).toContain('https://boards.greenhouse.io/acme');
        expect(singleRes.found).toContain('https://job-boards.greenhouse.io/acme/jobs/2');
        expect(readsSingle).not.toContain('https://boards.greenhouse.io/partner');

        // (2) Resumed across resume tokens (Deadline = epoch 0)
        const readsResumed: string[] = [];
        const foundResumed: string[] = [];
        let token: string | undefined | null = null;
        let resumeCount = 0;
        for (let step = 0; step < 15; step++) {
            const part = await drain(
                new WebsiteCrawl(makeOptions({ Deadline: new Date(0), ExternalDestination: extOpts }), {
                    Page: async (url) => {
                        readsResumed.push(url);
                        return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
                    },
                    Text: async () => null,
                }),
                token,
            );
            foundResumed.push(...part.found);
            token = part.token;
            if (!token) {
                break;
            }
            resumeCount++;
        }
        expect(resumeCount).toBeGreaterThanOrEqual(2);
        expect(foundResumed).toContain('https://boards.greenhouse.io/acme/jobs/1');
        expect(foundResumed).toContain('https://boards.greenhouse.io/acme');
        expect(foundResumed).toContain('https://job-boards.greenhouse.io/acme/jobs/2');
        expect(readsResumed).not.toContain('https://boards.greenhouse.io/partner');
    });

    it('F-15 regression: reserved vendor subdomain (www.bamboohr.com) is rejected before consuming slots so the real org tenant board is crawled', async () => {
        const reads: string[] = [];
        const site: Record<string, CrawlPage> = {
            'https://org.test/': {
                Html:
                    '<a href="https://www.bamboohr.com/">Powered by BambooHR</a>' +
                    '<a href="https://acme.bamboohr.com/careers">Open Positions</a>',
                FinalURL: 'https://org.test/',
                Status: 200,
            },
            'https://www.bamboohr.com/': {
                Html: '<a href="/pricing">Pricing</a>',
                FinalURL: 'https://www.bamboohr.com/',
                Status: 200,
            },
            'https://acme.bamboohr.com/careers': {
                Html: '<a href="/careers/42">Executive Director</a>',
                FinalURL: 'https://acme.bamboohr.com/careers',
                Status: 200,
            },
            'https://acme.bamboohr.com/careers/42': {
                Html: '<h1>Executive Director</h1>',
                FinalURL: 'https://acme.bamboohr.com/careers/42',
                Status: 200,
            },
        };
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });
        const { found } = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => {
                    reads.push(url);
                    return site[url] ?? { Html: '', FinalURL: url, Status: 404 };
                },
                Text: async () => null,
            }),
        );

        expect(found).toEqual([
            'https://org.test/',
            'https://acme.bamboohr.com/careers',
            'https://acme.bamboohr.com/careers/42',
        ]);
        expect(reads).not.toContain('https://www.bamboohr.com/');
        expect(reads).not.toContain('https://www.bamboohr.com/pricing');
    });

    it('F-16 regression: same-host http->https upgrades crawl same tenant on shared and subdomain ATS hosts while blocking cross-tenant upgrades and https->http downgrades', async () => {
        const extOpts = CreateSingleOrgExternalDestinationOptions(undefined, { UrlValidator: mockPublicValidator });

        // (a) Shared host http://boards.greenhouse.io/acme -> https://boards.greenhouse.io/acme -> /acme/jobs/1
        const ghSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="http://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'http://boards.greenhouse.io/acme': {
                Html: '<a href="/acme/jobs/1">Job 1</a>',
                FinalURL: 'https://boards.greenhouse.io/acme',
                Status: 200,
            },
            'https://boards.greenhouse.io/acme/jobs/1': {
                Html: '<h1>Job 1</h1>',
                FinalURL: 'https://boards.greenhouse.io/acme/jobs/1',
                Status: 200,
            },
        };
        const ghRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => ghSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(ghRes.found).toEqual([
            'https://org.test/',
            'http://boards.greenhouse.io/acme',
            'https://boards.greenhouse.io/acme/jobs/1',
        ]);

        // (b) Subdomain-tenant host http://acme.bamboohr.com/careers -> https://acme.bamboohr.com/careers -> /careers/42
        const bambooSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="http://acme.bamboohr.com/careers">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'http://acme.bamboohr.com/careers': {
                Html: '<a href="/careers/42">Job 42</a>',
                FinalURL: 'https://acme.bamboohr.com/careers',
                Status: 200,
            },
            'https://acme.bamboohr.com/careers/42': {
                Html: '<h1>Job 42</h1>',
                FinalURL: 'https://acme.bamboohr.com/careers/42',
                Status: 200,
            },
        };
        const bambooRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => bambooSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(bambooRes.found).toEqual([
            'https://org.test/',
            'http://acme.bamboohr.com/careers',
            'https://acme.bamboohr.com/careers/42',
        ]);

        // (c) Upgrade redirect to a DIFFERENT tenant (/acme -> /other) stays blocked
        const crossTenantSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="http://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'http://boards.greenhouse.io/acme': {
                Html: '<h1>Other Tenant</h1>',
                FinalURL: 'https://boards.greenhouse.io/other',
                Status: 200,
            },
        };
        const crossTenantRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => crossTenantSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(crossTenantRes.found).toEqual(['https://org.test/']);

        // (d) https -> http downgrade MUST remain blocked
        const downgradeSite: Record<string, CrawlPage> = {
            'https://org.test/': { Html: '<a href="https://boards.greenhouse.io/acme">Jobs</a>', FinalURL: 'https://org.test/', Status: 200 },
            'https://boards.greenhouse.io/acme': {
                Html: '<h1>Insecure</h1>',
                FinalURL: 'http://boards.greenhouse.io/acme',
                Status: 200,
            },
        };
        const downgradeRes = await drain(
            new WebsiteCrawl(makeOptions({ ExternalDestination: extOpts }), {
                Page: async (url) => downgradeSite[url] ?? { Html: '', FinalURL: url, Status: 404 },
                Text: async () => null,
            }),
        );
        expect(downgradeRes.found).toEqual(['https://org.test/']);
    });
});
