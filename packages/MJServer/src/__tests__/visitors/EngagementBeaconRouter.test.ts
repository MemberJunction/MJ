import type { AddressInfo } from 'node:net';
import express, { type Application } from 'express';
import { describe, it, expect, beforeEach, vi } from 'vitest';

const mockConfig = vi.hoisted(() => ({
    configInfo: {
        graphqlRootPath: '/',
        apiBasePath: '/',
        publicUrl: '',
        baseUrl: 'http://localhost',
        graphqlPort: 4000,
    } as Record<string, unknown>,
}));
vi.mock('../../config.js', () => mockConfig);

import {
    DatabaseProviderBase,
    Metadata,
    UserInfo,
    type EntityTransactionScope,
    type IMetadataProvider,
    type IRunViewProvider,
    type PostCommitTask,
    type PostCommitToken,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { IsValidUUID } from '@memberjunction/global';
import type { MJVisitorEntity } from '@memberjunction/core-entities';
import { CreateIsolatedProvider } from '../../isolatedProvider.js';
import {
    CoreVisitorService,
    EvaluateVisitorConsent,
    HashVisitorKey,
    InvalidateDirectSqlEntityCaches,
    RegisterOwnedIsolatedProvider,
    UnregisterOwnedIsolatedProvider,
    VISITOR_COOKIE_NAME,
} from '../../visitors/CoreVisitorService.js';
import * as VisitorsBarrel from '../../visitors/index.js';
import {
    EngagementEventService,
    type EngagementIngestWorkPayload,
} from '../../visitors/EngagementEventService.js';
import {
    CreateHoneypotChallenge,
    InMemoryPublicRateLimiter,
    PublicEdgeGuard,
    PublicEndpointResolver,
    TurnstileVerifier,
} from '../../publicEdge/index.js';
import {
    CreateEngagementBeaconRouter,
    ENGAGEMENT_BEACON_MOUNT_PATH,
    EngagementBeaconRouter,
    InMemorySlidingWindowRateLimiter,
    PUBLIC_ENDPOINT_KEY_HEADER,
    type EngagementBeaconRouterOptions,
    type PublicEdgePolicyRecord,
} from '../../visitors/EngagementBeaconRouter.js';
import { MountEngagementBeaconRoute } from '../../visitors/MountEngagementBeaconRoute.js';

async function withServer<T>(app: Application, fn: (baseUrl: string) => Promise<T>): Promise<T> {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        return await fn(`http://127.0.0.1:${port}`);
    } finally {
        server.close();
    }
}

function makeEndpoint(overrides: Partial<PublicEdgePolicyRecord> = {}): PublicEdgePolicyRecord {
    return {
        ID: 'ep-1',
        PublicKey: 'pk_live_marketing_pages',
        Status: 'Active',
        AllowAnyOrigin: false,
        AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
        AllowedFrameDomains: JSON.stringify(['https://marketing.example.com']),
        RequireTurnstile: false,
        Configuration: {
            MaxBodyBytes: 8192,
            RateLimit: { WindowMs: 60_000, MaxRequests: 10 },
            Honeypot: { Enabled: true, FieldName: '_mj_hp' },
        },
        ...overrides,
    };
}

describe('EngagementBeaconRouter — ApiRoute() mounting & PublicEdgeGuard enforcement', () => {
    let publishedBatches: EngagementIngestWorkPayload[];
    let rateLimiter: InMemorySlidingWindowRateLimiter;

    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
        publishedBatches = [];
        rateLimiter = new InMemorySlidingWindowRateLimiter();
        EngagementEventService.Instance.ResetBufferForTesting();
        EngagementEventService.Instance.Configure({
            FlushIntervalMs: 60_000,
            MaxBatchSize: 100,
            PublishBatch: async (payload) => {
                publishedBatches.push(payload);
            },
        });
    });

    it('mounts strictly through ApiRoute() honoring MJAPI_BASE_PATH=/api and 404ing at origin root', async () => {
        mockConfig.configInfo.apiBasePath = '/api';
        const app = express();
        const endpoint = makeEndpoint();
        const mountPath = MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: rateLimiter,
        });

        expect(mountPath).toBe(`/api${ENGAGEMENT_BEACON_MOUNT_PATH}`);

        await withServer(app, async (baseUrl) => {
            const rootRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(rootRes.status).toBe(404);

            const prefixedRes = await fetch(`${baseUrl}/api/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View', PageURL: 'https://marketing.example.com/' }),
            });
            expect(prefixedRes.status).toBe(202);
            expect(prefixedRes.headers.get('access-control-allow-origin')).toBe('https://marketing.example.com');
            expect(prefixedRes.headers.get('content-security-policy')).toBe('frame-ancestors https://marketing.example.com');
        });
    });

    it('fails closed on missing/unknown publicKey, inactive endpoint, disallowed Origin, honeypot, oversized body, and rate limit', async () => {
        const endpoints = new Map<string, PublicEdgePolicyRecord>([
            ['pk_live_active', makeEndpoint({ PublicKey: 'pk_live_active', Configuration: { MaxBodyBytes: 512, RateLimit: { WindowMs: 60_000, MaxRequests: 2 }, Honeypot: { Enabled: true, FieldName: '_mj_hp' } } })],
            ['pk_live_paused', makeEndpoint({ PublicKey: 'pk_live_paused', Status: 'Paused' })],
            ['pk_live_empty_origins', makeEndpoint({ PublicKey: 'pk_live_empty_origins', AllowedOrigins: null, AllowAnyOrigin: false })],
            ['pk_live_block_bots', makeEndpoint({ PublicKey: 'pk_live_block_bots', Configuration: { BlockKnownBots: true } })],
        ]);
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => endpoints.get(key) ?? null,
            RateLimiter: rateLimiter,
        });

        await withServer(app, async (baseUrl) => {
            // 1. Missing publicKey -> canonical PublicEdgeGuard fail-closed 404 (endpoint_not_found)
            const noKey = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', origin: 'https://marketing.example.com' },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(noKey.status).toBe(404);
            expect(noKey.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
            expect(noKey.headers.get('x-frame-options')).toBe('DENY');
            const noKeyBody = (await noKey.json()) as { errorCode: string };
            expect(noKeyBody.errorCode).toBe('endpoint_not_found');

            // 2. Paused endpoint -> 403
            const paused = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_paused',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(paused.status).toBe(403);

            // 3. Disallowed Origin -> 403 without reflecting Access-Control-Allow-Origin
            const badOrigin = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://evil.example.net',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_active',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(badOrigin.status).toBe(403);
            expect(badOrigin.headers.get('access-control-allow-origin')).toBeNull();

            // 4. Empty AllowedOrigins with AllowAnyOrigin=false -> fail-closed 403
            const emptyOrigins = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_empty_origins',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(emptyOrigins.status).toBe(403);

            // 5. Oversized payload -> 413
            const tooBig = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_active',
                },
                body: JSON.stringify({ EventType: 'Page View', Properties: { blob: 'x'.repeat(1000) } }),
            });
            expect(tooBig.status).toBe(413);

            // 6. Honeypot filled -> 403 (consumes 1 of 2 rate-limit tokens before trap check)
            const honeypot = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_active',
                },
                body: JSON.stringify({ EventType: 'Page View', _mj_hp: 'spam-bot-value' }),
            });
            expect(honeypot.status).toBe(403);

            // 7. BlockKnownBots endpoint blocks curl -> 403
            const botBlocked = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'curl/8.5.0',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_block_bots',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(botBlocked.status).toBe(403);

            // 8. Rate limit exceeded (MaxRequests = 2; honeypot consumed 1, next succeeds, 3rd returns 429)
            const okReq = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_active',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(okReq.status).toBe(202);
            expect(okReq.headers.get('ratelimit-limit')).toBe('2');
            expect(okReq.headers.get('ratelimit-remaining')).toBe('0');

            const limited = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_active',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(limited.status).toBe(429);
            expect(limited.headers.get('retry-after')).toBeTruthy();
        });
    });

    it('accepts navigator.sendBeacon text/plain JSON, hashes mj_vid cookie, respects Sec-GPC, and classifies bots', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: rateLimiter,
            SecureCookies: true,
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            // sendBeacon text/plain with existing mj_vid cookie
            const rawCookie = 'beacon_visitor_cookie_999';
            const beaconRes = await fetch(`${baseUrl}/engagement/beacon`, {
                method: 'POST',
                headers: {
                    'content-type': 'text/plain;charset=UTF-8',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=${rawCookie}`,
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    events: [
                        { eventType: 'Page View', pageUrl: 'https://marketing.example.com/blog', utmSource: 'newsletter' },
                        { eventType: 'Page CTA', pageUrl: 'https://marketing.example.com/blog' },
                    ],
                }),
            });
            expect(beaconRes.status).toBe(202);
            const json = (await beaconRes.json()) as { accepted: number; machineEvents: number };
            expect(json.accepted).toBe(2);
            expect(json.machineEvents).toBe(0);

            // EU opt-in country without consent must NOT auto-mint mj_vid Set-Cookie
            const euRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'cf-ipcountry': 'DE',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(euRes.status).toBe(202);
            expect(euRes.headers.get('set-cookie')).toBeNull();

            // Non-opt-in US without cookie mints HttpOnly Secure mj_vid cookie
            const usRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'cf-ipcountry': 'US',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(usRes.status).toBe(202);
            expect(usRes.headers.get('set-cookie')).toContain(`${VISITOR_COOKIE_NAME}=`);
            expect(usRes.headers.get('set-cookie')).toContain('HttpOnly');
        });

        await EngagementEventService.Instance.Flush();
        const events = publishedBatches.flatMap((b) => b.Events);
        expect(events.length).toBe(4);
        expect(events[0].VisitorKeyHash).toBe(HashVisitorKey('beacon_visitor_cookie_999'));
        expect(JSON.stringify(publishedBatches)).not.toContain('beacon_visitor_cookie_999');
    });

    it('supports /consent and /forget routes via CoreVisitorService and clears mj_vid cookie on GDPR erasure', async () => {
        const endpoint = makeEndpoint();
        const fakeUser = new UserInfo(null, {
            ID: 'u-sys',
            Name: 'System',
            Email: 'system@memberjunction.org',
            Type: 'Owner',
            IsActive: true,
        });
        const fakeProvider = {
            Entities: [],
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const visitorService = new CoreVisitorService();
        vi.spyOn(visitorService, 'GetOrCreateVisitor').mockResolvedValue({
            Visitor: { ID: 'vis-1' } as import('@memberjunction/core-entities').MJVisitorEntity,
            Created: true,
            VisitorKeyHash: HashVisitorKey('gdpr_cookie_123'),
            IsErased: false,
            ConsentDecision: { TrackingAllowed: true, EnrichmentAllowed: true, Reason: 'allowed' },
        });
        vi.spyOn(visitorService, 'UpdateConsentState').mockResolvedValue(
            { ID: 'vis-1' } as import('@memberjunction/core-entities').MJVisitorEntity,
        );
        vi.spyOn(visitorService, 'ForgetVisitor').mockResolvedValue({
            Success: true,
            Errors: [],
            VisitorsErased: 1,
            ErasedVisitorIDs: ['vis-1'],
            EventsAnonymized: 3,
            NotesArchived: 2,
            ConversationsCleared: 1,
        });

        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => fakeProvider,
            ResolveContextUser: async () => fakeUser,
            VisitorService: visitorService,
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=gdpr_cookie_123`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Granted', JurisdictionCode: 'DE' }),
            });
            expect(consentRes.status).toBe(200);
            const consentJson = (await consentRes.json()) as { trackingAllowed: boolean; trackingConsentState: string };
            expect(consentJson.trackingConsentState).toBe('Granted');
            expect(consentJson.trackingAllowed).toBe(true);

            const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=gdpr_cookie_123`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({}),
            });
            expect(forgetRes.status).toBe(200);
            expect(forgetRes.headers.get('set-cookie')).toContain('Max-Age=0');
            const forgetJson = (await forgetRes.json()) as {
                visitorsErased: number;
                eventsAnonymized: number;
                notesArchived: number;
            };
            expect(forgetJson.visitorsErased).toBe(1);
            expect(forgetJson.eventsAnonymized).toBe(3);
            expect(forgetJson.notesArchived).toBe(2);
        });
    });

    it('exposes EngagementBeaconRouter facade mounting through ApiRoute-compatible resolver with PublicEdgeGuard', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        const beaconRouter = new EngagementBeaconRouter({
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: rateLimiter,
        });
        const mountPath = beaconRouter.Mount(app, (subpath) => `/edge${subpath}`);
        expect(mountPath).toBe(`/edge${EngagementBeaconRouter.MountPath}`);

        await withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/edge/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View', PageURL: 'https://marketing.example.com/edge' }),
            });
            expect(res.status).toBe(202);

            const oversizedKeyRes = await fetch(`${baseUrl}/edge/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View', visitorKey: 'x'.repeat(300) }),
            });
            expect(oversizedKeyRes.status).toBe(400);
            const errBody = (await oversizedKeyRes.json()) as { errorCode: string };
            expect(errBody.errorCode).toBe('invalid_visitor_key');
        });
    });

    it('delegates directly to canonical PublicEdgeGuard instance and handles CORS OPTIONS preflight', async () => {
        const canonicalGuard = new PublicEdgeGuard({
            EndpointResolver: new PublicEndpointResolver({
                LoadByPublicKey: async (key) =>
                    key === 'pk_live_canonical'
                        ? {
                            ID: 'ep-canonical',
                            PublicKey: 'pk_live_canonical',
                            Slug: 'canonical-beacon',
                            ResourceType: 'Page',
                            ResourceTypeDetails: null,
                            ResourceEntityID: 'ent-pages',
                            ResourceRecordID: 'page-1',
                            Status: 'Active',
                            AllowAnyOrigin: false,
                            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                            AllowedFrameDomains: null,
                            RequireTurnstile: false,
                            Configuration: JSON.stringify({
                                MaxBodyBytes: 4096,
                                RateLimit: { WindowMs: 60_000, MaxRequests: 10 },
                            }),
                        }
                        : null,
            }),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        const app = express();
        MountEngagementBeaconRoute(app, { Guard: canonicalGuard });

        await withServer(app, async (baseUrl) => {
            const preflight = await fetch(`${baseUrl}/engagement/events?publicKey=pk_live_canonical`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://marketing.example.com',
                    'access-control-request-method': 'POST',
                },
            });
            expect(preflight.status).toBe(204);
            expect(preflight.headers.get('access-control-allow-origin')).toBe('https://marketing.example.com');
            expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
            expect(preflight.headers.get('content-security-policy')).toBe("frame-ancestors 'none'");
            expect(preflight.headers.get('x-frame-options')).toBe('DENY');

            const postRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_canonical',
                },
                body: JSON.stringify({ EventType: 'Page View', PageURL: 'https://marketing.example.com/canonical' }),
            });
            expect(postRes.status).toBe(202);
        });
    });

    it('lazily prunes expired buckets in InMemorySlidingWindowRateLimiter when window elapses', () => {
        vi.useFakeTimers();
        try {
            vi.setSystemTime(new Date('2026-12-14T12:00:00.000Z'));
            const limiter = new InMemorySlidingWindowRateLimiter();
            expect(limiter.Consume('pk:1.1.1.1', 1, 1000).Allowed).toBe(true);
            expect(limiter.Consume('pk:1.1.1.1', 1, 1000).Allowed).toBe(false);

            vi.advanceTimersByTime(1500);
            // Triggers time-based sweep and allows fresh window
            expect(limiter.Consume('pk:2.2.2.2', 1, 1000).Allowed).toBe(true);
            expect(limiter.Consume('pk:1.1.1.1', 1, 1000).Allowed).toBe(true);
        } finally {
            vi.useRealTimers();
        }
    });

    it('returns structured JSON 500 forget_failed when /forget encounters an unexpected context error', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => ({ Entities: [], EntityByName: () => undefined }) as Partial<IMetadataProvider> as IMetadataProvider,
            ResolveContextUser: async () => {
                throw new Error('simulated system user failure');
            },
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=forget_err_cookie`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({}),
            });
            expect(forgetRes.status).toBe(500);
            const forgetBody = (await forgetRes.json()) as { success: boolean; errorCode: string };
            expect(forgetBody.success).toBe(false);
            expect(forgetBody.errorCode).toBe('forget_failed');

            const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=consent_err_cookie`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Granted' }),
            });
            expect(consentRes.status).toBe(500);
            const consentBody = (await consentRes.json()) as { success: boolean; errorCode: string };
            expect(consentBody.success).toBe(false);
            expect(consentBody.errorCode).toBe('consent_update_failed');
        });
    });

    it('returns 413 payload_too_large for oversized text/plain sendBeacon payloads', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            const oversizedPayload = JSON.stringify({
                EventType: 'Page View',
                Properties: { padding: 'x'.repeat(70_000) },
            });
            const res = await fetch(`${baseUrl}/engagement/beacon`, {
                method: 'POST',
                headers: {
                    'content-type': 'text/plain',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: oversizedPayload,
            });
            expect(res.status).toBe(413);
            const body = (await res.json()) as { success: boolean; errorCode: string };
            expect(body.success).toBe(false);
            expect(body.errorCode).toBe('payload_too_large');
        });
    });

    it('reflects merged persisted ConsentCategories in /consent response when a partial update is sent', async () => {
        const endpoint = makeEndpoint();
        const fakeUser = new UserInfo(null, {
            ID: 'u-sys',
            Name: 'System',
            Email: 'system@memberjunction.org',
            Type: 'Owner',
            IsActive: true,
        });
        const fakeProvider = {
            Entities: [],
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const visitorService = new CoreVisitorService();
        const mergedVisitor = {
            ID: 'vis-partial',
            ConfigurationObject: { ConsentCategories: { analytics: false, enrichment: true } },
        } as import('@memberjunction/core-entities').MJVisitorEntity;
        vi.spyOn(visitorService, 'GetOrCreateVisitor').mockResolvedValue({
            Visitor: mergedVisitor,
            Created: false,
            VisitorKeyHash: HashVisitorKey('partial_consent_cookie'),
            IsErased: false,
            ConsentDecision: { TrackingAllowed: false, EnrichmentAllowed: true, Reason: 'category_denied' },
        });
        vi.spyOn(visitorService, 'UpdateConsentState').mockResolvedValue(mergedVisitor);

        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => fakeProvider,
            ResolveContextUser: async () => fakeUser,
            VisitorService: visitorService,
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=partial_consent_cookie`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    JurisdictionCode: 'US',
                    ConsentCategories: { enrichment: true },
                }),
            });
            expect(consentRes.status).toBe(200);
            const consentJson = (await consentRes.json()) as {
                trackingAllowed: boolean;
                enrichmentAllowed: boolean;
            };
            expect(consentJson.trackingAllowed).toBe(false);
            expect(consentJson.enrichmentAllowed).toBe(true);
        });
    });

    it('ignores client-supplied VisitorID and VisitorKeyHash in public beacon bodies to prevent attribution spoofing', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        const victimVisitorId = '99999999-9999-4999-8999-999999999999';
        const spoofedHash = HashVisitorKey('victim-secret-cookie');
        const callerCookie = 'caller-own-cookie-token';

        await withServer(app, async (baseUrl) => {
            const withCookieRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=${callerCookie}`,
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    events: [
                        {
                            EventType: 'Page View',
                            VisitorID: victimVisitorId,
                            VisitorKeyHash: spoofedHash,
                            PageURL: 'https://marketing.example.com/spoof-attempt-1',
                        },
                        {
                            eventType: 'Page CTA',
                            visitorId: victimVisitorId,
                            visitorKeyHash: spoofedHash,
                            pageUrl: 'https://marketing.example.com/spoof-attempt-2',
                        },
                    ],
                }),
            });
            expect(withCookieRes.status).toBe(202);

            const noCookieRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'cf-ipcountry': 'DE',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    EventType: 'Page View',
                    VisitorID: victimVisitorId,
                    VisitorKeyHash: spoofedHash,
                }),
            });
            expect(noCookieRes.status).toBe(202);
        });

        await EngagementEventService.Instance.Flush();
        const queued = publishedBatches.flatMap((b) => b.Events);
        expect(queued).toHaveLength(3);
        for (const ev of queued) {
            expect(ev.VisitorID).toBeNull();
            expect(ev.VisitorKeyHash).not.toBe(spoofedHash);
        }
        expect(queued[0].VisitorKeyHash).toBe(HashVisitorKey(callerCookie));
        expect(queued[1].VisitorKeyHash).toBe(HashVisitorKey(callerCookie));
        expect(queued[2].VisitorKeyHash).toBeNull();
    });

    it('rejects missing public keys and oversized Content-Length before parsing the request body', async () => {
        const endpoint = makeEndpoint({
            PublicKey: 'pk_live_small_limit',
            Configuration: { MaxBodyBytes: 512, RateLimit: { WindowMs: 60_000, MaxRequests: 10 } },
        });
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            // Malformed JSON without a public key must be rejected by PublicEdgeGuard (404), NOT body parser (400).
            const unkeyedBadJson = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                },
                body: '{not-valid-json',
            });
            expect(unkeyedBadJson.status).toBe(404);
            const unkeyedBody = (await unkeyedBadJson.json()) as { errorCode: string };
            expect(unkeyedBody.errorCode).toBe('endpoint_not_found');

            // Oversized malformed JSON for a 512-byte endpoint must be rejected with 413 before JSON parsing.
            const oversizedBadJson = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: '{' + 'x'.repeat(1000),
            });
            expect(oversizedBadJson.status).toBe(413);
            const oversizedBody = (await oversizedBadJson.json()) as { errorCode: string };
            expect(oversizedBody.errorCode).toBe('payload_too_large');
        });
    });

    it('lets the mj_vid cookie take precedence over per-event VisitorKey and accepts per-event VisitorKey only when no cookie is present', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        const cookieKey = 'authenticated-cookie-visitor-key';
        const spoofedEventKey = 'spoofed-per-event-visitor-key';
        const fallbackEventKey = 'no-cookie-per-event-visitor-key';

        await withServer(app, async (baseUrl) => {
            // 1. Cookie present + per-event VisitorKey -> cookie MUST take precedence
            const withCookieRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=${cookieKey}`,
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    events: [
                        { EventType: 'Page View', VisitorKey: spoofedEventKey },
                        { eventType: 'Page CTA', visitorKey: spoofedEventKey },
                    ],
                }),
            });
            expect(withCookieRes.status).toBe(202);

            // 2. No cookie + per-event VisitorKey -> per-event VisitorKey is accepted
            const withoutCookieRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    events: [{ EventType: 'Page View', VisitorKey: fallbackEventKey }],
                }),
            });
            expect(withoutCookieRes.status).toBe(202);

            // 3. No cookie + oversized per-event VisitorKey -> 400 invalid_visitor_key
            const oversizedItemKeyRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({
                    events: [{ EventType: 'Page View', VisitorKey: 'z'.repeat(300) }],
                }),
            });
            expect(oversizedItemKeyRes.status).toBe(400);
            const errJson = (await oversizedItemKeyRes.json()) as { errorCode: string };
            expect(errJson.errorCode).toBe('invalid_visitor_key');
        });

        await EngagementEventService.Instance.Flush();
        const queued = publishedBatches.flatMap((b) => b.Events);
        expect(queued).toHaveLength(3);
        expect(queued[0].VisitorKeyHash).toBe(HashVisitorKey(cookieKey));
        expect(queued[1].VisitorKeyHash).toBe(HashVisitorKey(cookieKey));
        expect(queued[2].VisitorKeyHash).toBe(HashVisitorKey(fallbackEventKey));
    });
});

