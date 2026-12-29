import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { ComponentFixture } from '@angular/core/testing';
import { IMetadataProvider, IRunViewProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { type CapturePageArtifactSnapshotsInput, MJPageEntity, MJPageVersionEntity, UserInfoEngine } from '@memberjunction/core-entities';
import { Attr, Capture, Click, CreateFakeProvider, Query, QueryAll, RenderComponentFixture, Text } from '@memberjunction/ng-test-utils';
import { IPageSpec, MAX_PAGE_SLUG_LENGTH } from '@memberjunction/public-pages-core';
import {
    PAGES_WORKSPACE_ACTIVE_PANEL_SETTING,
    PAGES_WORKSPACE_LAYOUT_SETTING,
    PAGES_WORKSPACE_PREVIEW_MODE_SETTING,
    PAGES_WORKSPACE_SETTING_PREFIX,
    PagesWorkspaceComponent,
} from './pages-workspace.component';
import { PagesWorkspaceLayout } from './pages-workspace-layout';
import { AfterDraftSaveEventArgs, BeforePagePublishEventArgs, PagePublishedEventArgs, RecordOpenRequestedEventArgs } from '../pages-events';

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
    public OGImageFileID: MJPageVersionEntity['OGImageFileID'] = null;
    public Configuration: MJPageVersionEntity['Configuration'] = null;
    public PublishedAt: MJPageVersionEntity['PublishedAt'] = null;
    public SpecJSON: MJPageVersionEntity['SpecJSON'] = '';
    public LatestResult: { CompleteMessage: string } | null = null;
    public SaveCount = 0;
    /** When set, `Save()` waits on this promise (to simulate a slow save). */
    public SaveGate: Promise<void> | null = null;
    /** When set, the next `Save()` fails: `reject` returns false, `throw` throws. */
    public FailNextSave: 'reject' | 'throw' | null = null;

    constructor(init: Partial<FakeVersion> = {}) {
        Object.assign(this, init);
    }

    public NewRecord(): boolean {
        return true;
    }

    public async Save(): Promise<boolean> {
        this.SaveCount++;
        if (this.SaveGate) {
            await this.SaveGate;
        }
        const failure = this.FailNextSave;
        this.FailNextSave = null;
        if (failure === 'throw') {
            throw new Error('connection reset');
        }
        if (failure === 'reject') {
            this.LatestResult = { CompleteMessage: 'database rejected the save' };
            return false;
        }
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

/** Mirrors the workspace's `PageID='…'` filter so each page only sees its own versions. */
function versionsForFilter(versions: FakeVersion[], filter: string | undefined): FakeVersion[] {
    const match = /PageID='([^']+)'/.exec(filter ?? '');
    return match ? versions.filter((v) => v.PageID.toLowerCase() === match[1].toLowerCase()) : versions;
}

