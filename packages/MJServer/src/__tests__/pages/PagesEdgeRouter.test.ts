import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { request as httpRequest, type Server } from 'node:http';
import type { AssignSubjectInput, AssignSubjectResult, RecordExposureInput, RecordExposureResult } from '@memberjunction/split-tests';
import { PublicEdgeGuard } from '../../publicEdge/PublicEdgeGuard.js';
import { InMemoryPublicRateLimiter } from '../../publicEdge/InMemoryPublicRateLimiter.js';
import {
    PagesEdgeRouter,
    PAGES_MOUNT_PATH,
    ParseBeaconPayload,
    BuildDefaultPageEndpoint,
    IsCookieInvariantPage,
    IsPersonalizedPageResponse,
    IsSamePageRoute,
    ResolveBeaconVariantID,
    type PagesEdgeRouterOptions,
} from '../../pages/PagesEdgeRouter.js';
import { PagesDataAccess } from '../../pages/pagesData.js';
import { GetPageMetricsAction } from '../../pages/actions/GetPageMetricsAction.js';
import { RunActionParams } from '@memberjunction/actions-base';
import { EvaluatePageConsent } from '../../pages/pagesConsent.js';
import {
    BuildPageURL,
    ClampEngagementColumn,
    ENGAGEMENT_EVENT_COLUMN_LENGTHS,
    ExtractPageAttribution,
    HasAttributionParams,
    MatchDomainRedirect,
    ReadReferrerHost,
    SanitizeDomainResponseHeaders,
    ResolveRequestHostname,
    SplitPageSegments,
    type EngagementEventBoundedColumn,
} from '../../pages/pagesRequest.js';
import { DefaultPagesVisitorResolver, HashVisitorKey } from '../../pages/pagesVisitor.js';
import type { IPagesBrandResolver, PageBrandResolutionInput } from '../../pages/pagesSeams.js';
import { CreatePagesTestProvider, ENTITY_IDS, TEST_USER, type PagesTestProvider, type Row } from './pagesTestProvider.js';

const BROWSER_UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';
const SPLIT_TEST_ID = '5A000000-0000-0000-0000-000000000001';
const VARIANT_B_ID = '5A000000-0000-0000-0000-0000000000B0';
const VARIANT_A_ID = '5A000000-0000-0000-0000-0000000000A0';
const PINNED_BRANDKIT_VERSION = 'BC000000-0000-0000-0000-000000000001';

interface World {
    Provider: PagesTestProvider;
    Pages: Record<string, Row>;
    Domain: Row;
}

function spec(headline: string, extra: object = {}): string {
    return JSON.stringify({
        SchemaVersion: 1,
        Blocks: [
            { ID: 'hero', Type: 'HeroBanner', Props: { Headline: headline, CtaLabel: 'Join', CtaHref: '/join' } },
            { ID: 'body', Type: 'rich-text', Props: { Html: '<p>Welcome</p><script>alert(document.cookie)</script><img src=x onerror=alert(1)>' } },
            { ID: 'form', Type: 'FormEmbed', Props: { FormKey: 'pk_live_form' } },
        ],
        ...extra,
    });
}

function addPage(provider: PagesTestProvider, row: Row, versionSpec: string, versionExtra: Row = {}): Row {
    const page = provider.Insert('MJ: Pages', { Status: 'Published', PageKind: 'Landing', PageGoal: 'CTA Click', RobotsPolicy: 'Index, Follow', PageDomainID: null, ParentPageID: null, SplitTestID: null, BrandID: null, BrandKitID: null, Configuration: null, ...row });
    const version = provider.Insert('MJ: Page Versions', { PageID: page['ID'], VersionNumber: 1, Status: 'Published', Title: `${String(row['Name'])} title`, MetaDescription: 'Meta', SpecJSON: versionSpec, Configuration: null, PinnedBrandKitVersionID: null, ...versionExtra });
    page['CurrentPublishedVersionID'] = version['ID'];
    return page;
}

function seedWorld(): World {
    const provider = CreatePagesTestProvider();
    const domain = provider.Insert('MJ: Page Domains', {
        Hostname: 'events.example.org',
        Status: 'Verified',
        SSLMode: 'Platform Managed',
        DefaultPageID: null,
        Configuration: JSON.stringify({
            Redirects: [{ FromPath: '/old-summit', ToURL: '/summit', StatusCode: 301 }, { FromPath: '/evil', ToURL: 'javascript:alert(1)' }],
            ResponseHeaders: { 'X-Robots-Tag': 'noarchive', 'Content-Security-Policy': "default-src *", 'Bad Header': 'x' },
            FaviconURL: 'https://cdn.example.org/favicon.png',
        }),
    });
    const pages: Record<string, Row> = {};
    pages['landing'] = addPage(provider, { Name: 'Landing', Slug: 'landing' }, spec('Control headline'), { PinnedBrandKitVersionID: PINNED_BRANDKIT_VERSION });
    pages['home'] = addPage(provider, { Name: 'Home', Slug: 'home', PageDomainID: domain['ID'] }, spec('Domain home'));
    domain['DefaultPageID'] = pages['home']['ID'];
    pages['summit'] = addPage(provider, { Name: 'Summit', Slug: 'summit', PageDomainID: domain['ID'] }, spec('Summit'));
    pages['agenda'] = addPage(provider, { Name: 'Agenda', Slug: 'agenda', PageDomainID: domain['ID'], ParentPageID: pages['summit']['ID'] }, spec('Agenda day one'));
    pages['draft'] = addPage(provider, { Name: 'Draft', Slug: 'draft', Status: 'Draft' }, spec('Secret draft'));
    pages['paused'] = addPage(provider, { Name: 'Paused', Slug: 'paused', Status: 'Paused' }, spec('Paused copy'));
    pages['split'] = addPage(
        provider,
        { Name: 'Split', Slug: 'split', SplitTestID: SPLIT_TEST_ID, Configuration: JSON.stringify({ EnableBeacon: true }) },
        spec('Control copy for split', { VariantOverrides: { B: { Title: 'Variant B title', BlockPropOverrides: { hero: { Headline: 'Treatment B headline' } } } } }),
    );
    pages['functional'] = addPage(provider, { Name: 'Functional', Slug: 'functional', Configuration: JSON.stringify({ ConsentMode: 'functional_only' }) }, spec('Functional'));
    pages['optin'] = addPage(provider, { Name: 'OptIn', Slug: 'optin', Configuration: JSON.stringify({ ConsentMode: 'require_opt_in', CookieCaptureAllowlist: ['_ga'] }) }, spec('Opt in'));
    pages['framed'] = addPage(provider, { Name: 'Framed', Slug: 'framed' }, spec('Framed'));
    provider.Insert('MJ: Public Endpoints', {
        PublicKey: 'pk_live_framed',
        Slug: null,
        ResourceType: 'Page',
        ResourceTypeDetails: null,
        ResourceEntityID: ENTITY_IDS['MJ: Pages'],
        ResourceRecordID: pages['framed']['ID'],
        Status: 'Active',
        AllowAnyOrigin: true,
        AllowedOrigins: null,
        AllowedFrameDomains: '["https://cms.example.org"]',
        RequireTurnstile: false,
        Configuration: JSON.stringify({ RateLimit: { WindowMs: 60000, MaxRequests: 2 } }),
    });
    pages['broken'] = addPage(provider, { Name: 'Broken', Slug: 'broken' }, '{"SchemaVersion":1}');
    provider.Insert('MJ: Split Test Variants', { ID: VARIANT_B_ID, SplitTestID: SPLIT_TEST_ID, VariantKey: 'B', Name: 'Treatment' });
    provider.Insert('MJ: Split Test Variants', { ID: VARIANT_A_ID, SplitTestID: SPLIT_TEST_ID, VariantKey: 'A', Name: 'Control' });
    pages['cached'] = addPage(provider, { Name: 'Cached', Slug: 'cached', Configuration: JSON.stringify({ ConsentMode: 'functional_only' }) }, spec('Cacheable'), { Configuration: JSON.stringify({ CacheTTLSeconds: 300 }) });
    pages['optincached'] = addPage(provider, { Name: 'OptInCached', Slug: 'optincached', Configuration: JSON.stringify({ ConsentMode: 'require_opt_in' }) }, spec('Opt-in cacheable'), { Configuration: JSON.stringify({ CacheTTLSeconds: 300 }) });
    return { Provider: provider, Pages: pages, Domain: domain };
}