describe('/engagement/forget failure semantics', () => {
    it('must not report success or clear mj_vid when visitor erasure fails to persist', async () => {
        const failingVisitor = {
            ID: '11111111-1111-4111-8111-111111111111',
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: 'db write failed' },
            Save: vi.fn(async () => false),
        };
        const provider = {
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                Results: (p.ExtraFilter?.includes('VisitorKeyHash') ? [failingVisitor] : []) as T[],
                UserViewRunID: '',
                RowCount: p.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                TotalRowCount: p.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            })),
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: 'u1', Name: 'sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });
        const app = express();
        app.use(
            '/engagement',
            CreateEngagementBeaconRouter({
                PublicEdgeGuard: (_req, _res, next) => next(),
                ResolveProvider: () => provider,
                ResolveContextUser: () => user,
            }),
        );
        await withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    cookie: `${VISITOR_COOKIE_NAME}=victim-key`,
                },
                body: '{}',
            });
            expect(failingVisitor.Save).toHaveBeenCalled();
            expect(res.status).toBe(500);
            expect(res.headers.get('set-cookie') ?? '').not.toContain('Max-Age=0');
            const body = (await res.json()) as { success: boolean; errorCode: string };
            expect(body.success).toBe(false);
            expect(body.errorCode).toBe('forget_failed');
        });
    });

    it('returns 500 forget_failed and preserves mj_vid cookie when event anonymization throws during ForgetVisitor', async () => {
        const visitor = {
            ID: '22222222-2222-4222-8222-222222222222',
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const rollback = vi.fn(async () => undefined);
        const commit = vi.fn(async () => undefined);
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: vi.fn(async () => ({
                IsNested: false,
                Commit: commit,
                Rollback: rollback,
            })),
            PlatformKey: 'postgresql',
            ConfigData: { MJCoreSchemaName: '__mj' },
            QuoteSchemaAndView: (schema: string, table: string) => `"${schema}"."${table}"`,
            QuoteIdentifier: (col: string) => `"${col}"`,
            BuildParameterPlaceholder: (idx: number) => `$${idx + 1}`,
            ExecuteSQL: vi.fn(async () => {
                throw new Error('simulated event anonymization SQL failure');
            }),
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => ({
                Success: true,
                Results: (p.ExtraFilter?.includes('VisitorKeyHash') ? [visitor] : []) as T[],
                UserViewRunID: '',
                RowCount: p.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                TotalRowCount: p.ExtraFilter?.includes('VisitorKeyHash') ? 1 : 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            })),
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: 'u1', Name: 'sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });
        const app = express();
        app.use(
            '/engagement',
            CreateEngagementBeaconRouter({
                PublicEdgeGuard: (_req, _res, next) => next(),
                ResolveProvider: () => provider,
                ResolveContextUser: () => user,
            }),
        );
        await withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    cookie: `${VISITOR_COOKIE_NAME}=victim-sql-err-key`,
                },
                body: '{}',
            });
            expect(res.status).toBe(500);
            expect(res.headers.get('set-cookie') ?? '').not.toContain('Max-Age=0');
            expect(rollback).toHaveBeenCalledTimes(1);
            expect(commit).not.toHaveBeenCalled();
            const body = (await res.json()) as { success: boolean; errorCode: string };
            expect(body.success).toBe(false);
            expect(body.errorCode).toBe('forget_failed');
        });
    });
});