function createProvider(versions: FakeVersion[], created = new FakeVersion({ ID: '' })) {
    const pages = [fakePage(PAGE_ID, 'Spring Gala', 'spring-gala', PUBLISHED_ID), fakePage(OTHER_PAGE_ID, 'Annual Report', 'annual-report', null)];
    const provider = CreateFakeProvider<FakeVersion | Partial<MJPageEntity>>({
        runViewResults: (params: RunViewParams) =>
            params.EntityName === 'MJ: Pages' ? pages : params.EntityName === 'MJ: Page Versions' ? versionsForFilter(versions, filterText(params)) : [],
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

    it.each([[0, 0], [31, 37], [300, 360], [1000, 360]])('reports the shared-cache window for a %i second TTL', async (ttl, expected) => {
        const versions = makeVersions(true);
        Object.assign(versions[0], { ConfigurationObject: { CacheTTLSeconds: ttl } });
        const { fixture } = await render(versions);
        fixture.componentInstance.OpenPublishDrawer();
        fixture.detectChanges();
        const drawer = Text(fixture, '[data-testid="pw-publish-drawer"]');
        if (expected) expect(drawer).toContain(`up to ${expected} seconds after withdrawal`);
        else expect(drawer).not.toContain('Shared caches');
    });

    it('honors cancellation before capture and emits only after complete capture of the reviewed draft', async () => {
        const spec: IPageSpec = { SchemaVersion: 1, Blocks: [{ ID: 'brief', Type: 'artifact-embed', Props: {
            ArtifactID: '76120bbc-33a2-4e46-b472-8dc35cf2ee06', VersionID: '525a31f7-4577-4c41-be3a-b5ce29568bff', Audience: 'Both',
        } }] };
        const { fixture, provider } = await render(makeVersions(true, spec));
        const ws = fixture.componentInstance;
        const published = Capture(ws.PagePublished);
        let denied = true;
        const route = vi.fn(async (_key: string, input: CapturePageArtifactSnapshotsInput) => ({
            Success: !denied, Output: { Success: !denied, ...input, SpecDigest: input.ExpectedSpecDigest, CapturedBlockIDs: ['brief'] },
        }));
        Object.assign(provider, { RouteOperation: route });
        const veto = ws.BeforePagePublish.subscribe(event => event.Cancel = true);
        ws.OpenPublishDrawer();
        await ws.ConfirmPublish();
        expect(route).not.toHaveBeenCalled();
        veto.unsubscribe();
        await ws.ConfirmPublish();
        expect(route).toHaveBeenCalledOnce();
        expect(published).toHaveLength(0);
        expect(ws.PublishMessage).toContain('capture failed');
        expect(ws.IsPublishPending).toBe(false);
        denied = false;
        await ws.ConfirmPublish();
        expect(published).toHaveLength(1);
        expect(published[0].ArtifactCapture?.ExpectedSpecDigest).toMatch(/^[a-f0-9]{64}$/);
        expect(ws.PublishCandidate).toBeNull();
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

/** A promise whose resolution the test controls. */
function deferred<T>(): { Promise: Promise<T>; Resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { Promise: promise, Resolve: resolve };
}

/** Runs `before` ahead of every RunView call the workspace makes (to hold or reorder responses). */
function interceptRunView(provider: IMetadataProvider, before: (params: RunViewParams) => Promise<void>): void {
    const target = provider as IMetadataProvider & IRunViewProvider;
    const real = target.RunView.bind(target);
    Object.assign(target, {
        RunView: async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> => {
            await before(params);
            return real(params, user);
        },
    });
}

function filterText(params: RunViewParams): string {
    return typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
}

const EDITED_SPEC: IPageSpec = { SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Edited' } }] };
const OTHER_DRAFT_ID = 'V0000000-0000-4000-8000-000000000003';

function twoPageVersions(): FakeVersion[] {
    return [
        ...makeVersions(true),
        new FakeVersion({ ID: OTHER_DRAFT_ID, PageID: OTHER_PAGE_ID, VersionNumber: 1, Status: 'Draft', Title: 'Annual Report',
            SpecJSON: JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Report headline' } }] }) }),
    ];
}

describe('PagesWorkspaceComponent — selection races, dirty guard, state sync (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('H2: clears all working state and disables editing/Save/Publish the moment the selection switches', async () => {
        const { fixture, provider } = await render(twoPageVersions());
        const ws = fixture.componentInstance;
        ws.OpenPublishDrawer();
        expect(ws.PublishCandidate).not.toBeNull();

        const gate = deferred<void>();
        interceptRunView(provider, () => gate.Promise);
        ws.SelectPage(OTHER_PAGE_ID);
        fixture.detectChanges();

        expect(ws.IsLoadingPage).toBe(true);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.WorkingVersion).toBeNull();
        expect(ws.Versions).toEqual([]);
        expect(ws.PublishCandidate).toBeNull();
        expect(ws.PreviewHtml).toBeNull();
        expect(ws.IsDirty).toBe(false);
        expect(Query(fixture, '[data-testid="pw-page-loading"]')).not.toBeNull();
        expect((Query(fixture, '[data-testid="pw-save-draft"]') as HTMLButtonElement).disabled).toBe(true);
        expect((Query(fixture, '[data-testid="pw-open-publish"]') as HTMLButtonElement).disabled).toBe(true);
        // edits while loading are ignored, and nothing can be saved
        ws.OnSpecChange(EDITED_SPEC);
        expect(ws.IsDirty).toBe(false);
        expect(await ws.SaveDraft()).toBe(false);

        gate.Resolve();
        await settle(fixture);
        expect(ws.IsLoadingPage).toBe(false);
        expect(ws.WorkingVersion?.ID).toBe(OTHER_DRAFT_ID);
    });

    it('H2: discards a stale version load when the selection changed while it was in flight', async () => {
        const { fixture, provider } = await render(twoPageVersions());
        const ws = fixture.componentInstance;
        const slow = deferred<void>();
        // page B's versions arrive late
        interceptRunView(provider, async (params) => (filterText(params).includes(OTHER_PAGE_ID) ? slow.Promise : undefined));
        ws.SelectPage(OTHER_PAGE_ID);
        ws.SelectPage(PAGE_ID);
        await settle(fixture);
        expect(ws.WorkingVersion?.ID).toBe(DRAFT_ID);

        slow.Resolve();
        await settle(fixture);
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.WorkingVersion?.ID).toBe(DRAFT_ID);
        expect(ws.Versions.every((v) => v.PageID === PAGE_ID)).toBe(true);
    });

    it("H2: never adopts or saves onto another page's version", async () => {
        const versions = twoPageVersions();
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const foreign = versions.find((v) => v.ID === OTHER_DRAFT_ID) as FakeVersion;

        expect(ws.AdoptWorkingVersion(foreign as object as MJPageVersionEntity)).toBe(false);
        expect(ws.WorkingVersion).toBeNull();
        fixture.detectChanges();
        expect(Text(fixture, '[data-testid="pw-error-message"]')).toContain('different page');

        // even if a foreign draft slips into WorkingVersion, the save is refused
        ws.WorkingVersion = foreign as object as MJPageVersionEntity;
        ws.OnSpecChange(EDITED_SPEC);
        expect(await ws.SaveDraft()).toBe(false);
        expect(foreign.SaveCount).toBe(0);
        expect(ws.ErrorMessage).toContain('different page');
    });

    it("H2: a slow save that finishes after a forced switch does not touch the new page's state", async () => {
        const versions = twoPageVersions();
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const draftA = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        const gate = deferred<void>();
        draftA.SaveGate = gate.Promise;

        ws.OnSpecChange(EDITED_SPEC);
        const saving = ws.SaveDraft();
        expect(ws.SelectPage(OTHER_PAGE_ID, { Force: true }).Changed).toBe(true);
        await settle(fixture);
        expect(ws.WorkingVersion?.ID).toBe(OTHER_DRAFT_ID);

        gate.Resolve();
        expect(await saving).toBe(true);
        await settle(fixture);
        expect(JSON.parse(draftA.SpecJSON).Blocks[0].Props.Headline).toBe('Edited'); // page A's draft got page A's edits
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.WorkingVersion?.ID).toBe(OTHER_DRAFT_ID);
        expect(ws.StatusMessage ?? '').not.toContain('saved');
    });

    it('H7: programmatic SelectPage/Refresh refuse to discard unsaved edits unless forced', async () => {
        const { fixture } = await render(twoPageVersions());
        const ws = fixture.componentInstance;
        const selection = Capture(ws.SelectionChanged);
        ws.OnSpecChange(EDITED_SPEC);

        expect(ws.SelectPage(OTHER_PAGE_ID)).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        expect(await ws.Refresh()).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        await settle(fixture);
        expect(selection).toEqual([]);
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.IsDirty).toBe(true);
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(Query(fixture, '[data-testid="pw-unsaved-prompt"]')).toBeNull(); // programmatic: no prompt

        expect(ws.SelectPage(OTHER_PAGE_ID, { Force: true })).toEqual({ Changed: true });
        await settle(fixture);
        expect(selection).toEqual([OTHER_PAGE_ID]);
        expect(ws.IsDirty).toBe(false);
    });

    it('H7: a page click with unsaved edits asks Save / Discard / Cancel', async () => {
        const versions = twoPageVersions();
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const selection = Capture(ws.SelectionChanged);
        ws.OnSpecChange(EDITED_SPEC);
        fixture.detectChanges();

        const clickOther = (): void => (Query(fixture, `[data-testid="pw-page-item"][data-page-id="${OTHER_PAGE_ID}"]`) as HTMLButtonElement).click();
        clickOther();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-unsaved-prompt"]')).not.toBeNull();
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);

        // Cancel keeps the edits and the page
        Click(fixture, '[data-testid="pw-unsaved-cancel"]');
        await settle(fixture);
        expect(Query(fixture, '[data-testid="pw-unsaved-prompt"]')).toBeNull();
        expect(ws.IsDirty).toBe(true);
        expect(selection).toEqual([]);

        // Save saves the draft, then switches
        clickOther();
        fixture.detectChanges();
        Click(fixture, '[data-testid="pw-unsaved-save"]');
        await settle(fixture);
        const draftA = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        expect(draftA.SaveCount).toBe(1);
        expect(JSON.parse(draftA.SpecJSON).Blocks[0].Props.Headline).toBe('Edited');
        expect(selection).toEqual([OTHER_PAGE_ID]);
        expect(ws.WorkingVersion?.ID).toBe(OTHER_DRAFT_ID);
    });

    it('H7: Discard drops the edits and continues; a host-pushed selection waits for the decision too', async () => {
        const { fixture } = await render(twoPageVersions());
        const ws = fixture.componentInstance;
        const selection = Capture(ws.SelectionChanged);
        ws.OnSpecChange(EDITED_SPEC);

        fixture.componentRef.setInput('SelectedPageID', OTHER_PAGE_ID);
        fixture.detectChanges();
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(Query(fixture, '[data-testid="pw-unsaved-prompt"]')).not.toBeNull();

        // Cancel on a host-pushed selection re-announces the current page so the host can resync
        await ws.ResolvePendingNavigation('cancel');
        expect(selection).toEqual([PAGE_ID]);

        expect((await ws.Refresh({ Interactive: true })).Changed).toBe(false);
        fixture.detectChanges();
        Click(fixture, '[data-testid="pw-unsaved-discard"]');
        await settle(fixture);
        expect(ws.IsDirty).toBe(false);
        expect(JSON.parse(ws.WorkingVersion?.SpecJSON ?? '{}').Blocks[0].Props.Headline).toBe('Control headline');
    });

    it('M7: a draft created from a published version keeps every content field', async () => {
        const created = new FakeVersion({ ID: '' });
        const versions = makeVersions(false);
        Object.assign(versions[0], {
            MetaDescription: 'Gala details',
            OGImageFileID: 'F0000000-0000-4000-8000-000000000001',
            PinnedBrandKitVersionID: 'B0000000-0000-4000-8000-000000000001',
            Configuration: JSON.stringify({ CacheTTLSeconds: 60, Custom: { Theme: 'spring' } }),
        });
        const { fixture } = await render(versions, {}, created);
        fixture.componentInstance.OnSpecChange(EDITED_SPEC);
        expect(await fixture.componentInstance.SaveDraft()).toBe(true);
        expect(created).toMatchObject({
            PageID: PAGE_ID,
            Status: 'Draft',
            Title: 'Spring Gala',
            MetaDescription: 'Gala details',
            OGImageFileID: 'F0000000-0000-4000-8000-000000000001',
            PinnedBrandKitVersionID: 'B0000000-0000-4000-8000-000000000001',
            Configuration: JSON.stringify({ CacheTTLSeconds: 60, Custom: { Theme: 'spring' } }),
        });
        expect(JSON.parse(created.SpecJSON).Blocks[0].Props.Headline).toBe('Edited');
    });

    it('M10: emits StateChange after loads, edits, preview switches, saves and publish requests', async () => {
        const provider = createProvider(makeVersions(true));
        let count = 0;
        const fixture = RenderComponentFixture(PagesWorkspaceComponent, { inputs: { Provider: provider, SelectedPageID: PAGE_ID } });
        fixture.componentInstance.StateChange.subscribe(() => count++);
        await settle(fixture);
        const ws = fixture.componentInstance;
        const step = (label: string, before: number): number => {
            expect(count, label).toBeGreaterThan(before);
            return count;
        };
        let seen = step('initial load', 0);
        ws.OnSpecChange(EDITED_SPEC);
        seen = step('spec edit + validation', seen);
        ws.SetPreviewMode('mobile');
        seen = step('preview mode', seen);
        ws.SetActivePanel('versions');
        seen = step('panel', seen);
        expect(await ws.SaveDraft()).toBe(true);
        seen = step('save', seen);
        ws.OpenPublishDrawer();
        await ws.ConfirmPublish();
        seen = step('publish request', seen);
        ws.ShowPublishOutcome({ Success: true, Message: 'Published.', Warnings: [] });
        step('publish outcome', seen);
    });

    it('shows publish warnings in a dismissible banner', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        ws.ShowPublishOutcome({ Success: true, Message: 'Published version 2.', Warnings: ['BrandKit v3 was published and pinned.'] });
        fixture.detectChanges();
        expect(Text(fixture, '[data-testid="pw-status-message"]')).toContain('Published version 2.');
        expect(QueryAll(fixture, '[data-testid="pw-publish-warning"]').map((el) => el.textContent?.trim())).toEqual(['BrandKit v3 was published and pinned.']);
        ws.DismissPublishWarnings();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-publish-warnings"]')).toBeNull();
    });

    it('M8: caps the new-page slug input at the MJ: Pages.Slug width', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        ws.StartNewPage();
        fixture.detectChanges();
        expect(MAX_PAGE_SLUG_LENGTH).toBe(128);
        expect(Query(fixture, '[data-testid="pw-new-page-slug"]')?.getAttribute('maxlength')).toBe('128');
        ws.OnNewPageSlugInput('a'.repeat(200));
        expect(ws.NewPageSlug).toHaveLength(128);
        ws.OnNewPageNameInput('x');
        ws.NewPageName = 'Long';
        ws.NewPageSlug = 'a'.repeat(129);
        expect(await ws.CreatePage()).toBe(false);
        expect(ws.NewPageError).toContain('128');
    });
});

