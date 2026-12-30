import { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { EMPTY } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { ActionParam } from '@memberjunction/actions-base';
import { IRunViewProvider, RunViewParams, RunViewResult, UserInfo } from '@memberjunction/core';
import { type CapturePageArtifactSnapshotsInput, MJPageEntity, MJPageVersionEntity, ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { GraphQLActionClient } from '@memberjunction/graphql-dataprovider';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { PageArtifactCapture, PagePublishedEventArgs, PagesWorkspaceComponent, RecordOpenRequestedEventArgs } from '@memberjunction/ng-pages';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { PagesDashboardsModule } from '../pages-dashboards.module';
import { PAGES_PUBLISH_ACTION_NAME, PagesResourceComponent } from './pages-resource.component';

/**
 * DOM coverage for the thin Pages surface: chrome + workspace mount, NotifyLoadComplete, the
 * query-param round trip, preferences through UserInfoEngine only, the publish action, record
 * navigation, and the agent context / tool registration.
 */

const PAGE_ID = 'P0000000-0000-4000-8000-000000000001';
const OTHER_PAGE_ID = 'P0000000-0000-4000-8000-000000000002';
const VERSION_ID = 'V0000000-0000-4000-8000-000000000001';
const ACTION_ID = 'A0000000-0000-4000-8000-000000000001';
const PREFS_KEY = 'mj.pages.resource.prefs.v1';

interface AgentTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

const PAGES: Partial<MJPageEntity>[] = [
    { ID: PAGE_ID, Name: 'Spring Gala', Slug: 'spring-gala', Status: 'Published', CurrentPublishedVersionID: null, BrandID: null, BrandKitID: null },
    { ID: OTHER_PAGE_ID, Name: 'Annual Report', Slug: 'annual-report', Status: 'Draft', CurrentPublishedVersionID: null, BrandID: null, BrandKitID: null },
];

const VERSIONS: Partial<MJPageVersionEntity>[] = [
    {
        ID: VERSION_ID, PageID: PAGE_ID, VersionNumber: 1, Status: 'Draft', Title: 'Spring Gala', MetaDescription: null, PinnedBrandKitVersionID: null, PublishedAt: null,
        SpecJSON: JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Hello' } }], VariantOverrides: { B: {} } }),
    },
];

function createNavigationStub() {
    return {
        QueryParamChanged$: EMPTY,
        ResourceReattached$: EMPTY,
        ObserveTabQueryParams: vi.fn(() => EMPTY),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn(),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(),
    };
}

/** Mirrors the `PageID='…'` filter so each page only sees its own versions. */
function versionsForPage(versions: ProviderRow[], filter: string | undefined): ProviderRow[] {
    const match = /PageID='([^']+)'/.exec(filter ?? '');
    return match ? versions.filter((v) => 'PageID' in v && String(v.PageID).toLowerCase() === match[1].toLowerCase()) : versions;
}

/** A page double whose failed save reports only the message the publisher reads. */
type FailingPageRow = Partial<Omit<MJPageEntity, 'LatestResult'>> & { LatestResult: { CompleteMessage: string } };

type ProviderRow = Partial<MJPageEntity> | Partial<MJPageVersionEntity> | FailingPageRow | { ID: string; Code?: string; DisplayName?: string; Category?: string; Icon?: string | null; IslandKind?: string; IslandScriptPath?: string | null; CustomElementTag?: string | null; PropsSchemaJSON?: string | null; DefaultPropsJSON?: string | null; Status?: string };

function createProvider(options: { ActionInstalled?: boolean; ActionLookupFails?: boolean; ActionRows?: ProviderRow[]; CanRunActions?: boolean; Pages?: ProviderRow[]; Versions?: ProviderRow[]; WidgetTypes?: ProviderRow[] } = {}) {
    const provider = CreateFakeProvider<ProviderRow>({
        runViewResults: (params: RunViewParams) => {
            switch (params.EntityName) {
                case 'MJ: Pages': return options.Pages ?? PAGES;
                case 'MJ: Page Versions': return versionsForPage(options.Versions ?? VERSIONS, typeof params.ExtraFilter === 'string' ? params.ExtraFilter : undefined);
                case 'MJ: Actions': return options.ActionRows ?? (options.ActionInstalled === false ? [] : [{ ID: ACTION_ID }]);
                case 'MJ: Page Widget Types': return options.WidgetTypes ?? [];
                default: return [];
            }
        },
    });
    if (options.ActionLookupFails) {
        const target = provider as typeof provider & IRunViewProvider;
        const real = target.RunView.bind(target);
        Object.assign(provider, {
            RunView: async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> =>
                params.EntityName === 'MJ: Actions'
                    ? ({ Success: false, ErrorMessage: 'action catalog offline', Results: [] } as object as RunViewResult)
                    : real(params, user),
        });
    }
    // Duck-typed GraphQL marker the surface checks before running an action.
    return options.CanRunActions === false ? provider : Object.assign(provider, { ExecuteGQL: vi.fn() });
}

