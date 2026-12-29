import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseAction } from '@memberjunction/actions';
import { RunActionParams, type ActionParam } from '@memberjunction/actions-base';
import { BrandKitEngine, type MJBrandKitEntity, type MJBrandKitVersionEntity, type MJPageEntity, type ResolvedBrandKit } from '@memberjunction/core-entities';
import { MJGlobal, NormalizeUUID } from '@memberjunction/global';
import { ValidatePageSpec } from '@memberjunction/public-pages-core';
import {
    AggregatePageMetrics,
    BuildPageSpecFromBrief,
    ClonePageAsSplitVariantAction,
    ConversionEventForGoal,
    CreatePageFromBriefAction,
    GetPageMetricsAction,
    PublishPageAction,
    PUBLISH_RESULT_CODE_OUTPUT,
    RunWithPageLock,
    BRANDKIT_PIN_FAILED,
    ROLLBACK_RECONCILIATION_REQUIRED,
    STALE_PUBLICATION,
    ReadPendingSplitTestID,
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
        // M6: the page is live, so the split test is STAGED on the draft — the live page is untouched.
        expect(provider.Rows('MJ: Pages')[0]['SplitTestID'] ?? null).toBeNull();
        expect(output(params, 'PendingSplitTestID')).toBe('ST-1');
        const draft = provider.Rows('MJ: Page Versions').find((v) => v['VersionNumber'] === 2)!;
        expect(JSON.parse(String(draft['Configuration'])).Custom.PendingSplitTestID).toBe('ST-1');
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

/** Seeds a page with a published v1 (live) and a draft v2, optionally on a provider without transactions. */
async function seedLivePageWithDraft(supportsTransactions: boolean): Promise<{ Provider: PagesTestProvider; PageID: string; V1: string; V2: string }> {
    const provider = CreatePagesTestProvider({ SupportsTransactions: supportsTransactions });
    const created = await createPage(provider);
    const pageID = String(output(created, 'PageID'));
    expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: pageID }))).Success).toBe(true);
    const clone = makeParams(provider, { PageID: pageID, VariantKey: 'B', VariantTitle: 'B title', SplitTestID: 'ST-9' });
    expect((await new ClonePageAsSplitVariantAction().Run(clone)).Success).toBe(true);
    return { Provider: provider, PageID: pageID, V1: String(output(created, 'PageVersionID')), V2: String(output(clone, 'PageVersionID')) };
}

function versionRow(provider: PagesTestProvider, id: string): Row {
    return provider.Rows('MJ: Page Versions').find((v) => v['ID'] === id)!;
}

