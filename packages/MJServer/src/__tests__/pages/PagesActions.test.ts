import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseAction } from '@memberjunction/actions';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import { BrandKitEngine, type MJBrandKitEntity, type MJBrandKitVersionEntity, type MJPageEntity, type ResolvedBrandKit } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import { ValidatePageSpec } from '@memberjunction/public-pages-core';
import {
    AggregatePageMetrics,
    BuildPageSpecFromBrief,
    ClonePageAsSplitVariantAction,
    ConversionEventForGoal,
    CreatePageFromBriefAction,
    GetPageMetricsAction,
    PublishPageAction,
    type BrandKitPinResult,
    type PageMetricsEventRow,
    type PagesDataProvider,
} from '../../pages/index.js';
import { CreatePagesTestProvider, ENTITY_IDS, TEST_USER, type PagesTestProvider, type Row } from './pagesTestProvider.js';

type ParamValue = ActionParam['Value'];

function makeParams(provider: PagesTestProvider, inputs: Record<string, ParamValue>): RunActionParams {
    const params = new RunActionParams();
    params.ContextUser = TEST_USER;
    params.Provider = provider;
    params.Params = Object.entries(inputs).map(([Name, Value]) => ({ Name, Value, Type: 'Input' as const }));
    return params;
}

function output(params: RunActionParams, name: string): ParamValue {
    return params.Params.find((p) => p.Type === 'Output' && p.Name === name)?.Value;
}

const BLOCKS = [
    { ID: 'hero', Type: 'HeroBanner', Props: { Headline: 'Spring Gala', CtaLabel: 'RSVP', CtaHref: '/rsvp' } },
    { ID: 'faq', Type: 'faq', Props: { Items: [{ Question: 'Dress code?', Answer: 'Cocktail.' }] } },
];

class PinnedPublishPageAction extends PublishPageAction {
    public PinCalls = 0;
    protected override async ResolveBrandKitPin(page: MJPageEntity, _provider: PagesDataProvider): Promise<BrandKitPinResult> {
        this.PinCalls++;
        return { BrandKitVersionID: page.BrandKitID ? 'BKV-PINNED-1' : null, Warnings: [] };
    }
}