describe('/engagement/consent jurisdiction precedence and active-status enforcement', () => {
    function createConsentTestStore() {
        const deId = '10000000-0000-4000-8000-000000000001';
        const usId = '10000000-0000-4000-8000-000000000002';
        const inactiveFrId = '10000000-0000-4000-8000-000000000003';
        const jurisdictions: Array<Record<string, unknown>> = [
            { ID: deId, Code: 'DE', Name: 'Germany', Status: 'Active' },
            { ID: usId, Code: 'US', Name: 'United States', Status: 'Active' },
            { ID: inactiveFrId, Code: 'FR', Name: 'France (Disabled)', Status: 'Inactive' },
        ];
        const visitors: Array<Record<string, unknown>> = [];
        let nextVisitorSeq = 1;

        const makeProxy = (table: Array<Record<string, unknown>>, state: Record<string, unknown>) => {
            const host: Record<string, unknown> = {
                LatestResult: { CompleteMessage: '' },
                NewRecord: () => {
                    if (!state.ID) {
                        state.ID = `20000000-0000-4000-8000-${String(nextVisitorSeq++).padStart(12, '0')}`;
                    }
                },
                Save: async () => {
                    if (!state.ID) {
                        state.ID = `20000000-0000-4000-8000-${String(nextVisitorSeq++).padStart(12, '0')}`;
                    }
                    const idx = table.findIndex((r) => String(r.ID).toLowerCase() === String(state.ID).toLowerCase());
                    if (idx >= 0) {
                        table[idx] = { ...state };
                    } else {
                        table.push({ ...state });
                    }
                    return true;
                },
            };
            return new Proxy(host, {
                get: (target, prop: string) => {
                    if (prop in target) return target[prop];
                    if (prop.endsWith('Object')) {
                        const raw = state[prop.slice(0, -6)];
                        return typeof raw === 'string' && raw.trim() ? JSON.parse(raw) : raw ?? null;
                    }
                    return state[prop] ?? null;
                },
                set: (target, prop: string, val: unknown) => {
                    if (prop in target) {
                        target[prop] = val;
                        return true;
                    }
                    state[prop] = val;
                    return true;
                },
            });
        };

        const matchesFilter = (row: Record<string, unknown>, extraFilter?: string): boolean => {
            if (!extraFilter) return true;
            return extraFilter.split(/\s+AND\s+/i).every((part) => {
                const eqMatch = part.trim().match(/^([A-Za-z0-9_]+)\s*=\s*'([^']*)'$/i);
                if (!eqMatch) return true;
                return String(row[eqMatch[1]] ?? '').toLowerCase() === eqMatch[2].toLowerCase();
            });
        };

        const provider = {
            Entities: [],
            EntityByName: () => undefined,
            GetEntityObject: async <T>(entityName: string): Promise<T> => {
                const table = entityName === 'MJ: Visitors' ? visitors : jurisdictions;
                return makeProxy(table, { ID: '' }) as T;
            },
            RunView: async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
                const table = params.EntityName === 'MJ: Visitors' ? visitors : jurisdictions;
                const matched = table.filter((r) => matchesFilter(r, params.ExtraFilter));
                const results = matched.map((r) => makeProxy(table, { ...r }) as T);
                return {
                    Success: true,
                    Results: results,
                    RowCount: results.length,
                    TotalRowCount: results.length,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            },
            RunViews: async <T>(ps: RunViewParams[]): Promise<RunViewResult<T>[]> =>
                Promise.all(ps.map((p) => provider.RunView<T>(p))),
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider & IRunViewProvider;

        const user = new UserInfo(null, {
            ID: 'u-consent',
            Name: 'System',
            Email: 'system@example.com',
            Type: 'Owner',
            IsActive: true,
        });

        return { deId, usId, inactiveFrId, visitors, provider, user };
    }

    it('lets edge CountryCode DE override body US JurisdictionCode and JurisdictionID and keeps enrichment blocked', async () => {
        const store = createConsentTestStore();
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => store.provider,
            ResolveContextUser: async () => store.user,
            RateLimiter: new InMemoryPublicRateLimiter(),
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            // Edge DE + body US JurisdictionCode must persist DE jurisdiction and deny tracking/enrichment for Unknown consent
            const resCode = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=eu-spoof-code-cookie`,
                    'cf-ipcountry': 'DE',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionCode: 'US' }),
            });
            expect(resCode.status).toBe(200);
            const codeJson = (await resCode.json()) as { trackingAllowed: boolean; enrichmentAllowed: boolean };
            expect(codeJson.trackingAllowed).toBe(false);
            expect(codeJson.enrichmentAllowed).toBe(false);

            const persistedByCode = store.visitors.find(
                (v) => v.VisitorKeyHash === HashVisitorKey('eu-spoof-code-cookie'),
            );
            expect(persistedByCode?.JurisdictionID).toBe(store.deId);

            // Edge DE + body US JurisdictionID must also persist DE jurisdiction
            const resId = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=eu-spoof-id-cookie`,
                    'cf-ipcountry': 'DE',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionID: store.usId }),
            });
            expect(resId.status).toBe(200);
            const idJson = (await resId.json()) as { trackingAllowed: boolean; enrichmentAllowed: boolean };
            expect(idJson.trackingAllowed).toBe(false);
            expect(idJson.enrichmentAllowed).toBe(false);

            const persistedById = store.visitors.find(
                (v) => v.VisitorKeyHash === HashVisitorKey('eu-spoof-id-cookie'),
            );
            expect(persistedById?.JurisdictionID).toBe(store.deId);
        });
    });

    it('reports the TRUE persisted erasure when /forget commits between the /consent upsert and the consent update', async () => {
        const store = createConsentTestStore();
        const endpoint = makeEndpoint();
        const rawKey = 'consent-vs-forget-race-cookie';
        store.visitors.push({
            ID: '20000000-0000-4000-8000-0000000000aa',
            VisitorKeyHash: HashVisitorKey(rawKey),
            IdentityConfidence: 'Anonymous',
            TrackingConsentState: 'Granted',
            JurisdictionID: store.usId,
            IsErased: false,
        });
        const service = CoreVisitorService.Instance;
        const realUpdate = service.UpdateConsentState.bind(service);
        const update = vi.spyOn(service, 'UpdateConsentState').mockImplementation(async (input, user, provider) => {
            // A concurrent `/forget` commits after GetOrCreateVisitor returned the (still non-erased) visitor.
            const row = store.visitors.find((v) => v.VisitorKeyHash === HashVisitorKey(rawKey));
            if (row) {
                Object.assign(row, { IsErased: true, TrackingConsentState: 'Denied', Configuration: null });
            }
            return realUpdate(input, user, provider);
        });
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => store.provider,
            ResolveContextUser: async () => store.user,
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        try {
            await withServer(app, async (baseUrl) => {
                const res = await fetch(`${baseUrl}/engagement/consent`, {
                    method: 'POST',
                    headers: {
                        'content-type': 'application/json',
                        origin: 'https://marketing.example.com',
                        cookie: `${VISITOR_COOKIE_NAME}=${rawKey}`,
                        'cf-ipcountry': 'US',
                        [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                    },
                    body: JSON.stringify({ TrackingConsentState: 'Granted' }),
                });
                expect(res.status).toBe(200);
                const body = (await res.json()) as { trackingAllowed: boolean; enrichmentAllowed: boolean };
                expect(update).toHaveBeenCalledTimes(1);
                expect(body.trackingAllowed).toBe(false);
                expect(body.enrichmentAllowed).toBe(false);
                expect(res.headers.get('set-cookie') ?? '').not.toContain(`${VISITOR_COOKIE_NAME}=${rawKey}`);
            });
            const persisted = store.visitors.find((v) => v.VisitorKeyHash === HashVisitorKey(rawKey));
            expect(persisted?.IsErased).toBe(true);
            expect(persisted?.TrackingConsentState).toBe('Denied');
        } finally {
            update.mockRestore();
        }
    });

    it('accepts stricter client opt-in jurisdiction over edge US and rejects inactive JurisdictionID rows', async () => {
        const store = createConsentTestStore();
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => store.provider,
            ResolveContextUser: async () => store.user,
            RateLimiter: new InMemoryPublicRateLimiter(),
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            // Edge US + stricter body DE -> persists DE
            const stricterRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=us-stricter-de-cookie`,
                    'cf-ipcountry': 'US',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionCode: 'DE' }),
            });
            expect(stricterRes.status).toBe(200);
            const stricterJson = (await stricterRes.json()) as { trackingAllowed: boolean; enrichmentAllowed: boolean };
            expect(stricterJson.trackingAllowed).toBe(false);
            expect(stricterJson.enrichmentAllowed).toBe(false);
            const stricterVisitor = store.visitors.find(
                (v) => v.VisitorKeyHash === HashVisitorKey('us-stricter-de-cookie'),
            );
            expect(stricterVisitor?.JurisdictionID).toBe(store.deId);

            // Edge US + inactive FR JurisdictionID -> rejects inactive ID, falls back to US
            const inactiveRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=us-inactive-id-cookie`,
                    'cf-ipcountry': 'US',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionID: store.inactiveFrId }),
            });
            expect(inactiveRes.status).toBe(200);
            const inactiveVisitor = store.visitors.find(
                (v) => v.VisitorKeyHash === HashVisitorKey('us-inactive-id-cookie'),
            );
            expect(inactiveVisitor?.JurisdictionID).toBe(store.usId);

            // No edge header + inactive FR JurisdictionID -> rejected, JurisdictionID stays null
            const noEdgeInactiveRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=no-edge-inactive-cookie`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown', JurisdictionID: store.inactiveFrId }),
            });
            expect(noEdgeInactiveRes.status).toBe(200);
            const noEdgeVisitor = store.visitors.find(
                (v) => v.VisitorKeyHash === HashVisitorKey('no-edge-inactive-cookie'),
            );
            expect(noEdgeVisitor?.JurisdictionID).toBeNull();
        });
    });

    function mountConsentStore(
        store: ReturnType<typeof createConsentTestStore>,
        overrides: Partial<EngagementBeaconRouterOptions> = {},
    ): Application {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => store.provider,
            ResolveContextUser: async () => store.user,
            RateLimiter: new InMemoryPublicRateLimiter(),
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
            ...overrides,
        });
        return app;
    }

    async function postConsent(
        baseUrl: string,
        body: Record<string, unknown>,
        headers: Record<string, string> = {},
    ): Promise<{ status: number; setCookie: string | null; json: ConsentResponseJson }> {
        const res = await fetch(`${baseUrl}/engagement/consent`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: 'https://marketing.example.com',
                [PUBLIC_ENDPOINT_KEY_HEADER]: makeEndpoint().PublicKey,
                ...headers,
            },
            body: JSON.stringify(body),
        });
        return { status: res.status, setCookie: res.headers.get('set-cookie'), json: (await res.json()) as ConsentResponseJson };
    }

    it('never lets a body JurisdictionCode / JurisdictionID relax the unknown-edge opt-in requirement (H2 body fallback)', async () => {
        const store = createConsentTestStore();
        await withServer(mountConsentStore(store), async (baseUrl) => {
            const byCode = await postConsent(
                baseUrl,
                { TrackingConsentState: 'Unknown', JurisdictionCode: 'US' },
                { cookie: `${VISITOR_COOKIE_NAME}=h2-body-code` },
            );
            expect(byCode.status).toBe(200);
            expect(byCode.json.trackingAllowed).toBe(false);
            expect(byCode.json.enrichmentAllowed).toBe(false);
            // The body jurisdiction is still persisted as the visitor's jurisdiction — it just cannot relax the policy.
            expect(store.visitors.find((v) => v.VisitorKeyHash === HashVisitorKey('h2-body-code'))?.JurisdictionID).toBe(store.usId);

            const byID = await postConsent(
                baseUrl,
                { TrackingConsentState: 'Unknown', JurisdictionID: store.usId },
                { cookie: `${VISITOR_COOKIE_NAME}=h2-body-id` },
            );
            expect(byID.json.trackingAllowed).toBe(false);

            // An explicit grant is still honoured with an unknown edge country.
            const granted = await postConsent(
                baseUrl,
                { TrackingConsentState: 'Granted', JurisdictionCode: 'US' },
                { cookie: `${VISITOR_COOKIE_NAME}=h2-body-granted` },
            );
            expect(granted.json.trackingAllowed).toBe(true);
        });

        await withServer(mountConsentStore(createConsentTestStore(), { RequireOptInWhenJurisdictionUnknown: false }), async (baseUrl) => {
            const relaxed = await postConsent(
                baseUrl,
                { TrackingConsentState: 'Unknown', JurisdictionCode: 'US' },
                { cookie: `${VISITOR_COOKIE_NAME}=h2-body-code` },
            );
            expect(relaxed.json.trackingAllowed).toBe(true);
        });
    });

    it('never lets a persisted visitor jurisdiction relax the unknown-edge opt-in requirement (H2 persisted fallback)', async () => {
        const store = createConsentTestStore();
        const seenAt = new Date();
        for (const rawKey of ['h2-persisted-us', 'h2-persisted-us-edge']) {
            store.visitors.push({
                ID: rawKey === 'h2-persisted-us' ? '20000000-0000-4000-8000-0000000000a1' : '20000000-0000-4000-8000-0000000000a2',
                VisitorKeyHash: HashVisitorKey(rawKey),
                MergedIntoVisitorID: null,
                JurisdictionID: store.usId,
                TrackingConsentState: 'Unknown',
                IdentityConfidence: 'Anonymous',
                IsErased: false,
                Configuration: null,
                FirstSeenAt: seenAt,
                LastSeenAt: seenAt,
            });
        }
        const getOrCreate = vi.spyOn(CoreVisitorService.Instance, 'GetOrCreateVisitor');
        try {
            await withServer(mountConsentStore(store), async (baseUrl) => {
                const noEdge = await postConsent(baseUrl, { TrackingConsentState: 'Unknown' }, { cookie: `${VISITOR_COOKIE_NAME}=h2-persisted-us` });
                expect(noEdge.status).toBe(200);
                expect(noEdge.json.trackingAllowed).toBe(false);
                expect(getOrCreate.mock.calls[0][0].RequireOptIn).toBe(true);

                // Control: with a trusted US edge country the same persisted visitor may be tracked.
                const usEdge = await postConsent(
                    baseUrl,
                    { TrackingConsentState: 'Unknown' },
                    { cookie: `${VISITOR_COOKIE_NAME}=h2-persisted-us-edge`, 'cf-ipcountry': 'US' },
                );
                expect(usEdge.json.trackingAllowed).toBe(true);
                expect(getOrCreate.mock.calls[1][0].RequireOptIn).toBe(false);
            });
        } finally {
            getOrCreate.mockRestore();
        }
    });

    it('bootstraps, persists, and cookies a fresh key for a first-time explicit Granted without an existing key (M4)', async () => {
        const store = createConsentTestStore();
        await withServer(mountConsentStore(store), async (baseUrl) => {
            const res = await postConsent(baseUrl, { TrackingConsentState: 'Granted' }, { 'cf-ipcountry': 'DE' });
            expect(res.status).toBe(200);
            expect(res.json.trackingAllowed).toBe(true);
            expect(res.json.visitorKey).toBeUndefined();
            const mintedKey = readMintedCookieKey(res.setCookie);
            expect(mintedKey).not.toBe('');
            expect(res.setCookie).toContain('HttpOnly');
            const persisted = store.visitors.find((v) => v.VisitorKeyHash === HashVisitorKey(mintedKey));
            expect(persisted?.TrackingConsentState).toBe('Granted');
            expect(persisted?.JurisdictionID).toBe(store.deId);
        });

        const optInStore = createConsentTestStore();
        await withServer(mountConsentStore(optInStore, { ReturnVisitorKeyInResponse: true }), async (baseUrl) => {
            // Unknown edge country: an explicit grant still satisfies the opt-in requirement.
            const res = await postConsent(baseUrl, { TrackingConsentState: 'Granted' });
            expect(res.json.trackingAllowed).toBe(true);
            expect(res.json.visitorKey).toBe(readMintedCookieKey(res.setCookie));
            expect(optInStore.visitors).toHaveLength(1);
        });
    });

    it('never bootstraps a key when GPC or denied categories override the grant, and still requires a key for Unknown / Denied (M4)', async () => {
        const store = createConsentTestStore();
        await withServer(mountConsentStore(store, { ReturnVisitorKeyInResponse: true }), async (baseUrl) => {
            const gpc = await postConsent(baseUrl, { TrackingConsentState: 'Granted' }, { 'cf-ipcountry': 'US', 'sec-gpc': '1' });
            expect(gpc.status).toBe(200);
            expect(gpc.json.trackingAllowed).toBe(false);
            expect(gpc.setCookie).toBeNull();
            expect(gpc.json.visitorKey).toBeUndefined();

            const categoriesDenied = await postConsent(
                baseUrl,
                { TrackingConsentState: 'Granted', ConsentCategories: { analytics: false, enrichment: false } },
                { 'cf-ipcountry': 'US' },
            );
            expect(categoriesDenied.json.trackingAllowed).toBe(false);
            expect(categoriesDenied.setCookie).toBeNull();
            expect(store.visitors).toHaveLength(0);

            for (const state of ['Unknown', 'Denied']) {
                const keyless = await postConsent(baseUrl, { TrackingConsentState: state }, { 'cf-ipcountry': 'US' });
                expect(keyless.status).toBe(400);
                expect(keyless.json.errorCode).toBe('missing_visitor_key');
                expect(keyless.setCookie).toBeNull();
            }
            expect(store.visitors).toHaveLength(0);
        });
    });
});

const HUMAN_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36';
const BOT_USER_AGENT = 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)';

/** Extracts the raw `mj_vid` value from a `Set-Cookie` header ('' when absent). */
function readMintedCookieKey(setCookie: string | null): string {
    const match = setCookie?.match(new RegExp(`${VISITOR_COOKIE_NAME}=([^;]*)`));
    return match ? decodeURIComponent(match[1]) : '';
}

function makeSystemUser(): UserInfo {
    return new UserInfo(null, { ID: 'u-sys', Name: 'sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });
}

function makeRunViewResult<T>(rows: T[]): RunViewResult<T> {
    return {
        Success: true,
        Results: rows,
        UserViewRunID: '',
        RowCount: rows.length,
        TotalRowCount: rows.length,
        ExecutionTime: 0,
        ErrorMessage: '',
    };
}

function makeTransactionScope(): EntityTransactionScope {
    return { IsNested: false, Commit: vi.fn(async () => undefined), Rollback: vi.fn(async () => undefined) };
}

/** Transaction surface `RunInEntityTransaction` probes on a provider. */
interface TransactionalFakeProvider {
    SupportsEntityTransactions: boolean;
    BeginEntityTransaction: () => Promise<EntityTransactionScope>;
}

/** JSON body returned by `/engagement/consent` (success or error). */
interface ConsentResponseJson {
    success: boolean;
    errorCode?: string;
    trackingAllowed?: boolean;
    enrichmentAllowed?: boolean;
    visitorKey?: string;
}

/** Single beacon event sent by the minting tests. */
interface BeaconTestEvent {
    EventType: string;
    PageURL?: string;
    isWebDriver?: boolean;
}

/** A single event, or an `{ events: [...] }` batch. */
type BeaconTestBody = BeaconTestEvent | { events: BeaconTestEvent[] };

/** Minimal erasable visitor row returned by the fake provider's RunView. */
interface FakeErasableVisitor {
    ID: string;
    MergedIntoVisitorID: string | null;
    IsErased: boolean;
    LatestResult: { CompleteMessage: string };
    Save: () => Promise<boolean>;
}

describe('/engagement/forget transaction isolation (TestRatchet)', () => {
    function mountForget(provider: IMetadataProvider): Application {
        const app = express();
        app.use(
            '/engagement',
            CreateEngagementBeaconRouter({
                PublicEdgeGuard: (_req, _res, next) => next(),
                ResolveProvider: async () => provider,
                ResolveContextUser: () => makeSystemUser(),
            }),
        );
        return app;
    }

    async function postForget(
        app: Application,
        cookieValue: string,
    ): Promise<{ status: number; setCookie: string | null; json: { success: boolean; visitorsErased: number } }> {
        return withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=${cookieValue}` },
                body: '{}',
            });
            const json = (await res.json()) as { success: boolean; visitorsErased: number };
            return { status: res.status, setCookie: res.headers.get('set-cookie'), json };
        });
    }

    it('returns 200 for an unknown visitor without opening a transaction on the shared provider', async () => {
        const begin = vi.fn(async (): Promise<EntityTransactionScope> => makeTransactionScope());
        const shared = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: begin,
            RunView: vi.fn(async <T>(): Promise<RunViewResult<T>> => makeRunViewResult<T>([])),
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider & IRunViewProvider> & TransactionalFakeProvider as IMetadataProvider;

        const res = await postForget(mountForget(shared), 'never-seen-visitor-key');

        expect(res.status).toBe(200);
        expect(begin).not.toHaveBeenCalled();
        expect(res.json.success).toBe(true);
        expect(res.json.visitorsErased).toBe(0);
    });

    it('runs ForgetVisitor on a per-request CreateIndependentInstance() provider, never the shared one', async () => {
        const visitor: FakeErasableVisitor = {
            ID: '33333333-3333-4333-8333-333333333333',
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const beginIsolated = vi.fn(async (): Promise<EntityTransactionScope> => makeTransactionScope());
        const isolated = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: beginIsolated,
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> =>
                makeRunViewResult<T>(
                    (typeof p.ExtraFilter === 'string' && p.ExtraFilter.includes('VisitorKeyHash') ? [visitor] : []) as T[],
                ),
            ),
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider & IRunViewProvider> & TransactionalFakeProvider as IMetadataProvider;
        const beginShared = vi.fn(async (): Promise<EntityTransactionScope> => makeTransactionScope());
        const sharedRunView = vi.fn(async <T>(): Promise<RunViewResult<T>> => makeRunViewResult<T>([]));
        const createIndependentInstance = vi.fn(async (): Promise<IMetadataProvider> => isolated);
        const shared = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: beginShared,
            CreateIndependentInstance: createIndependentInstance,
            RunView: sharedRunView,
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            EntityByName: () => undefined,
        } as Partial<IMetadataProvider & IRunViewProvider> & TransactionalFakeProvider as IMetadataProvider;

        const res = await postForget(mountForget(shared), 'isolated-forget-key');

        expect(res.status).toBe(200);
        expect(createIndependentInstance).toHaveBeenCalledTimes(1);
        expect(beginShared).not.toHaveBeenCalled();
        expect(sharedRunView).not.toHaveBeenCalled();
        expect(beginIsolated).toHaveBeenCalledTimes(1);
        expect(visitor.Save).toHaveBeenCalledTimes(1);
        expect(res.json.visitorsErased).toBe(1);
        expect(res.setCookie).toContain('Max-Age=0');
    });
});