const EDITED_AGAIN_SPEC: IPageSpec = { SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Edited again' } }] };

function headline(spec: IPageSpec): unknown {
    return spec.Blocks[0]?.Props?.['Headline'];
}

describe('PagesWorkspaceComponent — R2: no silent discards, immutable discard baseline, publish reconcile (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('#5a: clicking Edit on the current working version keeps the unsaved working spec and dirty flag', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        ws.OnSpecChange(EDITED_SPEC);
        ws.SetActivePanel('versions');
        fixture.detectChanges();

        const workingRow = Query(fixture, '.pw-version-row--working') as HTMLElement;
        (workingRow.querySelector('[data-testid="pw-edit-version"]') as HTMLButtonElement).click();
        fixture.detectChanges();

        expect(ws.ActivePanel).toBe('compose');
        expect(ws.WorkingVersion?.ID).toBe(DRAFT_ID);
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(ws.IsDirty).toBe(true);
        expect(Query(fixture, '[data-testid="pw-dirty"]')).not.toBeNull();
        expect(ws.ErrorMessage).toBeNull();
    });

    it('#5b: edits made while a clean refresh is loading the page list are not wiped', async () => {
        const { fixture, provider } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        const gate = deferred<void>();
        interceptRunView(provider, async (params) => (params.EntityName === 'MJ: Pages' ? gate.Promise : undefined));

        const refreshing = ws.Refresh();
        ws.OnSpecChange(EDITED_SPEC); // the user keeps typing while the list loads
        gate.Resolve();
        const result = await refreshing;
        await settle(fixture);

        expect(result).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(ws.IsDirty).toBe(true);
        expect(ws.WorkingVersion?.ID).toBe(DRAFT_ID);
    });

    it('#5b: even a forced refresh only drops the edits that existed when it started', async () => {
        const { fixture, provider } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        ws.OnSpecChange(EDITED_SPEC);
        const gate = deferred<void>();
        interceptRunView(provider, async (params) => (params.EntityName === 'MJ: Pages' ? gate.Promise : undefined));

        const refreshing = ws.Refresh({ Force: true });
        ws.OnSpecChange(EDITED_AGAIN_SPEC);
        gate.Resolve();
        expect((await refreshing).Changed).toBe(false);
        await settle(fixture);
        expect(ws.WorkingSpec).toBe(EDITED_AGAIN_SPEC);
        expect(ws.IsDirty).toBe(true);
    });

    it('#5c: Save & continue holds the navigation when the user edits again while the save runs', async () => {
        const versions = twoPageVersions();
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const selection = Capture(ws.SelectionChanged);
        const draftA = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        const gate = deferred<void>();
        draftA.SaveGate = gate.Promise;

        ws.OnSpecChange(EDITED_SPEC);
        ws.OnPageItemClick(OTHER_PAGE_ID);
        fixture.detectChanges();
        const resolving = ws.ResolvePendingNavigation('save');
        ws.OnSpecChange(EDITED_AGAIN_SPEC); // typed while the save was in flight
        gate.Resolve();
        await resolving;
        await settle(fixture);

        expect(headline(JSON.parse(draftA.SpecJSON) as IPageSpec)).toBe('Edited'); // the save carried what was there at save time
        expect(selection).toEqual([]);
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.WorkingSpec).toBe(EDITED_AGAIN_SPEC);
        expect(ws.IsDirty).toBe(true);
        expect(ws.PendingNavigation).toEqual({ Kind: 'select', PageID: OTHER_PAGE_ID, FromHost: false });
        expect(Query(fixture, '[data-testid="pw-unsaved-prompt"]')).not.toBeNull();
    });

    for (const failure of ['reject', 'throw'] as const) {
        it(`#6: a ${failure === 'reject' ? 'rejected' : 'thrown'} draft save leaves the persisted spec as the Discard baseline`, async () => {
            const versions = makeVersions(true);
            const { fixture } = await render(versions);
            const ws = fixture.componentInstance;
            const draft = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
            const persisted = draft.SpecJSON;
            draft.FailNextSave = failure;

            ws.OnSpecChange(EDITED_SPEC);
            expect(await ws.SaveDraft()).toBe(false);
            fixture.detectChanges();
            expect(draft.SpecJSON).toBe(persisted);
            expect(ws.IsDirty).toBe(true);
            expect(ws.WorkingSpec).toBe(EDITED_SPEC);
            expect(Text(fixture, '[data-testid="pw-error-message"]')).toContain(failure === 'reject' ? 'database rejected the save' : 'connection reset');

            ws.DiscardChanges();
            fixture.detectChanges();
            expect(ws.IsDirty).toBe(false);
            expect(headline(ws.WorkingSpec)).toBe('Control headline');
            expect(draft.SpecJSON).toBe(persisted);
            expect(Query(fixture, '[data-testid="pw-dirty"]')).toBeNull();
        });
    }

    it('#6: Discard restores the last persisted spec even if the working entity was mutated underneath', async () => {
        const versions = makeVersions(true);
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const draft = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        const persisted = draft.SpecJSON;
        ws.OnSpecChange(EDITED_SPEC);
        draft.SpecJSON = JSON.stringify(EDITED_SPEC);

        ws.DiscardChanges();
        expect(draft.SpecJSON).toBe(persisted);
        expect(headline(ws.WorkingSpec)).toBe('Control headline');
        expect(ws.IsDirty).toBe(false);
    });

    it('#11: while the host publishes a version, publish triggers are disabled and saving onto it is refused', async () => {
        const versions = makeVersions(true);
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        const draft = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        fixture.componentRef.setInput('PublishingVersionID', DRAFT_ID);
        ws.OnSpecChange(EDITED_SPEC);
        fixture.detectChanges();

        expect((Query(fixture, '[data-testid="pw-open-publish"]') as HTMLButtonElement).disabled).toBe(true);
        expect((Query(fixture, '[data-testid="pw-save-draft"]') as HTMLButtonElement).disabled).toBe(true);
        expect(await ws.SaveDraft()).toBe(false);
        expect(draft.SaveCount).toBe(0);
        expect(ws.ErrorMessage).toContain('being published');
        ws.OpenPublishDrawer();
        expect(ws.PublishCandidate).toBeNull();

        fixture.componentRef.setInput('PublishingVersionID', null);
        fixture.detectChanges();
        expect(await ws.SaveDraft()).toBe(true);
        expect(draft.SaveCount).toBe(1);
    });

    it('#11: "Keep my edits" after a mid-edit publish saves the edits as a NEW draft, never onto the published version', async () => {
        const versions = makeVersions(true);
        const created = new FakeVersion({ ID: '' });
        const { fixture, provider } = await render(versions, {}, created);
        const ws = fixture.componentInstance;
        ws.OnSpecChange(EDITED_SPEC);
        // the server published the draft while the user kept editing
        versions[0] = new FakeVersion({ ID: DRAFT_ID, VersionNumber: 2, Status: 'Published', Title: 'Spring Gala', SpecJSON: versions[0].SpecJSON });
        const localDraft = ws.WorkingVersion as object as FakeVersion;

        expect(await ws.Refresh()).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        ws.ShowPublishReconcile({ PageID: PAGE_ID, VersionID: DRAFT_ID, VersionNumber: 2 });
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).not.toBeNull();
        expect(await ws.SaveDraft()).toBe(false); // blocked until the user decides
        expect(localDraft.SaveCount).toBe(0);

        Click(fixture, '[data-testid="pw-reconcile-keep"]');
        await settle(fixture);
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).toBeNull();
        expect(ws.WorkingVersion?.Status).toBe('Published');
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(ws.IsDirty).toBe(true);

        expect(await ws.SaveDraft()).toBe(true);
        expect(localDraft.SaveCount).toBe(0);
        expect(provider.GetEntityObject).toHaveBeenCalledWith('MJ: Page Versions', expect.anything());
        expect(created).toMatchObject({ Status: 'Draft', VersionNumber: 3 });
        expect(headline(JSON.parse(created.SpecJSON) as IPageSpec)).toBe('Edited');
    });

    it('#11: "Reload published version" drops the edits and shows the published record', async () => {
        const versions = makeVersions(true);
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        ws.OnSpecChange(EDITED_SPEC);
        versions[0] = new FakeVersion({ ID: DRAFT_ID, VersionNumber: 2, Status: 'Published', Title: 'Spring Gala', SpecJSON: versions[0].SpecJSON });
        ws.ShowPublishReconcile({ PageID: PAGE_ID, VersionID: DRAFT_ID, VersionNumber: 2 });
        fixture.detectChanges();

        Click(fixture, '[data-testid="pw-reconcile-reload"]');
        await settle(fixture);
        expect(ws.IsDirty).toBe(false);
        expect(ws.WorkingVersion?.Status).toBe('Published');
        expect(headline(ws.WorkingSpec)).toBe('Control headline');
    });

    it('#15: StateChange fires when a host-pushed navigation is held, canceled, accepted, and when a save fails', async () => {
        const versions = twoPageVersions();
        const { fixture } = await render(versions);
        const ws = fixture.componentInstance;
        let count = 0;
        ws.StateChange.subscribe(() => count++);
        ws.OnSpecChange(EDITED_SPEC);

        let seen = count;
        fixture.componentRef.setInput('SelectedPageID', OTHER_PAGE_ID);
        fixture.detectChanges();
        expect(count).toBeGreaterThan(seen);
        expect(ws.PendingPageID).toBe(OTHER_PAGE_ID);
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);

        seen = count;
        await ws.ResolvePendingNavigation('cancel');
        expect(count).toBeGreaterThan(seen);
        expect(ws.PendingPageID).toBeNull();

        seen = count;
        (versions.find((v) => v.ID === DRAFT_ID) as FakeVersion).FailNextSave = 'reject';
        expect(await ws.SaveDraft()).toBe(false);
        expect(count).toBeGreaterThan(seen);

        seen = count;
        ws.BeforeDraftSave.subscribe((e) => {
            e.Cancel = true;
        });
        expect(await ws.SaveDraft()).toBe(false);
        expect(count).toBeGreaterThan(seen);

        ws.DiscardChanges();
        fixture.componentRef.setInput('SelectedPageID', PAGE_ID); // the host resyncs to the re-announced page after Cancel
        fixture.detectChanges();
        seen = count;
        fixture.componentRef.setInput('SelectedPageID', OTHER_PAGE_ID);
        fixture.detectChanges();
        await settle(fixture);
        expect(count).toBeGreaterThan(seen);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
    });
});

