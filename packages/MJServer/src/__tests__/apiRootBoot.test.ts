/**
 * Boot test for the API-root rule (MJ #5674): mounts every core route through the same functions
 * `serve()` calls, on a bare Express app, and checks where they landed.
 *
 * - `MJAPI_BASE_PATH=/api` → every registered path starts with `/api/`, and a real request to
 *   `/healthcheck` (origin root) 404s.
 * - `MJAPI_BASE_PATH=/` → the paths are byte-identical to the root-mounted ones MJAPI always used, whatever
 *   `GRAPHQL_ROOT_PATH` is (it is only Apollo's path).
 *
 * The router factories are stubbed (they need keys, DB, providers); the MOUNT code is real.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import express, { type Application, type Router } from 'express';
import type { AddressInfo } from 'node:net';
import type { ServerExtensionLoader } from '@memberjunction/server-extensions-core';

const mockConfig = vi.hoisted(() => ({
    configInfo: {
        graphqlRootPath: '/',
        apiBasePath: '/',
        publicUrl: '',
        baseUrl: 'http://localhost',
        graphqlPort: 4000,
        cors: {},
        realtime: { enabled: true, identityVerification: { enabled: true } },
        magicLink: { enabled: true },
        widget: { enabled: true },
        engagementBeacon: { enabled: true },
    } as Record<string, unknown>,
}));
vi.mock('../config.js', () => mockConfig);

// vi.mock factories are hoisted above the imports, so the stubs must be hoisted with them.
const { stubRouter, stubHandler } = await vi.hoisted(async () => {
    const { Router: makeRouter } = await import('express');
    const router = (): Router => makeRouter();
    return { stubRouter: router, stubHandler: () => ({ publicRouter: router(), authenticatedRouter: router() }) };
});
vi.mock('../rest/OAuthCallbackHandler.js', () => ({
    CreateOAuthCallbackHandler: () => ({ callbackRouter: stubRouter(), authenticatedRouter: stubRouter() }),
}));
vi.mock('../oauth/UserConnectedAccountOAuthRoutes.js', () => ({
    CreateUserConnectedAccountOAuthRouters: () => ({ PublicRouter: stubRouter(), AuthenticatedRouter: stubRouter() }),
    CreateOAuthCredentialedCorsMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../rest/SignatureWebhookHandler.js', () => ({ CreateSignatureWebhookHandler: stubRouter }));
vi.mock('../rest/CommsWebhookHandler.js', () => ({ CreateCommsWebhookHandler: stubRouter }));
vi.mock('../rest/MediaStreamHandler.js', () => ({ CreateMediaStreamRouter: stubRouter }));
vi.mock('../rest/RealtimeSdpBrokerHandler.js', () => ({ CreateRealtimeSdpBrokerRouter: stubRouter }));
vi.mock('../rest/LiveKitWebhookHandler.js', () => ({
    CreateLiveKitWebhookRouter: stubRouter,
    LIVEKIT_WEBHOOK_ROUTE_PATH: '/livekit/webhook',
}));
vi.mock('../auth/AuthProviderCatalogRouter.js', () => ({ CreateAuthProviderCatalogRouter: stubRouter, AUTH_CATALOG_MOUNT_PATH: '/auth' }));
vi.mock('../clientVersionPolicy/ClientVersionPolicyRouter.js', () => ({
    CreateClientVersionPolicyRouter: stubRouter,
    CLIENT_VERSION_POLICY_MOUNT_PATH: '/client-version-policy',
}));
vi.mock('../auth/magicLink/index.js', () => ({
    CreateMagicLinkHandler: stubHandler,
    CreateMagicLinkJwksRouter: stubRouter,
    MagicLinkService: { SetActiveInstance: () => undefined, GetActiveInstance: () => null },
    RegisterMagicLinkAuthProvider: () => undefined,
    MAGIC_LINK_MOUNT_PATH: '/magic-link',
}));
vi.mock('../realtimeWidget/index.js', () => ({ CreateWidgetHandler: stubHandler, WIDGET_MOUNT_PATH: '/widget' }));
vi.mock('../realtimeSessions/index.js', () => ({
    CreateRealtimeVerifyRouter: stubRouter,
    REALTIME_VERIFY_MOUNT_PATH: '/realtime/verify',
    RealtimeSessionVerificationService: { Instance: { IsEnabled: true } },
}));
vi.mock('@memberjunction/ai', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/ai')>()),
    REALTIME_SDP_EXCHANGE_PATH: '/realtime/sdp-exchange',
}));
// Records the options coreRoutes composes for the beacon so the production wiring is asserted, not assumed.
const beaconRouterOptions = vi.hoisted((): EngagementBeaconRouterOptions[] => []);
vi.mock('../visitors/EngagementBeaconRouter.js', () => ({
    CreateEngagementBeaconRouter: (options: EngagementBeaconRouterOptions) => {
        beaconRouterOptions.push(options);
        return stubRouter();
    },
    ENGAGEMENT_BEACON_MOUNT_PATH: '/engagement',
}));
vi.mock('../pages/index.js', () => ({ CreatePagesEdgeRouter: stubRouter, PAGES_MOUNT_PATH: '/pages', PAGES_BEACON_PATH: '/_beacon' }));
vi.mock('@memberjunction/inbox-server', () => ({ RegisterLiveSchedulingAdapters: vi.fn() }));
vi.mock('../externalOps/ExternalOpsAuthMiddleware.js', () => ({
    CreateExternalOpsAuthMiddleware: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../externalOps/ExternalOpsRESTRouter.js', () => ({
    CreateExternalOpsRESTRouter: stubRouter,
}));
vi.mock('../booking/index.js', () => ({
    CreateBookingPageRouter: stubRouter,
    CreateBookingApiRouter: stubRouter,
    BOOKING_PAGE_MOUNT_PATH: '/book',
    BOOKING_API_MOUNT_PATH: '/booking',
}));

import {
    MountHealthcheckRoute,
    MountPublicCoreRoutes,
    MountEngagementBeaconPublicRoute,
    MountExtensionHealthRoute,
    MountAuthCatalogRoute,
    MountClientVersionPolicyRoute,
    MountAuthenticatedCoreRoutes,
    MountExternalOpsRESTRoute,
} from '../coreRoutes.js';
import { ApiRoute } from '../apiRoot.js';
import type { EngagementBeaconRouterOptions } from '../visitors/EngagementBeaconRouter.js';
import { CoreReservedServerExtensionRoots } from '../serverExtensionReservedRoots.js';

const MOUNT_METHODS = ['use', 'get', 'post', 'put', 'patch', 'delete', 'all'] as const;
const log = { LogIf: () => undefined };
const loader = { HealthCheckAll: async () => [] } as unknown as ServerExtensionLoader;

/** Builds an app the way serve() does and returns it plus every path it registered, in order. */
function bootCoreRoutes(): { app: Application; paths: string[] } {
    const app = express();
    const paths: string[] = [];
    for (const method of MOUNT_METHODS) {
        const original = app[method].bind(app) as (...args: unknown[]) => Application;
        (app as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
            if (typeof args[0] === 'string') paths.push(args[0]);
            return original(...args);
        };
    }
    MountHealthcheckRoute(app);
    const routers = MountPublicCoreRoutes(app, 'http://localhost:4000/', log);
    MountEngagementBeaconPublicRoute(app, log);
    MountExtensionHealthRoute(app, loader);
    MountAuthCatalogRoute(app, log);
    MountClientVersionPolicyRoute(app, log);
    MountAuthenticatedCoreRoutes(app, routers, log);
    return { app, paths };
}