describe('request-scoped provider composition (one provider per request)', () => {
    /** A fake provider that records every entity it served views for. */
    interface TrackedProvider {
        Provider: IMetadataProvider;
        ServedEntities: string[];
    }

    function endpointRow(): Record<string, unknown> {
        return {
            ID: 'ep-composition',
            PublicKey: 'pk_live_marketing_pages',
            Slug: null,
            ResourceType: 'Page',
            ResourceTypeDetails: null,
            ResourceEntityID: '',
            ResourceRecordID: '',
            Status: 'Active',
            AllowAnyOrigin: true,
            AllowedOrigins: null,
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: null,
        };
    }

    function createTrackedProvider(cloneFactory?: () => Promise<IMetadataProvider>): TrackedProvider {
        const served: string[] = [];
        const provider = {
            EntityByName: () => undefined,
            RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                served.push(p.EntityName ?? '');
                return makeRunViewResult<T>((p.EntityName === 'MJ: Public Endpoints' ? [endpointRow()] : []) as T[]);
            }),
            RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            ...(cloneFactory ? { CreateIndependentInstance: cloneFactory } : {}),
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        return { Provider: provider, ServedEntities: served };
    }

    /** Visitor service whose consent / erasure calls record the provider they were handed. */
    function createRecordingVisitorService(handledBy: IMetadataProvider[]): CoreVisitorService {
        const visitorService = new CoreVisitorService();
        vi.spyOn(visitorService, 'ForgetVisitor').mockImplementation(async (_input, _user, provider) => {
            handledBy.push(provider);
            return { Success: true, Errors: [], VisitorsErased: 0, ErasedVisitorIDs: [], EventsAnonymized: 0, NotesArchived: 0, ConversationsCleared: 0 };
        });
        vi.spyOn(visitorService, 'GetOrCreateVisitor').mockImplementation(async (_input, _user, provider) => {
            handledBy.push(provider);
            return {
                Visitor: { ID: 'vis-composition', JurisdictionID: null, Configuration: null, ConfigurationObject: null } as MJVisitorEntity,
                Created: true,
                VisitorKeyHash: HashVisitorKey('composition'),
                IsErased: false,
                ConsentDecision: { TrackingAllowed: true, EnrichmentAllowed: true, Reason: 'allowed' },
            };
        });
        return visitorService;
    }

    async function post(baseUrl: string, path: string, cookieKey: string, body: Record<string, unknown>): Promise<number> {
        const res = await fetch(`${baseUrl}/engagement/${path}`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                origin: 'https://marketing.example.com',
                'user-agent': HUMAN_USER_AGENT,
                'cf-ipcountry': 'US',
                cookie: `${VISITOR_COOKIE_NAME}=${cookieKey}`,
                [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
            },
            body: JSON.stringify(body),
        });
        return res.status;
    }

    it('creates exactly one isolated instance per request (production ProviderAlreadyIsolated composition), distinct across concurrent requests', async () => {
        const created: TrackedProvider[] = [];
        // Mirrors coreRoutes: `ResolveProvider: () => CreateIsolatedProvider()` (one CreateIndependentInstance per call).
        const createIsolatedProvider = vi.fn(async (): Promise<IMetadataProvider> => {
            const tracked = createTrackedProvider();
            created.push(tracked);
            return tracked.Provider;
        });
        const handledBy: IMetadataProvider[] = [];
        const app = express();
        app.use('/engagement', CreateEngagementBeaconRouter({
            ResolveProvider: () => createIsolatedProvider(),
            ProviderAlreadyIsolated: true,
            ResolveContextUser: () => makeSystemUser(),
            CacheTtlMs: 0, // cold endpoint cache on every request
            VisitorService: createRecordingVisitorService(handledBy),
            RateLimiter: new InMemoryPublicRateLimiter(),
        }));

        await withServer(app, async (baseUrl) => {
            const statuses = await Promise.all([
                post(baseUrl, 'forget', 'composition-forget-1', {}),
                post(baseUrl, 'consent', 'composition-consent', { TrackingConsentState: 'Granted' }),
                post(baseUrl, 'forget', 'composition-forget-2', {}),
                post(baseUrl, 'events', 'composition-events', { EventType: 'Page View' }),
            ]);
            expect(statuses).toEqual([200, 200, 200, 202]);
        });

        expect(createIsolatedProvider).toHaveBeenCalledTimes(4);
        expect(new Set(created.map((c) => c.Provider)).size).toBe(4);
        // Each request's single instance served its own endpoint lookup (the guard never resolved a second one) ...
        for (const tracked of created) {
            expect(tracked.ServedEntities.filter((e) => e === 'MJ: Public Endpoints')).toHaveLength(1);
        }
        // ... and the same instance (never a re-clone) ran the transactional consent / erasure work.
        expect(handledBy).toHaveLength(3);
        expect(new Set(handledBy).size).toBe(3);
        for (const provider of handledBy) {
            expect(created.some((c) => c.Provider === provider)).toBe(true);
        }
    });

    it('resolves a shared provider once per request and clones it exactly once for /forget when not already isolated', async () => {
        const isolated = createTrackedProvider();
        const cloneShared = vi.fn(async (): Promise<IMetadataProvider> => isolated.Provider);
        const shared = createTrackedProvider(cloneShared);
        const resolveProvider = vi.fn(() => shared.Provider);
        const handledBy: IMetadataProvider[] = [];
        const app = express();
        app.use('/engagement', CreateEngagementBeaconRouter({
            ResolveProvider: resolveProvider,
            ResolveContextUser: () => makeSystemUser(),
            CacheTtlMs: 0,
            VisitorService: createRecordingVisitorService(handledBy),
            RateLimiter: new InMemoryPublicRateLimiter(),
        }));

        await withServer(app, async (baseUrl) => {
            expect(await post(baseUrl, 'forget', 'shared-forget', {})).toBe(200);
            expect(resolveProvider).toHaveBeenCalledTimes(1);
            expect(cloneShared).toHaveBeenCalledTimes(1);
            expect(handledBy).toEqual([isolated.Provider]);
            expect(shared.ServedEntities).toEqual(['MJ: Public Endpoints']);

            expect(await post(baseUrl, 'events', 'shared-events', { EventType: 'Page View' })).toBe(202);
            expect(resolveProvider).toHaveBeenCalledTimes(2);
            expect(cloneShared).toHaveBeenCalledTimes(1);
        });
    });
});