const V3_DRAFT_ID = 'V0000000-0000-4000-8000-000000000004';

/** v3 Draft (the working version), v2 Draft, v1 Published — for publishing a version that is NOT the working one. */
function threeVersions(): FakeVersion[] {
    return [
        new FakeVersion({ ID: V3_DRAFT_ID, VersionNumber: 3, Status: 'Draft', Title: 'Spring Gala', SpecJSON: JSON.stringify(VARIANT_SPEC) }),
        ...makeVersions(true),
    ];
}

/** Replaces version `id` in the server's list with a fresh row in `status` (what the next read returns). */
function serverSets(versions: FakeVersion[], id: string, status: MJPageVersionEntity['Status']): FakeVersion {
    const index = versions.findIndex((v) => v.ID === id);
    const fresh = new FakeVersion({ ...versions[index], Status: status, SaveCount: 0, SaveGate: null, FailNextSave: null });
    versions[index] = fresh;
    return fresh;
}

/** Counts the version reads for one page (and records whether they bypassed caches). */
function recordVersionReads(provider: IMetadataProvider): RunViewParams[] {
    const reads: RunViewParams[] = [];
    interceptRunView(provider, async (params) => {
        if (params.EntityName === 'MJ: Page Versions') {
            reads.push(params);
        }
    });
    return reads;
}