async function settle(fixture: ComponentFixture<PagesResourceComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(queryParams: Record<string, string> = {}, provider = createProvider()) {
    const nav = createNavigationStub();
    const notifySpy = vi.spyOn(PagesResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    const fixture = RenderComponentFixture(PagesResourceComponent, {
        imports: [PagesDashboardsModule],
        providers: [{ provide: NavigationService, useValue: nav }],
        inputs: {
            Provider: provider,
            ParentTabId: 'tab-1',
        },
        // `Data` is set by the tab container (not an @Input); assign it before the first render.
        setup: (instance) => {
            instance.Data = new ResourceData({ Configuration: { queryParams } });
        },
    });
    await settle(fixture);
    return { fixture, nav, notifySpy, component: fixture.componentInstance };
}

function tools(nav: ReturnType<typeof createNavigationStub>): AgentTool[] {
    const calls = nav.SetAgentClientTools.mock.calls;
    return (calls[calls.length - 1]?.[1] ?? []) as AgentTool[];
}

describe('PagesResourceComponent (DOM)', () => {
    let settings: Map<string, string>;
    let setSetting: Mock<(key: string, value: string) => Promise<boolean>>;
    let notify: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        settings = new Map<string, string>();
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) => settings.get(key));
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
        setSetting = vi.fn(async (key: string, value: string): Promise<boolean> => {
            settings.set(key, value);
            return true;
        });
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(setSetting);
        notify = vi.fn();
        // Replaces MJNotificationService.Instance (only set by the Angular service at app runtime) with a recording double.
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders the chrome trio around the workspace, calls NotifyLoadComplete once, and wires agent context + tools', async () => {
        const { fixture, nav, notifySpy } = await render();
        expect(Query(fixture, 'mj-page-layout mj-page-header')).not.toBeNull();
        expect(Query(fixture, 'mj-page-layout mj-page-body mj-pages-workspace')).not.toBeNull();
        expect(Query(fixture, '[data-testid="pages-new-page"]')?.classList.contains('mj-btn')).toBe(true);
        expect(notifySpy).toHaveBeenCalledTimes(1);

        expect(nav.SetAgentContext).toHaveBeenCalled();
        const context = nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        expect(context['Surface']).toBe('Pages');
        const names = tools(nav).map((t) => t.Name);
        expect(names).toEqual(['RefreshPages', 'SelectPage', 'SwitchPagesPanel', 'SetPagePreviewVariant', 'OpenNewPageForm']);
        // SAFETY BOUNDARY: no publish / save / domain tools are ever exposed to the agent
        expect(names.some((n) => /publish|save|domain|delete|create/i.test(n))).toBe(false);
    });

    it('applies page/panel/variant from initial query params and from OnQueryParamsChanged', async () => {
        const { fixture, component } = await render({ page: PAGE_ID, panel: 'versions', variant: 'B' });
        expect(component.SelectedPageID).toBe(PAGE_ID);
        expect(component.ActivePanel).toBe('versions');
        expect(component.PreviewVariantKey).toBe('B');
        expect(Query(fixture, '[data-testid="pw-versions"]')).not.toBeNull();

        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ page: OTHER_PAGE_ID, panel: 'domains' }, 'popstate');
        await settle(fixture);
        expect(component.SelectedPageID).toBe(OTHER_PAGE_ID);
        expect(component.ActivePanel).toBe('domains');
        expect(component.PreviewVariantKey).toBeNull();
        expect(Query(fixture, 'mj-page-domains-panel')).not.toBeNull();
    });

    it('M10: a Home widget deep link (page + compose + cleared variant) opens Compose with no stale preview variant', async () => {
        const { fixture, component } = await render({ page: PAGE_ID, panel: 'domains', variant: 'B' });
        expect(component.PreviewVariantKey).toBe('B');
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        // The string-only OpenNavItem path delivers the removal as an empty value; SwitchToApp drops the key.
        access.OnQueryParamsChanged({ page: OTHER_PAGE_ID, panel: 'compose', variant: '' }, 'popstate');
        await settle(fixture);
        expect(component.SelectedPageID).toBe(OTHER_PAGE_ID);
        expect(component.ActivePanel).toBe('compose');
        expect(component.PreviewVariantKey).toBeNull();
        expect(workspaceOf(fixture).PreviewVariantKey).toBeNull();
    });

    it('M10: the same deep link applies on first mount', async () => {
        const { component } = await render({ page: PAGE_ID, panel: 'compose', variant: '' });
        expect(component.ActivePanel).toBe('compose');
        expect(component.PreviewVariantKey).toBeNull();
    });

    it('restores the last page from UserInfoEngine and writes selection back to the URL + preference (never Storage)', async () => {
        const getItem = vi.spyOn(Storage.prototype, 'getItem');
        const setItem = vi.spyOn(Storage.prototype, 'setItem');
        settings.set(PREFS_KEY, JSON.stringify({ LastPageID: PAGE_ID }));

        const { fixture, nav, component } = await render();
        expect(component.SelectedPageID).toBe(PAGE_ID);

        component.OnSelectionChanged(OTHER_PAGE_ID);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { page: OTHER_PAGE_ID, variant: null }, expect.anything());
        component.OnActivePanelChanged('versions');
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { panel: 'versions' }, expect.anything());

        fixture.destroy(); // ngOnDestroy flushes the debounced preference write
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(setSetting).toHaveBeenCalledWith(PREFS_KEY, JSON.stringify({ LastPageID: OTHER_PAGE_ID }));
        expect(getItem).not.toHaveBeenCalled();
        expect(setItem).not.toHaveBeenCalled();
    });

    it('passes the reviewed saved draft digest to the installed action after a successful capture', async () => {
        const json = JSON.stringify({ SchemaVersion: 1, Blocks: [{ ID: 'tour', Type: 'artifact-embed', Props: {
            ArtifactID: '76120bbc-33a2-4e46-b472-8dc35cf2ee06', VersionID: '525a31f7-4577-4c41-be3a-b5ce29568bff', Audience: 'Both',
        } }] });
        const provider = createProvider({ Versions: [{ ...VERSIONS[0], SpecJSON: json }] });
        Object.assign(provider, {
            RouteOperation: async (_key: string, input: CapturePageArtifactSnapshotsInput) => ({
                Success: true, Output: { Success: true, ...input, SpecDigest: input.ExpectedSpecDigest, CapturedBlockIDs: ['tour'] },
            }),
        });
        const capture = await PageArtifactCapture.ForDraft(provider, provider.CurrentUser, PAGE_ID, VERSION_ID, json);
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({ Success: true, Message: 'ok' } as Awaited<ReturnType<GraphQLActionClient['RunAction']>>);
        const { component } = await render({ page: PAGE_ID }, provider);
        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1, capture));
        expect(runAction).toHaveBeenCalledWith(ACTION_ID, [
            { Name: 'PageVersionID', Value: VERSION_ID, Type: 'Input' },
            { Name: 'ExpectedSpecDigest', Value: capture?.ExpectedSpecDigest, Type: 'Input' },
        ]);
    });

    it("runs the 'Pages: Publish Page' action with PageVersionID when the workspace emits PagePublished", async () => {
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({ Success: true, Message: 'ok' } as Awaited<ReturnType<GraphQLActionClient['RunAction']>>);
        const { fixture, component } = await render({ page: PAGE_ID });
        const workspace = fixture.debugElement.query(By.directive(PagesWorkspaceComponent)).componentInstance as PagesWorkspaceComponent;
        const refresh = vi.spyOn(workspace, 'Refresh');

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(runAction).toHaveBeenCalledTimes(1);
        const [actionID, params] = runAction.mock.calls[0] as [string, ActionParam[]];
        expect(actionID).toBe(ACTION_ID);
        expect(params).toEqual([{ Name: 'PageVersionID', Value: VERSION_ID, Type: 'Input' }]);
        expect(refresh).toHaveBeenCalled();
        expect(notify).toHaveBeenCalledWith('Published version 1.', 'success', 3000);
        expect(component.IsPublishing).toBe(false);
        expect(PAGES_PUBLISH_ACTION_NAME).toBe('Pages: Publish Page');
    });

    it('surfaces a failed publish as an error notification', async () => {
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({ Success: false, Message: 'Version has validation errors.' } as Awaited<ReturnType<GraphQLActionClient['RunAction']>>);
        const { component } = await render({ page: PAGE_ID });
        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        expect(notify).toHaveBeenCalledWith('Version has validation errors.', 'error', 5000);
    });

    it('opens records through NavigationService.OpenEntityRecord', async () => {
        const { nav, component } = await render();
        component.OnRecordOpenRequested(new RecordOpenRequestedEventArgs('MJ: Page Versions', VERSION_ID));
        expect(nav.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(nav.OpenEntityRecord.mock.calls[0][0]).toBe('MJ: Page Versions');
    });

    it('agent SelectPage resolves by name and selects through the workspace; unknown panels are rejected', async () => {
        const { fixture, nav, component } = await render();
        const select = tools(nav).find((t) => t.Name === 'SelectPage');
        const result = (await select?.Handler({ page: 'annual' })) as { Success: boolean };
        await settle(fixture);
        expect(result.Success).toBe(true);
        expect(component.SelectedPageID).toBe(OTHER_PAGE_ID);

        const panel = tools(nav).find((t) => t.Name === 'SwitchPagesPanel');
        expect(((await panel?.Handler({ panel: 'unknown' })) as { Success: boolean }).Success).toBe(false);
        expect(((await panel?.Handler({ panel: 'settings' })) as { Success: boolean }).Success).toBe(true);
        expect(((await panel?.Handler({ panel: 'Versions' })) as { Success: boolean }).Success).toBe(true);
    });

    it('H3/H6: propagates the installed action\'s Warnings output to a notification and the workspace banner', async () => {
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({
            Success: true,
            Message: 'ok',
            Result: [{ Name: 'Warnings', Value: JSON.stringify(['BrandKit v2 was published and pinned.']), Type: 'Output' }],
        } as object as Awaited<ReturnType<GraphQLActionClient['RunAction']>>);
        const { fixture, component } = await render({ page: PAGE_ID });
        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        expect(notify).toHaveBeenCalledWith('Published version 1.', 'success', 3000);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('BrandKit v2 was published and pinned.'), 'warning', 8000);
        expect(Query(fixture, '[data-testid="pw-publish-warnings"]')?.textContent).toContain('BrandKit v2 was published and pinned.');
    });

    it('H3: falls back to a fail-closed direct publish when the Pages: Publish Page action is not installed', async () => {
        const saves: string[] = [];
        const page = { ...PAGES[0], CurrentPublishedVersionID: null, SplitTestID: null, Save: vi.fn(async () => { saves.push('page'); return true; }) };
        const draft = {
            ...VERSIONS[0], ConfigurationObject: null, PublishedByUserID: null,
            Save: vi.fn(async () => { saves.push(`version:${draft.Status}`); return true; }),
        };
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction');
        const provider = createProvider({ ActionInstalled: false, Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(runAction).not.toHaveBeenCalled();
        expect(saves).toEqual(['version:Published', 'page']);
        expect(page.CurrentPublishedVersionID).toBe(VERSION_ID);
        expect(page.Status).toBe('Published');
        expect(notify).toHaveBeenCalledWith('Published version 1.', 'success', 3000);
        expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('not installed'), 'error', 5000);
    });

    it('H3: the direct fallback reports failures (and rolls back) instead of publishing partially', async () => {
        const page: FailingPageRow = { ...PAGES[0], CurrentPublishedVersionID: null, SplitTestID: null, LatestResult: { CompleteMessage: 'page locked' }, Save: vi.fn(async () => false) };
        const draft = { ...VERSIONS[0], ConfigurationObject: null, PublishedByUserID: null, Save: vi.fn(async () => true) };
        const provider = createProvider({ ActionInstalled: false, Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(draft.Status).toBe('Draft');
        expect(draft.Save).toHaveBeenCalledTimes(2); // publish, then compensating rollback
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('page locked'), 'error', 5000);
    });

    it('H7: agent RefreshPages and SelectPage refuse — without discarding — while the workspace has unsaved edits', async () => {
        const { fixture, nav, component } = await render({ page: PAGE_ID });
        const workspace = fixture.debugElement.query(By.directive(PagesWorkspaceComponent)).componentInstance as PagesWorkspaceComponent;
        const edited = { SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Unsaved' } }] };
        workspace.OnSpecChange(edited);
        const refresh = vi.spyOn(workspace, 'Refresh');

        const refreshed = (await tools(nav).find((t) => t.Name === 'RefreshPages')?.Handler({})) as { Success: boolean; Data: { Reason: string; Changed: boolean } };
        expect(refreshed.Success).toBe(false);
        expect(refreshed.Data).toEqual({ Changed: false, Reason: 'unsaved_changes' });
        expect(refresh).not.toHaveBeenCalled();

        const selected = (await tools(nav).find((t) => t.Name === 'SelectPage')?.Handler({ page: 'annual' })) as { Success: boolean; ErrorMessage: string };
        await settle(fixture);
        expect(selected.Success).toBe(false);
        expect(selected.ErrorMessage).toContain('unsaved changes');
        expect(component.SelectedPageID).toBe(PAGE_ID);
        expect(workspace.IsDirty).toBe(true);
        expect(workspace.WorkingSpec).toBe(edited);
    });

    it('M10: workspace StateChange re-publishes the agent context (edits, preview switches)', async () => {
        const { fixture, nav } = await render({ page: PAGE_ID });
        const workspace = fixture.debugElement.query(By.directive(PagesWorkspaceComponent)).componentInstance as PagesWorkspaceComponent;
        const lastContext = (): Record<string, unknown> => nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        expect(lastContext()['HasUnsavedChanges']).toBe(false);

        workspace.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Edited' } }] });
        expect(lastContext()['HasUnsavedChanges']).toBe(true);

        const calls = nav.SetAgentContext.mock.calls.length;
        workspace.SetPreviewMode('mobile');
        expect(nav.SetAgentContext.mock.calls.length).toBeGreaterThan(calls);
        expect(lastContext()['PreviewMode']).toBe('mobile');
    });
});

type RunActionResult = Awaited<ReturnType<GraphQLActionClient['RunAction']>>;

/** A promise whose resolution the test controls. */
function deferred<T>(): { Promise: Promise<T>; Resolve: (value: T) => void } {
    let resolve: (value: T) => void = () => undefined;
    const promise = new Promise<T>((r) => {
        resolve = r;
    });
    return { Promise: promise, Resolve: resolve };
}

function workspaceOf(fixture: ComponentFixture<PagesResourceComponent>): PagesWorkspaceComponent {
    return fixture.debugElement.query(By.directive(PagesWorkspaceComponent)).componentInstance as PagesWorkspaceComponent;
}

/** A draft + page pair that records every save (to prove nothing was written). */
function recordingRows() {
    const saves: string[] = [];
    const page = { ...PAGES[0], CurrentPublishedVersionID: null, SplitTestID: null, Save: vi.fn(async () => { saves.push('page'); return true; }) };
    const draft = { ...VERSIONS[0], ConfigurationObject: null, PublishedByUserID: null, Save: vi.fn(async () => { saves.push('version'); return true; }) };
    return { saves, page, draft };
}

describe('PagesResourceComponent — R2: action lookup, publish completion scoping, agent context (DOM)', () => {
    let notify: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(async () => true);
        notify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('#7: a FAILED action lookup never falls back to the direct publish — nothing is written', async () => {
        const { saves, page, draft } = recordingRows();
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction');
        const provider = createProvider({ ActionLookupFails: true, Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(runAction).not.toHaveBeenCalled();
        expect(saves).toEqual([]);
        expect(draft.Status).toBe('Draft');
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('action catalog offline'), 'error', 5000);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('Nothing was published'), 'error', 5000);
        expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('Published version'), 'success', 3000);
    });

    it('#7: an INSTALLED action on a provider that cannot run actions fails instead of publishing directly', async () => {
        const { saves, page, draft } = recordingRows();
        const provider = createProvider({ CanRunActions: false, Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(saves).toEqual([]);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('cannot run actions'), 'error', 5000);
    });

    it('#7: only a successful lookup that finds no action uses the direct publish', async () => {
        const { saves, page, draft } = recordingRows();
        const provider = createProvider({ ActionInstalled: false, CanRunActions: false, Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);
        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        expect(saves).toEqual(['version', 'page']);
        expect(notify).toHaveBeenCalledWith('Published version 1.', 'success', 3000);
    });

    it("#11: a publish of page A that completes after switching to page B never refreshes B or shows A's banner there", async () => {
        const gate = deferred<RunActionResult>();
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockReturnValue(gate.Promise);
        const { fixture, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);

        const publishing = component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        ws.SelectPage(OTHER_PAGE_ID);
        await settle(fixture);
        const refresh = vi.spyOn(ws, 'Refresh');

        gate.Resolve({ Success: true, Message: 'ok', Result: [{ Name: 'Warnings', Value: JSON.stringify(['Pinned BrandKit v2.']), Type: 'Output' }] } as object as RunActionResult);
        await publishing;
        await settle(fixture);

        expect(notify).toHaveBeenCalledWith('Published version 1.', 'success', 3000); // the global toast still reports it
        expect(refresh).not.toHaveBeenCalled();
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.PublishWarnings).toEqual([]);
        expect(ws.StatusMessage ?? '').not.toContain('Published version 1');
        expect(Query(fixture, '[data-testid="pw-publish-warnings"]')).toBeNull();
    });

    it('#11: duplicate publish triggers are disabled and refused while a publish is pending', async () => {
        const gate = deferred<RunActionResult>();
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockReturnValue(gate.Promise);
        const { fixture, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);

        const first = component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        expect(ws.IsPublishPending).toBe(true);
        expect((Query(fixture, '[data-testid="pw-open-publish"]') as HTMLButtonElement).disabled).toBe(true);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        expect(runAction).toHaveBeenCalledTimes(1);
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('already running'), 'warning', 5000);

        gate.Resolve({ Success: true, Message: 'ok' } as RunActionResult);
        await first;
        await settle(fixture);
        expect(ws.IsPublishPending).toBe(false);
        expect(component.IsPublishing).toBe(false);
    });

    it('#11: edits made during a successful publish get the reload / keep-edits banner instead of a silent Draft label', async () => {
        const gate = deferred<RunActionResult>();
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockReturnValue(gate.Promise);
        const { fixture, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);

        const publishing = component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Typed mid-publish' } }] });
        gate.Resolve({ Success: true, Message: 'ok' } as RunActionResult);
        await publishing;
        await settle(fixture);

        expect(ws.IsDirty).toBe(true);
        expect(ws.PublishReconcile).toEqual({ PageID: PAGE_ID, VersionID: VERSION_ID, VersionNumber: 1 });
        expect(Query(fixture, '[data-testid="pw-publish-reconcile"]')).not.toBeNull();
        expect(ws.IsDraftSaveBlocked).toBe(true);
    });

    it('#15: agent context reports the ACCEPTED page while a host-pushed page waits on the unsaved-changes prompt', async () => {
        const { fixture, nav, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);
        const lastContext = (): Record<string, unknown> => nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Unsaved' } }] });

        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ page: OTHER_PAGE_ID }, 'popstate');
        await settle(fixture);

        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(lastContext()).toMatchObject({
            SelectedPageID: PAGE_ID,
            SelectedPageName: 'Spring Gala',
            PendingPageID: OTHER_PAGE_ID,
            PendingPageName: 'Annual Report',
            HasUnsavedChanges: true,
            WorkingVersionNumber: 1,
        });

        await ws.ResolvePendingNavigation('cancel');
        await settle(fixture);
        expect(lastContext()).toMatchObject({ SelectedPageID: PAGE_ID, PendingPageID: null, HasUnsavedChanges: true });

        const before = nav.SetAgentContext.mock.calls.length;
        ws.BeforeDraftSave.subscribe((e) => {
            e.Cancel = true;
        });
        expect(await ws.SaveDraft()).toBe(false);
        expect(nav.SetAgentContext.mock.calls.length).toBeGreaterThan(before);
    });
});