describe('H1: publish/create/clone are atomic without entity transactions (compensating rollback)', () => {
    it('REGRESSION: a failed MJ: Pages save leaves the new version Draft and the prior published version live', async () => {
        const world = await seedLivePageWithDraft(false);
        world.Provider.Options.FailSaveOn = ['MJ: Pages'];
        const params = makeParams(world.Provider, { PageVersionID: world.V2 });
        const result = await new PinnedPublishPageAction().Run(params);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('FAILED');
        const draft = versionRow(world.Provider, world.V2);
        expect(draft['Status']).toBe('Draft');
        expect(draft['PublishedAt'] ?? null).toBeNull();
        expect(draft['PublishedByUserID'] ?? null).toBeNull();
        expect(draft['PinnedBrandKitVersionID']).toBe('BKV-PINNED-1'); // restored to the draft's pre-publish value
        expect(versionRow(world.Provider, world.V1)['Status']).toBe('Published');
        expect(world.Provider.Rows('MJ: Pages')[0]).toMatchObject({ Status: 'Published', CurrentPublishedVersionID: world.V1 });
        expect(world.Provider.Rows('MJ: Pages')[0]['SplitTestID'] ?? null).toBeNull();
        // The draft keeps its staged split test for the next attempt.
        expect(JSON.parse(String(versionRow(world.Provider, world.V2)['Configuration'])).Custom.PendingSplitTestID).toBe('ST-9');
    });

    it('a failure while superseding the prior version restores the page pointer, the draft, and the prior version', async () => {
        const world = await seedLivePageWithDraft(false);
        world.Provider.Options.FailSaveWhen = (entity, row) => entity === 'MJ: Page Versions' && row['Status'] === 'Superseded';
        const result = await new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.Success).toBe(false);
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Draft');
        expect(versionRow(world.Provider, world.V1)['Status']).toBe('Published');
        expect(world.Provider.Rows('MJ: Pages')[0]).toMatchObject({ Status: 'Published', CurrentPublishedVersionID: world.V1 });
        expect(world.Provider.Rows('MJ: Pages')[0]['SplitTestID'] ?? null).toBeNull();
    });

    it('publishes the version and points the page at it BEFORE superseding the prior version', async () => {
        const world = await seedLivePageWithDraft(false);
        world.Provider.WriteLog.length = 0;
        const params = makeParams(world.Provider, { PageVersionID: world.V2 });
        expect((await new PinnedPublishPageAction().Run(params)).Success).toBe(true);
        expect(world.Provider.WriteLog).toEqual([`Save:MJ: Page Versions:${world.V2}`, `Save:MJ: Pages:${world.PageID}`, `Save:MJ: Page Versions:${world.V1}`]);
        expect(output(params, 'UsedTransaction')).toBe(false);
    });

    it('first publish of a page rolls the version back to Draft and the page back to Draft', async () => {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false });
        const created = await createPage(provider);
        provider.Options.FailSaveOn = ['MJ: Pages'];
        expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }))).Success).toBe(false);
        expect(provider.Rows('MJ: Page Versions')[0]['Status']).toBe('Draft');
        expect(provider.Rows('MJ: Pages')[0]['Status']).toBe('Draft');
        expect(provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID'] ?? null).toBeNull();
    });

    it('Create Page From Brief deletes the new page when the version save fails', async () => {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false, FailSaveOn: ['MJ: Page Versions'] });
        const result = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'X', Blocks: JSON.stringify(BLOCKS) }));
        expect(result.ResultCode).toBe('FAILED');
        expect(provider.Rows('MJ: Pages')).toHaveLength(0);
        expect(provider.WriteLog.some((w) => w.startsWith('Delete:MJ: Pages:'))).toBe(true);
    });

    it('reports an incomplete compensating rollback instead of hiding it', async () => {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false, FailSaveOn: ['MJ: Page Versions'], FailDeleteOn: ['MJ: Pages'] });
        const result = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'X', Blocks: JSON.stringify(BLOCKS) }));
        expect(result.Success).toBe(false);
        expect(result.Message).toContain('rollback incomplete');
    });

    it('Clone restores the draft spec when linking the split test onto a not-yet-live page fails', async () => {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false });
        const created = await createPage(provider);
        const before = provider.Rows('MJ: Page Versions')[0]['SpecJSON'];
        provider.Options.FailSaveOn = ['MJ: Pages'];
        const result = await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageID: output(created, 'PageID'), VariantKey: 'B', VariantTitle: 'B', SplitTestID: 'ST-1' }));
        expect(result.Success).toBe(false);
        expect(provider.Rows('MJ: Page Versions')[0]['SpecJSON']).toBe(before);
        expect(provider.Rows('MJ: Pages')[0]['SplitTestID'] ?? null).toBeNull();
    });
});

describe('H6: BrandKit snapshot pinning fails closed', () => {
    it('REGRESSION: a failed BrandKit snapshot publication aborts page publication cleanly', async () => {
        const engine = BrandKitEngine.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'ResolveBrandKit').mockResolvedValue({ BrandKit: { ID: 'BK-1', Name: 'Kit' } as MJBrandKitEntity, BrandKitVersion: null } as ResolvedBrandKit);
        vi.spyOn(engine, 'PublishBrandKitVersion').mockResolvedValue({ Success: false, ErrorMessage: 'kit invalid', SupersededVersionIDs: [] });
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        provider.WriteLog.length = 0;
        const result = await new PublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }));
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(BRANDKIT_PIN_FAILED);
        expect(result.Message).toContain('kit invalid');
        expect(provider.WriteLog).toEqual([]);
        expect(provider.Rows('MJ: Page Versions')[0]['Status']).toBe('Draft');
        expect(provider.Rows('MJ: Pages')[0]['Status']).toBe('Draft');
    });

    it('rejects publication when the page BrandKit/Brand cannot be resolved', async () => {
        const engine = BrandKitEngine.Instance;
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine, 'ResolveBrandKit').mockResolvedValue(null);
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider, { BrandKitID: '', BrandID: 'BRAND-1' });
        const result = await new PublishPageAction().Run(makeParams(provider, { PageID: output(created, 'PageID') }));
        expect(result.ResultCode).toBe(BRANDKIT_PIN_FAILED);
        expect(provider.Rows('MJ: Page Versions')[0]['Status']).toBe('Draft');
    });

    it('rejects a pin strategy that returns no version for a branded page', async () => {
        class NullPin extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                return { BrandKitVersionID: null, Warnings: [] };
            }
        }
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        expect((await new NullPin().Run(makeParams(provider, { PageID: output(created, 'PageID') }))).ResultCode).toBe(BRANDKIT_PIN_FAILED);
    });

    it('publishes with a null pin only when the page has no BrandKit and no Brand', async () => {
        const config = vi.spyOn(BrandKitEngine.Instance, 'Config');
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider, { BrandKitID: '' });
        const params = makeParams(provider, { PageID: output(created, 'PageID') });
        expect((await new PublishPageAction().Run(params)).Success).toBe(true);
        expect(output(params, 'PinnedBrandKitVersionID')).toBeNull();
        expect(output(params, 'Warnings')).toEqual([]);
        expect(config).not.toHaveBeenCalled();
    });
});

