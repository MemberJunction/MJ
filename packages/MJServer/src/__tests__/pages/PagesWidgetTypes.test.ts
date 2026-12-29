import { afterEach, describe, expect, it } from 'vitest';
import { ActionParam, type RunActionParams } from '@memberjunction/actions-base';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { PublicEdgeGuard } from '../../publicEdge/PublicEdgeGuard.js';
import { InMemoryPublicRateLimiter } from '../../publicEdge/InMemoryPublicRateLimiter.js';
import { PagesDataAccess } from '../../pages/pagesData.js';
import { PagesEdgeRouter } from '../../pages/PagesEdgeRouter.js';
import { CreatePageFromBriefAction } from '../../pages/actions/CreatePageFromBriefAction.js';
import { PublishPageAction } from '../../pages/actions/PublishPageAction.js';
import { ClonePageAsSplitVariantAction } from '../../pages/actions/ClonePageAsSplitVariantAction.js';
import { CreatePagesTestProvider, TEST_USER, type PagesTestProvider } from './pagesTestProvider.js';

const WIDGET_ROW = {
    ID: 'W0000000-0000-0000-0000-000000000001',
    Code: 'event-registration',
    DisplayName: 'Event Registration',
    Description: 'Event registration island widget.',
    Category: 'conversion',
    Icon: 'fa-solid fa-calendar-check',
    IslandKind: 'form',
    IslandScriptPath: '/islands/events/register.js',
    CustomElementTag: 'mj-event-registration',
    PropsSchemaJSON: JSON.stringify({
        EventID: { Kind: 'string', Label: 'Event ID', Required: true },
        Headline: { Kind: 'string', Label: 'Headline' },
    }),
    DefaultPropsJSON: JSON.stringify({ Headline: 'Register now' }),
    ConfigDriverClass: 'EventRegistrationWidgetConfigComponent',
    ConversionEventType: 'Form Submit',
    Aliases: 'EventReg',
    PackageName: '@mj-biz-apps/events-pages',
    Status: 'Active',
};

const DEPRECATED_WIDGET_ROW = {
    ...WIDGET_ROW,
    ID: 'W0000000-0000-0000-0000-000000000002',
    Code: 'retired-widget',
    DisplayName: 'Retired Widget',
    Aliases: null,
    Status: 'Deprecated',
};

function makeActionParams(provider: PagesTestProvider, entries: Record<string, string | number | boolean | object>): RunActionParams {
    return {
        Action: { ID: 'A1', Name: 'Test' } as RunActionParams['Action'],
        ContextUser: TEST_USER,
        Filters: [],
        Params: Object.entries(entries).map(([Name, Value]) => {
            const p = new ActionParam();
            p.Name = Name;
            p.Value = Value;
            p.Type = 'Input';
            return p;
        }),
        Provider: provider,
    } as RunActionParams;
}

afterEach(() => {
    PagesDataAccess.InvalidateWidgetTypesCache();
});