class RecordingBrandResolver implements IPagesBrandResolver {
    public Calls: PageBrandResolutionInput[] = [];
    public async Resolve(input: PageBrandResolutionInput) {
        this.Calls.push(input);
        if (input.Version.PinnedBrandKitVersionID !== PINNED_BRANDKIT_VERSION) return null;
        return { Style: { Palette: [{ Name: 'Primary', Value: '#7C3AED' }], Typography: [{ Role: 'Headline', FontFamily: 'Fraunces' }] }, WebTokens: { BorderRadiusPx: 14 }, BrandKitVersionID: PINNED_BRANDKIT_VERSION };
    }
}

function assignResult(variantKey: string): AssignSubjectResult {
    return {
        AssignmentID: 'A1', SplitTestID: SPLIT_TEST_ID, SplitTestSlug: 'split', SplitTestStatus: 'Running', SplitTestGroupID: null,
        VariantID: variantKey === 'B' ? VARIANT_B_ID : VARIANT_A_ID, VariantKey: variantKey, VariantName: variantKey, IsControl: variantKey !== 'B', IsHoldout: false,
        SubjectKey: 'visitor:v', AssignmentSource: 'Hash', PromotedFromVisitorID: null, WasExisting: false, WasPromoted: false, LifecycleOverridden: false,
        PersistedVariantID: null, PersistedVariantKey: null, CarryoverToken: null, CarryoverTokenStatus: 'NotProvided', Configuration: null,
    };
}

interface Harness {
    World: World;
    Router: PagesEdgeRouter;
    BaseURL: string;
    Assign: ReturnType<typeof vi.fn<(input: AssignSubjectInput) => Promise<AssignSubjectResult>>>;
    RecordExposure: ReturnType<typeof vi.fn<(input: RecordExposureInput) => Promise<RecordExposureResult>>>;
    Brand: RecordingBrandResolver;
    Server: Server;
}

let harness: Harness;

async function startHarness(overrides: Partial<PagesEdgeRouterOptions> = {}): Promise<Harness> {
    const world = seedWorld();
    const assign = vi.fn(async (_input: AssignSubjectInput) => assignResult('B'));
    const recordExposure = vi.fn(async (_input: RecordExposureInput): Promise<RecordExposureResult> => ({ Recorded: true, AssignmentID: 'A1', ExposureCount: 1, FirstExposedAt: new Date() }));
    const brand = new RecordingBrandResolver();
    let visitorCounter = 0;
    const router = new PagesEdgeRouter({
        CreateRequestContext: async () => ({ Provider: world.Provider, ContextUser: TEST_USER }),
        Guard: new PublicEdgeGuard({ RateLimiter: new InMemoryPublicRateLimiter() }),
        SplitTestAssigner: { Assign: (input) => assign(input), RecordExposure: (input) => recordExposure(input) },
        BrandResolver: brand,
        VisitorResolver: { ResolveVisitor: async (input) => ({ VisitorID: `V-${++visitorCounter}`, VisitorKeyToSet: input.ExistingVisitorKey ? null : 'k'.repeat(43) }) },
        BeaconURL: '/pages/_beacon',
        ...overrides,
    });
    const app = express();
    app.use(PAGES_MOUNT_PATH, router.CreateRouter());
    const server = app.listen(0, '127.0.0.1');
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    const { port } = server.address() as AddressInfo;
    return { World: world, Router: router, BaseURL: `http://127.0.0.1:${port}`, Assign: assign, RecordExposure: recordExposure, Brand: brand, Server: server };
}

/** GET via node:http (fetch cannot override `Host`), wrapped as a WHATWG Response. */
async function get(path: string, headers: Record<string, string> = {}): Promise<Response> {
    return new Promise((resolve, reject) => {
        const req = httpRequest(`${harness.BaseURL}${path}`, { headers: { 'user-agent': BROWSER_UA, ...headers } }, (res) => {
            const chunks: Buffer[] = [];
            res.on('data', (chunk: Buffer) => chunks.push(chunk));
            res.on('end', () => {
                const out = new Headers();
                for (const [name, value] of Object.entries(res.headers)) {
                    for (const item of Array.isArray(value) ? value : value === undefined ? [] : [value]) out.append(name, item);
                }
                const status = res.statusCode ?? 0;
                resolve(new Response(status === 204 || status === 304 ? null : Buffer.concat(chunks), { status, headers: out }));
            });
        });
        req.on('error', reject);
        req.end();
    });
}

function nonceOf(csp: string | null): string {
    const match = /'nonce-([^']+)'/.exec(csp ?? '');
    if (!match) throw new Error(`No nonce in CSP: ${csp}`);
    return match[1];
}

function pageViews(): Row[] {
    return harness.World.Provider.Rows('MJ: Engagement Events').filter((r) => r['EventType'] === 'Page View');
}

/** A copy of a row without its primary key, so `Insert` mints a fresh one. */
function withoutID(row: Row): Row {
    const { ID: _id, ...rest } = row;
    return rest;
}

/**
 * RFC 9111 shared-cache reuse rule, reduced to what Pages emits: a stored response may answer a
 * later request only when it is storable by a shared cache (`public`, no `private`/`no-store`) and
 * every request header it names in `Vary` matches the request that produced it.
 */
function sharedCacheMayReuse(stored: Response, storedRequest: Record<string, string>, nextRequest: Record<string, string>): boolean {
    const cacheControl = (stored.headers.get('cache-control') ?? '').toLowerCase();
    if (!cacheControl.includes('public') || cacheControl.includes('private') || cacheControl.includes('no-store')) {
        return false;
    }
    const varied = (stored.headers.get('vary') ?? '').split(',').map((name) => name.trim().toLowerCase()).filter(Boolean);
    if (varied.includes('*')) {
        return false;
    }
    return varied.every((name) => (storedRequest[name] ?? null) === (nextRequest[name] ?? null));
}