/** `render`, plus the workspace instance. */
async function renderWs(versions: FakeVersion[], inputs: Record<string, unknown> = {}, created?: FakeVersion) {
    const rendered = await render(versions, inputs, created);
    return { ...rendered, ws: rendered.fixture.componentInstance };
}

describe('PagesWorkspaceComponent — R3: reconcile guard, publication settlement, superseded refresh, host navigation (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** Renders with unsaved edits on the working draft v2, which the server has just published, and the reconcile banner up. */
    async function renderReconcile(serverStatus: MJPageVersionEntity['Status'] = 'Published') {
        const versions = makeVersions(true);
        const created = new FakeVersion({ ID: '' });
        const { fixture, provider } = await renderWs(versions, {}, created);
        const ws = fixture.componentInstance;
        ws.OnSpecChange(EDITED_SPEC);
        const localDraft = ws.WorkingVersion as object as FakeVersion;
        serverSets(versions, DRAFT_ID, serverStatus);
        ws.ShowPublishReconcile({ PageID: PAGE_ID, VersionID: DRAFT_ID, VersionNumber: 2 });
        fixture.detectChanges();
        return { fixture, provider, ws, versions, created, localDraft };
    }

    it('#6: "Keep my edits" keeps saving blocked until the delayed reload confirms the published state', async () => {
        const { fixture, provider, ws, created, localDraft } = await renderReconcile();
        const gate = deferred<void>();
        interceptRunView(provider, async (params) => (params.EntityName === 'MJ: Pages' ? gate.Promise : undefined));

        Click(fixture, '[data-testid="pw-reconcile-keep"]');
        fixture.detectChanges();
        expect(ws.IsResolvingReconcile).toBe(true);
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).not.toBeNull();
        expect((Query(fixture, '[data-testid="pw-reconcile-keep"]') as HTMLButtonElement).disabled).toBe(true);
        expect(ws.IsDraftSaveBlocked).toBe(true);
        expect(await ws.SaveDraft()).toBe(false); // saving during the delay must not write the stale Draft entity
        expect(localDraft.SaveCount).toBe(0);

        gate.Resolve();
        await settle(fixture);
        expect(ws.PublishReconcile).toBeNull();
        expect(ws.WorkingVersion?.Status).toBe('Published');
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(await ws.SaveDraft()).toBe(true);
        expect(localDraft.SaveCount).toBe(0);
        expect(created).toMatchObject({ Status: 'Draft', VersionNumber: 3 });
    });

    it('#6: "Keep my edits" keeps the guard when the reload still reads the version as a Draft (stale read)', async () => {
        const { fixture, ws, versions } = await renderReconcile('Draft');
        Click(fixture, '[data-testid="pw-reconcile-keep"]');
        await settle(fixture);

        const serverCopy = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        expect(ws.PublishReconcile).toEqual({ PageID: PAGE_ID, VersionID: DRAFT_ID, VersionNumber: 2 });
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).not.toBeNull();
        expect(Text(fixture, '[data-testid="pw-error-message"]')).toContain('still reports version 2 as a draft');
        expect(await ws.SaveDraft()).toBe(false);
        expect(serverCopy.SaveCount).toBe(0);
    });

    it('#6: "Keep my edits" keeps the guard when the published version is missing from the reload', async () => {
        const { fixture, ws, versions, localDraft } = await renderReconcile();
        versions.splice(versions.findIndex((v) => v.ID === DRAFT_ID), 1);
        Click(fixture, '[data-testid="pw-reconcile-keep"]');
        await settle(fixture);

        expect(ws.PublishReconcile).not.toBeNull();
        expect(await ws.SaveDraft()).toBe(false);
        expect(localDraft.SaveCount).toBe(0);
    });

    it('#6: "Reload published version" + editing during the delayed reload keeps the guard and the edits', async () => {
        const { fixture, provider, ws, localDraft } = await renderReconcile();
        const gate = deferred<void>();
        interceptRunView(provider, async (params) => (params.EntityName === 'MJ: Pages' ? gate.Promise : undefined));

        Click(fixture, '[data-testid="pw-reconcile-reload"]');
        ws.OnSpecChange(EDITED_AGAIN_SPEC); // the user keeps typing while the reload runs
        expect(await ws.SaveDraft()).toBe(false);
        gate.Resolve();
        await settle(fixture);

        expect(ws.IsDirty).toBe(true);
        expect(ws.WorkingSpec).toBe(EDITED_AGAIN_SPEC);
        expect(ws.PublishReconcile).toEqual({ PageID: PAGE_ID, VersionID: DRAFT_ID, VersionNumber: 2 });
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).not.toBeNull();
        expect(ws.IsDraftSaveBlocked).toBe(true);
        expect(await ws.SaveDraft()).toBe(false);
        expect(localDraft.SaveCount).toBe(0);
    });

    it('#6: "Reload published version" keeps the guard when the reload still reads a stale Draft of the published version', async () => {
        const { fixture, ws, versions } = await renderReconcile('Draft');
        Click(fixture, '[data-testid="pw-reconcile-reload"]');
        await settle(fixture);

        const serverCopy = versions.find((v) => v.ID === DRAFT_ID) as FakeVersion;
        expect(ws.IsDirty).toBe(false);
        expect(ws.WorkingVersion).toBe(serverCopy);
        expect(ws.PublishReconcile).not.toBeNull();
        ws.OnSpecChange(EDITED_SPEC);
        expect(await ws.SaveDraft()).toBe(false);
        expect(serverCopy.SaveCount).toBe(0);
    });

    it('#7: a publish of a NON-working version (v2 while editing v3) reloads the versions beneath the edits; v2 then opens as Published', async () => {
        const versions = threeVersions();
        const created = new FakeVersion({ ID: '' });
        const { fixture, ws } = await renderWs(versions, {}, created);
        expect(ws.WorkingVersion?.ID).toBe(V3_DRAFT_ID);
        const staleV2 = ws.Versions.find((v) => v.ID === DRAFT_ID) as object as FakeVersion;
        ws.OnSpecChange(EDITED_SPEC);
        serverSets(versions, DRAFT_ID, 'Published');

        const result = await ws.NotifyPublicationSettled({ PageID: PAGE_ID, VersionID: DRAFT_ID, Outcome: 'published' });
        await settle(fixture);

        expect(result).toEqual({ Refreshed: true, HeldByUnsavedChanges: true });
        expect(ws.IsDirty).toBe(true);
        expect(ws.WorkingVersion?.ID).toBe(V3_DRAFT_ID);
        expect(ws.WorkingSpec).toBe(EDITED_SPEC);
        expect(ws.Versions.find((v) => v.ID === DRAFT_ID)?.Status).toBe('Published');

        ws.DiscardChanges();
        ws.EditVersion(ws.Versions.find((v) => v.ID === DRAFT_ID) as MJPageVersionEntity);
        ws.OnSpecChange(EDITED_AGAIN_SPEC);
        expect(await ws.SaveDraft()).toBe(true);
        expect(staleV2.SaveCount).toBe(0); // the live version was never rewritten
        expect(created).toMatchObject({ Status: 'Draft', VersionNumber: 4 });
    });

    it('#7: a stale cached Draft of a version a publish settled on cannot be saved until a fresh read confirms it', async () => {
        const versions = threeVersions();
        const { fixture, ws, provider } = await renderWs(versions);
        const staleV2 = ws.Versions.find((v) => v.ID === DRAFT_ID) as object as FakeVersion;
        ws.OnSpecChange(EDITED_SPEC);
        // the version read fails, so the list cannot be refreshed beneath the edits
        Object.assign(provider, {
            RunView: async (params: RunViewParams): Promise<RunViewResult> =>
                ({ Success: params.EntityName !== 'MJ: Page Versions', ErrorMessage: 'versions offline', Results: params.EntityName === 'MJ: Pages' ? [fakePage(PAGE_ID, 'Spring Gala', 'spring-gala', PUBLISHED_ID)] : [], RowCount: 0, TotalRowCount: 0, ExecutionTime: 0 } as object as RunViewResult),
        });
        const result = await ws.NotifyPublicationSettled({ PageID: PAGE_ID, VersionID: DRAFT_ID, Outcome: 'reconciliation-required' });
        expect(result).toEqual({ Refreshed: false, HeldByUnsavedChanges: true });

        ws.DiscardChanges();
        ws.EditVersion(staleV2 as object as MJPageVersionEntity);
        ws.OnSpecChange(EDITED_AGAIN_SPEC);
        fixture.detectChanges();
        expect((Query(fixture, '[data-testid="pw-save-draft"]') as HTMLButtonElement).disabled).toBe(true);
        expect(await ws.SaveDraft()).toBe(false);
        expect(staleV2.SaveCount).toBe(0);
        expect(ws.ErrorMessage).toContain('Reload the page');
    });

    it('#7: a publish settling on ANOTHER page marks it stale — selecting it reads its versions fresh (bypassing caches)', async () => {
        const versions = twoPageVersions();
        const { fixture, ws, provider } = await renderWs(versions);
        const reads = recordVersionReads(provider);

        const result = await ws.NotifyPublicationSettled({ PageID: OTHER_PAGE_ID, VersionID: OTHER_DRAFT_ID, Outcome: 'published' });
        expect(result).toEqual({ Refreshed: false, HeldByUnsavedChanges: false });
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(reads).toHaveLength(0);

        serverSets(versions, OTHER_DRAFT_ID, 'Published');
        ws.SelectPage(OTHER_PAGE_ID);
        await settle(fixture);
        expect(reads).toHaveLength(1);
        expect(reads[0].BypassCache).toBe(true);
        expect(ws.WorkingVersion?.Status).toBe('Published');
    });

    it('#11: a refresh whose page list arrives after the user selected another page does not load that page a second time', async () => {
        const { fixture, ws, provider } = await renderWs(twoPageVersions());
        const gate = deferred<void>();
        const otherReads: string[] = [];
        interceptRunView(provider, async (params) => {
            if (filterText(params).includes(OTHER_PAGE_ID)) {
                otherReads.push(filterText(params));
            }
            return params.EntityName === 'MJ: Pages' ? gate.Promise : undefined;
        });

        const refreshing = ws.Refresh();
        ws.SelectPage(OTHER_PAGE_ID);
        await settle(fixture);
        gate.Resolve();
        expect(await refreshing).toEqual({ Changed: false, Reason: 'superseded' });
        await settle(fixture);

        expect(otherReads).toHaveLength(1);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.WorkingVersion?.ID).toBe(OTHER_DRAFT_ID);
    });

    it('#14: a same-page host navigation applies panel + variant at once and announces it through StateChange', async () => {
        const { fixture, ws } = await renderWs(makeVersions(true));
        let changes = 0;
        ws.StateChange.subscribe(() => changes++);

        expect(ws.ApplyHostNavigation({ PageID: PAGE_ID, Panel: 'versions', PreviewVariantKey: 'B' })).toEqual({ Changed: true });
        expect(changes).toBeGreaterThan(0);
        expect(ws.ActivePanel).toBe('versions');
        expect(ws.PreviewVariantKey).toBe('B');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-versions"]')).not.toBeNull();
    });

    it('#14: a host navigation to another page while edits are unsaved stages panel + variant until the change is accepted', async () => {
        const { fixture, ws } = await renderWs(twoPageVersions());
        ws.OnSpecChange(EDITED_SPEC);

        expect(ws.ApplyHostNavigation({ PageID: OTHER_PAGE_ID, Panel: 'versions', PreviewVariantKey: 'B' })).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        fixture.detectChanges();
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.ActivePanel).toBe('compose'); // page A never gets page B's panel / variant
        expect(ws.PreviewVariantKey).toBeNull();
        expect(ws.PendingNavigation).toEqual({ Kind: 'select', PageID: OTHER_PAGE_ID, FromHost: true, Panel: 'versions', PreviewVariantKey: 'B' });

        Click(fixture, '[data-testid="pw-unsaved-discard"]');
        await settle(fixture);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.ActivePanel).toBe('versions');
        expect(ws.PreviewVariantKey).toBe('B');
    });

    it('#14: a refused host navigation drops the staged panel + variant and re-announces what is showing', async () => {
        const { fixture, ws } = await renderWs(twoPageVersions());
        const selection = Capture(ws.SelectionChanged);
        const panels = Capture(ws.ActivePanelChanged);
        const variants = Capture(ws.PreviewVariantChanged);
        ws.OnSpecChange(EDITED_SPEC);

        ws.ApplyHostNavigation({ PageID: OTHER_PAGE_ID, Panel: 'domains', PreviewVariantKey: 'B' });
        await ws.ResolvePendingNavigation('cancel');
        await settle(fixture);

        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.ActivePanel).toBe('compose');
        expect(ws.PreviewVariantKey).toBeNull();
        expect(ws.IsDirty).toBe(true);
        expect(selection).toEqual([PAGE_ID]);
        expect(panels).toEqual(['compose']);
        expect(variants).toEqual([null]);
    });
});