async function createPage(provider: PagesTestProvider, inputs: Record<string, ParamValue> = {}): Promise<RunActionParams> {
    const params = makeParams(provider, { Name: 'Spring Gala 2027', Blocks: JSON.stringify(BLOCKS), BrandKitID: 'BK-1', ...inputs });
    const result = await new CreatePageFromBriefAction().Run(params);
    expect(result.Success, result.Message).toBe(true);
    return params;
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('@RegisterClass lookup keys', () => {
    it.each([
        ['Pages: Create Page From Brief', CreatePageFromBriefAction],
        ['Pages: Clone Page As Split Variant', ClonePageAsSplitVariantAction],
        ['Pages: Publish Page', PublishPageAction],
        ['Pages: Get Page Metrics', GetPageMetricsAction],
    ])('%s resolves through ClassFactory', (key, ctor) => {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseAction>(BaseAction, key);
        expect(instance).toBeInstanceOf(ctor);
    });
});

describe('Pages: Create Page From Brief', () => {
    it('creates a Draft page and a Draft version 1 from Blocks', async () => {
        const provider = CreatePagesTestProvider();
        const params = await createPage(provider);
        const [page] = provider.Rows('MJ: Pages');
        const [version] = provider.Rows('MJ: Page Versions');
        expect(page).toMatchObject({ Name: 'Spring Gala 2027', Slug: 'spring-gala-2027', Status: 'Draft', PageKind: 'Landing', PageGoal: 'CTA Click', BrandKitID: 'BK-1' });
        expect(version).toMatchObject({ PageID: page['ID'], VersionNumber: 1, Status: 'Draft', Title: 'Spring Gala 2027' });
        expect(output(params, 'PageID')).toBe(page['ID']);
        expect(output(params, 'PageVersionID')).toBe(version['ID']);
        expect(output(params, 'Slug')).toBe('spring-gala-2027');
        const spec = JSON.parse(String(output(params, 'SpecJSON')));
        expect(spec.Blocks.map((b: { Type: string }) => b.Type)).toEqual(['hero', 'faq']);
        expect(ValidatePageSpec(spec).Valid).toBe(true);
    });

    it('composes from a structured brief and records the generation brief', async () => {
        const provider = CreatePagesTestProvider();
        const brief = { Headline: 'Annual Summit', Subheadline: 'Three days', CtaLabel: 'Register', CtaHref: '/register', Stats: [{ Value: '1,200', Label: 'Attendees' }], Sections: [{ Heading: 'Program', Body: '**Keynotes** daily' }], FAQ: [{ Question: 'Parking?', Answer: 'Yes' }], Form: { FormKey: 'pk_live_form' }, CTA: { Headline: 'Ready?', ButtonLabel: 'Go', ButtonHref: '/go' } };
        const params = makeParams(provider, { Name: 'Summit', Slug: 'Summit-2027', Brief: brief, PageKind: 'event', PageGoal: 'Form Submit' });
        const result = await new CreatePageFromBriefAction().Run(params);
        expect(result.Success, result.Message).toBe(true);
        const spec = JSON.parse(String(output(params, 'SpecJSON')));
        expect(spec.Blocks.map((b: { Type: string }) => b.Type)).toEqual(['hero', 'stats', 'rich-text', 'faq', 'form-embed', 'cta']);
        expect(provider.Rows('MJ: Pages')[0]).toMatchObject({ Slug: 'summit-2027', PageKind: 'Event', PageGoal: 'Form Submit' });
        expect(JSON.parse(String(provider.Rows('MJ: Page Versions')[0]['Configuration'])).GenerationBrief).toContain('Annual Summit');
    });

    it('composes from a text brief', () => {
        const spec = BuildPageSpecFromBrief('# Volunteer Day\nJoin **us** on May 3.', 'landing');
        expect(spec).toMatchObject({ Layout: 'landing', Blocks: [{ Type: 'hero', Props: { Headline: 'Volunteer Day' } }, { Type: 'rich-text', Props: { Markdown: 'Join **us** on May 3.' } }] });
    });

    it.each([
        [{}, 'MISSING_PARAMETER'],
        [{ Name: 'X' }, 'MISSING_PARAMETER'],
        [{ Name: 'X', Blocks: '[{bad json' }, 'INVALID_PARAMETER'],
        [{ Name: 'X', Slug: 'Not A Slug!', Blocks: JSON.stringify(BLOCKS) }, 'INVALID_PARAMETER'],
        [{ Name: 'X', PageKind: 'Blog', Blocks: JSON.stringify(BLOCKS) }, 'INVALID_PARAMETER'],
        [{ Name: 'X', Configuration: '[1,2]', Blocks: JSON.stringify(BLOCKS) }, 'INVALID_PARAMETER'],
        [{ Name: 'X', Blocks: JSON.stringify([{ ID: 'h', Type: 'hero', Props: { Headline: 'x', CtaHref: 'javascript:alert(1)' } }]) }, 'VALIDATION_FAILED'],
        [{ Name: 'X', Blocks: JSON.stringify([{ ID: 'h', Type: 'marquee', Props: {} }]) }, 'VALIDATION_FAILED'],
    ])('rejects %j with %s', async (inputs, code) => {
        const provider = CreatePagesTestProvider();
        const result = await new CreatePageFromBriefAction().Run(makeParams(provider, inputs));
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(code);
        expect(provider.Rows('MJ: Pages')).toHaveLength(0);
    });

    it('reports spec diagnostics as an output', async () => {
        const provider = CreatePagesTestProvider();
        const params = makeParams(provider, { Name: 'X', Blocks: JSON.stringify([{ ID: 'h', Type: 'hero', Props: { Headline: '<script>x</script>' } }]) });
        await new CreatePageFromBriefAction().Run(params);
        expect(output(params, 'Diagnostics')).toEqual([expect.objectContaining({ Code: 'UNSAFE_CONTENT', Path: 'Blocks[0].Props.Headline' })]);
    });

    it('rejects slug collisions on the same domain but allows the slug on another domain', async () => {
        const provider = CreatePagesTestProvider();
        await createPage(provider);
        const dup = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'Spring Gala 2027', Blocks: JSON.stringify(BLOCKS) }));
        expect(dup.ResultCode).toBe('SLUG_CONFLICT');
        const other = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'Spring Gala 2027', Blocks: JSON.stringify(BLOCKS), PageDomainID: 'D0000000-0000-0000-0000-000000000009' }));
        expect(other.Success).toBe(true);
    });

    it('rolls back the page when the version save fails', async () => {
        const provider = CreatePagesTestProvider({ FailSaveOn: ['MJ: Page Versions'] });
        const result = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'X', Blocks: JSON.stringify(BLOCKS) }));
        expect(result.ResultCode).toBe('FAILED');
        expect(provider.Rows('MJ: Pages')).toHaveLength(0);
    });

    it('fails loudly without a ContextUser', async () => {
        const params = makeParams(CreatePagesTestProvider(), { Name: 'X', Blocks: JSON.stringify(BLOCKS) });
        params.ContextUser = undefined as never;
        expect((await new CreatePageFromBriefAction().Run(params)).ResultCode).toBe('FAILED');
    });
});