describe('PagesEdgeRouter', () => {
    beforeEach(async () => {
        harness = await startHarness();
    });
    afterEach(async () => {
        await harness.Router.WhenIdle();
        harness.Server.close();
    });

    describe('rendering + security headers', () => {
        it('renders a published page with a strict, nonce-matched CSP', async () => {
            const res = await get('/pages/landing');
            const html = await res.text();
            expect(res.status).toBe(200);
            expect(res.headers.get('content-type')).toMatch(/text\/html/);
            const csp = res.headers.get('content-security-policy');
            const nonce = nonceOf(csp);
            expect(csp).toContain("default-src 'none'");
            expect(csp).toContain(`script-src 'nonce-${nonce}' 'strict-dynamic'`);
            expect(csp).toContain(`style-src 'nonce-${nonce}'`);
            expect(csp).toContain("frame-ancestors 'none'");
            expect(html).toContain(`<style nonce="${nonce}">`);
            expect(html).toContain(`<script type="module" nonce="${nonce}" data-mj-pages-bootstrap>`);
            expect(Buffer.from(nonce, 'base64')).toHaveLength(16);
            expect(res.headers.get('x-content-type-options')).toBe('nosniff');
            expect(res.headers.get('x-frame-options')).toBe('DENY');
            expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
            expect(html).toContain('<h1 class="mjp-hero-title">Control headline</h1>');
            expect(html).toContain('data-island-kind="form" data-island-lazy="intersection"');
        });

        it('rotates the nonce on every request', async () => {
            const a = nonceOf((await get('/pages/landing')).headers.get('content-security-policy'));
            const b = nonceOf((await get('/pages/landing')).headers.get('content-security-policy'));
            expect(a).not.toBe(b);
        });

        it('strips XSS from stored rich text before rendering', async () => {
            const html = await (await get('/pages/landing')).text();
            expect(html).toContain('<p>Welcome</p>');
            expect(html).not.toMatch(/alert\(|onerror|document\.cookie/);
            expect(html.match(/<script/g)?.length).toBe(1);
        });

        it('styles from the pinned BrandKit version', async () => {
            const html = await (await get('/pages/landing')).text();
            expect(harness.Brand.Calls[0].Version.PinnedBrandKitVersionID).toBe(PINNED_BRANDKIT_VERSION);
            expect(html).toContain('--mj-page-primary: #7c3aed');
            expect(html).toContain('--mj-page-font-heading: "Fraunces"');
            expect(html).toContain('--mj-page-radius: 14px');
        });

        it('renders default tokens when no BrandKit resolves', async () => {
            const html = await (await get('/pages/summit', { host: 'events.example.org' })).text();
            expect(html).toContain('--mj-page-primary: #1f5fbf');
        });
    });

    describe('publication gating', () => {
        it.each(['/pages/draft', '/pages/paused', '/pages/does-not-exist', '/pages/Bad%20Slug', '/pages/'])('404s for %s', async (path) => {
            const res = await get(path);
            expect(res.status).toBe(404);
            const body = await res.text();
            expect(body).not.toContain('Secret draft');
            expect(body).not.toContain('Paused copy');
            expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
        });

        it('404s when the current version is not Published or belongs to another page', async () => {
            const version = harness.World.Provider.Rows('MJ: Page Versions').find((v) => v['PageID'] === harness.World.Pages['landing']['ID'])!;
            version['Status'] = 'Draft';
            expect((await get('/pages/landing')).status).toBe(404);
            version['Status'] = 'Published';
            version['PageID'] = harness.World.Pages['summit']['ID'];
            expect((await get('/pages/landing')).status).toBe(404);
        });

        it('R2#2: follows the new pointer when a publish supersedes the version between the page and version reads', async () => {
            const provider = harness.World.Provider;
            const page = harness.World.Pages['landing'];
            const v1 = provider.Rows('MJ: Page Versions').find((v) => v['ID'] === page['CurrentPublishedVersionID'])!;
            const original = PagesDataAccess.prototype.LoadVersion;
            let published = false;
            const spy = vi.spyOn(PagesDataAccess.prototype, 'LoadVersion').mockImplementation(async function (this: PagesDataAccess, versionID: string) {
                if (!published && versionID === v1['ID']) {
                    // Interleave a full publish of v2 after the router has read the page (pointing at v1).
                    published = true;
                    const v2 = provider.Insert('MJ: Page Versions', { ...withoutID(v1), VersionNumber: 2, Status: 'Published', SpecJSON: spec('Freshly published v2') });
                    page['CurrentPublishedVersionID'] = v2['ID'];
                    v1['Status'] = 'Superseded';
                }
                return original.call(this, versionID);
            });
            try {
                const res = await get('/pages/landing');
                expect(published).toBe(true);
                expect(res.status).toBe(200);
                expect(await res.text()).toContain('Freshly published v2');
            } finally {
                spy.mockRestore();
            }
        });

        it('R2#2: still 404s (bounded re-reads) when the pointer keeps moving or does not move', async () => {
            const provider = harness.World.Provider;
            const page = harness.World.Pages['landing'];
            const v1 = provider.Rows('MJ: Page Versions').find((v) => v['ID'] === page['CurrentPublishedVersionID'])!;
            v1['Status'] = 'Superseded';
            const loadPage = vi.spyOn(PagesDataAccess.prototype, 'LoadPage');
            try {
                expect((await get('/pages/landing')).status).toBe(404);
                expect(loadPage).toHaveBeenCalledTimes(1);
                const original = PagesDataAccess.prototype.LoadVersion;
                let rounds = 0;
                const churn = vi.spyOn(PagesDataAccess.prototype, 'LoadVersion').mockImplementation(async function (this: PagesDataAccess, versionID: string) {
                    rounds++;
                    const next = provider.Insert('MJ: Page Versions', { ...withoutID(v1), VersionNumber: 10 + rounds, Status: 'Superseded' });
                    page['CurrentPublishedVersionID'] = next['ID'];
                    return original.call(this, versionID);
                });
                try {
                    expect((await get('/pages/landing')).status).toBe(404);
                    expect(rounds).toBe(3);
                } finally {
                    churn.mockRestore();
                }
            } finally {
                loadPage.mockRestore();
            }
        });

        it('IsSamePageRoute rejects a re-read page that moved to another route', () => {
            const base = { ID: 'P', Slug: 'a', PageDomainID: null, ParentPageID: null };
            expect(IsSamePageRoute(base, { ...base, ID: 'p' })).toBe(true);
            expect(IsSamePageRoute(base, { ...base, Slug: 'b' })).toBe(false);
            expect(IsSamePageRoute(base, { ...base, PageDomainID: 'D' })).toBe(false);
            expect(IsSamePageRoute(base, { ...base, ParentPageID: 'X' })).toBe(false);
        });

        it('answers 500 (not a broken page) when the published SpecJSON is unusable', async () => {
            const res = await get('/pages/broken');
            expect(res.status).toBe(500);
            expect(await res.text()).toContain('temporarily unavailable');
        });

        it('answers 503 when no request context can be created', async () => {
            harness.Server.close();
            harness = await startHarness({ CreateRequestContext: async () => null });
            expect((await get('/pages/landing')).status).toBe(503);
        });
    });

    describe('custom domains', () => {
        it('serves the verified domain root from DefaultPageID', async () => {
            const res = await get('/pages/', { host: 'events.example.org' });
            expect(res.status).toBe(200);
            expect(await res.text()).toContain('Domain home');
        });

        it('scopes slugs to the domain and resolves nested microsite paths', async () => {
            expect(await (await get('/pages/summit', { host: 'Events.Example.org:443' })).text()).toContain('Summit');
            expect(await (await get('/pages/summit/agenda', { host: 'events.example.org' })).text()).toContain('Agenda day one');
            expect((await get('/pages/agenda/summit', { host: 'events.example.org' })).status).toBe(404);
            expect((await get('/pages/summit')).status).toBe(404);
        });

        it('supports explicit /domain/:hostname routes and refuses unknown or pending domains', async () => {
            expect(await (await get('/pages/domain/events.example.org/summit')).text()).toContain('Summit');
            expect(await (await get('/pages/domain/events.example.org')).text()).toContain('Domain home');
            expect((await get('/pages/domain/unknown.example.org/summit')).status).toBe(404);
            harness.World.Domain['Status'] = 'Pending';
            expect((await get('/pages/domain/events.example.org/summit')).status).toBe(404);
        });

        it('ignores X-Forwarded-Host unless trusted', async () => {
            expect((await get('/pages/summit', { 'x-forwarded-host': 'events.example.org' })).status).toBe(404);
            harness.Server.close();
            harness = await startHarness({ TrustForwardedHost: true });
            expect((await get('/pages/summit', { 'x-forwarded-host': 'events.example.org' })).status).toBe(200);
        });

        it('applies safe domain redirects and ignores unsafe targets', async () => {
            const res = await get('/pages/old-summit', { host: 'events.example.org' });
            expect(res.status).toBe(301);
            expect(res.headers.get('location')).toBe('/summit');
            expect((await get('/pages/evil', { host: 'events.example.org' })).status).toBe(404);
        });

        it('applies safe domain response headers and the favicon, never overriding security headers', async () => {
            const res = await get('/pages/summit', { host: 'events.example.org' });
            expect(res.headers.get('x-robots-tag')).toBe('noarchive');
            expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
            expect(await res.text()).toContain('<link rel="icon" href="https://cdn.example.org/favicon.png">');
        });
    });

    describe('flicker-free split testing', () => {
        it('assigns BEFORE rendering and serves only the treatment HTML', async () => {
            const res = await get('/pages/split?mj_stg=grp:B:sig');
            const html = await res.text();
            expect(harness.Assign).toHaveBeenCalledTimes(1);
            expect(harness.Assign.mock.calls[0][0]).toMatchObject({ SplitTestID: SPLIT_TEST_ID, Subject: { SubjectKind: 'Visitor', VisitorID: 'V-1' }, CarryoverToken: 'grp:B:sig', RecordExposureImmediately: false });
            expect(harness.RecordExposure).toHaveBeenCalledTimes(1);
            expect(harness.RecordExposure.mock.calls[0][0]).toMatchObject({ AssignmentID: 'A1', Channel: 'Web', IsMachineEvent: false, EmitEngagementEvent: false });
            expect(html).toContain('Treatment B headline');
            expect(html).not.toContain('Control copy for split');
            expect(html).toContain('<title>Variant B title</title>');
            expect(html).not.toContain('VariantOverrides');
            expect(res.headers.get('cache-control')).toBe('private, no-store');
            expect(res.headers.get('vary')).toContain('Cookie');
            const cookies = res.headers.getSetCookie();
            expect(cookies.some((c) => c.startsWith(`mj_stv=${encodeURIComponent(`${SPLIT_TEST_ID}:B`)}`) && c.includes('HttpOnly') && c.includes('SameSite=Lax'))).toBe(true);
            await harness.Router.WhenIdle();
            expect(pageViews()[0]).toMatchObject({ SplitTestID: SPLIT_TEST_ID, SplitTestVariantID: VARIANT_B_ID, SourceRecordID: harness.World.Pages['split']['ID'] });
        });

        it('serves control to bots without assigning, and flags the view as machine traffic', async () => {
            const res = await get('/pages/split', { 'user-agent': 'Googlebot/2.1' });
            const html = await res.text();
            expect(harness.Assign).not.toHaveBeenCalled();
            expect(html).toContain('Control copy for split');
            await harness.Router.WhenIdle();
            expect(pageViews()[0]['IsMachineEvent']).toBe(true);
        });

        it('keeps a returning visitor on their arm via the assignment cookie when the engine fails', async () => {
            harness.Assign.mockRejectedValueOnce(new Error('engine down'));
            const html = await (await get('/pages/split', { cookie: `mj_stv=${SPLIT_TEST_ID}:B` })).text();
            expect(html).toContain('Treatment B headline');
            harness.Assign.mockRejectedValueOnce(new Error('engine down'));
            expect(await (await get('/pages/split')).text()).toContain('Control copy for split');
        });

        it('emits the consented beacon carrying the variant key', async () => {
            const html = await (await get('/pages/split')).text();
            expect(html).toMatch(new RegExp(`<mj-pages-beacon data-endpoint="/pages/_beacon" data-page-id="[^"]+" data-variant-key="B" data-variant-id="${VARIANT_B_ID}" data-split-test-id="${SPLIT_TEST_ID}" data-session-id="[A-Za-z0-9_-]+"></mj-pages-beacon>`));
        });

        it('H4 REGRESSION: control arm A (no override) is stamped on the beacon and attributed on Page View + conversion', async () => {
            harness.Assign.mockResolvedValue(assignResult('A'));
            const html = await (await get('/pages/split')).text();
            expect(html).toContain('Control copy for split');
            expect(html).toContain(`data-variant-key="A" data-variant-id="${VARIANT_A_ID}" data-split-test-id="${SPLIT_TEST_ID}"`);
            expect(html).toMatch(/<body [^>]*data-variant-key="A"/);
            const res = await fetch(`${harness.BaseURL}/pages/_beacon`, {
                method: 'POST',
                headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
                body: JSON.stringify({ PageID: harness.World.Pages['split']['ID'], EventType: 'Page CTA', VariantKey: 'A', VariantID: VARIANT_A_ID, SplitTestID: SPLIT_TEST_ID, SessionID: 'abcdefghijklmnop' }),
            });
            expect(res.status).toBe(204);
            await harness.Router.WhenIdle();
            const events = harness.World.Provider.Rows('MJ: Engagement Events');
            expect(events.find((e) => e['EventType'] === 'Page View')).toMatchObject({ SplitTestID: SPLIT_TEST_ID, SplitTestVariantID: VARIANT_A_ID });
            expect(events.find((e) => e['EventType'] === 'Page CTA')).toMatchObject({ SplitTestID: SPLIT_TEST_ID, SplitTestVariantID: VARIANT_A_ID });
            const params = new RunActionParams();
            params.ContextUser = TEST_USER;
            params.Provider = harness.World.Provider;
            params.Params = [{ Name: 'PageID', Value: harness.World.Pages['split']['ID'], Type: 'Input' }];
            expect((await new GetPageMetricsAction().Run(params)).Success).toBe(true);
            const metrics = params.Params.find((p) => p.Name === 'Metrics')?.Value;
            expect(metrics).toMatchObject({
                SplitTestVariants: [
                    { VariantKey: 'A', Views: 1, Conversions: 1, ConversionRate: 1 },
                    { VariantKey: 'B', Views: 0, Conversions: 0, ConversionRate: 0 },
                ],
            });
        });

        it('H4: a sticky-cookie fallback still records the arm’s SplitTestVariantID', async () => {
            harness.Assign.mockRejectedValueOnce(new Error('engine down'));
            const html = await (await get('/pages/split', { cookie: `mj_stv=${SPLIT_TEST_ID}:B` })).text();
            expect(html).toContain(`data-variant-id="${VARIANT_B_ID}"`);
            await harness.Router.WhenIdle();
            expect(pageViews()[0]).toMatchObject({ SplitTestVariantID: VARIANT_B_ID });
        });

        it('H4: a beacon stamped under another split test is not attributed to an arm', async () => {
            const res = await fetch(`${harness.BaseURL}/pages/_beacon`, {
                method: 'POST',
                headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
                body: JSON.stringify({ PageID: harness.World.Pages['split']['ID'], EventType: 'Page CTA', VariantKey: 'B', SplitTestID: '5A000000-0000-0000-0000-00000000FFFF' }),
            });
            expect(res.status).toBe(204);
            await harness.Router.WhenIdle();
            expect(harness.World.Provider.Rows('MJ: Engagement Events')[0]).toMatchObject({ SplitTestVariantID: null });
        });
    });

    describe('consent-aware engagement logging', () => {
        it('records a fully attributed Page View under the default (opt-out) mode', async () => {
            await get('/pages/landing?utm_source=newsletter&utm_medium=email&utm_campaign=spring&gclid=abc123&mj_cc=SPRING27', { referer: 'https://www.search.example/q?x=1' });
            await harness.Router.WhenIdle();
            const event = pageViews()[0];
            expect(event).toMatchObject({
                EventType: 'Page View', Channel: 'Web', SourceEntityID: ENTITY_IDS['MJ: Pages'], SourceRecordID: harness.World.Pages['landing']['ID'],
                UTMSource: 'newsletter', UTMMedium: 'email', UTMCampaign: 'spring', ClickID: 'abc123', CampaignCode: 'SPRING27',
                ReferrerHost: 'www.search.example', VisitorID: 'V-1', IsMachineEvent: false,
            });
            expect(String(event['PageURL'])).toMatch(/^http:\/\/127\.0\.0\.1(:\d+)?\/pages\/landing$/);
            expect(event['SessionID']).toMatch(/^[A-Za-z0-9_-]{16,}$/);
        });

        it('anonymizes the view under functional_only', async () => {
            await get('/pages/functional?utm_source=x&gclid=y', { referer: 'https://ref.example/' });
            await harness.Router.WhenIdle();
            expect(pageViews()[0]).toMatchObject({ VisitorID: null, SessionID: null, UTMSource: null, ClickID: null, ReferrerHost: null, PageURL: null });
            expect(JSON.parse(String(pageViews()[0]['Properties']))).toMatchObject({ Consent: 'functional_only' });
        });

        it('honors Global Privacy Control and DNT', async () => {
            await get('/pages/landing?utm_source=x', { 'sec-gpc': '1' });
            await get('/pages/landing?utm_source=x', { dnt: '1' });
            await harness.Router.WhenIdle();
            expect(pageViews().every((e) => e['UTMSource'] === null && e['VisitorID'] === null)).toBe(true);
        });

        it('captures only after opt-in, and only allowlisted cookies', async () => {
            await get('/pages/optin?utm_source=x', { cookie: '_ga=GA1.2; secret=shh' });
            await get('/pages/optin?utm_source=y', { cookie: 'mj_consent=analytics; _ga=GA1.2; secret=shh' });
            await harness.Router.WhenIdle();
            const [before, after] = pageViews();
            expect(before['UTMSource']).toBeNull();
            expect(after['UTMSource']).toBe('y');
            const props = JSON.parse(String(after['Properties']));
            expect(props.CapturedCookies).toEqual({ _ga: 'GA1.2' });
        });

        it('does not record HEAD requests', async () => {
            await fetch(`${harness.BaseURL}/pages/landing`, { method: 'HEAD', headers: { 'user-agent': BROWSER_UA } });
            await harness.Router.WhenIdle();
            expect(pageViews()).toHaveLength(0);
        });

        it('M3 REGRESSION: HEAD never assigns, records exposure, creates visitors, sets cookies, or logs events', async () => {
            const resolveVisitor = vi.fn(async () => ({ VisitorID: 'V-HEAD', VisitorKeyToSet: 'k'.repeat(43) }));
            await harness.Router.WhenIdle();
            harness.Server.close();
            harness = await startHarness({ VisitorResolver: { ResolveVisitor: resolveVisitor } });
            const res = await fetch(`${harness.BaseURL}/pages/split`, { method: 'HEAD', headers: { 'user-agent': BROWSER_UA } });
            expect(res.status).toBe(200);
            await harness.Router.WhenIdle();
            expect(harness.Assign).not.toHaveBeenCalled();
            expect(resolveVisitor).not.toHaveBeenCalled();
            expect(res.headers.getSetCookie()).toEqual([]);
            expect(harness.World.Provider.Rows('MJ: Engagement Events')).toHaveLength(0);
            expect(res.headers.get('cache-control')).toBe('private, no-store');
        });

        it('M3: a GET records exposure via RecordExposure(EmitEngagementEvent: false) and validated engagement ingestion', async () => {
            await get('/pages/split');
            await harness.Router.WhenIdle();
            expect(harness.Assign.mock.calls[0][0]).toMatchObject({ RecordExposureImmediately: false });
            expect(harness.RecordExposure).toHaveBeenCalledWith(expect.objectContaining({ AssignmentID: 'A1', EmitEngagementEvent: false }));
            const exposeRows = harness.World.Provider.Rows('MJ: Engagement Events').filter((r) => r['EventType'] === 'Split Test Expose');
            expect(exposeRows).toHaveLength(1);
        });

        it('suppresses Split Test Expose for holdout arms, non-Running tests, Recorded=false, and throwing RecordExposure', async () => {
            harness.Assign.mockResolvedValueOnce({ ...assignResult('B'), IsHoldout: true });
            await get('/pages/split');
            await harness.Router.WhenIdle();
            expect(harness.RecordExposure).not.toHaveBeenCalled();

            harness.Assign.mockResolvedValueOnce({ ...assignResult('B'), SplitTestStatus: 'Paused' });
            await get('/pages/split');
            await harness.Router.WhenIdle();
            expect(harness.RecordExposure).not.toHaveBeenCalled();

            harness.RecordExposure.mockResolvedValueOnce({ Recorded: false, AssignmentID: 'A1', ExposureCount: 0, FirstExposedAt: null, SkipReason: 'LifecycleNotRunning' });
            await get('/pages/split');
            await harness.Router.WhenIdle();

            harness.RecordExposure.mockRejectedValueOnce(new Error('exposure db down'));
            await get('/pages/split');
            await harness.Router.WhenIdle();

            const exposeRows = harness.World.Provider.Rows('MJ: Engagement Events').filter((r) => r['EventType'] === 'Split Test Expose');
            expect(exposeRows).toHaveLength(0);
        });
    });

    describe('M4: cache-control for personalized responses', () => {
        it('serves invariant anonymous HTML with the public version TTL', async () => {
            const res = await get('/pages/cached');
            expect(res.headers.get('cache-control')).toBe('public, max-age=300');
            expect(res.headers.get('vary')).toBe('Cookie, Origin');
            expect(res.headers.getSetCookie()).toEqual([]);
        });

        it.each([
            ['a Pages cookie is sent', '/pages/cached', { cookie: 'mj_consent=functional' }],
            ['attribution parameters are present', '/pages/cached?utm_source=newsletter', {}],
            ['a visitor/session is minted (default consent)', '/pages/landing', {}],
            ['a split test is active', '/pages/split', {}],
        ])('marks the response private, no-store + Vary: Cookie when %s', async (_label, path, headers) => {
            const res = await get(path, headers);
            expect(res.headers.get('cache-control')).toBe('private, no-store');
            expect(res.headers.get('vary')).toContain('Cookie');
        });

        it('R2#14: an anonymous opt-in response can never be replayed to a later consented visitor', async () => {
            const anonymousHeaders: Record<string, string> = {};
            const consentedHeaders: Record<string, string> = { cookie: 'mj_consent=all' };
            const anonymous = await get('/pages/optincached', anonymousHeaders);
            expect(anonymous.status).toBe(200);
            expect(anonymous.headers.get('cache-control')).toBe('private, no-store');
            expect(anonymous.headers.get('vary')).toContain('Cookie');
            expect(sharedCacheMayReuse(anonymous, anonymousHeaders, consentedHeaders)).toBe(false);
            // The consented request therefore reaches the origin and runs consented processing.
            const consented = await get('/pages/optincached', consentedHeaders);
            await harness.Router.WhenIdle();
            expect(consented.status).toBe(200);
            expect(consented.headers.get('cache-control')).toBe('private, no-store');
            const views = pageViews().filter((r) => r['SourceRecordID'] === harness.World.Pages['optincached']['ID']);
            expect(views).toHaveLength(2);
            expect(views[0]['VisitorID']).toBeNull();
            expect(views[1]['VisitorID']).not.toBeNull();
        });

        it('R2#14: even cookie-invariant public HTML varies on Cookie, so a cache keys consented requests separately', async () => {
            const anonymousHeaders: Record<string, string> = {};
            const anonymous = await get('/pages/cached', anonymousHeaders);
            expect(anonymous.headers.get('cache-control')).toBe('public, max-age=300');
            expect(sharedCacheMayReuse(anonymous, anonymousHeaders, anonymousHeaders)).toBe(true);
            expect(sharedCacheMayReuse(anonymous, anonymousHeaders, { cookie: 'mj_consent=all' })).toBe(false);
        });

        it('IsCookieInvariantPage only admits functional_only pages without a split test', () => {
            expect(IsCookieInvariantPage({ SplitTestID: null, ConfigurationObject: { ConsentMode: 'functional_only' } })).toBe(true);
            expect(IsCookieInvariantPage({ SplitTestID: 'ST', ConfigurationObject: { ConsentMode: 'functional_only' } })).toBe(false);
            expect(IsCookieInvariantPage({ SplitTestID: null, ConfigurationObject: null })).toBe(false);
            for (const mode of ['jurisdiction_auto', 'require_opt_in', 'opt_out'] as const) {
                expect(IsCookieInvariantPage({ SplitTestID: null, ConfigurationObject: { ConsentMode: mode } })).toBe(false);
            }
        });

        it('IsPersonalizedPageResponse covers every per-visitor input', () => {
            const base = { Page: { SplitTestID: null, ConfigurationObject: { ConsentMode: 'functional_only' as const } }, Cookies: {}, SetCookies: [], SessionID: null, VisitorID: null, HasAttribution: false };
            expect(IsPersonalizedPageResponse(base)).toBe(false);
            expect(IsPersonalizedPageResponse({ ...base, Page: { SplitTestID: null, ConfigurationObject: null } })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, Page: { SplitTestID: null, ConfigurationObject: { ConsentMode: 'require_opt_in' } } })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, Page: { SplitTestID: 'ST', ConfigurationObject: null } })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, Page: { SplitTestID: null, ConfigurationObject: { EnableBeacon: true } } })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, Cookies: { mj_vk: 'x' } })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, Cookies: { unrelated: 'x' } })).toBe(false);
            expect(IsPersonalizedPageResponse({ ...base, SetCookies: ['a=b'] })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, SessionID: 'abcdefghijklmnop' })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, VisitorID: 'V' })).toBe(true);
            expect(IsPersonalizedPageResponse({ ...base, HasAttribution: true })).toBe(true);
        });
    });

    describe('PublicEdgeGuard enforcement', () => {
        it('applies the page endpoint frame-ancestors policy and rate limit', async () => {
            const first = await get('/pages/framed');
            expect(first.status).toBe(200);
            expect(first.headers.get('content-security-policy')).toContain('frame-ancestors https://cms.example.org');
            expect(first.headers.get('x-frame-options')).toBeNull();
            expect(first.headers.get('ratelimit-limit')).toBe('2');
            await get('/pages/framed');
            const third = await get('/pages/framed');
            expect(third.status).toBe(429);
            expect(third.headers.get('retry-after')).toBeTruthy();
        });

        it('refuses pages whose endpoint is paused', async () => {
            harness.World.Provider.Rows('MJ: Public Endpoints')[0]['Status'] = 'Paused';
            expect((await get('/pages/framed')).status).toBe(403);
        });

        it('refuses opaque Origin headers fail-closed', async () => {
            expect((await get('/pages/framed', { origin: 'null' })).status).toBe(403);
        });

        it('uses a default page policy when no endpoint exists', () => {
            const endpoint = BuildDefaultPageEndpoint({ ID: 'P', Slug: 'x' });
            expect(endpoint).toMatchObject({ Status: 'Active', AllowAnyOrigin: true, AllowedFrameDomains: [], RequireTurnstile: false });
        });
    });

    describe('beacon', () => {
        it('records consented CTA clicks with the variant ID', async () => {
            const res = await fetch(`${harness.BaseURL}/pages/_beacon`, {
                method: 'POST',
                headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
                body: JSON.stringify({ PageID: harness.World.Pages['split']['ID'], EventType: 'Page CTA', VariantKey: 'B', SessionID: 'abcdefghijklmnop', Properties: { Label: 'Join <b>', 'bad key': 1 } }),
            });
            expect(res.status).toBe(204);
            await harness.Router.WhenIdle();
            const event = harness.World.Provider.Rows('MJ: Engagement Events').find((e) => e['EventType'] === 'Page CTA');
            expect(event).toMatchObject({ SplitTestVariantID: VARIANT_B_ID, SessionID: 'abcdefghijklmnop', IsMachineEvent: false });
            expect(JSON.parse(String(event!['Properties']))).toEqual({ Label: 'Join b', VariantKey: 'B', Source: 'beacon' });
        });

        it('rejects malformed payloads and unpublished pages', async () => {
            const bad = await fetch(`${harness.BaseURL}/pages/_beacon`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: '{"EventType":"Page View"}' });
            expect(bad.status).toBe(400);
            const draft = await fetch(`${harness.BaseURL}/pages/_beacon`, { method: 'POST', headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA }, body: JSON.stringify({ PageID: harness.World.Pages['draft']['ID'], EventType: 'Page CTA' }) });
            expect(draft.status).toBe(404);
            await harness.Router.WhenIdle();
            expect(harness.World.Provider.Rows('MJ: Engagement Events')).toHaveLength(0);
        });

        it('validates beacon payloads', () => {
            expect(ParseBeaconPayload('nope')).toBeNull();
            expect(ParseBeaconPayload(JSON.stringify({ PageID: 'x', EventType: 'Page CTA' }))).toBeNull();
            expect(ParseBeaconPayload(JSON.stringify({ PageID: '5A000000-0000-0000-0000-000000000001', EventType: 'Page View' }))).toBeNull();
            expect(ParseBeaconPayload(JSON.stringify({ PageID: '5A000000-0000-0000-0000-000000000001', EventType: 'Form Start', VariantKey: '../x' }))).toMatchObject({ EventType: 'Form Start', VariantKey: null });
            const pageID = '5A000000-0000-0000-0000-000000000001';
            expect(ParseBeaconPayload(JSON.stringify({ PageID: pageID, EventType: 'Page CTA', VariantKey: `V${'a'.repeat(63)}` }))?.VariantKey).toHaveLength(64);
            expect(ParseBeaconPayload(JSON.stringify({ PageID: pageID, EventType: 'Page CTA', VariantKey: `V${'a'.repeat(64)}` }))?.VariantKey).toBeNull();
            expect(ParseBeaconPayload(JSON.stringify({ PageID: pageID, EventType: 'Page CTA', VariantKey: 'A', VariantID: VARIANT_A_ID, SplitTestID: 'not-a-uuid' }))).toMatchObject({ VariantKey: 'A', VariantID: VARIANT_A_ID, SplitTestID: null });
        });

        it.each(['Form Submit', 'Checkout Start', 'Checkout Complete'])('accepts island %s beacons and attributes them to the assigned arm', async (eventType) => {
            const res = await fetch(`${harness.BaseURL}/pages/_beacon`, {
                method: 'POST',
                headers: { 'content-type': 'text/plain', 'user-agent': BROWSER_UA },
                body: JSON.stringify({ PageID: harness.World.Pages['split']['ID'], EventType: eventType, VariantKey: 'A', VariantID: VARIANT_B_ID, SplitTestID: SPLIT_TEST_ID }),
            });
            expect(res.status).toBe(204);
            await harness.Router.WhenIdle();
            // The client's (forged) VariantID is ignored: the arm comes from the page's split test + key.
            expect(harness.World.Provider.Rows('MJ: Engagement Events')[0]).toMatchObject({ EventType: eventType, SplitTestVariantID: VARIANT_A_ID });
        });

        it.each(['Page View', 'Split Test Goal'])('rejects server-only %s beacons', (eventType) => {
            expect(ParseBeaconPayload(JSON.stringify({ PageID: VARIANT_A_ID, EventType: eventType }))).toBeNull();
        });

        it('ResolveBeaconVariantID resolves from the page’s current split test, never trusting a client VariantID', async () => {
            const data = { FindVariantID: vi.fn(async (_t: string, key: string) => (key === 'A' ? VARIANT_A_ID : null)) };
            expect(await ResolveBeaconVariantID(data, SPLIT_TEST_ID, { VariantKey: 'A', SplitTestID: SPLIT_TEST_ID })).toBe(VARIANT_A_ID);
            expect(await ResolveBeaconVariantID(data, SPLIT_TEST_ID, { VariantKey: 'A', SplitTestID: null })).toBe(VARIANT_A_ID);
            expect(await ResolveBeaconVariantID(data, SPLIT_TEST_ID, { VariantKey: 'Z', SplitTestID: null })).toBeNull();
            expect(await ResolveBeaconVariantID(data, null, { VariantKey: 'A', SplitTestID: null })).toBeNull();
            expect(await ResolveBeaconVariantID(data, SPLIT_TEST_ID, { VariantKey: null, SplitTestID: null })).toBeNull();
        });
    });
});