describe('M5/M6/M8: clone ownership, staged split tests, and ORM-aligned lengths', () => {
    it('M5: rejects a PageVersionID that belongs to a different PageID', async () => {
        const provider = CreatePagesTestProvider();
        const a = await createPage(provider, { Name: 'Page A' });
        const b = await createPage(provider, { Name: 'Page B' });
        const result = await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageID: output(a, 'PageID'), PageVersionID: output(b, 'PageVersionID'), VariantKey: 'B', VariantTitle: 'x' }));
        expect(result.ResultCode).toBe('INVALID_PARAMETER');
        expect(result.Message).toContain('does not belong');
        expect(JSON.parse(String(provider.Rows('MJ: Page Versions')[1]['SpecJSON'])).VariantOverrides).toBeUndefined();
    });

    it('M6: publishing the staged draft promotes PendingSplitTestID onto the page and consumes it', async () => {
        const world = await seedLivePageWithDraft(true);
        expect(world.Provider.Rows('MJ: Pages')[0]['SplitTestID'] ?? null).toBeNull();
        const params = makeParams(world.Provider, { PageVersionID: world.V2 });
        expect((await new PinnedPublishPageAction().Run(params)).Success).toBe(true);
        expect(world.Provider.Rows('MJ: Pages')[0]).toMatchObject({ SplitTestID: 'ST-9', CurrentPublishedVersionID: world.V2 });
        expect(output(params, 'PromotedSplitTestID')).toBe('ST-9');
        expect(output(params, 'SplitTestID')).toBe('ST-9');
        const published = versionRow(world.Provider, world.V2);
        expect(published['Configuration'] === null || !JSON.stringify(published['Configuration']).includes('PendingSplitTestID')).toBe(true);
    });

    it('M6: links the split test directly on a page that is not live yet', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const params = makeParams(provider, { PageID: output(created, 'PageID'), VariantKey: 'B', VariantTitle: 'B', SplitTestID: 'ST-1' });
        expect((await new ClonePageAsSplitVariantAction().Run(params)).Success).toBe(true);
        expect(provider.Rows('MJ: Pages')[0]['SplitTestID']).toBe('ST-1');
        expect(output(params, 'PendingSplitTestID')).toBeNull();
    });

    it('M6: ReadPendingSplitTestID ignores blank or non-string values', () => {
        expect(ReadPendingSplitTestID({ ConfigurationObject: { Custom: { PendingSplitTestID: '  ' } } })).toBeNull();
        expect(ReadPendingSplitTestID({ ConfigurationObject: { Custom: { PendingSplitTestID: 42 } } })).toBeNull();
        expect(ReadPendingSplitTestID({ ConfigurationObject: null })).toBeNull();
        expect(ReadPendingSplitTestID({ ConfigurationObject: { Custom: { PendingSplitTestID: 'ST-2' } } })).toBe('ST-2');
    });

    it('M8: accepts a 64-character VariantKey (NVARCHAR(64)) and rejects 65', async () => {
        const provider = CreatePagesTestProvider();
        const created = await createPage(provider);
        const ok = await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageVersionID: output(created, 'PageVersionID'), VariantKey: `V${'a'.repeat(63)}`, VariantTitle: 'x' }));
        expect(ok.Success, ok.Message).toBe(true);
        const tooLong = await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageVersionID: output(created, 'PageVersionID'), VariantKey: `V${'a'.repeat(64)}`, VariantTitle: 'x' }));
        expect(tooLong.ResultCode).toBe('INVALID_PARAMETER');
        expect(tooLong.Message).toContain('max 64');
    });

    it('M8: accepts a 128-character slug (NVARCHAR(128)) and rejects 129', async () => {
        const provider = CreatePagesTestProvider();
        const ok = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'Long', Slug: 'a'.repeat(128), Blocks: JSON.stringify(BLOCKS) }));
        expect(ok.Success, ok.Message).toBe(true);
        const tooLong = await new CreatePageFromBriefAction().Run(makeParams(provider, { Name: 'Long', Slug: 'b'.repeat(129), Blocks: JSON.stringify(BLOCKS) }));
        expect(tooLong.ResultCode).toBe('INVALID_PARAMETER');
        expect(tooLong.Message).toContain('128');
    });
});