async function statusOf(app: Application, path: string): Promise<number> {
    const server = app.listen(0, '127.0.0.1');
    try {
        await new Promise<void>((resolve) => server.once('listening', () => resolve()));
        const { port } = server.address() as AddressInfo;
        const res = await fetch(`http://127.0.0.1:${port}${path}`);
        return res.status;
    } finally {
        server.close();
    }
}

const ROOT_MOUNTS_BEFORE_5674 = [
    '/healthcheck',
    '/healthcheck/live', // liveness, added with the startup gate (#4432)
    '/oauth',
    '/esignature',
    '/comms',
    '/pages', // MJ Pages SSR edge (Slice 7)
    '/book', // Public & Team Booking Links SSR
    '/booking', // Public Booking API & MJ Pages island
    '/media',
    '/realtime/sdp-exchange',
    '/livekit/webhook',
    '/magic-link',
    '/widget',
    '/realtime/verify',
    '/engagement', // public engagement beacon (engagementBeacon.enabled, default true)
    '/health/extensions',
    '/auth',
    '/client-version-policy',
    '/oauth',
    '/magic-link',
    '/widget',
];

describe('core routes under MJAPI_BASE_PATH=/api', () => {
    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/api';
        mockConfig.configInfo.magicLink = { enabled: true };
        mockConfig.configInfo.engagementBeacon = { enabled: true };
    });

    it('registers every route under /api/', () => {
        const { paths } = bootCoreRoutes();
        expect(paths.length).toBe(ROOT_MOUNTS_BEFORE_5674.length);
        for (const path of paths) {
            expect(path, `${path} is outside MJAPI_BASE_PATH`).toMatch(/^\/api\//);
        }
    });

    it('also mounts the widget JWKS fallback under /api/ when magic-link is off', () => {
        mockConfig.configInfo.magicLink = { enabled: false };
        const { paths } = bootCoreRoutes();
        expect(paths).toContain('/api/magic-link');
        expect(paths.every((p) => p.startsWith('/api/'))).toBe(true);
    });

    it('mounts the engagement beacon under /api/ and skips it when engagementBeacon.enabled is false', () => {
        expect(bootCoreRoutes().paths).toContain('/api/engagement');
        mockConfig.configInfo.engagementBeacon = { enabled: false };
        const { paths } = bootCoreRoutes();
        expect(paths).not.toContain('/api/engagement');
        expect(paths.length).toBe(ROOT_MOUNTS_BEFORE_5674.length - 1);
    });

    it('wires the beacon with one already-isolated provider per request and no JSON key echo unless configured', () => {
        beaconRouterOptions.length = 0;
        bootCoreRoutes();
        expect(beaconRouterOptions).toHaveLength(1);
        expect(beaconRouterOptions[0].ProviderAlreadyIsolated).toBe(true);
        expect(typeof beaconRouterOptions[0].ResolveProvider).toBe('function');
        expect(beaconRouterOptions[0].ReturnVisitorKeyInResponse).toBe(false);

        mockConfig.configInfo.engagementBeacon = { enabled: true, returnVisitorKeyInResponse: true };
        bootCoreRoutes();
        expect(beaconRouterOptions[1].ReturnVisitorKeyInResponse).toBe(true);
    });

    it('mounts the external ops REST surface under /api/ only when externalOpsSurface.enabled is true', () => {
        const appOff = express();
        mockConfig.configInfo.externalOpsSurface = { enabled: false };
        expect(MountExternalOpsRESTRoute(appOff, [], log)).toBeUndefined();

        const appOn = express();
        mockConfig.configInfo.externalOpsSurface = { enabled: true, restPath: '/api/v1/ops' };
        expect(MountExternalOpsRESTRoute(appOn, [], log)).toBe('/api/api/v1/ops');
        mockConfig.configInfo.externalOpsSurface = { enabled: false };
    });

    it('mounts the MJ Pages edge at ApiRoute(PAGES_MOUNT_PATH)', () => {
        const { paths } = bootCoreRoutes();
        expect(paths).toContain('/api/pages');
        expect(paths).not.toContain('/pages');
    });

    it('answers at /api/healthcheck and 404s at the origin root', async () => {
        const { app } = bootCoreRoutes();
        expect(await statusOf(app, '/api/healthcheck')).toBe(200);
        expect(await statusOf(app, '/healthcheck')).toBe(404);
        expect(await statusOf(app, '/api/healthcheck/live')).toBe(200);
    });

    it('reserves every mounted prefix for extensions (relative to MJAPI_BASE_PATH)', () => {
        const reserved = CoreReservedServerExtensionRoots();
        for (const path of bootCoreRoutes().paths) {
            const relative = path.slice('/api'.length);
            const covered = reserved.some((r) => relative === r || relative.startsWith(`${r}/`));
            expect(covered, `core mount ${path} is not in CoreReservedServerExtensionRoots()`).toBe(true);
        }
    });
});