describe('/engagement/events visitor-key minting: bots, cross-site cookies, and unknown jurisdictions', () => {
    let publishedBatches: EngagementIngestWorkPayload[];

    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
        publishedBatches = [];
        EngagementEventService.Instance.ResetBufferForTesting();
        EngagementEventService.Instance.Configure({
            FlushIntervalMs: 60_000,
            MaxBatchSize: 100,
            PublishBatch: async (payload) => {
                publishedBatches.push(payload);
            },
        });
    });

    function mountBeacon(overrides: Partial<EngagementBeaconRouterOptions> = {}): Application {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            RateLimiter: new InMemoryPublicRateLimiter(),
            TrustProxyHeaders: true,
            TrustCloudflareHeaders: true,
            ...overrides,
        });
        return app;
    }

    async function postEvents(
        app: Application,
        body: BeaconTestBody,
        headers: Record<string, string>,
    ): Promise<{ status: number; setCookie: string | null; json: { visitorKey?: string; machineEvents: number } }> {
        return withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: makeEndpoint().PublicKey,
                    ...headers,
                },
                body: JSON.stringify(body),
            });
            const json = (await res.json()) as { visitorKey?: string; machineEvents: number };
            return { status: res.status, setCookie: res.headers.get('set-cookie'), json };
        });
    }

    async function flushedEvents(): Promise<EngagementIngestWorkPayload['Events']> {
        await EngagementEventService.Instance.Flush();
        return publishedBatches.flatMap((b) => b.Events);
    }

    it('does not mint mj_vid, Set-Cookie, or visitorKey for a cookie-less bot request', async () => {
        const result = await postEvents(
            mountBeacon(),
            { EventType: 'Page View', PageURL: 'https://marketing.example.com/' },
            { 'user-agent': BOT_USER_AGENT, 'cf-ipcountry': 'US' },
        );

        expect(result.status).toBe(202);
        expect(result.setCookie).toBeNull();
        expect(result.json.visitorKey).toBeUndefined();
        expect(result.json.machineEvents).toBe(1);
        const events = await flushedEvents();
        expect(events).toHaveLength(1);
        expect(events[0].IsMachineEvent).toBe(true);
        expect(events[0].VisitorKeyHash).toBeNull();
    });

    it('sets the minted mj_vid cookie but never echoes it as visitorKey by default (ReturnVisitorKeyInResponse: false)', async () => {
        const result = await postEvents(
            mountBeacon(),
            { EventType: 'Page View', PageURL: 'https://marketing.example.com/' },
            { 'user-agent': HUMAN_USER_AGENT, 'cf-ipcountry': 'US' },
        );

        expect(result.status).toBe(202);
        expect(result.json.visitorKey).toBeUndefined();
        const visitorKey = readMintedCookieKey(result.setCookie);
        expect(visitorKey).not.toBe('');
        expect(result.setCookie).toContain('SameSite=Lax');
        expect(result.setCookie).toContain('HttpOnly');
        const events = await flushedEvents();
        expect(events).toHaveLength(1);
        expect(events[0].VisitorKeyHash).toBe(HashVisitorKey(visitorKey));
    });

    it('echoes the minted key as visitorKey in the 202 body only when ReturnVisitorKeyInResponse is true', async () => {
        const result = await postEvents(
            mountBeacon({ ReturnVisitorKeyInResponse: true }),
            { EventType: 'Page View', PageURL: 'https://marketing.example.com/' },
            { 'user-agent': HUMAN_USER_AGENT, 'cf-ipcountry': 'US' },
        );

        expect(result.status).toBe(202);
        const cookieKey = readMintedCookieKey(result.setCookie);
        expect(result.json.visitorKey).toBe(cookieKey);
        const events = await flushedEvents();
        expect(events[0].VisitorKeyHash).toBe(HashVisitorKey(cookieKey));
    });

    it('attaches a minted key only to the human events of a mixed human + automation batch', async () => {
        const result = await postEvents(
            mountBeacon(),
            {
                events: [
                    { EventType: 'Page View', PageURL: 'https://marketing.example.com/human' },
                    { EventType: 'Page View', PageURL: 'https://marketing.example.com/driver', isWebDriver: true },
                ],
            },
            { 'user-agent': HUMAN_USER_AGENT, 'cf-ipcountry': 'US' },
        );

        expect(result.status).toBe(202);
        const visitorKey = readMintedCookieKey(result.setCookie);
        expect(visitorKey).not.toBe('');
        const events = await flushedEvents();
        expect(events).toHaveLength(2);
        expect(events[0].IsMachineEvent).toBe(false);
        expect(events[0].VisitorKeyHash).toBe(HashVisitorKey(visitorKey));
        expect(events[1].IsMachineEvent).toBe(true);
        expect(events[1].VisitorKeyHash).toBeNull();
    });

    it("emits SameSite=None; Secure (even with SecureCookies: false) plus Domain for cross-site deployments", async () => {
        const result = await postEvents(
            mountBeacon({ CookieSameSite: 'None', SecureCookies: false, CookieDomain: '.example.com' }),
            { EventType: 'Page View' },
            { 'user-agent': HUMAN_USER_AGENT, 'cf-ipcountry': 'US' },
        );

        expect(result.status).toBe(202);
        expect(result.setCookie).toContain('SameSite=None');
        expect(result.setCookie).toContain('Secure');
        expect(result.setCookie).toContain('Domain=.example.com');
    });

    it('blocks mj_vid minting by default (RequireOptInWhenJurisdictionUnknown: true) when the edge CountryCode is unknown', async () => {
        const result = await postEvents(mountBeacon(), { EventType: 'Page View' }, { 'user-agent': HUMAN_USER_AGENT });

        expect(result.status).toBe(202);
        expect(result.setCookie).toBeNull();
        expect(result.json.visitorKey).toBeUndefined();
    });

    it('mints mj_vid for an unknown edge CountryCode when RequireOptInWhenJurisdictionUnknown is false', async () => {
        const result = await postEvents(
            mountBeacon({ RequireOptInWhenJurisdictionUnknown: false, ReturnVisitorKeyInResponse: true }),
            { EventType: 'Page View' },
            { 'user-agent': HUMAN_USER_AGENT },
        );

        expect(result.status).toBe(202);
        expect(result.setCookie).toContain(`${VISITOR_COOKIE_NAME}=`);
        expect(result.json.visitorKey).toBe(readMintedCookieKey(result.setCookie));
    });
});

describe('/engagement/consent RequireOptInWhenJurisdictionUnknown', () => {
    function mountConsent(requireOptInWhenUnknown: boolean | undefined): Application {
        const endpoint = makeEndpoint();
        const visitorService = new CoreVisitorService();
        vi.spyOn(visitorService, 'GetOrCreateVisitor').mockResolvedValue({
            Visitor: { ID: 'vis-unknown-jurisdiction' } as MJVisitorEntity,
            Created: true,
            VisitorKeyHash: HashVisitorKey('unknown-jurisdiction-cookie'),
            IsErased: false,
            ConsentDecision: { TrackingAllowed: true, EnrichmentAllowed: true, Reason: 'allowed' },
        });
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => ({ Entities: [], EntityByName: () => undefined }) as Partial<IMetadataProvider> as IMetadataProvider,
            ResolveContextUser: async () => makeSystemUser(),
            VisitorService: visitorService,
            RateLimiter: new InMemoryPublicRateLimiter(),
            RequireOptInWhenJurisdictionUnknown: requireOptInWhenUnknown,
        });
        return app;
    }

    async function postUnknownConsent(app: Application): Promise<{ trackingAllowed: boolean }> {
        return withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=unknown-jurisdiction-cookie`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: makeEndpoint().PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Unknown' }),
            });
            expect(res.status).toBe(200);
            return (await res.json()) as { trackingAllowed: boolean };
        });
    }

    it('reports tracking blocked for an Unknown consent state with no jurisdiction by default', async () => {
        expect((await postUnknownConsent(mountConsent(undefined))).trackingAllowed).toBe(false);
    });

    it('reports tracking allowed for an Unknown consent state with no jurisdiction when the option is false', async () => {
        expect((await postUnknownConsent(mountConsent(false))).trackingAllowed).toBe(true);
    });

    it('reflects reconciled concurrent Denied and GPC state in /consent response instead of echoing request Granted', async () => {
        const endpoint = makeEndpoint();
        const visitorService = new CoreVisitorService();
        vi.spyOn(visitorService, 'GetOrCreateVisitor').mockResolvedValue({
            Visitor: {
                ID: 'vis-reconciled-optout',
                TrackingConsentState: 'Denied',
                IsErased: false,
                Configuration: JSON.stringify({ GlobalPrivacyControl: true }),
            } as MJVisitorEntity,
            Created: false,
            VisitorKeyHash: HashVisitorKey('reconciled-optout-cookie'),
            IsErased: false,
            ConsentDecision: { TrackingAllowed: false, EnrichmentAllowed: false, Reason: 'consent_denied' },
        });
        const updateSpy = vi.spyOn(visitorService, 'UpdateConsentState');
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            ResolveProvider: () => ({ Entities: [], EntityByName: () => undefined }) as Partial<IMetadataProvider> as IMetadataProvider,
            ResolveContextUser: async () => makeSystemUser(),
            VisitorService: visitorService,
            RateLimiter: new InMemoryPublicRateLimiter(),
        });

        await withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=reconciled-optout-cookie`,
                    'cf-ipcountry': 'US',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ TrackingConsentState: 'Granted' }),
            });
            expect(res.status).toBe(200);
            const body = (await res.json()) as {
                trackingConsentState: string;
                trackingAllowed: boolean;
                enrichmentAllowed: boolean;
            };
            expect(body.trackingConsentState).toBe('Denied');
            expect(body.trackingAllowed).toBe(false);
            expect(body.enrichmentAllowed).toBe(false);
            expect(updateSpy).not.toHaveBeenCalled();
        });
    });
});

describe('EngagementBeaconRouter — Turnstile and signed Honeypot enforcement (TestRatchet)', () => {
    it('fails closed with 403 turnstile_failed and 403 honeypot_failed after deferred body parsing', async () => {
        const endpoints = new Map<string, PublicEdgePolicyRecord>([
            [
                'pk_live_turnstile_req',
                {
                    ID: 'ep-ts',
                    PublicKey: 'pk_live_turnstile_req',
                    Status: 'Active',
                    AllowAnyOrigin: false,
                    AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                    AllowedFrameDomains: null,
                    RequireTurnstile: true,
                    Configuration: { MaxBodyBytes: 4096 },
                },
            ],
            [
                'pk_live_signed_hp',
                {
                    ID: 'ep-hp',
                    PublicKey: 'pk_live_signed_hp',
                    Status: 'Active',
                    AllowAnyOrigin: false,
                    AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                    AllowedFrameDomains: null,
                    RequireTurnstile: false,
                    Configuration: {
                        MaxBodyBytes: 4096,
                        Honeypot: { Enabled: true, FieldName: '_mj_hp', MinFillDurationMs: 1500 },
                    },
                },
            ],
        ]);
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => endpoints.get(key) ?? null,
            HoneypotSecret: 'super-secret-honeypot-hmac-key',
            TrustProxyHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            const tsRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_turnstile_req',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(tsRes.status).toBe(403);
            expect(((await tsRes.json()) as { errorCode: string }).errorCode).toBe('turnstile_failed');

            const hpRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_signed_hp',
                },
                body: JSON.stringify({ EventType: 'Page View', Honeypot: { Value: 'bot-trap' } }),
            });
            expect(hpRes.status).toBe(403);
            expect(((await hpRes.json()) as { errorCode: string }).errorCode).toBe('honeypot_failed');
        });
    });

    it('enforces signed Honeypot tokens (missing, valid, replayed) and nested Payload trap fields', async () => {
        const secret = 'super-secret-honeypot-hmac-key';
        const endpoint: PublicEdgePolicyRecord = {
            ID: 'ep-hp-full',
            PublicKey: 'pk_live_signed_hp_full',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: {
                MaxBodyBytes: 4096,
                Honeypot: { Enabled: true, FieldName: '_mj_hp', MinFillDurationMs: 1500 },
            },
        };
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            HoneypotSecret: secret,
            TrustProxyHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            // Missing signed timestamp token when HoneypotSecret is configured -> 403 honeypot_failed
            const missingTokenRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(missingTokenRes.status).toBe(403);
            expect(((await missingTokenRes.json()) as { errorCode: string }).errorCode).toBe('honeypot_failed');

            // Populated Payload[fieldName] trap -> 403 honeypot_failed even with a valid token
            const challengeForTrap = CreateHoneypotChallenge({
                Secret: secret,
                EndpointKey: endpoint.PublicKey,
                NowMs: Date.now() - 5000,
            });
            const nestedTrapRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                    'x-mj-honeypot-token': challengeForTrap.TimestampToken,
                },
                body: JSON.stringify({ EventType: 'Page View', Payload: { _mj_hp: 'nested-bot-trap' } }),
            });
            expect(nestedTrapRes.status).toBe(403);
            expect(((await nestedTrapRes.json()) as { errorCode: string }).errorCode).toBe('honeypot_failed');

            // Valid signed challenge token after MinFillDurationMs -> 202 Accepted
            const validChallenge = CreateHoneypotChallenge({
                Secret: secret,
                EndpointKey: endpoint.PublicKey,
                NowMs: Date.now() - 5000,
            });
            const okRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                    'x-mj-honeypot-token': validChallenge.TimestampToken,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(okRes.status).toBe(202);

            // Replaying the same single-use challenge token -> 403 honeypot_failed
            const replayRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                    'x-mj-honeypot-token': validChallenge.TimestampToken,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(replayRes.status).toBe(403);
            expect(((await replayRes.json()) as { errorCode: string }).errorCode).toBe('honeypot_failed');
        });
    });

    it('accepts valid Turnstile tokens via body or header after deferred body parsing and forwards RemoteIp + ExpectedHostnames', async () => {
        const verifiedCalls: Array<{ response?: string; remoteip?: string }> = [];
        const verifier = new TurnstileVerifier({
            SecretKey: 'test-turnstile-secret',
            FetchFn: async (_url, init) => {
                const payload = JSON.parse(String(init?.body ?? '{}')) as { response?: string; remoteip?: string };
                verifiedCalls.push(payload);
                const solvedHostname = payload.response === 'foreign-host-token' ? 'evil.example.net' : 'marketing.example.com';
                return new Response(
                    JSON.stringify({ success: true, hostname: solvedHostname }),
                    { status: 200, headers: { 'content-type': 'application/json' } },
                );
            },
        });
        const guard = new PublicEdgeGuard({
            TurnstileVerifier: verifier,
            EndpointResolver: new PublicEndpointResolver({
                LoadByPublicKey: async (key) =>
                    key === 'pk_live_turnstile_ok'
                        ? {
                              ID: 'ep-ts-ok',
                              PublicKey: 'pk_live_turnstile_ok',
                              Slug: null,
                              ResourceType: 'Page',
                              ResourceTypeDetails: null,
                              ResourceEntityID: '',
                              ResourceRecordID: '',
                              Status: 'Active',
                              AllowAnyOrigin: false,
                              AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                              AllowedFrameDomains: null,
                              RequireTurnstile: true,
                              Configuration: null,
                          }
                        : null,
            }),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });
        const app = express();
        MountEngagementBeaconRoute(app, { Guard: guard });

        await withServer(app, async (baseUrl) => {
            const okRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_turnstile_ok',
                },
                body: JSON.stringify({ EventType: 'Page View', TurnstileToken: 'valid-ts-token-123' }),
            });
            expect(okRes.status).toBe(202);
            expect(verifiedCalls).toHaveLength(1);
            expect(verifiedCalls[0]?.response).toBe('valid-ts-token-123');
            expect(verifiedCalls[0]?.remoteip).toBeTruthy();

            // Token solved on a foreign hostname must fail closed against AllowedOrigins ExpectedHostnames
            const foreignRes = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_turnstile_ok',
                    'x-turnstile-token': 'foreign-host-token',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(foreignRes.status).toBe(403);
            expect(((await foreignRes.json()) as { errorCode: string }).errorCode).toBe('turnstile_failed');
        });
    });
});