describe('H4: control-arm attribution in Get Page Metrics', () => {
    it('attributes control A views and conversions and computes its rate alongside treatment B', async () => {
        const provider = CreatePagesTestProvider();
        const page = provider.Insert('MJ: Pages', { Name: 'Offer', Slug: 'offer', PageGoal: 'CTA Click', SplitTestID: 'ST-1', Status: 'Published' });
        provider.Insert('MJ: Split Test Variants', { ID: 'VA', SplitTestID: 'ST-1', VariantKey: 'A', Name: 'Control' });
        provider.Insert('MJ: Split Test Variants', { ID: 'VB', SplitTestID: 'ST-1', VariantKey: 'B', Name: 'Treatment' });
        const add = (EventType: string, SplitTestVariantID: string): void => {
            provider.Insert('MJ: Engagement Events', { EventType, SourceEntityID: ENTITY_IDS['MJ: Pages'], SourceRecordID: page['ID'], IsMachineEvent: false, OccurredAt: new Date(), SplitTestID: 'ST-1', SplitTestVariantID, UTMSource: null, ReferrerHost: null });
        };
        for (let i = 0; i < 4; i++) add('Page View', 'VA');
        add('Page CTA', 'VA');
        const params = makeParams(provider, { PageID: page['ID'] });
        expect((await new GetPageMetricsAction().Run(params)).Success).toBe(true);
        expect(output(params, 'Metrics')).toMatchObject({
            Views: 4,
            Conversions: 1,
            ConversionRate: 0.25,
            SplitTestVariants: [
                { SplitTestVariantID: 'VA', VariantKey: 'A', Views: 4, Conversions: 1, ConversionRate: 0.25 },
                { SplitTestVariantID: 'VB', VariantKey: 'B', Views: 0, Conversions: 0, ConversionRate: 0 },
            ],
        });
    });

    it('prefers an explicit SplitTestID parameter over the page link', async () => {
        const provider = CreatePagesTestProvider();
        const page = provider.Insert('MJ: Pages', { Name: 'Offer', Slug: 'offer', PageGoal: 'CTA Click', SplitTestID: 'ST-NEW', Status: 'Published' });
        provider.Insert('MJ: Split Test Variants', { ID: 'OLD-A', SplitTestID: 'ST-OLD', VariantKey: 'A', Name: 'Old control' });
        const params = makeParams(provider, { PageID: page['ID'], SplitTestID: 'ST-OLD' });
        expect((await new GetPageMetricsAction().Run(params)).Success).toBe(true);
        expect(output(params, 'Metrics')).toMatchObject({ SplitTestVariants: [{ SplitTestVariantID: 'OLD-A', VariantKey: 'A' }] });
    });
});

describe('R2 #1: dependency-aware publish compensation (no transactions)', () => {
    it('REGRESSION: when restoring the page pointer fails, the new version stays Published instead of being demoted under a live pointer', async () => {
        const world = await seedLivePageWithDraft(false);
        world.Provider.Options.FailSaveWhen = (entity, row) =>
            (entity === 'MJ: Page Versions' && row['Status'] === 'Superseded') || (entity === 'MJ: Pages' && row['CurrentPublishedVersionID'] === world.V1);
        const result = await new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ROLLBACK_RECONCILIATION_REQUIRED);
        expect(result.Message).toContain('Partial publish rollback prevented: page pointer still references v2');
        expect(result.Message).toContain('Original failure');
        // The live pointer and the version it references stay consistent: the page never points at a Draft.
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(world.V2);
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Published');
        expect(versionRow(world.Provider, world.V1)['Status']).toBe('Published');
    });

    it('still demotes the new version once the persisted page pointer has been restored', async () => {
        const world = await seedLivePageWithDraft(false);
        world.Provider.Options.FailSaveWhen = (entity, row) => entity === 'MJ: Page Versions' && row['Status'] === 'Superseded';
        const result = await new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.ResultCode).toBe('FAILED');
        expect(result.Message).not.toContain('Partial publish rollback prevented');
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(world.V1);
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Draft');
    });
});