describe('pages request helpers', () => {
    it('normalizes hostnames from Host and (only when trusted) X-Forwarded-Host', () => {
        const req = { headers: { host: 'API.example.org:4000', 'x-forwarded-host': 'events.example.org' } };
        expect(ResolveRequestHostname(req, false)).toBe('api.example.org');
        expect(ResolveRequestHostname(req, true)).toBe('events.example.org');
        expect(ResolveRequestHostname({ headers: { host: 'evil.com/../x' } }, false)).toBeNull();
    });

    it('matches redirects exactly and rejects unsafe targets', () => {
        const redirects = [{ FromPath: '/a/', ToURL: 'https://x.org/b', StatusCode: 302 as const }, { FromPath: '/c', ToURL: '//evil.com' }, { FromPath: '/d', ToURL: 'https://x.org/\r\nSet-Cookie: a=b' }];
        expect(MatchDomainRedirect(redirects, '/A')).toEqual({ Location: 'https://x.org/b', StatusCode: 302 });
        expect(MatchDomainRedirect(redirects, '/c')).toBeNull();
        expect(MatchDomainRedirect(redirects, '/d')).toBeNull();
        expect(MatchDomainRedirect(redirects, '/zzz')).toBeNull();
    });

    it('filters domain response headers', () => {
        expect(SanitizeDomainResponseHeaders({ 'X-Ok': 'yes', 'Set-Cookie': 'a=b', 'X-Inject': 'a\r\nb', 'Bad Name': 'x', 'Strict-Transport-Security': 'max-age=1' })).toEqual({ 'X-Ok': 'yes', 'Strict-Transport-Security': 'max-age=1' });
    });

    it('splits wildcard segments', () => {
        expect(SplitPageSegments(['Summit', 'Agenda'])).toEqual(['summit', 'agenda']);
        expect(SplitPageSegments('a//b/%E0%A4%A')).toEqual(['a', 'b']);
    });
});