describe('EngagementBeaconRouter — untrusted proxy & Cloudflare header spoofing defense (TestRatchet)', () => {
    it('prevents rotating CF-Connecting-IP from bypassing IP rate limits and X-MJ-Country from bypassing RequireOptInWhenJurisdictionUnknown', async () => {
        const endpoint: PublicEdgePolicyRecord = {
            ID: 'ep-rl',
            PublicKey: 'pk_live_spoof_guard',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: { MaxBodyBytes: 4096, RateLimit: { WindowMs: 60_000, MaxRequests: 1 } },
        };
        const app = express();
        // Simulate an L7 reverse proxy (e.g. AWS ALB / Nginx) where X-Forwarded-For is trusted, NOT Cloudflare
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            TrustProxyHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            const first = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    'x-forwarded-for': '198.51.100.42',
                    'cf-connecting-ip': '203.0.113.1',
                    'x-mj-country': 'US',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(first.status).toBe(202);
            // Unstandardized X-MJ-Country header must not defeat RequireOptInWhenJurisdictionUnknown
            expect(first.headers.get('set-cookie')).toBeNull();

            const second = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    'x-forwarded-for': '198.51.100.42',
                    'cf-connecting-ip': '203.0.113.2',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            // Rotating CF-Connecting-IP behind a non-Cloudflare proxy must not bypass MaxRequests=1
            expect(second.status).toBe(429);
        });
    });

    it('fails closed on proxy and Cloudflare headers by default when TrustProxyHeaders and TrustCloudflareHeaders are omitted', async () => {
        const endpoint: PublicEdgePolicyRecord = {
            ID: 'ep-default-closed',
            PublicKey: 'pk_live_default_closed',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: { MaxBodyBytes: 4096, RateLimit: { WindowMs: 60_000, MaxRequests: 1 } },
        };
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
        });

        await withServer(app, async (baseUrl) => {
            const first = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    'x-forwarded-for': '198.51.100.1',
                    'cf-connecting-ip': '203.0.113.10',
                    'cf-ipcountry': 'US',
                    'cloudfront-viewer-country': 'US',
                    'x-mj-country': 'US',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(first.status).toBe(202);
            // Proxy/geo headers are ignored by default -> unknown country -> no cookie minted under default RequireOptInWhenJurisdictionUnknown
            expect(first.headers.get('set-cookie')).toBeNull();

            const second = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    'x-forwarded-for': '198.51.100.2',
                    'cf-connecting-ip': '203.0.113.11',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            // Rotating X-Forwarded-For / CF-Connecting-IP must NOT bypass IP rate limiting when TrustProxyHeaders is false
            expect(second.status).toBe(429);
        });
    });

    it('ignores spoofed CF-IPCountry on non-Cloudflare proxies so CloudFront/Vercel geo headers remain authoritative', async () => {
        const endpoint: PublicEdgePolicyRecord = {
            ID: 'ep-cf-geo',
            PublicKey: 'pk_live_cf_geo_spoof',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: { MaxBodyBytes: 4096 },
        };
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            TrustProxyHeaders: true,
        });

        await withServer(app, async (baseUrl) => {
            // Spoofed CF-IPCountry: US must NOT override authoritative CloudFront-Viewer-Country: DE (GDPR opt-in)
            const res = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    'user-agent': 'Mozilla/5.0 Chrome/131.0.0.0 Safari/537.36',
                    'cf-ipcountry': 'US',
                    'cloudfront-viewer-country': 'DE',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: endpoint.PublicKey,
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(res.status).toBe(202);
            expect(res.headers.get('set-cookie')).toBeNull();
        });
    });
});

describe('EngagementBeaconRouter — header-keyed credentialed CORS OPTIONS preflight (TestRatchet)', () => {
    it('emits 204 with Access-Control-Allow-Origin and Access-Control-Allow-Credentials: true when browser omits X-MJ-Public-Key on OPTIONS preflight', async () => {
        const guard = new PublicEdgeGuard({
            PreflightAllowedOrigins: ['https://marketing.example.com'],
            EndpointResolver: new PublicEndpointResolver({
                LoadByPublicKey: async (key) =>
                    key === 'pk_live_preflight'
                        ? {
                              ID: 'ep-pf',
                              PublicKey: 'pk_live_preflight',
                              Slug: null,
                              ResourceType: 'Page',
                              ResourceTypeDetails: null,
                              ResourceEntityID: '',
                              ResourceRecordID: '',
                              Status: 'Active',
                              AllowAnyOrigin: false,
                              AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                              AllowedFrameDomains: null,
                              RequireTurnstile: false,
                              Configuration: null,
                          }
                        : null,
            }),
            RateLimiter: new InMemoryPublicRateLimiter(),
        });
        const app = express();
        MountEngagementBeaconRoute(app, { Guard: guard });

        await withServer(app, async (baseUrl) => {
            const preflight = await fetch(`${baseUrl}/engagement/events`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://marketing.example.com',
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
            });
            expect(preflight.status).toBe(204);
            expect(preflight.headers.get('access-control-allow-origin')).toBe('https://marketing.example.com');
            expect(preflight.headers.get('access-control-allow-credentials')).toBe('true');
        });
    });

    it('supports PreflightAllowedOrigins on EngagementBeaconGuardOptions while failing closed with 403 cors_origin_denied for unlisted origins', async () => {
        const endpoint = makeEndpoint();
        const app = express();
        MountEngagementBeaconRoute(app, {
            ResolveEndpoint: async (key) => (key === endpoint.PublicKey ? endpoint : null),
            PreflightAllowedOrigins: ['https://marketing.example.com'],
        });

        await withServer(app, async (baseUrl) => {
            const allowedPreflight = await fetch(`${baseUrl}/engagement/events`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://marketing.example.com',
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
            });
            expect(allowedPreflight.status).toBe(204);
            expect(allowedPreflight.headers.get('access-control-allow-origin')).toBe('https://marketing.example.com');
            expect(allowedPreflight.headers.get('access-control-allow-credentials')).toBe('true');

            const deniedPreflight = await fetch(`${baseUrl}/engagement/events`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://evil.attacker.invalid',
                    'access-control-request-method': 'POST',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
            });
            expect(deniedPreflight.status).toBe(403);
            expect(((await deniedPreflight.json()) as { errorCode: string }).errorCode).toBe('cors_origin_denied');
            expect(deniedPreflight.headers.get('access-control-allow-origin')).toBeNull();
            expect(deniedPreflight.headers.get('access-control-allow-credentials')).toBeNull();
        });
    });
});

describe('UUID boundary validation on /engagement/consent, /engagement/forget, and CoreVisitorService (TestRatchet)', () => {
    it('rejects non-UUID JurisdictionID and ApplicationID with 400 without opening transactions or issuing invalid UUID SQL', async () => {
        const beginTx = vi.fn(async () => ({ IsNested: false, Commit: vi.fn(async () => {}), Rollback: vi.fn(async () => {}) }));
        const runView = vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
            const filter = p.ExtraFilter ?? '';
            if (p.EntityName === 'MJ: Jurisdictions') {
                const idMatch = /ID\s*=\s*'([^']*)'/i.exec(filter);
                if (idMatch && !IsValidUUID(idMatch[1])) {
                    return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '22P02: invalid input syntax for type uuid' };
                }
                if (/Code\s*=\s*'DE'/i.test(filter)) {
                    return { Success: true, Results: [{ ID: '10000000-0000-4000-8000-000000000001', Code: 'DE', Status: 'Active' } as unknown as T], UserViewRunID: '', RowCount: 1, TotalRowCount: 1, ExecutionTime: 0, ErrorMessage: '' };
                }
            }
            if (p.EntityName === 'MJ: Conversations') {
                const appMatch = /ApplicationID\s*=\s*'([^']*)'/i.exec(filter);
                if (appMatch && !IsValidUUID(appMatch[1])) {
                    return { Success: false, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '22P02: invalid input syntax for type uuid' };
                }
            }
            return { Success: true, Results: [], UserViewRunID: '', RowCount: 0, TotalRowCount: 0, ExecutionTime: 0, ErrorMessage: '' };
        });
        const provider = {
            SupportsEntityTransactions: true,
            BeginEntityTransaction: beginTx,
            EntityByName: () => undefined,
            GetEntityObject: async <T>() => ({ ID: '20000000-0000-4000-8000-000000000001', LatestResult: { CompleteMessage: '' }, NewRecord: () => {}, Save: async () => true } as unknown as T),
            RunView: runView,
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });

        const app = express();
        app.use('/engagement', CreateEngagementBeaconRouter({
            PublicEdgeGuard: (_req, _res, next) => next(),
            ResolveProvider: () => provider,
            ResolveContextUser: () => user,
        }));

        await withServer(app, async (baseUrl) => {
            const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=bad-jur-key` },
                body: JSON.stringify({ TrackingConsentState: 'Denied', JurisdictionID: 'not-a-uuid' }),
            });
            expect(consentRes.status).toBe(400);
            expect(await consentRes.json()).toMatchObject({ success: false, errorCode: 'invalid_jurisdiction_id' });

            const consentNonStringRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=bad-jur-key` },
                body: JSON.stringify({ TrackingConsentState: 'Denied', jurisdictionId: 12345 }),
            });
            expect(consentNonStringRes.status).toBe(400);
            expect(await consentNonStringRes.json()).toMatchObject({ success: false, errorCode: 'invalid_jurisdiction_id' });

            const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=bad-app-key` },
                body: JSON.stringify({ ApplicationID: 'marketing-app-slug' }),
            });
            expect(forgetRes.status).toBe(400);
            expect(await forgetRes.json()).toMatchObject({ success: false, errorCode: 'invalid_application_id' });

            const forgetNonStringRes = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=bad-app-key` },
                body: JSON.stringify({ applicationId: { nested: true } }),
            });
            expect(forgetNonStringRes.status).toBe(400);
            expect(await forgetNonStringRes.json()).toMatchObject({ success: false, errorCode: 'invalid_application_id' });
            expect(beginTx).not.toHaveBeenCalled();
        });

        const fallbackDe = await CoreVisitorService.Instance.FindActiveJurisdiction('not-a-uuid', 'DE', user, provider);
        expect(fallbackDe?.Code).toBe('DE');
        await expect(CoreVisitorService.Instance.FindActiveJurisdiction('not-a-uuid', null, user, provider)).resolves.toBeNull();

        const directForget = await CoreVisitorService.Instance.ForgetVisitor({ RawVisitorKey: 'bad-app-key', ApplicationID: 'not-a-uuid' }, user, provider);
        expect(directForget.Success).toBe(false);
        expect(beginTx).not.toHaveBeenCalled();
    });
});

describe('ConsentCategories schema -> validator -> consumer round-trip (TestRatchet)', () => {
    it('rejects non-boolean and non-object ConsentCategories on /engagement/consent with 400 without minting mj_vid and fails closed in EvaluateVisitorConsent', async () => {
        const savedVisitors: Array<Record<string, unknown>> = [];
        const provider = {
            EntityByName: () => undefined,
            GetEntityObject: async <T>() => {
                const state: Record<string, unknown> = {};
                return new Proxy(
                    {
                        LatestResult: { CompleteMessage: '' },
                        NewRecord: () => {
                            state.ID = '20000000-0000-4000-8000-000000000099';
                        },
                        Save: async () => {
                            savedVisitors.push({ ...state });
                            return true;
                        },
                    },
                    {
                        get: (t, p: string) => (p in t ? (t as Record<string, unknown>)[p] : (state[p] ?? null)),
                        set: (t, p: string, v: unknown) => {
                            if (p in t) (t as Record<string, unknown>)[p] = v;
                            else state[p] = v;
                            return true;
                        },
                    },
                ) as unknown as T;
            },
            RunView: async <T>(): Promise<RunViewResult<T>> => ({
                Success: true,
                Results: [],
                UserViewRunID: '',
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
            }),
        } as Partial<IMetadataProvider & IRunViewProvider> as IMetadataProvider;
        const user = new UserInfo(null, { ID: 'u-1', Name: 'Sys', Email: 'sys@example.com', IsActive: true, Type: 'Owner' });

        const app = express();
        app.use('/engagement', CreateEngagementBeaconRouter({
            PublicEdgeGuard: (_req, _res, next) => next(),
            ResolveProvider: () => provider,
            ResolveContextUser: () => user,
        }));

        await withServer(app, async (baseUrl) => {
            const stringBoolRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: { analytics: 'false', enrichment: 'false' },
                }),
            });
            expect(stringBoolRes.status).toBe(400);
            expect(stringBoolRes.headers.get('set-cookie')).toBeNull();
            expect(await stringBoolRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const nonObjectRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: 'none',
                }),
            });
            expect(nonObjectRes.status).toBe(400);
            expect(nonObjectRes.headers.get('set-cookie')).toBeNull();
            expect(await nonObjectRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const arrayRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: [true, false],
                }),
            });
            expect(arrayRes.status).toBe(400);
            expect(arrayRes.headers.get('set-cookie')).toBeNull();
            expect(await arrayRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const protoKeyRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: '{"TrackingConsentState":"Granted","ConsentCategories":{"__proto__":true}}',
            });
            expect(protoKeyRes.status).toBe(400);
            expect(protoKeyRes.headers.get('set-cookie')).toBeNull();
            expect(await protoKeyRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const constructorKeyRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: { constructor: true },
                }),
            });
            expect(constructorKeyRes.status).toBe(400);
            expect(await constructorKeyRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const emptyKeyRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: { '': true },
                }),
            });
            expect(emptyKeyRes.status).toBe(400);
            expect(await emptyKeyRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const longKeyRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: { ['a'.repeat(65)]: true },
                }),
            });
            expect(longKeyRes.status).toBe(400);
            expect(await longKeyRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });

            const tooManyKeys: Record<string, boolean> = {};
            for (let i = 0; i < 33; i++) {
                tooManyKeys[`cat_${i}`] = true;
            }
            const tooManyKeysRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                    TrackingConsentState: 'Granted',
                    ConsentCategories: tooManyKeys,
                }),
            });
            expect(tooManyKeysRes.status).toBe(400);
            expect(await tooManyKeysRes.json()).toMatchObject({ success: false, errorCode: 'invalid_consent_categories' });
            expect(savedVisitors).toHaveLength(0);
        });

        const decision = EvaluateVisitorConsent({
            TrackingConsentState: 'Granted',
            JurisdictionCode: 'DE',
            ConsentCategories: { analytics: 'false' as unknown as boolean, enrichment: 0 as unknown as boolean },
        });
        expect(decision.TrackingAllowed).toBe(false);
        expect(decision.EnrichmentAllowed).toBe(false);

        const omittedDecision = EvaluateVisitorConsent({
            TrackingConsentState: 'Granted',
            JurisdictionCode: 'DE',
            ConsentCategories: { marketing: true },
        });
        expect(omittedDecision.TrackingAllowed).toBe(true);
        expect(omittedDecision.EnrichmentAllowed).toBe(true);

        const malformedContainerDecision = EvaluateVisitorConsent({
            TrackingConsentState: 'Granted',
            JurisdictionCode: 'US',
            ConsentCategories: 'none' as unknown as Record<string, boolean>,
        });
        expect(malformedContainerDecision.TrackingAllowed).toBe(false);
        expect(malformedContainerDecision.EnrichmentAllowed).toBe(false);
    });
});