describe('R2 #3: publications of the same page are serialized and re-validated', () => {
    /** Pin strategy that yields to the event loop (so unserialized publishes would interleave) and records overlap. */
    class SlowPinPublishPageAction extends PublishPageAction {
        public static Active = 0;
        public static MaxActive = 0;
        protected override async ResolveBrandKitPin(page: MJPageEntity): Promise<BrandKitPinResult> {
            SlowPinPublishPageAction.Active++;
            SlowPinPublishPageAction.MaxActive = Math.max(SlowPinPublishPageAction.MaxActive, SlowPinPublishPageAction.Active);
            await new Promise<void>((resolve) => setTimeout(resolve, 0));
            SlowPinPublishPageAction.Active--;
            return { BrandKitVersionID: page.BrandKitID ? 'BKV-PINNED-1' : null, Warnings: [] };
        }
    }

    function publishedRows(provider: PagesTestProvider): Row[] {
        return provider.Rows('MJ: Page Versions').filter((v) => v['Status'] === 'Published');
    }

    it('simultaneous publishes of two drafts (UUID keys differing only by case) leave exactly one Published version', async () => {
        for (const supportsTransactions of [false, true]) {
            SlowPinPublishPageAction.Active = 0;
            SlowPinPublishPageAction.MaxActive = 0;
            const world = await seedLivePageWithDraft(supportsTransactions);
            const v3 = world.Provider.Insert('MJ: Page Versions', { ...versionRow(world.Provider, world.V2), ID: 'A0000000-0000-0000-0000-0000000000C3', VersionNumber: 3, Configuration: null });
            const [first, second] = await Promise.all([
                new SlowPinPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 })),
                new SlowPinPublishPageAction().Run(makeParams(world.Provider, { PageID: world.PageID.toLowerCase() })),
            ]);
            expect(first.Success, first.Message).toBe(true);
            expect(second.Success, second.Message).toBe(true);
            expect(SlowPinPublishPageAction.MaxActive).toBe(1);
            // Whichever publish acquired the lock second wins; the other is superseded — never two Published rows.
            const published = publishedRows(world.Provider);
            expect(published).toHaveLength(1);
            expect([world.V2, v3['ID']]).toContain(published[0]['ID']);
            expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(published[0]['ID']);
            const statuses = [world.V1, world.V2, String(v3['ID'])].map((id) => versionRow(world.Provider, id)['Status']).sort();
            expect(statuses).toEqual(['Published', 'Superseded', 'Superseded']);
        }
    });

    it('simultaneous publishes of the SAME draft: one succeeds, the other is rejected as no longer Draft', async () => {
        const world = await seedLivePageWithDraft(false);
        const results = await Promise.all([
            new SlowPinPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 })),
            new SlowPinPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 })),
        ]);
        expect(results.filter((r) => r.Success)).toHaveLength(1);
        expect(results.find((r) => !r.Success)?.ResultCode).toBe('VERSION_NOT_DRAFT');
        expect(publishedRows(world.Provider).map((v) => v['ID'])).toEqual([world.V2]);
        expect(versionRow(world.Provider, world.V1)['Status']).toBe('Superseded');
    });

    it('rejects a stale publication when another process publishes the target after it was resolved', async () => {
        const world = await seedLivePageWithDraft(false);
        class ExternallyPublished extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                // Simulates another server instance publishing the same draft between resolution and the writes.
                versionRow(world.Provider, world.V2)['Status'] = 'Published';
                return { BrandKitVersionID: 'BKV-PINNED-1', Warnings: [] };
            }
        }
        world.Provider.WriteLog.length = 0;
        const result = await new ExternallyPublished().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.ResultCode).toBe(STALE_PUBLICATION);
        expect(world.Provider.WriteLog).toEqual([]);
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(world.V1);
    });

    it('rejects a stale publication when the draft spec was edited after validation', async () => {
        const world = await seedLivePageWithDraft(true);
        class EditedMidPublish extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                versionRow(world.Provider, world.V2)['SpecJSON'] = JSON.stringify({ Layout: 'landing', Blocks: BLOCKS.slice(0, 1) });
                return { BrandKitVersionID: 'BKV-PINNED-1', Warnings: [] };
            }
        }
        const result = await new EditedMidPublish().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.ResultCode).toBe(STALE_PUBLICATION);
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Draft');
        expect(versionRow(world.Provider, world.V1)['Status']).toBe('Published');
    });

    it('supersedes a version published by another process after the target was resolved (reloaded inside the write boundary)', async () => {
        const world = await seedLivePageWithDraft(false);
        const v3 = world.Provider.Insert('MJ: Page Versions', { ...versionRow(world.Provider, world.V2), ID: 'A0000000-0000-0000-0000-0000000000D3', VersionNumber: 3, Configuration: null });
        class OtherPublisher extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                versionRow(world.Provider, String(v3['ID']))['Status'] = 'Published';
                return { BrandKitVersionID: 'BKV-PINNED-1', Warnings: [] };
            }
        }
        const params = makeParams(world.Provider, { PageVersionID: world.V2 });
        expect((await new OtherPublisher().Run(params)).Success).toBe(true);
        expect(publishedRows(world.Provider).map((v) => v['ID'])).toEqual([world.V2]);
        expect(output(params, 'SupersededVersionIDs')).toEqual(expect.arrayContaining([world.V1, v3['ID']]));
    });
});

