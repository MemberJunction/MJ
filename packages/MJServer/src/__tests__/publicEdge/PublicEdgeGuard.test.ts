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
    ParsePublicEndpointRecord,
    PublicClientIdentityResolver,
    PublicEdgeGuard,
    PublicEndpointResolver,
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
            RateLimit: { MaxRequests: 5, WindowSeconds: 60 },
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

        const tightRlEndpoint = makeEndpoint({ Configuration: { RateLimit: { MaxRequests: 1, WindowSeconds: 60 } } });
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
});