describe('Pages: Publish Page', () => {
    it('publishes the draft, pins the BrandKit version, and points the page at it', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const action = new PinnedPublishPageAction();
        const params = makeParams(provider, { PageID: output(created, 'PageID') });
        const result = await action.Run(params);
        expect(result.Success, result.Message).toBe(true);
        const [page] = provider.Rows('MJ: Pages');
        const [version] = provider.Rows('MJ: Page Versions');
        expect(version).toMatchObject({ Status: 'Published', PinnedBrandKitVersionID: 'BKV-PINNED-1', PublishedByUserID: TEST_USER.ID });
        expect(version['PublishedAt']).toBeInstanceOf(Date);
        expect(page).toMatchObject({ Status: 'Published', CurrentPublishedVersionID: version['ID'] });
        expect(output(params, 'PublishedVersionID')).toBe(version['ID']);
        expect(output(params, 'VersionNumber')).toBe(1);
        expect(output(params, 'PinnedBrandKitVersionID')).toBe('BKV-PINNED-1');
        expect(String(output(params, 'PublishedAt'))).toMatch(/^\d{4}-\d{2}-\d{2}T/);
        expect(output(params, 'UsedTransaction')).toBe(true);
    });

    it('supersedes the prior published version when a new draft is published', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const pageID = output(created, 'PageID');
        await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: pageID }));
        const clone = makeParams(provider, { PageID: pageID, VariantKey: 'B', VariantTitle: 'B title' });
        expect((await new ClonePageAsSplitVariantAction().Run(clone)).Success).toBe(true);
        const publish = makeParams(provider, { PageVersionID: output(clone, 'PageVersionID') });
        expect((await new PinnedPublishPageAction().Run(publish)).Success).toBe(true);
        const statuses = provider.Rows('MJ: Page Versions').map((v) => `${v['VersionNumber']}:${v['Status']}`).sort();
        expect(statuses).toEqual(['1:Superseded', '2:Published']);
        expect(output(publish, 'SupersededVersionIDs')).toHaveLength(1);
        expect(provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(output(clone, 'PageVersionID'));
    });

    it('is atomic: a failed page save leaves the version a Draft and the prior publish intact', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        provider.Options.FailSaveOn = ['MJ: Pages'];
        const result = await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }));
        expect(result.ResultCode).toBe('FAILED');
        expect(provider.Rows('MJ: Page Versions')[0]['Status']).toBe('Draft');
        expect(provider.Rows('MJ: Pages')[0]['Status']).toBe('Draft');
    });

    it.each([
        [{}, 'MISSING_PARAMETER'],
        [{ PageVersionID: 'missing' }, 'NOT_FOUND'],
        [{ PageID: 'missing' }, 'NOT_FOUND'],
    ])('rejects %j with %s', async (inputs, code) => {
        expect((await new PinnedPublishPageAction().Run(makeParams(CreatePagesTestProvider(), inputs))).ResultCode).toBe(code);
    });

    it('refuses to publish a non-draft version, a page without drafts, or an invalid spec', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }));
        expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageVersionID: output(created, 'PageVersionID') }))).ResultCode).toBe('VERSION_NOT_DRAFT');
        expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }))).ResultCode).toBe('NO_DRAFT');
        provider.Insert('MJ: Page Versions', { PageID: output(created, 'PageID'), VersionNumber: 9, Status: 'Draft', SpecJSON: '{"SchemaVersion":0,"Blocks":[]}' });
        expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }))).ResultCode).toBe('VALIDATION_FAILED');
    });

    it('default pin strategy pins the kit’s current published BrandKit version via BrandKitEngine', async () => {
        const engine = BrandKitEngine.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        const resolve = vi.spyOn(engine, 'ResolveBrandKit').mockResolvedValue({
            BrandKit: { ID: 'BK-1', Name: 'Kit' } as MJBrandKitEntity,
            BrandKitVersion: { ID: 'BKV-CURRENT', Status: 'Published', VersionNumber: 3 } as MJBrandKitVersionEntity,
        } as ResolvedBrandKit);
        const publishKit = vi.spyOn(engine, 'PublishBrandKitVersion');
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const params = makeParams(provider, { PageID: output(created, 'PageID') });
        expect((await new PublishPageAction().Run(params)).Success).toBe(true);
        expect(resolve).toHaveBeenCalledWith({ brandKitId: 'BK-1', brandId: null });
        expect(publishKit).not.toHaveBeenCalled();
        expect(output(params, 'PinnedBrandKitVersionID')).toBe('BKV-CURRENT');
    });

    it('default pin strategy snapshots an unpublished kit so the page never follows live edits', async () => {
        const engine = BrandKitEngine.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'ResolveBrandKit').mockResolvedValue({ BrandKit: { ID: 'BK-1', Name: 'Kit' } as MJBrandKitEntity, BrandKitVersion: null } as ResolvedBrandKit);
        vi.spyOn(engine, 'PublishBrandKitVersion').mockResolvedValue({ Success: true, Version: { ID: 'BKV-NEW', VersionNumber: 1 } as MJBrandKitVersionEntity, SupersededVersionIDs: [] });
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const params = makeParams(provider, { PageID: output(created, 'PageID') });
        expect((await new PublishPageAction().Run(params)).Success).toBe(true);
        expect(output(params, 'PinnedBrandKitVersionID')).toBe('BKV-NEW');
        expect(String((output(params, 'Warnings') as string[])[0])).toContain('was published and pinned');
    });
});