describe('R2 #10: an explicitly re-selected live split test clears the staged one', () => {
    async function seedLivePageOnSplitTestA(): Promise<{ Provider: PagesTestProvider; PageID: string }> {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false });
        const created = await createPage(provider);
        const pageID = String(output(created, 'PageID'));
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(provider, { PageID: pageID, VariantKey: 'B', VariantTitle: 'B', SplitTestID: 'ST-A' }))).Success).toBe(true);
        expect((await new PinnedPublishPageAction().Run(makeParams(provider, { PageID: pageID }))).Success).toBe(true);
        expect(provider.Rows('MJ: Pages')[0]).toMatchObject({ SplitTestID: 'ST-A', Status: 'Published' });
        return { Provider: provider, PageID: pageID };
    }

    it('REGRESSION: A -> B -> A before publish keeps experiment A on the page', async () => {
        const world = await seedLivePageOnSplitTestA();
        const toB = makeParams(world.Provider, { PageID: world.PageID, VariantKey: 'C', VariantTitle: 'C', SplitTestID: 'ST-B' });
        expect((await new ClonePageAsSplitVariantAction().Run(toB)).Success).toBe(true);
        expect(output(toB, 'PendingSplitTestID')).toBe('ST-B');
        const backToA = makeParams(world.Provider, { PageID: world.PageID, VariantKey: 'C', VariantTitle: 'C2', SplitTestID: 'st-a' });
        expect((await new ClonePageAsSplitVariantAction().Run(backToA)).Success).toBe(true);
        expect(output(backToA, 'PendingSplitTestID')).toBeNull();
        const publish = makeParams(world.Provider, { PageID: world.PageID });
        expect((await new PinnedPublishPageAction().Run(publish)).Success).toBe(true);
        expect(output(publish, 'PromotedSplitTestID')).toBeNull();
        expect(world.Provider.Rows('MJ: Pages')[0]['SplitTestID']).toBe('ST-A');
    });

    it('omitting SplitTestID leaves a previously staged experiment in place', async () => {
        const world = await seedLivePageOnSplitTestA();
        expect((await new ClonePageAsSplitVariantAction().Run(makeParams(world.Provider, { PageID: world.PageID, VariantKey: 'C', VariantTitle: 'C', SplitTestID: 'ST-B' }))).Success).toBe(true);
        const edit = makeParams(world.Provider, { PageID: world.PageID, VariantKey: 'C', VariantTitle: 'C2' });
        expect((await new ClonePageAsSplitVariantAction().Run(edit)).Success).toBe(true);
        expect(output(edit, 'PendingSplitTestID')).toBe('ST-B');
        expect((await new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageID: world.PageID }))).Success).toBe(true);
        expect(world.Provider.Rows('MJ: Pages')[0]['SplitTestID']).toBe('ST-B');
    });
});

/** Persisted versions currently Published. */
function publishedVersionRows(provider: PagesTestProvider): Row[] {
    return provider.Rows('MJ: Page Versions').filter((v) => v['Status'] === 'Published');
}

/** Adds another Draft version (copied from `template`) to the page. */
function insertDraft(provider: PagesTestProvider, template: string, id: string, versionNumber: number): string {
    provider.Insert('MJ: Page Versions', { ...versionRow(provider, template), ID: id, VersionNumber: versionNumber, Status: 'Draft', PublishedAt: null, PublishedByUserID: null, Configuration: null });
    return id;
}

describe('R3 #2: compensation never points the page back at a Superseded version', () => {
    it('REGRESSION: v1+v2 Published (pointer v2); publishing v3 fails superseding v1 AND restoring v2 → v3 stays Published and live', async () => {
        const world = await seedLivePageWithDraft(false);
        expect((await new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 }))).Success).toBe(true);
        versionRow(world.Provider, world.V1)['Status'] = 'Published'; // legacy double-published state
        const v3 = insertDraft(world.Provider, world.V2, 'A0000000-0000-0000-0000-0000000000E3', 3);
        world.Provider.Options.FailSaveWhen = (entity, row) =>
            entity === 'MJ: Page Versions' && ((row['ID'] === world.V1 && row['Status'] === 'Superseded') || (row['ID'] === world.V2 && row['Status'] === 'Published'));
        const params = makeParams(world.Provider, { PageVersionID: v3 });
        const result = await new PinnedPublishPageAction().Run(params);
        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe(ROLLBACK_RECONCILIATION_REQUIRED);
        expect(result.Message).toContain('not Published, so the page pointer was kept on v3');
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(v3);
        expect(versionRow(world.Provider, v3)['Status']).toBe('Published');
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Superseded');
        expect(output(params, PUBLISH_RESULT_CODE_OUTPUT)).toBe(ROLLBACK_RECONCILIATION_REQUIRED);
        expect(output(params, 'PublishedVersionID')).toBe(v3);
        expect(output(params, 'PageID')).toBe(world.PageID);
    });
});