describe('PagesDataAccess + PagesEdgeRouter + Actions with MJ: Page Widget Types', () => {
    it('loads active widget types with TTL caching and clean invalidation', async () => {
        const provider = CreatePagesTestProvider();
        provider.Insert('MJ: Page Widget Types', WIDGET_ROW);
        provider.Insert('MJ: Page Widget Types', DEPRECATED_WIDGET_ROW);

        const data = new PagesDataAccess(provider, TEST_USER);
        const t0 = new Date('2026-12-16T10:00:00Z');
        const first = await data.LoadActiveWidgetTypes({ CacheTtlMs: 30_000, Now: t0 });
        expect(first).toHaveLength(1);
        expect(first[0].Code).toBe('event-registration');
        expect(provider.RunViewCalls.filter((c) => c.EntityName === 'MJ: Page Widget Types')).toHaveLength(1);

        // Cached within TTL
        const second = await data.LoadActiveWidgetTypes({ CacheTtlMs: 30_000, Now: new Date('2026-12-16T10:00:15Z') });
        expect(second).toHaveLength(1);
        expect(provider.RunViewCalls.filter((c) => c.EntityName === 'MJ: Page Widget Types')).toHaveLength(1);

        // Explicit invalidation refreshes from DB
        PagesDataAccess.InvalidateWidgetTypesCache(provider);
        const third = await data.LoadActiveWidgetTypes({ CacheTtlMs: 30_000, Now: new Date('2026-12-16T10:00:16Z') });
        expect(third).toHaveLength(1);
        expect(provider.RunViewCalls.filter((c) => c.EntityName === 'MJ: Page Widget Types')).toHaveLength(2);

        // Expired TTL also refreshes
        const fourth = await data.LoadActiveWidgetTypes({ CacheTtlMs: 30_000, Now: new Date('2026-12-16T10:01:00Z') });
        expect(fourth).toHaveLength(1);
        expect(provider.RunViewCalls.filter((c) => c.EntityName === 'MJ: Page Widget Types')).toHaveLength(3);
    });

    it('hydrates active widgets in PagesEdgeRouter SSR and renders <mj-page-island> with script & component attributes', async () => {
        const provider = CreatePagesTestProvider();
        provider.Insert('MJ: Page Widget Types', WIDGET_ROW);
        const pageID = 'P0000000-0000-0000-0000-000000000010';
        const versionID = 'V0000000-0000-0000-0000-000000000010';
        provider.Insert('MJ: Pages', {
            ID: pageID,
            Name: 'Summit Registration',
            Slug: 'summit-reg',
            PageDomainID: null,
            ParentPageID: null,
            PageKind: 'Event',
            Status: 'Published',
            CurrentPublishedVersionID: versionID,
            SplitTestID: null,
            PageGoal: 'Form Submit',
            RobotsPolicy: 'Index, Follow',
            Configuration: JSON.stringify({ EnableBeacon: true, ConsentMode: 'opt_out' }),
        });
        provider.Insert('MJ: Page Versions', {
            ID: versionID,
            PageID: pageID,
            VersionNumber: 1,
            Status: 'Published',
            Title: 'Summit Registration',
            MetaDescription: 'Register for Summit',
            SpecJSON: JSON.stringify({
                SchemaVersion: 1,
                Blocks: [
                    {
                        ID: 'reg1',
                        Type: 'EventReg',
                        Props: { EventID: 'evt-99', Headline: 'Book Your Seat' },
                    },
                ],
            }),
            Configuration: null,
        });

        const router = new PagesEdgeRouter({
            CreateRequestContext: async () => ({ Provider: provider, ContextUser: TEST_USER }),
            Guard: new PublicEdgeGuard({ RateLimiter: new InMemoryPublicRateLimiter() }),
            BrandResolver: { Resolve: async () => null },
            VisitorResolver: { ResolveVisitor: async () => ({ VisitorID: 'V-1', VisitorKeyToSet: null }) },
            BeaconURL: '/pages/_beacon',
        });

        const app = express();
        app.use('/pages', router.CreateRouter());
        const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });
        try {
            const port = (server.address() as AddressInfo).port;
            const res = await fetch(`http://127.0.0.1:${port}/pages/summit-reg`, {
                headers: { 'user-agent': 'Mozilla/5.0' },
            });
            expect(res.status).toBe(200);
            const html = await res.text();
            expect(html).toContain('data-block-type="event-registration"');
            expect(html).toContain('data-island-kind="form"');
            expect(html).toContain('data-island-block-id="reg1"');
            expect(html).toContain('data-island-src="/islands/events/register.js"');
            expect(html).toContain('data-island-component="mj-event-registration"');
            expect(html).toContain('Book Your Seat');
            await router.WhenIdle();
        } finally {
            server.close();
        }
    });

    it('allows CreatePageFromBriefAction, ClonePageAsSplitVariantAction, and PublishPageAction to validate external widgets', async () => {
        const provider = CreatePagesTestProvider();
        provider.Insert('MJ: Page Widget Types', WIDGET_ROW);

        const createAction = new CreatePageFromBriefAction();
        const createParams = makeActionParams(provider, {
            Name: 'Conference Page',
            Slug: 'conference-page',
            Blocks: [
                { ID: 'reg-block', Type: 'event-registration', Props: { EventID: 'evt-2026', Headline: 'Join us' } },
            ],
        });
        const created = await createAction.Run(createParams);
        expect(created.Success).toBe(true);

        const pageID = String(createParams.Params.find((p) => p.Name === 'PageID')?.Value);
        const versionID = String(createParams.Params.find((p) => p.Name === 'PageVersionID')?.Value);
        expect(pageID).toBeTruthy();
        expect(versionID).toBeTruthy();

        const cloneAction = new ClonePageAsSplitVariantAction();
        const cloneParams = makeActionParams(provider, {
            PageID: pageID,
            VariantKey: 'B',
            BlockPropOverrides: { 'reg-block': { Headline: 'Reserve early-bird seat' } },
        });
        const cloned = await cloneAction.Run(cloneParams);
        expect(cloned.Success).toBe(true);

        const publishAction = new PublishPageAction();
        const publishParams = makeActionParams(provider, { PageVersionID: versionID });
        const published = await publishAction.Run(publishParams);
        expect(published.Success).toBe(true);
    });
});