describe('Pages: Clone Page As Split Variant', () => {
    it('creates a new Draft from the published version and adds the variant', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }));
        const params = makeParams(provider, {
            PageID: output(created, 'PageID'),
            VariantKey: 'B',
            VariantTitle: 'Gala — save 20%',
            BlockPropOverrides: { hero: { Headline: 'Save 20% on the Spring Gala' } },
            HiddenBlockIDs: 'faq',
            SplitTestID: 'ST-1',
        });
        const result = await new ClonePageAsSplitVariantAction().Run(params);
        expect(result.Success, result.Message).toBe(true);
        expect(output(params, 'CreatedNewDraft')).toBe(true);
        expect(output(params, 'VersionNumber')).toBe(2);
        const spec = JSON.parse(String(output(params, 'SpecJSON')));
        expect(spec.VariantOverrides.B).toEqual({ Title: 'Gala — save 20%', BlockPropOverrides: { hero: { Headline: 'Save 20% on the Spring Gala' } }, HiddenBlockIDs: ['faq'] });
        expect(provider.Rows('MJ: Pages')[0]['SplitTestID']).toBe('ST-1');
        expect(provider.Rows('MJ: Page Versions').find((v) => v['VersionNumber'] === 1)?.['Status']).toBe('Published');
    });

    it('edits the existing draft in place and can seed from another variant', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const base = { PageVersionID: output(created, 'PageVersionID') };
        await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { ...base, VariantKey: 'B', VariantTitle: 'B', HiddenBlockIDs: '["faq"]' }));
        const params = makeParams(provider, { ...base, VariantKey: 'C', CloneFromVariantKey: 'B', ReplaceBlocks: JSON.stringify([{ ID: 'c-hero', Type: 'hero', Props: { Headline: 'C layout' } }]) });
        expect((await new ClonePageAsSplitVariantAction().Run(params)).Success).toBe(true);
        expect(output(params, 'CreatedNewDraft')).toBe(false);
        const spec = JSON.parse(String(output(params, 'SpecJSON')));
        expect(spec.VariantOverrides.C).toMatchObject({ Title: 'B', HiddenBlockIDs: ['faq'], ReplaceBlocks: [{ ID: 'c-hero' }] });
        expect(provider.Rows('MJ: Page Versions')).toHaveLength(1);
    });

    it.each([
        [{ PageID: 'x' }, 'MISSING_PARAMETER'],
        [{ PageID: 'x', VariantKey: 'bad key!' }, 'INVALID_PARAMETER'],
        [{ VariantKey: 'B' }, 'MISSING_PARAMETER'],
        [{ PageID: 'missing', VariantKey: 'B' }, 'NOT_FOUND'],
        [{ PageID: 'x', VariantKey: 'B', BlockPropOverrides: '[1]' }, 'INVALID_PARAMETER'],
        [{ PageID: 'x', VariantKey: 'B', ReplaceBlocks: '{"a":1}' }, 'INVALID_PARAMETER'],
    ])('rejects %j with %s', async (inputs, code) => {
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(CreatePagesTestProvider(), inputs))).ResultCode).toBe(code);
    });

    it('rejects unsafe overrides, published targets, and unknown seed variants', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const draftID = output(created, 'PageVersionID');
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageVersionID: draftID, VariantKey: 'B', BlockPropOverrides: { hero: { CtaHref: 'javascript:alert(1)' } } }))).ResultCode).toBe('VALIDATION_FAILED');
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageVersionID: draftID, VariantKey: 'B', CloneFromVariantKey: 'Z' }))).ResultCode).toBe('NOT_FOUND');
        await new PinnedPublishPageAction().Run(makeParams(provider, { PageVersionID: draftID }));
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageVersionID: draftID, VariantKey: 'B' }))).ResultCode).toBe('VERSION_NOT_DRAFT');
    });
});