describe('EvaluatePageConsent', () => {
    const base = { Cookies: {}, PrivacySignal: false };
    it.each([
        [{ ConsentMode: 'functional_only' as const }, {}, null, false, 'functional_only'],
        [{ ConsentMode: 'require_opt_in' as const }, {}, null, false, 'opt_in_required'],
        [{ ConsentMode: 'require_opt_in' as const }, { mj_consent: 'all' }, null, true, 'granted'],
        [{ ConsentMode: 'opt_out' as const }, { mj_consent: 'functional' }, null, false, 'opted_out'],
        [{ ConsentMode: 'opt_out' as const }, {}, null, true, 'default_opt_out'],
        [null, {}, 'DE', false, 'opt_in_required'],
        [null, {}, 'US', true, 'default_opt_out'],
        [null, { mj_consent: 'analytics' }, 'FR', true, 'granted'],
    ])('%j cookies=%j country=%s → analytics %s (%s)', (config, cookies, country, analytics, reason) => {
        const decision = EvaluatePageConsent({ ...base, Configuration: config, Cookies: cookies, CountryCode: country });
        expect(decision.AnalyticsAllowed).toBe(analytics);
        expect(decision.Reason).toBe(reason);
    });

    it('privacy signals override everything; mj_consent=none disables functional cookies', () => {
        expect(EvaluatePageConsent({ Configuration: null, Cookies: { mj_consent: 'all' }, PrivacySignal: true }).AnalyticsAllowed).toBe(false);
        expect(EvaluatePageConsent({ Configuration: null, Cookies: { mj_consent: 'none' }, PrivacySignal: false }).FunctionalCookiesAllowed).toBe(false);
    });
});