/** Dispatches a pointer-ish event (jsdom has no `PointerEvent`; the handlers only read `clientX` / `button`). */
function pointer(target: EventTarget, type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number): void {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX }));
}

function keydown(fixture: ComponentFixture<PagesWorkspaceComponent>, selector: string, key: string): void {
    Query(fixture, selector)?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
    fixture.detectChanges();
}

describe('PagesWorkspaceComponent — persisted resizable layout (DOM)', () => {
    let settings: Map<string, string>;
    let setDebounced: Mock<(key: string, value: string) => void>;

    /** Every layout value written so far, parsed. */
    const savedLayouts = (): PagesWorkspaceLayout[] =>
        setDebounced.mock.calls.filter(([key]) => key === PAGES_WORKSPACE_LAYOUT_SETTING).map(([, value]) => JSON.parse(value) as PagesWorkspaceLayout);
    const lastSavedLayout = (): PagesWorkspaceLayout | undefined => savedLayouts().at(-1);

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

    it('defaults to a 260px rail and a 0.52 composer split with both panes visible', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        expect([ws.RailWidthPx, ws.ComposerSplitRatio, ws.RailCollapsed, ws.PreviewCollapsed]).toEqual([260, 0.52, false, false]);
        const splitter = '[data-testid="pw-rail-splitter"]';
        expect(Attr(fixture, splitter, 'role')).toBe('separator');
        expect(Attr(fixture, splitter, 'aria-orientation')).toBe('vertical');
        expect(Attr(fixture, splitter, 'tabindex')).toBe('0');
        expect([Attr(fixture, splitter, 'aria-valuenow'), Attr(fixture, splitter, 'aria-valuemin'), Attr(fixture, splitter, 'aria-valuemax')]).toEqual(['260', '200', '440']);
        const composer = '[data-testid="pw-composer-splitter"]';
        expect([Attr(fixture, composer, 'aria-valuenow'), Attr(fixture, composer, 'aria-valuemin'), Attr(fixture, composer, 'aria-valuemax')]).toEqual(['52', '30', '75']);
        expect(Attr(fixture, '[data-testid="pw-toggle-rail"]', 'aria-controls')).toBe(Query(fixture, '[data-testid="pw-rail"]')?.id);
        expect(savedLayouts()).toEqual([]);
    });

    it('restores RailWidthPx / ComposerSplitRatio / RailCollapsed / PreviewCollapsed from UserInfoEngine', async () => {
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, JSON.stringify({ RailWidthPx: 320, ComposerSplitRatio: 0.6, RailCollapsed: true, PreviewCollapsed: true }));
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        expect([ws.RailWidthPx, ws.ComposerSplitRatio, ws.RailCollapsed, ws.PreviewCollapsed]).toEqual([320, 0.6, true, true]);
        expect(Query(fixture, '[data-testid="pw-rail"]')).toBeNull();
        expect(Query(fixture, '[data-testid="pw-rail-splitter"]')).toBeNull();
        expect(Query(fixture, '[data-testid="pw-preview"]')).toBeNull();
        expect(Query(fixture, '[data-testid="pw-composer-splitter"]')).toBeNull();
        expect(Attr(fixture, '[data-testid="pw-toggle-rail"]', 'aria-expanded')).toBe('false');
        expect(Attr(fixture, '[data-testid="pw-toggle-preview"]', 'aria-expanded')).toBe('false');
        expect((Query(fixture, '[data-testid="pw-root"]') as HTMLElement).style.getPropertyValue('--pw-rail-width')).toBe('320px');
        expect((Query(fixture, '[data-testid="pw-compose"]') as HTMLElement).style.getPropertyValue('--pw-composer-col')).toBe('0.6fr');
    });

    it('clamps out-of-range saved values and ignores malformed fields', async () => {
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, JSON.stringify({ RailWidthPx: 9999, ComposerSplitRatio: 0.01, RailCollapsed: 'yes', PreviewCollapsed: null }));
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        expect([ws.RailWidthPx, ws.ComposerSplitRatio, ws.RailCollapsed, ws.PreviewCollapsed]).toEqual([440, 0.3, false, false]);
        expect(Attr(fixture, '[data-testid="pw-rail-splitter"]', 'aria-valuenow')).toBe('440');
    });

    it('falls back to defaults for unparseable saved JSON', async () => {
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, '{not json');
        const { fixture } = await render(makeVersions(true));
        expect([fixture.componentInstance.RailWidthPx, fixture.componentInstance.ComposerSplitRatio]).toEqual([260, 0.52]);
    });

    it('ArrowLeft / ArrowRight / Home / End adjust, clamp and persist through SetSettingDebounced', async () => {
        const { fixture } = await render(makeVersions(true));
        const rail = '[data-testid="pw-rail-splitter"]';
        keydown(fixture, rail, 'ArrowRight');
        expect(fixture.componentInstance.RailWidthPx).toBe(276);
        expect(Attr(fixture, rail, 'aria-valuenow')).toBe('276');
        expect(lastSavedLayout()).toEqual({ RailWidthPx: 276, ComposerSplitRatio: 0.52, RailCollapsed: false, PreviewCollapsed: false });
        keydown(fixture, rail, 'End');
        keydown(fixture, rail, 'ArrowRight');
        expect(fixture.componentInstance.RailWidthPx).toBe(440);
        keydown(fixture, rail, 'Home');
        keydown(fixture, rail, 'ArrowLeft');
        expect(fixture.componentInstance.RailWidthPx).toBe(200);
        expect(lastSavedLayout()?.RailWidthPx).toBe(200);

        const composer = '[data-testid="pw-composer-splitter"]';
        keydown(fixture, composer, 'ArrowLeft');
        expect(fixture.componentInstance.ComposerSplitRatio).toBe(0.5);
        expect(Attr(fixture, composer, 'aria-valuenow')).toBe('50');
        expect(lastSavedLayout()?.ComposerSplitRatio).toBe(0.5);

        const before = setDebounced.mock.calls.length;
        keydown(fixture, composer, 'a');
        expect(setDebounced.mock.calls.length).toBe(before);
    });

    it('double-click resets a splitter to its default and persists it', async () => {
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, JSON.stringify({ RailWidthPx: 400, ComposerSplitRatio: 0.7 }));
        const { fixture } = await render(makeVersions(true));
        Query(fixture, '[data-testid="pw-rail-splitter"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        Query(fixture, '[data-testid="pw-composer-splitter"]')?.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        fixture.detectChanges();
        expect([fixture.componentInstance.RailWidthPx, fixture.componentInstance.ComposerSplitRatio]).toEqual([260, 0.52]);
        expect(lastSavedLayout()).toMatchObject({ RailWidthPx: 260, ComposerSplitRatio: 0.52 });
    });

    it('a rail pointer drag tracks the pointer (clamped), persists once on release and removes its window listeners', async () => {
        const { fixture } = await render(makeVersions(true));
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const handle = Query(fixture, '[data-testid="pw-rail-splitter"]') as HTMLElement;

        pointer(handle, 'pointerdown', 100);
        expect(fixture.componentInstance.IsResizing).toBe(true);
        const moveListener = add.mock.calls.find(([type]) => type === 'pointermove')?.[1];
        const upListener = add.mock.calls.find(([type]) => type === 'pointerup')?.[1];
        expect(moveListener).toBeDefined();
        expect(upListener).toBeDefined();

        pointer(window, 'pointermove', 140);
        fixture.detectChanges();
        expect(fixture.componentInstance.RailWidthPx).toBe(300);
        expect((Query(fixture, '[data-testid="pw-root"]') as HTMLElement).style.getPropertyValue('--pw-rail-width')).toBe('300px');
        pointer(window, 'pointermove', 5000);
        expect(fixture.componentInstance.RailWidthPx).toBe(440);
        expect(savedLayouts()).toEqual([]); // nothing persisted mid-drag

        pointer(window, 'pointermove', 120);
        pointer(window, 'pointerup', 120);
        expect(fixture.componentInstance.IsResizing).toBe(false);
        expect(savedLayouts()).toEqual([{ RailWidthPx: 280, ComposerSplitRatio: 0.52, RailCollapsed: false, PreviewCollapsed: false }]);
        expect(remove).toHaveBeenCalledWith('pointermove', moveListener);
        expect(remove).toHaveBeenCalledWith('pointerup', upListener);

        pointer(window, 'pointermove', 400); // listener gone: no further change
        expect(fixture.componentInstance.RailWidthPx).toBe(280);
    });

    it('a composer drag converts pointer px into a ratio of the compose track width', async () => {
        const { fixture } = await render(makeVersions(true));
        const compose = Query(fixture, '[data-testid="pw-compose"]') as HTMLElement;
        vi.spyOn(compose, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 600));
        pointer(Query(fixture, '[data-testid="pw-composer-splitter"]') as HTMLElement, 'pointerdown', 520);
        pointer(window, 'pointermove', 620);
        pointer(window, 'pointerup', 620);
        expect(fixture.componentInstance.ComposerSplitRatio).toBe(0.62);
        expect(lastSavedLayout()?.ComposerSplitRatio).toBe(0.62);
    });

    it('destroying mid-drag removes the window listeners without persisting', async () => {
        const { fixture } = await render(makeVersions(true));
        const remove = vi.spyOn(window, 'removeEventListener');
        pointer(Query(fixture, '[data-testid="pw-rail-splitter"]') as HTMLElement, 'pointerdown', 100);
        pointer(window, 'pointermove', 150);
        fixture.destroy();
        const removed = remove.mock.calls.map(([type]) => type);
        expect(removed).toEqual(expect.arrayContaining(['pointermove', 'pointerup', 'pointercancel']));
        expect(savedLayouts()).toEqual([]);
    });

    it('rail and preview toggles hide / show their panes, flip aria-expanded and persist', async () => {
        const { fixture } = await render(makeVersions(true));
        Click(fixture, '[data-testid="pw-toggle-rail"]');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-rail"]')).toBeNull();
        expect(Attr(fixture, '[data-testid="pw-toggle-rail"]', 'aria-expanded')).toBe('false');
        expect(lastSavedLayout()?.RailCollapsed).toBe(true);

        Click(fixture, '[data-testid="pw-toggle-preview"]');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-preview"]')).toBeNull();
        expect(Attr(fixture, '[data-testid="pw-toggle-preview"]', 'aria-expanded')).toBe('false');
        expect(lastSavedLayout()).toMatchObject({ RailCollapsed: true, PreviewCollapsed: true });

        Click(fixture, '[data-testid="pw-toggle-rail"]');
        Click(fixture, '[data-testid="pw-toggle-preview"]');
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="pw-rail"]')).not.toBeNull();
        expect(Query(fixture, '[data-testid="pw-preview-frame"]')).not.toBeNull();
        expect(lastSavedLayout()).toMatchObject({ RailCollapsed: false, PreviewCollapsed: false });
    });

    it('never touches Storage for the layout preference', async () => {
        const getItem = vi.spyOn(Storage.prototype, 'getItem');
        const setItem = vi.spyOn(Storage.prototype, 'setItem');
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, JSON.stringify({ RailWidthPx: 300 }));
        const { fixture } = await render(makeVersions(true));
        keydown(fixture, '[data-testid="pw-rail-splitter"]', 'ArrowLeft');
        Click(fixture, '[data-testid="pw-toggle-preview"]');
        pointer(Query(fixture, '[data-testid="pw-rail-splitter"]') as HTMLElement, 'pointerdown', 0);
        pointer(window, 'pointerup', 10);
        expect(savedLayouts().length).toBeGreaterThan(0);
        for (const [key] of setDebounced.mock.calls) {
            expect(String(key).startsWith(PAGES_WORKSPACE_SETTING_PREFIX)).toBe(true);
        }
        expect(getItem).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
    });

    it('M9: New page while the rail is collapsed expands and persists the rail, shows the form and focuses the name', async () => {
        settings.set(PAGES_WORKSPACE_LAYOUT_SETTING, JSON.stringify({ RailCollapsed: true }));
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        expect(Query(fixture, '[data-testid="pw-rail"]')).toBeNull();
        ws.StartNewPage();
        fixture.detectChanges();
        expect(ws.RailCollapsed).toBe(false);
        expect(lastSavedLayout()?.RailCollapsed).toBe(false);
        expect(Query(fixture, '[data-testid="pw-new-page-form"]')).not.toBeNull();
        expect(document.activeElement).toBe(Query(fixture, '[data-testid="pw-new-page-name"]'));
    });

    it('L1: flushes pending preference writes on destroy and swallows a rejected flush', async () => {
        const flush = vi.spyOn(UserInfoEngine.Instance, 'FlushPendingSettings').mockRejectedValue(new Error('offline'));
        const { fixture } = await render(makeVersions(true));
        fixture.destroy();
        expect(flush).toHaveBeenCalledTimes(1);
        await Promise.resolve(); // the rejection is handled — vitest would fail on an unhandled one
    });

    it('L2: ignores a second pointer during a drag and only the initiating pointer ends it', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        const handle = Query(fixture, '[data-testid="pw-rail-splitter"]') as HTMLElement;
        identifiedPointer(handle, 'pointerdown', 100, 1);
        identifiedPointer(handle, 'pointerdown', 300, 2); // second touch: no hijack
        identifiedPointer(window, 'pointermove', 140, 2);
        expect(ws.RailWidthPx).toBe(260);
        identifiedPointer(window, 'pointermove', 140, 1);
        expect(ws.RailWidthPx).toBe(300);
        identifiedPointer(window, 'pointerup', 140, 2);
        expect(ws.IsResizing).toBe(true);
        identifiedPointer(window, 'pointerup', 140, 1);
        expect(ws.IsResizing).toBe(false);
        expect(lastSavedLayout()?.RailWidthPx).toBe(300);
    });

    it('L2: window blur and lost pointer capture end a drag (keeping its value) so it never sticks', async () => {
        const { fixture } = await render(makeVersions(true));
        const ws = fixture.componentInstance;
        const handle = Query(fixture, '[data-testid="pw-rail-splitter"]') as HTMLElement;
        const captured = new Set<number>();
        Object.assign(handle, {
            setPointerCapture: (id: number) => captured.add(id),
            hasPointerCapture: (id: number) => captured.has(id),
            releasePointerCapture: (id: number) => captured.delete(id),
        });
        identifiedPointer(handle, 'pointerdown', 100, 7);
        expect(captured.has(7)).toBe(true);
        identifiedPointer(window, 'pointermove', 120, 7);
        window.dispatchEvent(new Event('blur'));
        expect(ws.IsResizing).toBe(false);
        expect(captured.has(7)).toBe(false);
        expect(lastSavedLayout()?.RailWidthPx).toBe(280);

        identifiedPointer(handle, 'pointerdown', 100, 8);
        handle.dispatchEvent(new Event('lostpointercapture'));
        expect(ws.IsResizing).toBe(false);
    });

    it('L3: collapsed toggles drop aria-controls (the controlled pane is removed)', async () => {
        const { fixture } = await render(makeVersions(true));
        Click(fixture, '[data-testid="pw-toggle-rail"]');
        Click(fixture, '[data-testid="pw-toggle-preview"]');
        fixture.detectChanges();
        expect(Attr(fixture, '[data-testid="pw-toggle-rail"]', 'aria-controls')).toBeNull();
        expect(Attr(fixture, '[data-testid="pw-toggle-preview"]', 'aria-controls')).toBeNull();
        Click(fixture, '[data-testid="pw-toggle-preview"]');
        fixture.detectChanges();
        expect(Attr(fixture, '[data-testid="pw-toggle-preview"]', 'aria-controls')).toBe(Query(fixture, '[data-testid="pw-preview"]')?.id);
    });
});

/** A pointer-ish event carrying a `pointerId` (jsdom has no `PointerEvent` constructor). */
function identifiedPointer(target: EventTarget, type: 'pointerdown' | 'pointermove' | 'pointerup', clientX: number, pointerId: number): void {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX });
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    target.dispatchEvent(event);
}