const V2_ID = 'V0000000-0000-4000-8000-000000000002';

/** A recording `MJ: Page Versions` row. */
type VersionRow = Partial<MJPageVersionEntity> & { Save: Mock<() => Promise<boolean>> };

function versionRow(id: string, versionNumber: number, status: MJPageVersionEntity['Status']): VersionRow {
    return { ...VERSIONS[0], ID: id, VersionNumber: versionNumber, Status: status, Save: vi.fn(async () => true) };
}

/** v2 Draft (the working version) + v1 Draft of page A — for publishing v1 from the Versions tab while composing v2. */
function twoDraftRows(): VersionRow[] {
    return [versionRow(V2_ID, 2, 'Draft'), versionRow(VERSION_ID, 1, 'Draft')];
}

/** The server's next read of version `id` returns a fresh row in `status`. */
function serverSets(rows: VersionRow[], id: string, status: MJPageVersionEntity['Status']): VersionRow {
    const index = rows.findIndex((r) => r.ID === id);
    rows[index] = versionRow(id, rows[index].VersionNumber ?? 1, status);
    return rows[index];
}

/** Runs `before` ahead of every RunView the provider serves (to hold or count reads). */
function interceptRunView(provider: ReturnType<typeof createProvider>, before: (params: RunViewParams) => Promise<void>): void {
    const target = provider as typeof provider & IRunViewProvider;
    const real = target.RunView.bind(target);
    Object.assign(provider, {
        RunView: async (params: RunViewParams, user?: UserInfo): Promise<RunViewResult> => {
            await before(params);
            return real(params, user);
        },
    });
}