describe('backward compatibility at MJAPI_BASE_PATH=/', () => {
    beforeEach(() => {
        mockConfig.configInfo.apiBasePath = '/';
        mockConfig.configInfo.graphqlRootPath = '/';
        mockConfig.configInfo.publicUrl = '';
        mockConfig.configInfo.magicLink = { enabled: true };
        mockConfig.configInfo.engagementBeacon = { enabled: true };
    });

    it('mounts byte-identical paths', () => {
        expect(bootCoreRoutes().paths).toEqual(ROOT_MOUNTS_BEFORE_5674);
    });

    it('ignores GRAPHQL_ROOT_PATH: it is only where Apollo listens', () => {
        mockConfig.configInfo.graphqlRootPath = '/api/';
        expect(bootCoreRoutes().paths).toEqual(ROOT_MOUNTS_BEFORE_5674);
    });

    it('builds byte-identical URLs', () => {
        expect(ApiRoute('/magic-link/redeem')).toBe('/magic-link/redeem');
        expect(ApiRoute('/media/upload-stage')).toBe('/media/upload-stage');
        expect(ApiRoute('/media/abc?token=t', { absolute: true })).toBe('http://localhost:4000/media/abc?token=t');
        mockConfig.configInfo.publicUrl = 'https://api.example.com';
        expect(ApiRoute('/media/abc', { absolute: true })).toBe('https://api.example.com/media/abc');
    });
});

describe('ApiRoute under a base path', () => {
    it('prefixes paths and appends to MJAPI_PUBLIC_URL without doubling the root', () => {
        mockConfig.configInfo.apiBasePath = '/api/';
        mockConfig.configInfo.publicUrl = 'https://example.com/api/';
        expect(ApiRoute('/media')).toBe('/api/media');
        expect(ApiRoute('/media/abc', { absolute: true })).toBe('https://example.com/api/media/abc');
    });

    it('falls back to baseUrl:port + MJAPI_BASE_PATH when MJAPI_PUBLIC_URL is unset', () => {
        mockConfig.configInfo.apiBasePath = '/api/';
        mockConfig.configInfo.graphqlRootPath = '/';
        mockConfig.configInfo.publicUrl = '';
        expect(ApiRoute('/magic-link/redeem', { absolute: true })).toBe('http://localhost:4000/api/magic-link/redeem');
    });

    it('rejects a subpath without a leading slash', () => {
        expect(() => ApiRoute('media')).toThrow(/must start with '\/'/);
        expect(() => ApiRoute('media', { absolute: true })).toThrow(/must start with '\/'/);
    });
});