describe('PagesDataAccess + PagesEdgeRouter hardening (provider isolation, deprecation, CSP frame-src)', () => {
    it('isolates cached widget types per provider, forwards BypassCache, and keeps deprecated widgets renderable', async () => {
        const providerA = CreatePagesTestProvider();
        providerA.Insert('MJ: Page Widget Types', WIDGET_ROW);
        providerA.Insert('MJ: Page Widget Types', DEPRECATED_WIDGET_ROW);

        const providerB = CreatePagesTestProvider();

        const dataA = new PagesDataAccess(providerA, TEST_USER);
        const dataB = new PagesDataAccess(providerB, TEST_USER);

        const fromA = await dataA.LoadActiveWidgetTypes({ BypassCache: true });
        expect(fromA.map((w) => w.Code)).toEqual(['event-registration']);
        expect(providerA.RunViewCalls[0].BypassCache).toBe(true);

        const fromB = await dataB.LoadActiveWidgetTypes();
        expect(fromB).toEqual([]);

        const renderableA = await dataA.LoadActiveWidgetTypes({ IncludeDeprecated: true });
        expect(renderableA.map((w) => w.Code).sort()).toEqual(['event-registration', 'retired-widget']);
    });

    it('emits frame-src self in CSP header when rendering an external widget island', async () => {
        const provider = CreatePagesTestProvider();
        provider.Insert('MJ: Page Widget Types', WIDGET_ROW);
        const pageID = 'P0000000-0000-0000-0000-000000000020';
        const versionID = 'V0000000-0000-0000-0000-000000000020';
        provider.Insert('MJ: Pages', {
            ID: pageID,
            Name: 'Framed Widget Page',
            Slug: 'framed-widget',
            PageDomainID: null,
            ParentPageID: null,
            PageKind: 'Event',
            Status: 'Published',
            CurrentPublishedVersionID: versionID,
            SplitTestID: null,
            PageGoal: 'Form Submit',
            RobotsPolicy: 'Index, Follow',
            Configuration: null,
        });
        provider.Insert('MJ: Page Versions', {
            ID: versionID,
            PageID: pageID,
            VersionNumber: 1,
            Status: 'Published',
            Title: 'Framed Widget',
            MetaDescription: null,
            SpecJSON: JSON.stringify({
                SchemaVersion: 1,
                Blocks: [{ ID: 'w1', Type: 'event-registration', Props: { EventID: 'e-2' } }],
            }),
            Configuration: null,
        });

        const router = new PagesEdgeRouter({
            CreateRequestContext: async () => ({ Provider: provider, ContextUser: TEST_USER }),
            Guard: new PublicEdgeGuard({ RateLimiter: new InMemoryPublicRateLimiter() }),
            BrandResolver: { Resolve: async () => null },
            VisitorResolver: { ResolveVisitor: async () => ({ VisitorID: 'V-2', VisitorKeyToSet: null }) },
            BeaconURL: '/pages/_beacon',
        });

        const app = express();
        app.use('/pages', router.CreateRouter());
        const server = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
            const s = app.listen(0, () => resolve(s));
        });
        try {
            const port = (server.address() as AddressInfo).port;
            const res = await fetch(`http://127.0.0.1:${port}/pages/framed-widget`, {
                headers: { 'user-agent': 'Mozilla/5.0' },
            });
            expect(res.status).toBe(200);
            expect(res.headers.get('content-security-policy')).toContain("frame-src 'self'");
            await router.WhenIdle();
        } finally {
            server.close();
        }
    });
});