function reconciliationResult(versionID: string): RunActionResult {
    return {
        Success: false,
        Message: 'ROLLBACK_RECONCILIATION_REQUIRED: the page pointer could not be restored.',
        Result: [
            { Name: 'ResultCode', Value: 'ROLLBACK_RECONCILIATION_REQUIRED', Type: 'Output' },
            { Name: 'PublishedVersionID', Value: versionID, Type: 'Output' },
        ],
    } as object as RunActionResult;
}

describe('PagesResourceComponent — R3: publication settlement, action lookup rows, superseded refresh, host navigation (DOM)', () => {
    let notify: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(async () => true);
        notify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('#7a: publishing v1 from the Versions tab while composing v2 refreshes the versions — v1 then opens as Published', async () => {
        const rows = twoDraftRows();
        const staleV1 = rows[1];
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockImplementation(async () => {
            serverSets(rows, VERSION_ID, 'Published'); // the server published v1
            return { Success: true, Message: 'ok' } as RunActionResult;
        });
        const { fixture, component } = await render({ page: PAGE_ID }, createProvider({ Versions: rows }));
        const ws = workspaceOf(fixture);
        expect(ws.WorkingVersion?.ID).toBe(V2_ID);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);

        const v1 = ws.Versions.find((v) => v.ID === VERSION_ID) as MJPageVersionEntity;
        expect(v1.Status).toBe('Published');
        ws.EditVersion(v1);
        expect(ws.WorkingVersion?.Status).toBe('Published'); // a save would create a new draft, never rewrite v1
        expect(staleV1.Save).not.toHaveBeenCalled();
    });

    it('#7a: when the re-read still reports the published v1 as a Draft, selecting v1 cannot save onto it', async () => {
        const rows = twoDraftRows();
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({ Success: true, Message: 'ok' } as RunActionResult);
        const { fixture, component } = await render({ page: PAGE_ID }, createProvider({ Versions: rows }));
        const ws = workspaceOf(fixture);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);

        const v1 = ws.Versions.find((v) => v.ID === VERSION_ID) as MJPageVersionEntity;
        ws.EditVersion(v1);
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Onto live v1?' } }] });
        expect(ws.IsDraftSaveBlocked).toBe(true);
        expect(await ws.SaveDraft()).toBe(false);
        expect(rows[1].Save).not.toHaveBeenCalled();
    });

    it('#7b: a FAILED publish that left the version Published (reconciliation required) blocks saving onto it', async () => {
        const rows = [versionRow(VERSION_ID, 1, 'Draft')];
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue(reconciliationResult(VERSION_ID));
        const { fixture, component } = await render({ page: PAGE_ID }, createProvider({ Versions: rows }));
        const ws = workspaceOf(fixture);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);

        expect(notify).toHaveBeenCalledWith(expect.stringContaining('ROLLBACK_RECONCILIATION_REQUIRED'), 'error', 5000);
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Save again?' } }] });
        expect(ws.IsDraftSaveBlocked).toBe(true);
        expect(await ws.SaveDraft()).toBe(false);
        expect(rows[0].Save).not.toHaveBeenCalled();
    });

    it('#7b: edits made during a reconciliation-required publish get the reconcile banner, and saving stays blocked', async () => {
        const rows = [versionRow(VERSION_ID, 1, 'Draft')];
        const gate = deferred<RunActionResult>();
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockReturnValue(gate.Promise);
        const { fixture, component } = await render({ page: PAGE_ID }, createProvider({ Versions: rows }));
        const ws = workspaceOf(fixture);

        const publishing = component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Typed mid-publish' } }] });
        gate.Resolve(reconciliationResult(VERSION_ID));
        await publishing;
        await settle(fixture);

        expect(ws.PublishReconcile).toEqual({ PageID: PAGE_ID, VersionID: VERSION_ID, VersionNumber: 1 });
        expect(await ws.SaveDraft()).toBe(false);
        expect(rows[0].Save).not.toHaveBeenCalled();
    });

    it('#10: a successful action lookup whose row has no ID fails closed — nothing is published directly', async () => {
        const { saves, page, draft } = recordingRows();
        const runAction = vi.spyOn(GraphQLActionClient.prototype, 'RunAction');
        const provider = createProvider({ ActionRows: [{ ID: '' }], Pages: [page, PAGES[1]], Versions: [draft] });
        const { component } = await render({ page: PAGE_ID }, provider);

        await component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));

        expect(runAction).not.toHaveBeenCalled();
        expect(saves).toEqual([]);
        expect(draft.Status).toBe('Draft');
        expect(notify).toHaveBeenCalledWith(expect.stringContaining('row without an ID'), 'error', 5000);
        expect(notify).not.toHaveBeenCalledWith(expect.stringContaining('Published version'), 'success', 3000);
    });

    it("#11: page A's delayed post-publish refresh never loads page B a second time after the user moved to B", async () => {
        vi.spyOn(GraphQLActionClient.prototype, 'RunAction').mockResolvedValue({ Success: true, Message: 'ok' } as RunActionResult);
        const otherVersion = { ...VERSIONS[0], ID: 'V0000000-0000-4000-8000-0000000000B1', PageID: OTHER_PAGE_ID, Title: 'Annual Report' };
        const provider = createProvider({ Versions: [VERSIONS[0], otherVersion] });
        const { fixture, component } = await render({ page: PAGE_ID }, provider);
        const ws = workspaceOf(fixture);
        const gate = deferred<void>();
        const otherReads: string[] = [];
        interceptRunView(provider, async (params) => {
            if (params.EntityName === 'MJ: Page Versions' && String(params.ExtraFilter).includes(OTHER_PAGE_ID)) {
                otherReads.push(String(params.ExtraFilter));
            }
            return params.EntityName === 'MJ: Pages' ? gate.Promise : undefined;
        });

        const publishing = component.OnPagePublished(new PagePublishedEventArgs(PAGE_ID, VERSION_ID, 1));
        await settle(fixture);
        ws.SelectPage(OTHER_PAGE_ID);
        await settle(fixture);
        gate.Resolve();
        await publishing;
        await settle(fixture);

        expect(otherReads).toHaveLength(1);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.WorkingVersion?.ID).toBe(otherVersion.ID);
        expect(ws.StatusMessage ?? '').not.toContain('Published version 1');
    });

    it('#14: a same-page navigation that changes panel + variant republishes the agent context at once', async () => {
        const { fixture, nav, component } = await render({ page: PAGE_ID });
        const lastContext = (): Record<string, unknown> => nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };

        access.OnQueryParamsChanged({ page: PAGE_ID, panel: 'versions', variant: 'B' }, 'popstate');
        expect(lastContext()).toMatchObject({ ActivePanel: 'versions', PreviewVariantKey: 'B' });
        await settle(fixture);
        expect(workspaceOf(fixture).ActivePanel).toBe('versions');
        expect(Query(fixture, '[data-testid="pw-versions"]')).not.toBeNull();
    });

    it("#14: a dirty A → B navigation never applies B's panel / variant to A; they land only once B is accepted", async () => {
        const { fixture, nav, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);
        const lastContext = (): Record<string, unknown> => nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Unsaved' } }] });

        access.OnQueryParamsChanged({ page: OTHER_PAGE_ID, panel: 'domains', variant: 'B' }, 'popstate');
        await settle(fixture);
        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.ActivePanel).toBe('compose');
        expect(ws.PreviewVariantKey).toBeNull();
        expect(lastContext()).toMatchObject({ SelectedPageID: PAGE_ID, PendingPageID: OTHER_PAGE_ID, ActivePanel: 'compose', PreviewVariantKey: null });

        await ws.ResolvePendingNavigation('discard');
        await settle(fixture);
        expect(ws.SelectedPage?.ID).toBe(OTHER_PAGE_ID);
        expect(ws.ActivePanel).toBe('domains');
        expect(ws.PreviewVariantKey).toBe('B');
        expect(lastContext()).toMatchObject({ SelectedPageID: OTHER_PAGE_ID, PendingPageID: null, ActivePanel: 'domains', PreviewVariantKey: 'B' });
    });

    it('#14: a refused dirty A → B navigation drops the staged panel / variant and resyncs the URL to what is showing', async () => {
        const { fixture, nav, component } = await render({ page: PAGE_ID });
        const ws = workspaceOf(fixture);
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        ws.OnSpecChange({ SchemaVersion: 1, Blocks: [{ ID: 'hero-1', Type: 'hero', Props: { Headline: 'Unsaved' } }] });

        access.OnQueryParamsChanged({ page: OTHER_PAGE_ID, panel: 'domains', variant: 'B' }, 'popstate');
        await settle(fixture);
        await ws.ResolvePendingNavigation('cancel');
        await settle(fixture);

        expect(ws.SelectedPage?.ID).toBe(PAGE_ID);
        expect(ws.ActivePanel).toBe('compose');
        expect(ws.PreviewVariantKey).toBeNull();
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { page: PAGE_ID, variant: null }, expect.anything());
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { panel: 'compose' }, expect.anything());
    });
});