/** Deterministic PRNG (mulberry32) so every seeded interleaving is reproducible. */
function seededRandom(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296; // 2^32: maps the 32-bit state onto [0, 1)
    };
}

/** Yields 0–3 microtasks per persistence operation (seeded), so two publishers interleave differently per seed. */
function seededInterleave(seed: number): (operation: string) => Promise<void> {
    const random = seededRandom(seed);
    const maxYields = 4; // exclusive upper bound of microtask yields injected per operation
    return async () => {
        const yields = Math.floor(random() * maxYields);
        for (let i = 0; i < yields; i++) await Promise.resolve();
    };
}

/** A publisher in ANOTHER process: it never sees this process's lock registry, only the shared database. */
class OtherProcessPublishPageAction extends PinnedPublishPageAction {
    protected override RunUnderPublishLock<T>(_pageID: string, work: () => Promise<T>): Promise<T> {
        return work();
    }
}

describe('R3 #3: independent publishers converge on exactly one Published version', () => {
    function expectSingleLiveVersion(provider: PagesTestProvider): void {
        const published = publishedVersionRows(provider);
        expect(published).toHaveLength(1);
        expect(provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(published[0]['ID']);
    }

    it('two cross-process publishers racing on a provider WITHOUT transactions (60 seeded interleavings)', async () => {
        const seeds = 60; // enough distinct interleavings to cover every step ordering class of the two publishers
        for (let seed = 1; seed <= seeds; seed++) {
            const world = await seedLivePageWithDraft(false);
            const v3 = insertDraft(world.Provider, world.V2, `A0000000-0000-0000-0000-${String(seed).padStart(12, '0')}`, 3);
            world.Provider.Options.Interleave = seededInterleave(seed);
            const results = await Promise.all([
                new OtherProcessPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 })),
                new PinnedPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: v3 })),
            ]);
            for (const r of results) expect(['SUCCESS', STALE_PUBLICATION], `seed ${seed}: ${r.Message}`).toContain(r.ResultCode);
            expect(results.some((r) => r.Success), `seed ${seed}`).toBe(true);
            expectSingleLiveVersion(world.Provider);
            expect(versionRow(world.Provider, world.V1)['Status']).toBe('Superseded');
        }
    });

    it('a publisher whose pointer is overwritten before its persistence check is rolled back as STALE without clobbering the winner', async () => {
        const world = await seedLivePageWithDraft(false);
        const v3 = insertDraft(world.Provider, world.V2, 'A0000000-0000-0000-0000-0000000000F3', 3);
        let phase: 'waiting' | 'armed' | 'running' | 'done' = 'waiting';
        let winner: ActionResultLike | null = null;
        world.Provider.Options.Interleave = async (operation) => {
            if (phase === 'waiting' && operation === 'Save:MJ: Pages') phase = 'armed';
            else if (phase === 'armed' && operation === 'RunView:MJ: Pages') {
                phase = 'running'; // the loser saved its pointer; the other process now publishes start to finish
                winner = await new OtherProcessPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: v3 }));
                phase = 'done';
            }
        };
        const loserParams = makeParams(world.Provider, { PageVersionID: world.V2 });
        const loser = await new OtherProcessPublishPageAction().Run(loserParams);
        expect(winner).toMatchObject({ Success: true });
        expect(loser.ResultCode).toBe(STALE_PUBLICATION);
        expect(output(loserParams, PUBLISH_RESULT_CODE_OUTPUT)).toBe(STALE_PUBLICATION);
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(v3);
        expect(versionRow(world.Provider, v3)['Status']).toBe('Published');
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Draft');
        expectSingleLiveVersion(world.Provider);
    });

    it('a publisher that completes inside another publisher’s write window is superseded by the later pointer writer', async () => {
        const world = await seedLivePageWithDraft(false);
        const v3 = insertDraft(world.Provider, world.V2, 'A0000000-0000-0000-0000-0000000000F4', 3);
        let injected = false;
        let early: ActionResultLike | null = null;
        world.Provider.Options.Interleave = async (operation) => {
            if (!injected && operation === 'Save:MJ: Pages') {
                injected = true; // before the later publisher's pointer save lands, another process publishes v3 fully
                early = await new OtherProcessPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: v3 }));
            }
        };
        const later = await new OtherProcessPublishPageAction().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(early).toMatchObject({ Success: true });
        expect(later.Success, later.Message).toBe(true);
        expect(versionRow(world.Provider, v3)['Status']).toBe('Superseded');
        expect(world.Provider.Rows('MJ: Pages')[0]['CurrentPublishedVersionID']).toBe(world.V2);
        expectSingleLiveVersion(world.Provider);
    });

    it('RunWithPageLock queues on the process-wide Symbol.for registry shared with @memberjunction/ng-pages', async () => {
        type LockHost = typeof globalThis & { [key: symbol]: Map<string, Promise<void>> | undefined };
        const registryKey = Symbol.for('@memberjunction/pages/publishLockByPageId');
        const host: LockHost = globalThis;
        const pageID = 'B0000000-0000-0000-0000-0000000000AA';
        // Simulates ng-pages' WithPagePublishLock holding this page (same registry, same tail-promise contract).
        let releaseExternal: () => void = () => undefined;
        const external = new Promise<void>((resolve) => {
            releaseExternal = resolve;
        });
        const registry = host[registryKey] ?? new Map<string, Promise<void>>();
        host[registryKey] = registry;
        registry.set(NormalizeUUID(pageID), external);
        const order: string[] = [];
        const queued = RunWithPageLock(pageID.toLowerCase(), async () => {
            order.push('server');
            expect(host[registryKey]?.has(NormalizeUUID(pageID))).toBe(true); // held while in flight
        });
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        expect(order).toEqual([]); // blocked behind the external holder
        order.push('external released');
        releaseExternal();
        await queued;
        expect(order).toEqual(['external released', 'server']);
        expect(host[registryKey]?.has(NormalizeUUID(pageID))).toBe(false); // released and cleaned up
    });
});

