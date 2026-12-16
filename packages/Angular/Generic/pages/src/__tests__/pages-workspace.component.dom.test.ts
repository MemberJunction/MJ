import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { ComponentFixture } from '@angular/core/testing';
import { RunViewParams } from '@memberjunction/core';
import { MJPageEntity, MJPageVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { IPageSpec } from '@memberjunction/public-pages-core';
import {
    PAGES_WORKSPACE_ACTIVE_PANEL_SETTING,
    PAGES_WORKSPACE_PREVIEW_MODE_SETTING,
    PAGES_WORKSPACE_SETTING_PREFIX,
    PagesWorkspaceComponent,
} from '../lib/pages-workspace/pages-workspace.component';
import { AfterDraftSaveEventArgs, BeforePagePublishEventArgs, PagePublishedEventArgs, RecordOpenRequestedEventArgs } from '../lib/pages-events';

const PAGE_ID = 'P0000000-0000-4000-8000-000000000001';
const OTHER_PAGE_ID = 'P0000000-0000-4000-8000-000000000002';
const PUBLISHED_ID = 'V0000000-0000-4000-8000-000000000001';
const DRAFT_ID = 'V0000000-0000-4000-8000-000000000002';

const VARIANT_SPEC: IPageSpec = {
    SchemaVersion: 1,
    Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Control headline' } }],
    VariantOverrides: { B: { BlockPropOverrides: { 'hero-1': { Headline: 'Variant B headline' } } } },
};

/** The slice of an `MJ: Page Versions` record the workspace drives. */
class FakeVersion {
    public ID: MJPageVersionEntity['ID'] = '';
    public PageID: MJPageVersionEntity['PageID'] = PAGE_ID;
    public VersionNumber: MJPageVersionEntity['VersionNumber'] = 1;
    public Status: MJPageVersionEntity['Status'] = 'Draft';
    public Title: MJPageVersionEntity['Title'] = null;
    public MetaDescription: MJPageVersionEntity['MetaDescription'] = null;
    public PinnedBrandKitVersionID: MJPageVersionEntity['PinnedBrandKitVersionID'] = null;
    public PublishedAt: MJPageVersionEntity['PublishedAt'] = null;
    public SpecJSON: MJPageVersionEntity['SpecJSON'] = '';
    public LatestResult: { CompleteMessage: string } | null = null;
    public SaveCount = 0;

    constructor(init: Partial<FakeVersion> = {}) {
        Object.assign(this, init);
    }

    public NewRecord(): boolean {
        return true;
    }

    public async Save(): Promise<boolean> {
        this.SaveCount++;
        if (!this.ID) {
            this.ID = 'V0000000-0000-4000-8000-0000000000FF';
        }
        return true;
    }
}

function fakePage(id: string, name: string, slug: string, currentPublished: string | null): Partial<MJPageEntity> {
    return { ID: id, Name: name, Slug: slug, Status: 'Published', CurrentPublishedVersionID: currentPublished, BrandID: null, BrandKitID: null };
}

function makeVersions(withDraft: boolean, draftSpec: IPageSpec = VARIANT_SPEC): FakeVersion[] {
    const published = new FakeVersion({ ID: PUBLISHED_ID, VersionNumber: 1, Status: 'Published', Title: 'Spring Gala', SpecJSON: JSON.stringify(VARIANT_SPEC) });
    if (!withDraft) {
        return [published];
    }
    return [new FakeVersion({ ID: DRAFT_ID, VersionNumber: 2, Status: 'Draft', Title: 'Spring Gala', SpecJSON: JSON.stringify(draftSpec) }), published];
}

function createProvider(versions: FakeVersion[], created = new FakeVersion({ ID: '' })) {
    const pages = [fakePage(PAGE_ID, 'Spring Gala', 'spring-gala', PUBLISHED_ID), fakePage(OTHER_PAGE_ID, 'Annual Report', 'annual-report', null)];
    const provider = CreateFakeProvider<FakeVersion | Partial<MJPageEntity>>({
        runViewResults: (params: RunViewParams) => (params.EntityName === 'MJ: Pages' ? pages : params.EntityName === 'MJ: Page Versions' ? versions : []),
    });
    return Object.assign(provider, { GetEntityObject: vi.fn(async (_entityName: string): Promise<object> => created) });
}

async function settle(fixture: ComponentFixture<PagesWorkspaceComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(versions: FakeVersion[], inputs: Record<string, unknown> = {}, created?: FakeVersion) {
    const provider = createProvider(versions, created);
    const fixture = RenderComponentFixture(PagesWorkspaceComponent, { inputs: { Provider: provider, SelectedPageID: PAGE_ID, ...inputs } });
    await settle(fixture);
    return { fixture, provider };
}

function previewDocument(fixture: ComponentFixture<PagesWorkspaceComponent>): string {
    const frame = Query(fixture, '[data-testid="pw-preview-frame"]') as HTMLIFrameElement | null;
    return frame?.srcdoc || frame?.getAttribute('srcdoc') || '';
}

describe('PagesWorkspaceComponent (DOM)', () => {
    let settings: Map<string, string>;
    let setDebounced: Mock<(key: string, value: string) => void>;

    beforeEach(() => {
        settings = new Map<string, string>();
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settings.get(key));
        setDebounced = vi.fn((key: string, value: string): void => {
            settings.set(key, value);
        });
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(setDebounced);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads pages through the Provider and opens the latest draft in a sandboxed, sanitized preview', async () => {
        const { fixture } = await render(makeVersions(true));
        expect(QueryAll(fixture, '[data-testid="pw-page-item"]')).toHaveLength(2);
        expect(fixture.componentInstance.WorkingVersion?.ID).toBe(DRAFT_ID);

        const frame = Query(fixture, '[data-testid="pw-preview-frame"]') as HTMLIFrameElement;
        expect(frame.getAttribute('sandbox')).toBe('');
        const html = previewDocument(fixture);
        expect(html).toContain('Control headline');
        expect(html).not.toContain('Variant B headline');
    });

    it('switches the preview to a split-test variant and emits PreviewVariantChanged', async () => {
        const { fixture } = await render(makeVersions(true));
        const changed = Capture(fixture.componentInstance.PreviewVariantChanged);
        const select = Query(fixture, '[data-testid="pw-preview-variant"]') as HTMLSelectElement;
        expect(Array.from(select.options).map((o) => o.value)).toEqual(['', 'B']);

        select.value = 'B';
        select.dispatchEvent(new Event('change'));
        fixture.detectChanges();

        expect(changed).toEqual(['B']);
        expect(previewDocument(fixture)).toContain('Variant B headline');

        // an unknown key from the host falls back to the control layout
        fixture.componentInstance.SetPreviewVariant('Z');
        fixture.detectChanges();
        expect(changed).toEqual(['B', null]);
        expect(previewDocument(fixture)).toContain('Control headline');
    });

    it('honors a host-supplied PreviewVariantKey input', async () => {
        const { fixture } = await render(makeVersions(true), { PreviewVariantKey: 'B' });
        expect(previewDocument(fixture)).toContain('Variant B headline');
    });

    it('lets the host cancel publishing via BeforePagePublish, then emits PagePublished when allowed', async () => {
        const { fixture } = await render(makeVersions(true));
        const published = Capture<PagePublishedEventArgs>(fixture.componentInstance.PagePublished);
        let veto = true;
        fixture.componentInstance.BeforePagePublish.subscribe((e: BeforePagePublishEventArgs) => {
            if (veto) {
                e.Cancel = true;
                e.CancelReason = 'Legal review pending.';
            }
        });

        Click(fixture, '[data-testid="pw-open-publish"]');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-publish-drawer"]')).not.toBeNull();
        await fixture.componentInstance.ConfirmPublish();
        fixture.detectChanges();

        expect(published).toHaveLength(0);
        expect(Text(fixture, '[data-testid="pw-publish-message"]')).toContain('Legal review pending.');

        veto = false;
        await fixture.componentInstance.ConfirmPublish();
        fixture.detectChanges();
        expect(published).toHaveLength(1);
        expect(published[0]).toMatchObject({ PageID: PAGE_ID, PageVersionID: DRAFT_ID, VersionNumber: 2 });
        expect(Query(fixture, '[data-testid="pw-publish-drawer"]')).toBeNull();
    });

    it('blocks publishing a spec with validation errors (javascript: URL)', async () => {
        const unsafe: IPageSpec = { SchemaVersion: 1, Blocks: [{ ID: 'cta-1', Type: 'cta', Props: { Headline: 'Hi', ButtonLabel: 'Go', ButtonHref: 'javascript:alert(1)' } }] };
        const { fixture } = await render(makeVersions(true, unsafe));
        const before = Capture(fixture.componentInstance.BeforePagePublish);
        const published = Capture(fixture.componentInstance.PagePublished);

        fixture.componentInstance.OpenPublishDrawer();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-publish-errors"]')).not.toBeNull();
        expect((Query(fixture, '[data-testid="pw-confirm-publish"]') as HTMLButtonElement).disabled).toBe(true);

        await fixture.componentInstance.ConfirmPublish();
        expect(before).toHaveLength(0);
        expect(published).toHaveLength(0);
        // the unsafe URL never reaches the preview document
        expect(previewDocument(fixture)).not.toContain('javascript:');
    });

    it('saves edits on a published version as a NEW draft version through the provider', async () => {
        const created = new FakeVersion({ ID: '' });
        const { fixture, provider } = await render(makeVersions(false), {}, created);
        const after = Capture<AfterDraftSaveEventArgs>(fixture.componentInstance.AfterDraftSave);
        expect(fixture.componentInstance.WorkingVersion?.ID).toBe(PUBLISHED_ID);

        const edited: IPageSpec = { ...VARIANT_SPEC, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Edited' } }] };
        fixture.componentInstance.OnSpecChange(edited);
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-dirty"]')).not.toBeNull();

        expect(await fixture.componentInstance.SaveDraft()).toBe(true);
        fixture.detectChanges();

        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: Page Versions', expect.objectContaining({ ID: 'test-user-id' }));
        expect(created).toMatchObject({ PageID: PAGE_ID, VersionNumber: 2, Status: 'Draft', Title: 'Spring Gala', SaveCount: 1 });
        expect(JSON.parse(created.SpecJSON).Blocks[0].Props.Headline).toBe('Edited');
        expect(after[0]).toMatchObject({ Success: true, PageVersionID: created.ID });
        expect(Query(fixture, '[data-testid="pw-dirty"]')).toBeNull();
    });

    it('emits SelectionChanged and RecordOpenRequested instead of navigating', async () => {
        const { fixture } = await render(makeVersions(true));
        const selection = Capture(fixture.componentInstance.SelectionChanged);
        const opened = Capture<RecordOpenRequestedEventArgs>(fixture.componentInstance.RecordOpenRequested);

        (Query(fixture, `[data-testid="pw-page-item"][data-page-id="${OTHER_PAGE_ID}"]`) as HTMLButtonElement).click();
        await settle(fixture);
        expect(selection).toEqual([OTHER_PAGE_ID]);
        expect(fixture.componentInstance.SelectedPage?.ID).toBe(OTHER_PAGE_ID);

        fixture.componentInstance.OpenRecord('MJ: Pages', OTHER_PAGE_ID);
        expect(opened).toEqual([expect.objectContaining({ EntityName: 'MJ: Pages', RecordID: OTHER_PAGE_ID })]);
    });

    it('persists panel and preview-mode preferences ONLY through UserInfoEngine (zero Storage access)', async () => {
        const getItem = vi.spyOn(Storage.prototype, 'getItem');
        const setItem = vi.spyOn(Storage.prototype, 'setItem');
        settings.set(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING, 'versions');
        settings.set(PAGES_WORKSPACE_PREVIEW_MODE_SETTING, 'mobile');

        const { fixture } = await render(makeVersions(true));
        expect(fixture.componentInstance.ActivePanel).toBe('versions');
        expect(fixture.componentInstance.PreviewMode).toBe('mobile');
        expect(Query(fixture, '[data-testid="pw-versions"]')).not.toBeNull();

        const panels = Capture(fixture.componentInstance.ActivePanelChanged);
        fixture.componentInstance.SetActivePanel('compose');
        fixture.componentInstance.SetPreviewMode('desktop');
        expect(panels).toEqual(['compose']);
        expect(setDebounced).toHaveBeenCalledWith(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING, 'compose');
        expect(setDebounced).toHaveBeenCalledWith(PAGES_WORKSPACE_PREVIEW_MODE_SETTING, 'desktop');
        for (const [key] of setDebounced.mock.calls) {
            expect(String(key).startsWith(PAGES_WORKSPACE_SETTING_PREFIX)).toBe(true);
        }
        expect(getItem).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
    });

    it('lets a host-bound ActivePanel win over the saved preference', async () => {
        settings.set(PAGES_WORKSPACE_ACTIVE_PANEL_SETTING, 'versions');
        const { fixture } = await render(makeVersions(true), { ActivePanel: 'domains' });
        expect(fixture.componentInstance.ActivePanel).toBe('domains');
        expect(Query(fixture, 'mj-page-domains-panel')).not.toBeNull();
    });

    it('creates a page from the inline form with a normalized slug', async () => {
        const createdPage = { ID: '', Name: '', Slug: '', Status: 'Draft', CurrentPublishedVersionID: null, BrandID: null, BrandKitID: null,
            LatestResult: null, NewRecord: vi.fn(), Save: vi.fn(async function (this: { ID: string }) { this.ID = 'P0000000-0000-4000-8000-0000000000AA'; return true; }) };
        const { fixture, provider } = await render(makeVersions(true));
        provider.GetEntityObject.mockResolvedValueOnce(createdPage);
        const created = Capture(fixture.componentInstance.PageCreated);

        Click(fixture, '[data-testid="pw-new-page"]');
        fixture.detectChanges();
        fixture.componentInstance.OnNewPageNameInput('Spring Gala 2027!');
        expect(fixture.componentInstance.NewPageSlug).toBe('spring-gala-2027');

        expect(await fixture.componentInstance.CreatePage()).toBe(true);
        expect(createdPage.Slug).toBe('spring-gala-2027');
        expect(created[0]).toMatchObject({ Name: 'Spring Gala 2027!', Slug: 'spring-gala-2027' });
    });
});