describe('DefaultPagesVisitorResolver', () => {
    it('mints a key, stores only its hash, and reuses the visitor on return', async () => {
        const provider = CreatePagesTestProvider();
        const resolver = new DefaultPagesVisitorResolver();
        const first = await resolver.ResolveVisitor({ Provider: provider, ContextUser: TEST_USER, ExistingVisitorKey: null, MayMintKey: true, AnalyticsAllowed: true });
        expect(first.VisitorID).toBeTruthy();
        expect(first.VisitorKeyToSet).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const stored = provider.Rows('MJ: Visitors')[0];
        expect(stored['VisitorKeyHash']).toBe(HashVisitorKey(first.VisitorKeyToSet!));
        expect(JSON.stringify(stored)).not.toContain(first.VisitorKeyToSet!);
        expect(stored).toMatchObject({ IdentityConfidence: 'Anonymous', TrackingConsentState: 'Granted' });
        const again = await resolver.ResolveVisitor({ Provider: provider, ContextUser: TEST_USER, ExistingVisitorKey: first.VisitorKeyToSet, MayMintKey: true, AnalyticsAllowed: true });
        expect(again).toEqual({ VisitorID: first.VisitorID, VisitorKeyToSet: null });
        expect(provider.Rows('MJ: Visitors')).toHaveLength(1);
    });

    it('never mints without functional consent and ignores malformed keys', async () => {
        const provider = CreatePagesTestProvider();
        const resolver = new DefaultPagesVisitorResolver();
        expect(await resolver.ResolveVisitor({ Provider: provider, ContextUser: TEST_USER, ExistingVisitorKey: '<bad>', MayMintKey: false, AnalyticsAllowed: false })).toEqual({ VisitorID: null, VisitorKeyToSet: null });
    });
});