describe('PagesResourceComponent — MJ: Page Widget Types loading (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced').mockImplementation(() => undefined);
        vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(async () => true);
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: vi.fn() } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('loads active MJ: Page Widget Types via RunView and passes them to the block editor palette and live preview', async () => {
        const widgetRow: ProviderRow = {
            ID: 'W0000000-0000-4000-8000-000000000001',
            Code: 'event-registration',
            DisplayName: 'Event Registration',
            Category: 'conversion',
            Icon: 'fa-solid fa-calendar-check',
            IslandKind: 'form',
            IslandScriptPath: '/islands/events/register.js',
            CustomElementTag: 'mj-event-registration',
            PropsSchemaJSON: JSON.stringify({ EventID: { Kind: 'string', Label: 'Event ID', Required: true } }),
            DefaultPropsJSON: JSON.stringify({ EventID: 'evt-1' }),
            Status: 'Active',
        };
        const versionWithWidget: Partial<MJPageVersionEntity> = {
            ID: VERSION_ID,
            PageID: PAGE_ID,
            VersionNumber: 1,
            Status: 'Draft',
            Title: 'Spring Gala',
            MetaDescription: null,
            PinnedBrandKitVersionID: null,
            PublishedAt: null,
            SpecJSON: JSON.stringify({
                SchemaVersion: 1,
                Blocks: [{ ID: 'reg-1', Type: 'event-registration', Props: { EventID: 'evt-1' } }],
            }),
        };
        const provider = createProvider({ Versions: [versionWithWidget], WidgetTypes: [widgetRow] });
        const { fixture } = await render({ page: PAGE_ID }, provider);
        const element = fixture.nativeElement as HTMLElement;

        const paletteItem = element.querySelector('[data-block-type="event-registration"]');
        expect(paletteItem).not.toBeNull();
        expect(paletteItem?.querySelector('i')?.className).toContain('fa-calendar-check');

        const iframe = element.querySelector('[data-testid="pw-preview-frame"]') as HTMLIFrameElement | null;
        expect(iframe).not.toBeNull();
        const srcdoc = iframe?.getAttribute('srcdoc') ?? '';
        expect(srcdoc).toContain('data-island-kind="form"');
        expect(srcdoc).toContain('data-island-src="/islands/events/register.js"');
        expect(srcdoc).toContain('data-island-component="mj-event-registration"');
    });
});