describe('EngagementBeaconRouter — isolated provider lifecycle, dedup invalidation, and lazy allocation (TestRatchet)', () => {
    it('avoids DatabaseProviderBase prototype 500s, double-cloning, leaked isolated providers, skipped sharedProvider dedup invalidation, and eager provider creation on cached beacons', async () => {
        const sysUser = makeSystemUser();

        // 1. DatabaseProviderBase subclass inheriting base throwing CreateIndependentInstance must not 500 on /forget
        interface PrototypeDbProviderStub extends Partial<IMetadataProvider & IRunViewProvider> {
            CreateIndependentInstance: typeof DatabaseProviderBase.prototype.CreateIndependentInstance;
            BeginTransaction?: () => Promise<void>;
            CommitTransaction?: () => Promise<void>;
            RollbackTransaction?: () => Promise<void>;
        }
        const barePrototypeDbProvider = Object.assign(
            Object.create(DatabaseProviderBase.prototype, {
                Entities: { value: [], configurable: true },
            }) as PrototypeDbProviderStub,
            {
                EntityByName: () => undefined,
                RunView: async <T>(): Promise<RunViewResult<T>> => makeRunViewResult<T>([]),
                RunViews: async <T>(): Promise<RunViewResult<T>[]> => [],
            },
        ) as IMetadataProvider;
        const bareProtoApp = express();
        bareProtoApp.use('/engagement', CreateEngagementBeaconRouter({
            PublicEdgeGuard: (_req, _res, next) => next(),
            ResolveProvider: () => barePrototypeDbProvider,
            ResolveContextUser: () => sysUser,
        }));
        await withServer(bareProtoApp, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=bare-proto-db-key` },
                body: '{}',
            });
            expect(res.status).toBe(200);
        });

        const protoTombstoneSave = vi.fn(async () => true);
        const nonCloningDbProvider = Object.assign(
            Object.create(DatabaseProviderBase.prototype, {
                Entities: { value: [], configurable: true },
            }) as PrototypeDbProviderStub,
            {
                EntityByName: () => undefined,
                BeginTransaction: vi.fn(async () => undefined),
                CommitTransaction: vi.fn(async () => undefined),
                RollbackTransaction: vi.fn(async () => undefined),
                GetEntityObject: vi.fn(async <T>(): Promise<T> => ({
                    ID: '11111111-1111-4111-8111-111111111111',
                    NewRecord: () => undefined,
                    LatestResult: { CompleteMessage: '' },
                    Save: protoTombstoneSave,
                } as T)),
                RunView: async <T>(): Promise<RunViewResult<T>> => makeRunViewResult<T>([]),
                RunViews: async <T>(): Promise<RunViewResult<T>[]> => [],
            },
        ) as IMetadataProvider;
        const protoApp = express();
        protoApp.use('/engagement', CreateEngagementBeaconRouter({
            PublicEdgeGuard: (_req, _res, next) => next(),
            ResolveProvider: () => nonCloningDbProvider,
            ResolveContextUser: () => sysUser,
        }));
        await withServer(protoApp, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=proto-db-key` },
                body: '{}',
            });
            expect(res.status).toBe(200);
        });
        expect(protoTombstoneSave).toHaveBeenCalledTimes(1);

        // 2. Shared clonable provider (ProviderAlreadyIsolated: false): clone once, release+detach once, and invalidate sharedProvider dedup cache on direct-SQL GDPR event anonymization
        interface ClonableDirectSqlProvider extends Partial<IMetadataProvider & IRunViewProvider> {
            PlatformKey: string;
            ConfigData: { MJCoreSchemaName: string };
            SupportsEntityTransactions: boolean;
            BeginEntityTransaction: () => Promise<EntityTransactionScope>;
            CreateIndependentInstance: () => Promise<IMetadataProvider>;
            ReleaseIndependentInstance: () => Promise<void>;
            DetachInvalidationListeners: () => void;
            InvalidateRunViewDedupCache: (names?: readonly string[]) => void;
            QuoteSchemaAndView: (s: string, t: string) => string;
            QuoteIdentifier: (c: string) => string;
            BuildParameterPlaceholder: (i: number) => string;
            ExecuteSQL: <T = Record<string, unknown>>() => Promise<T[]>;
        }
        const visitorRow = {
            ID: '44444444-4444-4444-8444-444444444444',
            VisitorKeyHash: HashVisitorKey('shared-clonable-key'),
            MergedIntoVisitorID: null,
            IsErased: false,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const endpointProjection = {
            ID: 'ep-1',
            PublicKey: 'pk_live_marketing_pages',
            Slug: null,
            ResourceType: 'Page',
            ResourceTypeDetails: null,
            ResourceEntityID: '',
            ResourceRecordID: '',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: null,
        };
        const cloneSpy = vi.fn<() => Promise<IMetadataProvider>>();
        const releaseSpies: Array<ReturnType<typeof vi.fn>> = [];
        const detachSpies: Array<ReturnType<typeof vi.fn>> = [];
        const makeClonable = (onInvalidateDedup?: (names?: readonly string[]) => void): IMetadataProvider => {
            const release = vi.fn(async () => undefined);
            const detach = vi.fn(() => undefined);
            releaseSpies.push(release);
            detachSpies.push(detach);
            const stub: ClonableDirectSqlProvider = {
                PlatformKey: 'sqlserver',
                ConfigData: { MJCoreSchemaName: '__mj' },
                SupportsEntityTransactions: true,
                BeginEntityTransaction: vi.fn(async () => makeTransactionScope()),
                CreateIndependentInstance: cloneSpy,
                ReleaseIndependentInstance: release,
                DetachInvalidationListeners: detach,
                InvalidateRunViewDedupCache: vi.fn(onInvalidateDedup ?? (() => undefined)),
                QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
                QuoteIdentifier: (c: string) => `[${c}]`,
                BuildParameterPlaceholder: (i: number) => `@p${i}`,
                ExecuteSQL: vi.fn(async <T = Record<string, unknown>>(sql: string): Promise<T[]> =>
                    (sql.includes('sp_getapplock') ? [{ LockResult: 0 }] : [{ UpdatedCount: 1 }]) as T[],
                ),
                EntityByName: () => undefined,
                RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                    if (p.EntityName === 'MJ: Public Endpoints') {
                        return makeRunViewResult<T>([endpointProjection as T]);
                    }
                    if (p.EntityName === 'MJ: Visitors' && (p.ExtraFilter ?? '').includes('VisitorKeyHash')) {
                        return makeRunViewResult<T>([visitorRow as T]);
                    }
                    return makeRunViewResult<T>([]);
                }),
                RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            };
            return stub as IMetadataProvider;
        };
        cloneSpy.mockImplementation(async () => makeClonable());
        const sharedDedupInvalidations: Array<readonly string[] | undefined> = [];
        const sharedProvider = makeClonable((names) => sharedDedupInvalidations.push(names));
        releaseSpies.length = 0;
        detachSpies.length = 0;

        const sharedApp = express();
        sharedApp.use('/engagement', CreateEngagementBeaconRouter({
            PublicEdgeGuard: (_req, _res, next) => next(),
            ResolveProvider: () => sharedProvider,
            ResolveContextUser: () => sysUser,
        }));
        await withServer(sharedApp, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { 'content-type': 'application/json', cookie: `${VISITOR_COOKIE_NAME}=shared-clonable-key` },
                body: '{}',
            });
            expect(res.status).toBe(200);
        });
        expect(cloneSpy).toHaveBeenCalledTimes(1);
        expect(releaseSpies).toHaveLength(1);
        expect(releaseSpies[0]).toHaveBeenCalledTimes(1);
        expect(detachSpies[0]).toHaveBeenCalledTimes(1);
        expect(sharedDedupInvalidations.some((n) => n?.includes('MJ: Engagement Events'))).toBe(true);

        // 3. Production ProviderAlreadyIsolated: true: zero ResolveProvider calls on cached /events, no re-clone on /forget, and request provider released+detached
        cloneSpy.mockClear();
        releaseSpies.length = 0;
        detachSpies.length = 0;
        const createIsolatedFactory = vi.fn(async () => makeClonable());
        const prodApp = express();
        prodApp.use('/engagement', CreateEngagementBeaconRouter({
            ResolveProvider: () => createIsolatedFactory(),
            ProviderAlreadyIsolated: true,
            ResolveContextUser: () => sysUser,
            RateLimiter: new InMemoryPublicRateLimiter(),
        }));
        await withServer(prodApp, async (baseUrl) => {
            const headers = {
                'content-type': 'application/json',
                origin: 'https://marketing.example.com',
                [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
            };
            // Cold endpoint cache miss -> 1 isolated provider created & torn down
            const first = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(first.status).toBe(202);
            expect(createIsolatedFactory).toHaveBeenCalledTimes(1);

            // Warm endpoint cache hit -> 0 new isolated providers created
            const second = await fetch(`${baseUrl}/engagement/events`, {
                method: 'POST',
                headers,
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(second.status).toBe(202);
            expect(createIsolatedFactory).toHaveBeenCalledTimes(1);

            // /forget with warm endpoint cache -> 1 request provider created, 0 re-clones, and every created provider released+detached
            visitorRow.IsErased = false;
            const forget = await fetch(`${baseUrl}/engagement/forget`, {
                method: 'POST',
                headers: { ...headers, cookie: `${VISITOR_COOKIE_NAME}=shared-clonable-key` },
                body: '{}',
            });
            expect(forget.status).toBe(200);
        });
        expect(createIsolatedFactory).toHaveBeenCalledTimes(2);
        expect(cloneSpy).not.toHaveBeenCalled();
        for (const r of releaseSpies) expect(r).toHaveBeenCalledTimes(1);
        for (const d of detachSpies) expect(d).toHaveBeenCalledTimes(1);
    });

    it('skips ResolveProvider on cached /beacon and OPTIONS preflights, invalidates sharedProvider dedup cache on /consent direct-SQL opt-out, and walks multi-level ancestor chains', async () => {
        const sysUser = makeSystemUser();
        interface ConsentClonableProvider extends Partial<IMetadataProvider & IRunViewProvider> {
            PlatformKey: string;
            ConfigData: { MJCoreSchemaName: string };
            CreateIndependentInstance: () => Promise<IMetadataProvider>;
            ReleaseIndependentInstance: () => Promise<void>;
            DetachInvalidationListeners: () => void;
            InvalidateRunViewDedupCache: (names?: readonly string[]) => void;
            QuoteSchemaAndView: (s: string, t: string) => string;
            QuoteIdentifier: (c: string) => string;
            BuildParameterPlaceholder: (i: number) => string;
            ExecuteSQL: <T = Record<string, unknown>>() => Promise<T[]>;
        }
        const existingVisitor = {
            ID: '55555555-5555-4555-8555-555555555555',
            VisitorKeyHash: HashVisitorKey('consent-optout-key'),
            MergedIntoVisitorID: null,
            IsErased: false,
            TrackingConsentState: 'Granted',
            JurisdictionID: null,
            Configuration: null,
            ConfigurationObject: null,
            LatestResult: { CompleteMessage: '' },
            Save: vi.fn(async () => true),
        };
        const endpointProjection = {
            ID: 'ep-lazy',
            PublicKey: 'pk_live_marketing_pages',
            Slug: null,
            ResourceType: 'Page',
            ResourceTypeDetails: null,
            ResourceEntityID: '',
            ResourceRecordID: '',
            Status: 'Active',
            AllowAnyOrigin: false,
            AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
            AllowedFrameDomains: null,
            RequireTurnstile: false,
            Configuration: null,
        };
        const releaseSpy = vi.fn(async () => undefined);
        const detachSpy = vi.fn(() => undefined);
        const sharedDedupCalls: Array<readonly string[] | undefined> = [];
        const makeProvider = (
            onInvalidate?: (names?: readonly string[]) => void,
            cloneFn?: () => Promise<IMetadataProvider>,
        ): IMetadataProvider => {
            const stub: ConsentClonableProvider = {
                PlatformKey: 'sqlserver',
                ConfigData: { MJCoreSchemaName: '__mj' },
                CreateIndependentInstance: cloneFn ?? (async () => makeProvider()),
                ReleaseIndependentInstance: releaseSpy,
                DetachInvalidationListeners: detachSpy,
                InvalidateRunViewDedupCache: vi.fn(onInvalidate ?? (() => undefined)),
                QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
                QuoteIdentifier: (c: string) => `[${c}]`,
                BuildParameterPlaceholder: (i: number) => `@p${i}`,
                ExecuteSQL: vi.fn(async <T = Record<string, unknown>>(sql: string): Promise<T[]> =>
                    (sql.includes('sp_getapplock') ? [{ LockResult: 0 }] : [{ UpdatedCount: 1 }]) as T[],
                ),
                EntityByName: () => undefined,
                RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                    if (p.EntityName === 'MJ: Public Endpoints') {
                        return makeRunViewResult<T>([endpointProjection as T]);
                    }
                    if (p.EntityName === 'MJ: Visitors') {
                        return makeRunViewResult<T>([existingVisitor as T]);
                    }
                    return makeRunViewResult<T>([]);
                }),
                RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
            };
            return stub as IMetadataProvider;
        };

        const clonedForConsent = makeProvider();
        const cloneSharedSpy = vi.fn(async () => clonedForConsent);
        const sharedProvider = makeProvider((names) => sharedDedupCalls.push(names), cloneSharedSpy);
        const resolveProviderSpy = vi.fn(() => sharedProvider);

        const app = express();
        app.use('/engagement', CreateEngagementBeaconRouter({
            ResolveProvider: resolveProviderSpy,
            ResolveContextUser: () => sysUser,
            PreflightAllowedOrigins: ['https://marketing.example.com'],
            RateLimiter: new InMemoryPublicRateLimiter(),
        }));

        await withServer(app, async (baseUrl) => {
            // 1. Unkeyed OPTIONS preflight must NOT allocate/resolve a provider
            const unkeyedOptions = await fetch(`${baseUrl}/engagement/events`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://marketing.example.com',
                    'access-control-request-headers': 'content-type, x-mj-public-key',
                },
            });
            expect(unkeyedOptions.status).toBe(204);
            expect(resolveProviderSpy).toHaveBeenCalledTimes(0);

            // 2. Cold /beacon populates endpoint cache (1 ResolveProvider call, 0 clones)
            const coldBeacon = await fetch(`${baseUrl}/engagement/beacon`, {
                method: 'POST',
                headers: {
                    'content-type': 'text/plain',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(coldBeacon.status).toBe(202);
            expect(resolveProviderSpy).toHaveBeenCalledTimes(1);

            // 3. Warm /beacon and keyed OPTIONS preflight make 0 additional ResolveProvider calls
            const warmBeacon = await fetch(`${baseUrl}/engagement/beacon`, {
                method: 'POST',
                headers: {
                    'content-type': 'text/plain',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
                },
                body: JSON.stringify({ EventType: 'Page View' }),
            });
            expect(warmBeacon.status).toBe(202);
            const warmOptions = await fetch(`${baseUrl}/engagement/events`, {
                method: 'OPTIONS',
                headers: {
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
                },
            });
            expect(warmOptions.status).toBe(204);
            expect(resolveProviderSpy).toHaveBeenCalledTimes(1);

            // 4. /consent direct-SQL opt-out clones once, invalidates sharedProvider dedup cache for MJ: Visitors, and tears down the clone
            const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=consent-optout-key`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
                },
                body: JSON.stringify({ TrackingConsentState: 'Denied' }),
            });
            expect(consentRes.status).toBe(200);
        });

        expect(resolveProviderSpy).toHaveBeenCalledTimes(2);
        expect(cloneSharedSpy).toHaveBeenCalledTimes(1);
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        expect(detachSpy).toHaveBeenCalledTimes(1);
        expect(sharedDedupCalls.some((names) => names?.includes('MJ: Visitors'))).toBe(true);

        // 5. Multi-level ancestor walk in InvalidateDirectSqlEntityCaches invalidates grandparent, parent, and leaf
        const grandparentCalls: Array<readonly string[] | undefined> = [];
        const parentCalls: Array<readonly string[] | undefined> = [];
        const leafCalls: Array<readonly string[] | undefined> = [];
        const grandparent = makeProvider((n) => grandparentCalls.push(n));
        const parent = makeProvider((n) => parentCalls.push(n));
        const leaf = makeProvider((n) => leafCalls.push(n));
        RegisterOwnedIsolatedProvider(parent, grandparent);
        RegisterOwnedIsolatedProvider(leaf, parent);
        try {
            await InvalidateDirectSqlEntityCaches('MJ: Engagement Events', leaf);
        } finally {
            UnregisterOwnedIsolatedProvider(leaf);
            UnregisterOwnedIsolatedProvider(parent);
        }
        expect(leafCalls.some((n) => n?.includes('MJ: Engagement Events'))).toBe(true);
        expect(parentCalls.some((n) => n?.includes('MJ: Engagement Events'))).toBe(true);
        expect(grandparentCalls.some((n) => n?.includes('MJ: Engagement Events'))).toBe(true);
    });
});

describe('TestRatchet — direct-SQL RunView dedup invalidation under ProviderAlreadyIsolated: true and sibling ProviderBase instances', () => {
    it('invalidates Metadata.Provider and sibling ProviderBase RunView dedup caches on /forget and /consent direct-SQL mutations', async () => {
        const previousGlobalProvider = Metadata.Provider;
        const siblingProvider = new SQLServerDataProvider();
        try {
            const sysUser = new UserInfo(null, {
                ID: '00000000-0000-4000-8000-000000000001',
                Name: 'System',
                Email: 'system@example.com',
                IsActive: true,
            });
            const visitorRow = {
                ID: '44444444-4444-4444-8444-444444444444',
                VisitorKeyHash: HashVisitorKey('prod-isolated-dedup-key'),
                MergedIntoVisitorID: null,
                IsErased: false,
                TrackingConsentState: 'Granted',
                JurisdictionID: null,
                Configuration: null,
                ConfigurationObject: null,
                LatestResult: { CompleteMessage: '' },
                Save: vi.fn(async () => true),
            };
            const endpointRow = {
                ID: 'ep-prod-dedup',
                PublicKey: 'pk_live_prod_dedup',
                Slug: null,
                ResourceType: 'Page',
                ResourceTypeDetails: null,
                ResourceEntityID: '',
                ResourceRecordID: '',
                Status: 'Active',
                AllowAnyOrigin: false,
                AllowedOrigins: JSON.stringify(['https://marketing.example.com']),
                AllowedFrameDomains: null,
                RequireTurnstile: false,
                Configuration: null,
            };

            interface ClonableSqlProvider extends Partial<IMetadataProvider & IRunViewProvider> {
                PlatformKey: string;
                ConfigData: { MJCoreSchemaName: string };
                SupportsEntityTransactions: boolean;
                BeginEntityTransaction: () => Promise<EntityTransactionScope>;
                CreateIndependentInstance: () => Promise<IMetadataProvider>;
                ReleaseIndependentInstance: () => Promise<void>;
                DetachInvalidationListeners: () => void;
                InvalidateRunViewDedupCache: (names?: readonly string[]) => void;
                QuoteSchemaAndView: (s: string, t: string) => string;
                QuoteIdentifier: (c: string) => string;
                BuildParameterPlaceholder: (i: number) => string;
                ExecuteSQL: <T = Record<string, unknown>>() => Promise<T[]>;
            }

            const makeProvider = (onInvalidateDedup?: (names?: readonly string[]) => void): IMetadataProvider => {
                const txScope: EntityTransactionScope = {
                    IsNested: false,
                    Commit: async () => undefined,
                    Rollback: async () => undefined,
                };
                const stub: ClonableSqlProvider = {
                    PlatformKey: 'sqlserver',
                    ConfigData: { MJCoreSchemaName: '__mj' },
                    SupportsEntityTransactions: true,
                    BeginEntityTransaction: vi.fn(async () => txScope),
                    CreateIndependentInstance: vi.fn(async () => makeProvider()),
                    ReleaseIndependentInstance: vi.fn(async () => undefined),
                    DetachInvalidationListeners: vi.fn(() => undefined),
                    InvalidateRunViewDedupCache: vi.fn(onInvalidateDedup ?? (() => undefined)),
                    QuoteSchemaAndView: (s: string, t: string) => `[${s}].[${t}]`,
                    QuoteIdentifier: (c: string) => `[${c}]`,
                    BuildParameterPlaceholder: (i: number) => `@p${i}`,
                    ExecuteSQL: vi.fn(async <T = Record<string, unknown>>(sql: string): Promise<T[]> =>
                    (sql.includes('sp_getapplock') ? [{ LockResult: 0 }] : [{ UpdatedCount: 1 }]) as T[],
                ),
                    EntityByName: () => undefined,
                    RunView: vi.fn(async <T>(p: RunViewParams): Promise<RunViewResult<T>> => {
                        const rows =
                            p.EntityName === 'MJ: Public Endpoints'
                                ? [endpointRow as T]
                                : p.EntityName === 'MJ: Visitors'
                                  ? [visitorRow as T]
                                  : [];
                        return {
                            Success: true,
                            Results: rows,
                            RowCount: rows.length,
                            TotalRowCount: rows.length,
                            ExecutionTime: 0,
                            ErrorMessage: '',
                            UserViewObject: null,
                        };
                    }),
                    RunViews: vi.fn(async <T>(): Promise<RunViewResult<T>[]> => []),
                };
                return stub as IMetadataProvider;
            };

            const sharedDedupInvalidations: Array<readonly string[] | undefined> = [];
            const globalSharedProvider = makeProvider((names) => sharedDedupInvalidations.push(names));
            Metadata.Provider = globalSharedProvider;

            expect(siblingProvider.GetEntityMutationVersion('MJ: Visitors')).toBe(0);
            expect(siblingProvider.GetEntityMutationVersion('MJ: Engagement Events')).toBe(0);

            const app = express();
            MountEngagementBeaconRoute(app, {
                ResolveProvider: () => CreateIsolatedProvider(),
                ProviderAlreadyIsolated: true,
                ResolveContextUser: () => sysUser,
                RateLimiter: new InMemoryPublicRateLimiter(),
            });

            await withServer(app, async (baseUrl) => {
                const headers = {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    cookie: `${VISITOR_COOKIE_NAME}=prod-isolated-dedup-key`,
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_prod_dedup',
                };

                const consentRes = await fetch(`${baseUrl}/engagement/consent`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({ TrackingConsentState: 'Denied' }),
                });
                expect(consentRes.status).toBe(200);

                const forgetRes = await fetch(`${baseUrl}/engagement/forget`, {
                    method: 'POST',
                    headers,
                    body: '{}',
                });
                expect(forgetRes.status).toBe(200);
            });

            expect(sharedDedupInvalidations.some((n) => n?.includes('MJ: Visitors'))).toBe(true);
            expect(sharedDedupInvalidations.some((n) => n?.includes('MJ: Engagement Events'))).toBe(true);
            expect(siblingProvider.GetEntityMutationVersion('MJ: Visitors')).toBeGreaterThan(0);
            expect(siblingProvider.GetEntityMutationVersion('MJ: Engagement Events')).toBeGreaterThan(0);
        } finally {
            siblingProvider.DetachInvalidationListeners();
            Metadata.Provider = previousGlobalProvider;
        }
    });

    it('re-invalidates Metadata.Provider and sibling ProviderBase instances inside RunAfterCommit callback when called during an open transaction', async () => {
        const previousGlobalProvider = Metadata.Provider;
        const siblingProvider = new SQLServerDataProvider();
        try {
            const globalDedupCalls: Array<readonly string[] | undefined> = [];
            const childDedupCalls: Array<readonly string[] | undefined> = [];
            const postCommitTasks: PostCommitTask[] = [];
            const activeToken: PostCommitToken = { Epoch: 7 };

            interface TxInvalidatableProvider extends Partial<IMetadataProvider> {
                InvalidateRunViewDedupCache: (names?: readonly string[]) => void;
                CapturePostCommitToken?: () => PostCommitToken | undefined;
                RunAfterCommit?: (task: PostCommitTask, description?: string, token?: PostCommitToken) => void;
            }

            const globalStub: TxInvalidatableProvider = {
                EntityByName: () => undefined,
                InvalidateRunViewDedupCache: vi.fn((names) => globalDedupCalls.push(names)),
            };
            const childStub: TxInvalidatableProvider = {
                EntityByName: () => undefined,
                InvalidateRunViewDedupCache: vi.fn((names) => childDedupCalls.push(names)),
                CapturePostCommitToken: () => activeToken,
                RunAfterCommit: (task) => {
                    postCommitTasks.push(task);
                },
            };

            Metadata.Provider = globalStub as IMetadataProvider;
            const versionBefore = siblingProvider.GetEntityMutationVersion('MJ: Engagement Events');

            await InvalidateDirectSqlEntityCaches('MJ: Engagement Events', childStub as IMetadataProvider);

            expect(childDedupCalls).toHaveLength(1);
            expect(globalDedupCalls).toHaveLength(1);
            const versionAfterImmediate = siblingProvider.GetEntityMutationVersion('MJ: Engagement Events');
            expect(versionAfterImmediate).toBeGreaterThan(versionBefore);
            expect(postCommitTasks).toHaveLength(1);

            await postCommitTasks[0]();

            expect(childDedupCalls).toHaveLength(2);
            expect(globalDedupCalls).toHaveLength(2);
            expect(siblingProvider.GetEntityMutationVersion('MJ: Engagement Events')).toBeGreaterThan(versionAfterImmediate);
        } finally {
            siblingProvider.DetachInvalidationListeners();
            Metadata.Provider = previousGlobalProvider;
        }
    });

    it('re-exports isolated-provider and direct-SQL cache helpers from visitors barrel', () => {
        expect(typeof VisitorsBarrel.RegisterOwnedIsolatedProvider).toBe('function');
        expect(typeof VisitorsBarrel.UnregisterOwnedIsolatedProvider).toBe('function');
        expect(typeof VisitorsBarrel.ReleaseOwnedIsolatedProvider).toBe('function');
        expect(typeof VisitorsBarrel.InvalidateDirectSqlEntityCaches).toBe('function');
        expect(typeof VisitorsBarrel.CreateBeaconRequestProviderResolver).toBe('function');
    });

    it('returns null from ResolveRequestProvider after response teardown and forwards explicit ParentProvider under ProviderAlreadyIsolated: true', async () => {
        const explicitParentDedupCalls: Array<readonly string[] | undefined> = [];
        const releaseSpy = vi.fn(async () => undefined);
        const detachSpy = vi.fn(() => undefined);

        interface ParentCapableProvider extends Partial<IMetadataProvider> {
            InvalidateRunViewDedupCache: (names?: readonly string[]) => void;
            ReleaseIndependentInstance?: () => Promise<void>;
            DetachInvalidationListeners?: () => void;
        }

        const explicitParent: ParentCapableProvider = {
            EntityByName: () => undefined,
            InvalidateRunViewDedupCache: vi.fn((names) => explicitParentDedupCalls.push(names)),
        };
        const isolatedChild: ParentCapableProvider = {
            EntityByName: () => undefined,
            InvalidateRunViewDedupCache: vi.fn(() => undefined),
            ReleaseIndependentInstance: releaseSpy,
            DetachInvalidationListeners: detachSpy,
        };

        const resolveProviderSpy = vi.fn(() => isolatedChild as IMetadataProvider);
        const guardOptions: EngagementBeaconRouterOptions = {
            ResolveProvider: resolveProviderSpy,
            ProviderAlreadyIsolated: true,
            ParentProvider: explicitParent as IMetadataProvider,
            ResolveEndpoint: async () => makeEndpoint(),
            RateLimiter: new InMemoryPublicRateLimiter(),
        };
        const resolveRequestProvider = VisitorsBarrel.CreateBeaconRequestProviderResolver(guardOptions);
        const middleware = VisitorsBarrel.CreatePublicEdgeGuardMiddleware(guardOptions, resolveRequestProvider);

        let capturedReq: express.Request | undefined;
        let resolvedDuringRequest: IMetadataProvider | null = null;

        const app = express();
        app.post('/probe', middleware, async (req, res) => {
            capturedReq = req;
            resolvedDuringRequest = await resolveRequestProvider(req);
            if (resolvedDuringRequest) {
                await InvalidateDirectSqlEntityCaches('MJ: Visitors', resolvedDuringRequest);
            }
            res.status(200).json({ ok: true });
        });

        await withServer(app, async (baseUrl) => {
            const res = await fetch(`${baseUrl}/probe`, {
                method: 'POST',
                headers: {
                    'content-type': 'application/json',
                    origin: 'https://marketing.example.com',
                    [PUBLIC_ENDPOINT_KEY_HEADER]: 'pk_live_marketing_pages',
                },
                body: '{}',
            });
            expect(res.status).toBe(200);
        });

        // Wait one tick for res.once('close') teardown to settle
        await new Promise((resolve) => setTimeout(resolve, 25));

        expect(resolvedDuringRequest).toBe(isolatedChild);
        expect(explicitParentDedupCalls.some((names) => names?.includes('MJ: Visitors'))).toBe(true);
        expect(releaseSpy).toHaveBeenCalledTimes(1);
        expect(detachSpy).toHaveBeenCalledTimes(1);

        // After response close teardown, ResolveRequestProvider must return null (never the released provider)
        expect(capturedReq).toBeDefined();
        const postCloseProvider = await resolveRequestProvider(capturedReq!);
        expect(postCloseProvider).toBeNull();
        expect(resolveProviderSpy).toHaveBeenCalledTimes(1);
    });
});