describe('M9: MJ: Engagement Events column widths', () => {
    const expected: Record<EngagementEventBoundedColumn, number> = {
        CampaignCode: 100, UTMSource: 150, UTMMedium: 150, UTMCampaign: 200, UTMTerm: 200, UTMContent: 200, ClickID: 255, ReferrerHost: 255, PageURL: 1000, SessionID: 128,
    };

    it('matches the generated entity column widths exactly', () => {
        expect({ ...ENGAGEMENT_EVENT_COLUMN_LENGTHS }).toEqual(expected);
    });

    it.each(Object.entries(expected) as [EngagementEventBoundedColumn, number][])('%s keeps %i chars and truncates one more', (column, width) => {
        expect(ClampEngagementColumn(column, 'x'.repeat(width))).toHaveLength(width);
        expect(ClampEngagementColumn(column, 'x'.repeat(width + 1))).toHaveLength(width);
        expect(ClampEngagementColumn(column, null)).toBeNull();
    });

    it.each([
        ['utm_source', 'UTMSource', 150],
        ['utm_medium', 'UTMMedium', 150],
        ['utm_campaign', 'UTMCampaign', 200],
        ['utm_term', 'UTMTerm', 200],
        ['utm_content', 'UTMContent', 200],
        ['gclid', 'ClickID', 255],
        ['mj_cc', 'CampaignCode', 100],
    ] as const)('ExtractPageAttribution truncates %s to %s width (%i)', (param, field, width) => {
        const at = ExtractPageAttribution({ query: { [param]: 'q'.repeat(width) }, headers: {} });
        const over = ExtractPageAttribution({ query: { [param]: 'q'.repeat(width + 1) }, headers: {} });
        expect(at[field]).toHaveLength(width);
        expect(over[field]).toHaveLength(width);
        expect(HasAttributionParams(at)).toBe(true);
    });

    it('bounds ReferrerHost and PageURL', () => {
        const longHost = `${'a'.repeat(60)}.${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.example`;
        expect((ReadReferrerHost(`https://${longHost}/x`) ?? '').length).toBeLessThanOrEqual(255);
        expect(BuildPageURL('https', 'host.example', `/${'p'.repeat(2000)}`)).toHaveLength(1000);
        expect(HasAttributionParams(ExtractPageAttribution({ query: {}, headers: { referer: 'https://ref.example/' } }))).toBe(false);
    });

    it('PagesDataAccess clamps every bounded column at persistence (enricher-supplied values included)', async () => {
        const provider = CreatePagesTestProvider();
        const data = new PagesDataAccess(provider, TEST_USER);
        const long = (n: number): string => 'z'.repeat(n + 25);
        expect(
            await data.SaveEngagementEvent({
                EventType: 'Page View', Channel: 'Web', VisitorID: null, SourceEntityID: null, SourceRecordID: 'P', SplitTestID: null, SplitTestVariantID: null,
                CampaignCode: long(100), UTMSource: long(150), UTMMedium: long(150), UTMCampaign: long(200), UTMTerm: long(200), UTMContent: long(200),
                ClickID: long(255), ReferrerHost: long(255), PageURL: long(1000), SessionID: long(128), IsMachineEvent: false, Properties: null, OccurredAt: new Date(),
            }),
        ).toBe(true);
        const [row] = provider.Rows('MJ: Engagement Events');
        for (const [column, width] of Object.entries(expected)) {
            expect(String(row[column])).toHaveLength(width);
        }
    });
});
