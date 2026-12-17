/**
 * Unit tests for {@link PublicEdgeGuard}, {@link PublicClientIdentityResolver}, and
 * {@link PublicEndpointResolver}:
 * - Fail-closed CORS when AllowAnyOrigin=false & AllowedOrigins=[]
 * - Never emits Access-Control-Allow-Credentials: true with AllowAnyOrigin=true
 * - Content-Security-Policy: frame-ancestors generation from AllowedFrameDomains ('none' when empty)
 * - Trusted proxy IP & Cloudflare geo extraction and spoofed-header rejection
 * - Cached PublicEndpointResolver lookup & invalidation
 * - Express middleware HTTP status codes (204, 403, 413, 429)
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    BuildFrameAncestorsCsp,
    InMemoryPublicRateLimiter,
    IsValidPublicEndpointKey,
    ParseEndpointFrameDomains,
    ParsePublicEndpointRecord,
    PublicClientIdentityResolver,
    PublicEdgeGuard,
    PublicEndpointLookupError,
    PublicEndpointResolver,
    SanitizeFrameAncestorToken,
    type PublicEndpointRowProjection,
    type PublicHttpRequestLike,
    type ResolvedPublicEndpoint,
} from '../../publicEdge/index.js';

function makeEndpoint(overrides: Partial<ResolvedPublicEndpoint> = {}): ResolvedPublicEndpoint {
    return {
        ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        PublicKey: 'pk_live_form_001',
        Slug: 'contact-us',
        ResourceType: 'Form',
        ResourceTypeDetails: null,
        ResourceEntityID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
        ResourceRecordID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
        Status: 'Active',
        AllowAnyOrigin: false,
        AllowedOrigins: ['https://app.example.com'],
        AllowedFrameDomains: ['https://partner.example.com'],
        RequireTurnstile: false,
        Configuration: {
            RateLimit: { MaxRequests: 5, WindowMs: 60_000 },
            AllowTracking: true,
        },
        ...overrides,
    };
}

function makeReq(overrides: Partial<PublicHttpRequestLike> = {}): PublicHttpRequestLike {
    return {
        method: 'POST',
        path: '/api/public/forms/pk_live_form_001/submit',
        headers: {
            origin: 'https://app.example.com',
            'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X) AppleWebKit/537.36 Chrome/120.0.0.0',
        },
        socket: { remoteAddress: '198.51.100.42' },
        body: { name: 'Alice' },
        query: {},
        ...overrides,
    };
}

describe('PublicClientIdentityResolver', () => {
    it('ignores spoofed X-Forwarded-For and CF-Connecting-IP when peer is untrusted', () => {
        const resolver = new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8'],
            TrustedProxyCount: 0,
        });

        const identity = resolver.Resolve({
            headers: {
                'x-forwarded-for': '8.8.8.8, 1.1.1.1',
                'cf-connecting-ip': '9.9.9.9',
                'cf-ipcountry': 'DE',
            },
            socket: { remoteAddress: '203.0.113.99' },
        });

        expect(identity.ClientIp).toBe('203.0.113.99');
        expect(identity.ResolvedFromProxy).toBe(false);
        expect(identity.CountryCode).toBeUndefined();
    });

    it('resolves real client IP from right-to-left X-Forwarded-For and Cloudflare geo headers when peer is in TrustedProxyCIDRs', () => {
        const resolver = new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8', '172.16.0.0/12'],
            TrustedProxyCount: 1,
            TrustCloudflareHeaders: true,
        });

        const identity = resolver.Resolve({
            headers: {
                // Spoofed leftmost header appended before CDN/ALB, followed by real client and internal proxy
                'x-forwarded-for': '6.6.6.6, 198.51.100.77, 10.1.2.3',
                'cf-ipcountry': 'US',
                'x-vercel-ip-country-region': 'California',
                'cloudfront-viewer-city': 'San Francisco',
                'user-agent': 'Mozilla/5.0',
            },
            socket: { remoteAddress: '10.1.2.99' },
        });

        expect(identity.ResolvedFromProxy).toBe(true);
        expect(identity.TrustedProxyHops).toBeGreaterThanOrEqual(2);
        expect(identity.ClientIp).toBe('198.51.100.77');
        expect(identity.CountryCode).toBe('US');
        expect(identity.Region).toBe('California');
        expect(identity.City).toBe('San Francisco');
    });

    it('Finding 1: ignores spoofed CF-Connecting-IP by default behind a reverse proxy and honors it only with explicit TrustCloudflareHeaders opt-in', () => {
        const defaultResolver = new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8'],
        });
        const spoofedReq: PublicHttpRequestLike = {
            headers: {
                'cf-connecting-ip': '9.9.9.9',
                'x-forwarded-for': '198.51.100.77, 10.1.2.3',
            },
            socket: { remoteAddress: '10.1.2.99' },
        };

        const defaultIdentity = defaultResolver.Resolve(spoofedReq);
        expect(defaultIdentity.ClientIp).toBe('198.51.100.77');
        expect(defaultIdentity.ResolvedFromProxy).toBe(true);

        const cloudflareResolver = new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8'],
            TrustCloudflareHeaders: true,
        });
        const cfIdentity = cloudflareResolver.Resolve(spoofedReq);
        expect(cfIdentity.ClientIp).toBe('9.9.9.9');
        expect(cfIdentity.ResolvedFromProxy).toBe(true);
    });

    it('ignores spoofed CF-IPCountry when TrustCloudflareHeaders is false so CloudFront/Vercel geo headers remain authoritative', () => {
        const nonCloudflareResolver = new PublicClientIdentityResolver({
            TrustedProxyCIDRs: ['10.0.0.0/8'],
            TrustCloudflareHeaders: false,
        });
        const identity = nonCloudflareResolver.Resolve({
            headers: {
                'cf-ipcountry': 'US',
                'cloudfront-viewer-country': 'DE',
            },
            socket: { remoteAddress: '10.1.2.99' },
        });
        expect(identity.CountryCode).toBe('DE');
    });

    it('extracts allowlisted UTMs, click IDs, cookies, and hidden fields into PublicTrackingContext', () => {
        const resolver = new PublicClientIdentityResolver();
        const req = makeReq({
            headers: {
                referer: 'https://google.com/search?q=memberjunction',
                cookie: 'mj_visitor_key=vid_abc123; session=secret',
            },
            query: {
                utm_source: 'newsletter',
                utm_campaign: 'spring_launch',
                gclid: 'EAIaIQobChMI',
                evil_param: 'dropped',
                src_tag: 'hero_cta',
            },
        });
        const identity = resolver.Resolve(req);

        const tracking = resolver.ExtractTrackingContext(
            req,
            { CookieCaptureAllowlist: ['mj_visitor_key'], HiddenFieldAllowlist: ['src_tag'] },
            'pk_1',
            identity,
        );
        expect(tracking.VisitorKey).toBe('vid_abc123');
        expect(tracking.UtmSource).toBe('newsletter');
        expect(tracking.UtmCampaign).toBe('spring_launch');
        expect(tracking.ClickIds).toEqual({ gclid: 'EAIaIQobChMI' });
        expect(tracking.CapturedCookies).toEqual({ mj_visitor_key: 'vid_abc123' });
        expect(tracking.HiddenFields).toEqual({ src_tag: 'hero_cta' });
        expect(tracking.Referrer).toBe('https://google.com/search?q=memberjunction');

        const trackingStrict = resolver.ExtractTrackingContext(req, {}, 'pk_1', identity);
        expect(trackingStrict.CapturedCookies).toBeUndefined();
        expect(trackingStrict.HiddenFields).toBeUndefined();
    });
});

describe('PublicEndpointResolver', () => {
    it('normalizes SQL/PG row booleans, strips wildcards when AllowAnyOrigin=false, and caches results until invalidated', async () => {
        const row: PublicEndpointRowProjection = {
            ID: '11111111-1111-1111-1111-111111111111',
            PublicKey: 'pk_live_abc',
            Slug: 'landing',
            ResourceType: 'LandingPage',
            ResourceTypeDetails: null,
            ResourceEntityID: '22222222-2222-2222-2222-222222222222',
            ResourceRecordID: '33333333-3333-3333-3333-333333333333',
            Status: 'Active',
            AllowAnyOrigin: 0,
            AllowedOrigins: '["*", "https://Form.Example.com/", "https://portal.example.org"]',
            AllowedFrameDomains: '["https://Partner.Example.org", "javascript:alert(1)", "\'self\'"]',
            RequireTurnstile: 1,
            Configuration: JSON.stringify({ MaxBodyBytes: 16384 }),
        };

        const parsed = ParsePublicEndpointRecord(row);
        expect(parsed.AllowAnyOrigin).toBe(false);
        expect(parsed.RequireTurnstile).toBe(true);
        expect(parsed.AllowedOrigins).toEqual(['https://form.example.com', 'https://portal.example.org']);
        expect(parsed.AllowedFrameDomains).toEqual(['https://partner.example.org', "'self'"]);

        let loadCount = 0;
        const resolver = new PublicEndpointResolver({
            CacheTtlMs: 30_000,
            LoadByPublicKey: async (key) => {
                loadCount++;
                return key === 'pk_live_abc' ? row : null;
            },
        });

        const first = await resolver.ResolveByPublicKey('pk_live_abc');
        const second = await resolver.ResolveByPublicKey('pk_live_abc');
        expect(first?.PublicKey).toBe('pk_live_abc');
        expect(second?.PublicKey).toBe('pk_live_abc');
        expect(loadCount).toBe(1);

        resolver.InvalidateCache('pk_live_abc');
        await resolver.ResolveByPublicKey('pk_live_abc');
        expect(loadCount).toBe(2);
    });

    it('Finding 2: pre-validates publicKey before DB calls, bounds negative cache without evicting positive entries, and never caches transient DB errors', async () => {
        const validRow: PublicEndpointRowProjection = {
            ID: '11111111-1111-1111-1111-111111111111',
            PublicKey: 'pk_live_valid',
            Slug: 'valid',
            ResourceType: 'Form',
            ResourceTypeDetails: null,
            ResourceEntityID: '22222222-2222-2222-2222-222222222222',
            ResourceRecordID: '33333333-3333-3333-3333-333333333333',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: '["https://app.example.com"]',
            AllowedFrameDomains: '[]',
            RequireTurnstile: false,
            Configuration: '{}',
        };

        let loadCalls = 0;
        let simulateDbOutage = false;
        const resolver = new PublicEndpointResolver({
            CacheTtlMs: 30_000,
            MaxCacheEntries: 10,
            MaxNegativeCacheEntries: 3,
            LoadByPublicKey: async (key) => {
                loadCalls++;
                if (simulateDbOutage) {
                    throw new PublicEndpointLookupError('Simulated DB blip');
                }
                return key === 'pk_live_valid' ? validRow : null;
            },
        });

        // Pre-validation rejects oversized (>100 chars) and control-char/whitespace keys BEFORE hitting loader
        expect(IsValidPublicEndpointKey('a'.repeat(101))).toBe(false);
        expect(IsValidPublicEndpointKey('pk_live_\nnewline')).toBe(false);
        expect(IsValidPublicEndpointKey('pk_live_\x00null')).toBe(false);
        expect(await resolver.ResolveByPublicKey('a'.repeat(101))).toBeNull();
        expect(await resolver.ResolveByPublicKey('pk_live_\r\ninject')).toBeNull();
        expect(loadCalls).toBe(0);

        // Positive cache entry survives negative-cache flood
        const positive = await resolver.ResolveByPublicKey('pk_live_valid');
        expect(positive?.PublicKey).toBe('pk_live_valid');
        expect(resolver.CacheSize).toBeGreaterThanOrEqual(1);

        // Flooding 20 nonexistent keys never exceeds MaxNegativeCacheEntries (3)
        for (let i = 0; i < 20; i++) {
            expect(await resolver.ResolveByPublicKey(`pk_missing_${i}`)).toBeNull();
        }
        expect(resolver.NegativeCacheSize).toBeLessThanOrEqual(3);

        // Positive entry is still cached (zero extra DB calls)
        const callsBeforePosCheck = loadCalls;
        expect((await resolver.ResolveByPublicKey('pk_live_valid'))?.PublicKey).toBe('pk_live_valid');
        expect(loadCalls).toBe(callsBeforePosCheck);

        // Transient DB failure throws and is NEVER cached as null
        resolver.InvalidateCache('pk_live_valid');
        simulateDbOutage = true;
        await expect(resolver.ResolveByPublicKey('pk_live_valid')).rejects.toThrow(PublicEndpointLookupError);
        expect(resolver.NegativeCacheSize).toBeLessThanOrEqual(3);

        // Guard translates transient lookup error into 503 (never cached 404)
        const outageGuard = new PublicEdgeGuard({ EndpointResolver: resolver });
        const outageRes = await outageGuard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://app.example.com', 'x-mj-public-key': 'pk_live_valid' } }),
        );
        expect(outageRes.Allowed).toBe(false);
        expect(outageRes.StatusCode).toBe(503);
        expect(outageRes.ErrorCode).toBe('endpoint_lookup_unavailable');

        // Immediately after DB recovers, lookup succeeds (was not negative-cached)
        simulateDbOutage = false;
        const recovered = await resolver.ResolveByPublicKey('pk_live_valid');
        expect(recovered?.PublicKey).toBe('pk_live_valid');
    });

    it('Finding 4: rejects CSP frame-ancestors wildcard bypasses and enforces strict none precedence', () => {
        // Reject wildcard hosts, wildcard ports, single-label wildcards, and multi-wildcards
        expect(SanitizeFrameAncestorToken('*')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://*')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://*:*')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://*:443')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://example.com:*')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://*.com')).toBeNull();
        expect(SanitizeFrameAncestorToken('https://*.*.example.com')).toBeNull();
        expect(SanitizeFrameAncestorToken('http://*.org')).toBeNull();
        expect(SanitizeFrameAncestorToken('*.com')).toBeNull();
        expect(SanitizeFrameAncestorToken('*.*.example.com')).toBeNull();
        expect(SanitizeFrameAncestorToken('*:443')).toBeNull();
        expect(SanitizeFrameAncestorToken('example.com:*')).toBeNull();

        // Allow valid concrete origins and properly scoped multi-label subdomain wildcards
        expect(SanitizeFrameAncestorToken('https://*.example.com')).toBe('https://*.example.com');
        expect(SanitizeFrameAncestorToken('https://*.sub.example.com:8443')).toBe('https://*.sub.example.com:8443');
        expect(SanitizeFrameAncestorToken('*.partner.example.com')).toBe('*.partner.example.com');
        expect(SanitizeFrameAncestorToken("'self'")).toBe("'self'");
        expect(SanitizeFrameAncestorToken("'none'")).toBe("'none'");

        // When 'none' appears alongside other tokens, emit ONLY 'none'
        expect(ParseEndpointFrameDomains('["\'none\'", "https://partner.example.com"]')).toEqual(["'none'"]);
        expect(BuildFrameAncestorsCsp(["'none'", 'https://partner.example.com'])).toBe("frame-ancestors 'none'");
        expect(BuildFrameAncestorsCsp(['https://partner.example.com', "'none'"])).toBe("frame-ancestors 'none'");
    });
});

describe('PublicEdgeGuard (CORS, CSP frame-ancestors, body cap, bot filter, rate limit)', () => {
    let guard: PublicEdgeGuard;

    beforeEach(() => {
        guard = new PublicEdgeGuard({
            RateLimiter: new InMemoryPublicRateLimiter(),
            ServerOrigin: 'https://api.memberjunction.example',
        });
    });

    it('denies cross-origin requests fail-closed when AllowAnyOrigin is false and AllowedOrigins is empty', async () => {
        const endpoint = makeEndpoint({ AllowAnyOrigin: false, AllowedOrigins: [], AllowedFrameDomains: [] });
        const result = await guard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://evil.example.com' } }),
            { Endpoint: endpoint },
        );

        expect(result.Allowed).toBe(false);
        expect(result.StatusCode).toBe(403);
        expect(result.ErrorCode).toBe('cors_origin_denied');
        expect(result.Headers['Access-Control-Allow-Origin']).toBeUndefined();
        expect(result.Headers['Content-Security-Policy']).toBe("frame-ancestors 'none'");
        expect(result.Headers['X-Frame-Options']).toBe('DENY');
    });

    it('permits matching Origin from AllowedOrigins with Vary: Origin and emits CSP frame-ancestors', async () => {
        const endpoint = makeEndpoint({
            AllowedOrigins: ['https://app.example.com'],
            AllowedFrameDomains: ['https://partner1.example.com', 'https://partner2.example.com'],
        });

        const result = await guard.EvaluateRequest(
            makeReq({ method: 'OPTIONS', headers: { origin: 'https://app.example.com' } }),
            { Endpoint: endpoint },
        );

        expect(result.Allowed).toBe(true);
        expect(result.StatusCode).toBe(204);
        expect(result.PreflightHandled).toBe(true);
        expect(result.Headers['Access-Control-Allow-Origin']).toBe('https://app.example.com');
        expect(result.Headers['Vary']).toBe('Origin');
        expect(result.Headers['Content-Security-Policy']).toBe(
            'frame-ancestors https://partner1.example.com https://partner2.example.com',
        );
        expect(BuildFrameAncestorsCsp([])).toBe("frame-ancestors 'none'");
    });

    it('emits Access-Control-Allow-Origin: * without Access-Control-Allow-Credentials when AllowAnyOrigin=true', async () => {
        const endpoint = makeEndpoint({ AllowAnyOrigin: true, AllowedOrigins: [] });
        const result = await guard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://random-embed.example.net' } }),
            { Endpoint: endpoint },
        );

        expect(result.Allowed).toBe(true);
        expect(result.Headers['Access-Control-Allow-Origin']).toBe('*');
        expect(result.Headers['Access-Control-Allow-Credentials']).toBeUndefined();
    });

    it('rejects requests targeting Paused/Archived endpoints, oversized payloads (413), known bots, and exceeded rate limits (429)', async () => {
        const paused = await guard.EvaluateRequest(makeReq(), { Endpoint: makeEndpoint({ Status: 'Paused' }) });
        expect(paused.Allowed).toBe(false);
        expect(paused.StatusCode).toBe(403);
        expect(paused.ErrorCode).toBe('endpoint_inactive');

        const smallCapEndpoint = makeEndpoint({ Configuration: { MaxBodyBytes: 64 } });
        const tooBig = await guard.EvaluateRequest(
            makeReq({ body: { message: 'x'.repeat(200) } }),
            { Endpoint: smallCapEndpoint },
        );
        expect(tooBig.Allowed).toBe(false);
        expect(tooBig.StatusCode).toBe(413);
        expect(tooBig.ErrorCode).toBe('payload_too_large');

        const botProtected = makeEndpoint({ Configuration: { BlockKnownBots: true } });
        const botResult = await guard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://app.example.com', 'user-agent': 'curl/8.4.0' } }),
            { Endpoint: botProtected },
        );
        expect(botResult.Allowed).toBe(false);
        expect(botResult.StatusCode).toBe(403);
        expect(botResult.ErrorCode).toBe('bot_rejected');

        const tightRlEndpoint = makeEndpoint({ Configuration: { RateLimit: { MaxRequests: 1, WindowMs: 60_000 } } });
        const ok = await guard.EvaluateRequest(makeReq(), { Endpoint: tightRlEndpoint, NowMs: 1_700_000_000_000 });
        expect(ok.Allowed).toBe(true);
        const limited = await guard.EvaluateRequest(makeReq(), { Endpoint: tightRlEndpoint, NowMs: 1_700_000_001_000 });
        expect(limited.Allowed).toBe(false);
        expect(limited.StatusCode).toBe(429);
        expect(limited.ErrorCode).toBe('rate_limited');
        expect(limited.Headers['Retry-After']).toBeDefined();
    });

    it('Express CreateMiddleware sets CSP/CORS headers and responds on denial or calls next() on allow', async () => {
        const endpoint = makeEndpoint({ AllowedOrigins: ['https://app.example.com'] });
        const middleware = guard.CreateMiddleware({ Endpoint: endpoint });

        const responseHeaders = new Map<string, string>();
        let sentStatus: number | undefined;
        let sentJson: unknown;
        const mockRes = {
            setHeader: vi.fn((k: string, v: string) => {
                responseHeaders.set(k, v);
            }),
            status: vi.fn((code: number) => {
                sentStatus = code;
                return mockRes;
            }),
            json: vi.fn((payload: unknown) => {
                sentJson = payload;
                return mockRes;
            }),
            end: vi.fn(() => mockRes),
        };
        const next = vi.fn();

        await middleware(
            makeReq({ headers: { origin: 'https://disallowed.example.com' } }) as never,
            mockRes as never,
            next,
        );

        expect(next).not.toHaveBeenCalled();
        expect(sentStatus).toBe(403);
        expect(sentJson).toMatchObject({ success: false, errorCode: 'cors_origin_denied' });
        expect(responseHeaders.get('Content-Security-Policy')).toContain('frame-ancestors');
    });

    it('Finding 3: prevents rotating unverified visitorKey or untrusted custom_header from bypassing IP rate limits', async () => {
        const visitorLimiter = new InMemoryPublicRateLimiter();
        const visitorGuard = new PublicEdgeGuard({
            RateLimiter: visitorLimiter,
            IdentityResolver: new PublicClientIdentityResolver({ TrustedProxyCIDRs: ['10.0.0.0/8'] }),
        });
        const visitorEndpoint = makeEndpoint({
            Configuration: {
                RateLimit: { MaxRequests: 2, WindowMs: 60_000, KeyStrategy: 'visitor' },
            },
        });

        // Rotating random ?visitorKey values from the same IP is stopped by the companion IP bucket
        const v1 = await visitorGuard.EvaluateRequest(
            makeReq({ query: { visitorKey: `rand_1_${'x'.repeat(300)}` } }),
            { Endpoint: visitorEndpoint, NowMs: 1_700_000_000_000 },
        );
        expect(v1.Allowed).toBe(true);
        expect(v1.TrackingContext?.VisitorKey?.length).toBeLessThanOrEqual(128);

        const v2 = await visitorGuard.EvaluateRequest(
            makeReq({ query: { visitorKey: 'rand_2' } }),
            { Endpoint: visitorEndpoint, NowMs: 1_700_000_001_000 },
        );
        expect(v2.Allowed).toBe(true);

        const v3 = await visitorGuard.EvaluateRequest(
            makeReq({ query: { visitorKey: 'rand_3' } }),
            { Endpoint: visitorEndpoint, NowMs: 1_700_000_002_000 },
        );
        expect(v3.Allowed).toBe(false);
        expect(v3.StatusCode).toBe(429);
        expect(v3.ErrorCode).toBe('rate_limited');

        // custom_header is ignored when peer is NOT a trusted proxy (falls back to ClientIp)
        const headerLimiter = new InMemoryPublicRateLimiter();
        const headerGuard = new PublicEdgeGuard({
            RateLimiter: headerLimiter,
            IdentityResolver: new PublicClientIdentityResolver({ TrustedProxyCIDRs: ['10.0.0.0/8'] }),
        });
        const customHeaderEndpoint = makeEndpoint({
            Configuration: {
                RateLimit: { MaxRequests: 1, WindowMs: 60_000, KeyStrategy: 'custom_header', CustomHeaderName: 'X-Tenant-Id' },
            },
        });

        // Direct untrusted client rotating X-Tenant-Id is still rate-limited by IP
        const h1 = await headerGuard.EvaluateRequest(
            makeReq({
                headers: { origin: 'https://app.example.com', 'x-tenant-id': 'spoof-1' },
                socket: { remoteAddress: '198.51.100.50' },
            }),
            { Endpoint: customHeaderEndpoint, NowMs: 1_700_000_000_000 },
        );
        expect(h1.Allowed).toBe(true);

        const h2 = await headerGuard.EvaluateRequest(
            makeReq({
                headers: { origin: 'https://app.example.com', 'x-tenant-id': 'spoof-2' },
                socket: { remoteAddress: '198.51.100.50' },
            }),
            { Endpoint: customHeaderEndpoint, NowMs: 1_700_000_001_000 },
        );
        expect(h2.Allowed).toBe(false);
        expect(h2.StatusCode).toBe(429);

        // Trusted proxy request honors CustomHeaderName (distinct tenants get distinct buckets, capped at 128 chars)
        const proxyTenantA = await headerGuard.EvaluateRequest(
            makeReq({
                headers: {
                    origin: 'https://app.example.com',
                    'x-forwarded-for': '203.0.113.10',
                    'x-tenant-id': `tenant_a_${'y'.repeat(200)}`,
                },
                socket: { remoteAddress: '10.0.0.5' },
            }),
            { Endpoint: customHeaderEndpoint, NowMs: 1_700_000_000_000 },
        );
        expect(proxyTenantA.Allowed).toBe(true);

        const proxyTenantB = await headerGuard.EvaluateRequest(
            makeReq({
                headers: {
                    origin: 'https://app.example.com',
                    'x-forwarded-for': '203.0.113.10',
                    'x-tenant-id': 'tenant_b',
                },
                socket: { remoteAddress: '10.0.0.5' },
            }),
            { Endpoint: customHeaderEndpoint, NowMs: 1_700_000_001_000 },
        );
        expect(proxyTenantB.Allowed).toBe(true);
    });

    it('Finding 8: emits full guard-consumed CORS preflight headers/methods and supports fail-closed route-level preflight for header-carried keys', async () => {
        const endpoint = makeEndpoint({
            AllowedOrigins: ['https://app.example.com'],
            Configuration: {
                RateLimit: { MaxRequests: 10, WindowMs: 60_000, KeyStrategy: 'custom_header', CustomHeaderName: 'X-Custom-Edge-Key' },
            },
        });

        const preflight = await guard.EvaluateRequest(
            makeReq({ method: 'OPTIONS', headers: { origin: 'https://app.example.com' } }),
            { Endpoint: endpoint },
        );
        expect(preflight.Allowed).toBe(true);
        expect(preflight.StatusCode).toBe(204);
        expect(preflight.Headers['Access-Control-Allow-Methods']).toBe('GET, POST, PUT, PATCH, DELETE, OPTIONS');
        const allowHeaders = preflight.Headers['Access-Control-Allow-Headers'] ?? '';
        for (const requiredHeader of [
            'Content-Type',
            'Authorization',
            'X-MJ-Public-Key',
            'X-Public-Endpoint-Key',
            'X-Turnstile-Token',
            'CF-Turnstile-Response',
            'X-MJ-Honeypot-Token',
            'X-Custom-Edge-Key',
        ]) {
            expect(allowHeaders).toContain(requiredHeader);
        }

        // OPTIONS without endpoint key fails closed when PreflightAllowedOrigins is not configured
        const unconfiguredPreflight = await guard.EvaluateRequest(
            {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://app.example.com',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
                socket: { remoteAddress: '198.51.100.42' },
            },
        );
        expect(unconfiguredPreflight.Allowed).toBe(false);
        expect(unconfiguredPreflight.Headers['Access-Control-Allow-Origin']).toBeUndefined();

        // When route-level PreflightAllowedOrigins is configured, allowed origin succeeds (204) and disallowed origin fails closed (403)
        const routeGuard = new PublicEdgeGuard({
            PreflightAllowedOrigins: ['https://app.example.com'],
        });
        const allowedRoutePreflight = await routeGuard.EvaluateRequest({
            method: 'OPTIONS',
            headers: {
                origin: 'https://app.example.com',
                'access-control-request-headers': 'content-type, x-mj-public-key',
            },
            socket: { remoteAddress: '198.51.100.42' },
        });
        expect(allowedRoutePreflight.Allowed).toBe(true);
        expect(allowedRoutePreflight.StatusCode).toBe(204);
        expect(allowedRoutePreflight.PreflightHandled).toBe(true);
        expect(allowedRoutePreflight.Headers['Access-Control-Allow-Origin']).toBe('https://app.example.com');
        expect(allowedRoutePreflight.Headers['Access-Control-Allow-Headers']).toContain('X-MJ-Public-Key');

        const deniedRoutePreflight = await routeGuard.EvaluateRequest({
            method: 'OPTIONS',
            headers: {
                origin: 'https://evil.example.com',
                'access-control-request-headers': 'content-type, x-mj-public-key',
            },
            socket: { remoteAddress: '198.51.100.42' },
        });
        expect(deniedRoutePreflight.Allowed).toBe(false);
        expect(deniedRoutePreflight.StatusCode).toBe(403);
        expect(deniedRoutePreflight.ErrorCode).toBe('cors_origin_denied');
        expect(deniedRoutePreflight.Headers['Access-Control-Allow-Origin']).toBeUndefined();
    });

    it('invokes lazy ResolveProvider only on PublicEndpointResolver cache miss and skips it on warm cache hits and unkeyed OPTIONS preflights', async () => {
        const providerMarker = { Entities: [] } as Parameters<PublicEndpointResolver['ResolveByPublicKey']>[1] extends { Provider?: infer P } ? NonNullable<P> : never;
        const resolveProvider = vi.fn(async () => providerMarker);
        const receivedProviders: Array<unknown> = [];
        const resolver = new PublicEndpointResolver({
            CacheTtlMs: 30_000,
            LoadByPublicKey: async (key, opts): Promise<PublicEndpointRowProjection | null> => {
                receivedProviders.push(opts?.Provider);
                if (key !== 'pk_live_lazy_001') {
                    return null;
                }
                return {
                    ID: 'ep-lazy-001',
                    PublicKey: 'pk_live_lazy_001',
                    Slug: null,
                    ResourceType: 'Page',
                    ResourceTypeDetails: null,
                    ResourceEntityID: '',
                    ResourceRecordID: '',
                    Status: 'Active',
                    AllowAnyOrigin: false,
                    AllowedOrigins: JSON.stringify(['https://app.example.com']),
                    AllowedFrameDomains: null,
                    RequireTurnstile: false,
                    Configuration: null,
                };
            },
        });
        const lazyGuard = new PublicEdgeGuard({
            EndpointResolver: resolver,
            RateLimiter: new InMemoryPublicRateLimiter(),
            PreflightAllowedOrigins: ['https://app.example.com'],
        });

        // Unkeyed OPTIONS preflight never calls ResolveProvider
        const unkeyed = await lazyGuard.EvaluateRequest(
            {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://app.example.com',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
                socket: { remoteAddress: '198.51.100.42' },
            },
            { ResolveProvider: resolveProvider },
        );
        expect(unkeyed.Allowed).toBe(true);
        expect(unkeyed.StatusCode).toBe(204);
        expect(resolveProvider).toHaveBeenCalledTimes(0);

        // Cold cache miss calls ResolveProvider once and forwards it to LoadByPublicKey
        const cold = await lazyGuard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://app.example.com', 'x-mj-public-key': 'pk_live_lazy_001' } }),
            { ResolveProvider: resolveProvider, SkipWriteBotChecks: true },
        );
        expect(cold.Allowed).toBe(true);
        expect(resolveProvider).toHaveBeenCalledTimes(1);
        expect(receivedProviders).toEqual([providerMarker]);

        // Warm cache hit never invokes ResolveProvider again
        const warm = await lazyGuard.EvaluateRequest(
            makeReq({ headers: { origin: 'https://app.example.com', 'x-mj-public-key': 'pk_live_lazy_001' } }),
            { ResolveProvider: resolveProvider, SkipWriteBotChecks: true },
        );
        expect(warm.Allowed).toBe(true);
        expect(resolveProvider).toHaveBeenCalledTimes(1);
    });
});