describe('Pages: Get Page Metrics', () => {
    function seedEvents(provider: PagesTestProvider, pageID: string): void {
        const add = (EventType: string, extra: Row = {}): void => {
            provider.Insert('MJ: Engagement Events', { EventType, SourceEntityID: ENTITY_IDS['MJ: Pages'], SourceRecordID: pageID, IsMachineEvent: false, OccurredAt: new Date('2027-03-10T12:00:00Z'), SplitTestID: null, SplitTestVariantID: null, UTMSource: null, ReferrerHost: null, ...extra });
        };
        for (let i = 0; i < 6; i++) add('Page View', { UTMSource: i < 3 ? 'newsletter' : 'Social', ReferrerHost: i % 2 ? 'news.example' : null, SplitTestID: 'ST-1', SplitTestVariantID: i % 2 ? 'VB' : 'VA' });
        add('Page View', { IsMachineEvent: true, UTMSource: 'bot' });
        add('Page View', { OccurredAt: new Date('2026-01-01T00:00:00Z') });
        add('Page CTA', { SplitTestID: 'ST-1', SplitTestVariantID: 'VB' });
        add('Page CTA', { SplitTestID: 'ST-1', SplitTestVariantID: 'VB' });
        add('Page CTA', { SplitTestID: 'ST-1', SplitTestVariantID: 'VA' });
        add('Form Start');
        add('Form Submit');
        add('Checkout Complete');
        add('Page View', { SourceRecordID: 'OTHER-PAGE' });
        provider.Insert('MJ: Split Test Variants', { ID: 'VA', SplitTestID: 'ST-1', VariantKey: 'A', Name: 'Control' });
        provider.Insert('MJ: Split Test Variants', { ID: 'VB', SplitTestID: 'ST-1', VariantKey: 'B', Name: 'Treatment' });
    }

    it('aggregates views, conversions, variants, UTMs and referrers excluding machine events', async () => {
        const provider = CreatePagesTestProvider();
        const page = provider.Insert('MJ: Pages', { Name: 'Gala', Slug: 'gala', PageGoal: 'CTA Click', SplitTestID: 'ST-1', Status: 'Published' });
        seedEvents(provider, String(page['ID']));
        const params = makeParams(provider, { PageID: page['ID'], StartDate: '2027-01-01T00:00:00Z', EndDate: '2027-12-31T00:00:00Z' });
        const result = await new GetPageMetricsAction().Run(params);
        expect(result.Success, result.Message).toBe(true);
        const metrics = output(params, 'Metrics');
        expect(metrics).toMatchObject({ Views: 6, CTAClicks: 3, FormStarts: 1, FormSubmits: 1, CheckoutsComplete: 1, Conversions: 3, ConversionRate: 0.5, ConversionEventType: 'Page CTA' });
        expect(metrics).toMatchObject({
            SplitTestVariants: [
                { VariantKey: 'A', VariantName: 'Control', Views: 3, Conversions: 1, ConversionRate: 0.3333 },
                { VariantKey: 'B', VariantName: 'Treatment', Views: 3, Conversions: 2, ConversionRate: 0.6667 },
            ],
            TopUTMSources: [{ Key: 'newsletter', Count: 3 }, { Key: 'social', Count: 3 }],
            TopReferrers: [{ Key: 'news.example', Count: 3 }],
        });
        const filter = provider.RunViewCalls.find((c) => c.EntityName === 'MJ: Engagement Events')?.ExtraFilter ?? '';
        expect(filter).toContain('IsMachineEvent = 0');
        expect(filter).toContain(`SourceEntityID='${ENTITY_IDS['MJ: Pages']}'`);
        expect(output(params, 'Views')).toBe(6);
    });

    it('includes machine events only on request', async () => {
        const provider = CreatePagesTestProvider();
        const page = provider.Insert('MJ: Pages', { Name: 'Gala', Slug: 'gala', PageGoal: 'Form Submit', SplitTestID: null });
        seedEvents(provider, String(page['ID']));
        const params = makeParams(provider, { PageID: page['ID'], IncludeMachineEvents: 'true' });
        await new GetPageMetricsAction().Run(params);
        expect(output(params, 'Metrics')).toMatchObject({ Views: 8, Conversions: 1, ConversionEventType: 'Form Submit', MachineEventsExcluded: 0 });
    });

    it('validates parameters', async () => {
        const provider = CreatePagesTestProvider();
        expect((await new GetPageMetricsAction().Run(makeParams(provider, {}))).ResultCode).toBe('MISSING_PARAMETER');
        expect((await new GetPageMetricsAction().Run(makeParams(provider, { PageID: 'x', StartDate: 'not-a-date' }))).ResultCode).toBe('INVALID_PARAMETER');
        expect((await new GetPageMetricsAction().Run(makeParams(provider, { PageID: 'x', IncludeMachineEvents: 'maybe' }))).ResultCode).toBe('INVALID_PARAMETER');
        expect((await new GetPageMetricsAction().Run(makeParams(provider, { PageID: 'missing' }))).ResultCode).toBe('NOT_FOUND');
    });

    it('pure aggregation excludes machine rows defensively and maps goals', () => {
        const rows: PageMetricsEventRow[] = [
            { EventType: 'Page View', IsMachineEvent: true, SplitTestID: null, SplitTestVariantID: null, UTMSource: null, ReferrerHost: null, OccurredAt: new Date() },
            { EventType: 'Page View', IsMachineEvent: false, SplitTestID: null, SplitTestVariantID: null, UTMSource: null, ReferrerHost: null, OccurredAt: new Date() },
        ];
        expect(AggregatePageMetrics(rows, 'CTA Click')).toMatchObject({ Views: 1, ConversionRate: 0, MachineEventsExcluded: 1 });
        expect(ConversionEventForGoal('Checkout Complete')).toBe('Checkout Complete');
        expect(ConversionEventForGoal('Custom')).toBe('Split Test Goal');
    });
});