/** The slice of an action result these tests inspect. */
type ActionResultLike = Awaited<ReturnType<PublishPageAction['Run']>>;

describe('R3 #5: a BrandKit pin is only valid for the branding it was resolved against', () => {
    it('rejects as STALE when an unbranded page gains a BrandKit while the pin is resolved (nothing written)', async () => {
        const provider = CreatePagesTestProvider({ SupportsTransactions: false });
        const created = await createPage(provider, { BrandKitID: null });
        const pageID = String(output(created, 'PageID'));
        expect(provider.Rows('MJ: Pages')[0]['BrandKitID'] ?? null).toBeNull();
        class BrandedDuringPin extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                provider.Rows('MJ: Pages')[0]['BrandKitID'] = 'BK-LATE';
                return { BrandKitVersionID: null, Warnings: [] };
            }
        }
        provider.WriteLog.length = 0;
        const params = makeParams(provider, { PageID: pageID });
        const result = await new BrandedDuringPin().Run(params);
        expect(result.ResultCode).toBe(STALE_PUBLICATION);
        expect(output(params, PUBLISH_RESULT_CODE_OUTPUT)).toBe(STALE_PUBLICATION);
        expect(provider.WriteLog).toEqual([]);
        expect(provider.Rows('MJ: Page Versions')[0]['Status']).toBe('Draft');
    });

    it('rejects as STALE when the page switches from kit A to kit B while kit A is pinned (nothing written)', async () => {
        const world = await seedLivePageWithDraft(false);
        class KitSwitchedDuringPin extends PublishPageAction {
            protected override async ResolveBrandKitPin(): Promise<BrandKitPinResult> {
                world.Provider.Rows('MJ: Pages')[0]['BrandKitID'] = 'BK-2';
                return { BrandKitVersionID: 'BKV-FOR-BK-1', Warnings: [] };
            }
        }
        world.Provider.WriteLog.length = 0;
        const result = await new KitSwitchedDuringPin().Run(makeParams(world.Provider, { PageVersionID: world.V2 }));
        expect(result.ResultCode).toBe(STALE_PUBLICATION);
        expect(result.Message).toContain('Brand/BrandKit');
        expect(world.Provider.WriteLog).toEqual([]);
        expect(versionRow(world.Provider, world.V2)['Status']).toBe('Draft');
    });
});

describe('R3 #7: the ResultCode is mirrored as an output parameter on every outcome', () => {
    it('emits ResultCode on success and on each failure code', async () => {
        const world = await seedLivePageWithDraft(false);
        const missing = makeParams(world.Provider, {});
        expect((await new PinnedPublishPageAction().Run(missing)).ResultCode).toBe('MISSING_PARAMETER');
        expect(output(missing, PUBLISH_RESULT_CODE_OUTPUT)).toBe('MISSING_PARAMETER');
        const notDraft = makeParams(world.Provider, { PageVersionID: world.V1 });
        expect((await new PinnedPublishPageAction().Run(notDraft)).ResultCode).toBe('VERSION_NOT_DRAFT');
        expect(output(notDraft, PUBLISH_RESULT_CODE_OUTPUT)).toBe('VERSION_NOT_DRAFT');
        const ok = makeParams(world.Provider, { PageVersionID: world.V2 });
        expect((await new PinnedPublishPageAction().Run(ok)).Success).toBe(true);
        expect(output(ok, PUBLISH_RESULT_CODE_OUTPUT)).toBe('SUCCESS');
        expect(output(ok, 'PublishedVersionID')).toBe(world.V2);
    });
});
