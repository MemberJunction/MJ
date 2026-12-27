import { ComponentFixture } from '@angular/core/testing';
import { By } from '@angular/platform-browser';
import { EMPTY, Observable, of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView, RunViewParams } from '@memberjunction/core';
import {
    BrandKitEngine,
    MJBrandEntity,
    MJBrandKitAssetEntity,
    MJBrandKitEntity,
    MJBrandKitVersionEntity,
    MJPageEntity,
    MJSplitTestEntity,
    PublishBrandKitVersionResult,
    ResourceData,
    UserInfoEngine,
} from '@memberjunction/core-entities';
import { MJNotificationService } from '@memberjunction/ng-notifications';
import { CancelPendingUserJsonSetting, FlushPendingUserJsonSetting, NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { MJConfirmService } from '@memberjunction/ng-ui-components';
import { WebStudioDashboardsModule } from '../web-studio-dashboards.module';
import { BrandKitsResourceComponent } from './brand-kits-resource.component';
import { BRAND_KITS_PREFS_KEY } from './web-studio-prefs';

/**
 * DOM coverage for Web Studio → Brand Kits: chrome trio + NotifyLoadComplete, the batched load,
 * the live WCAG palette audit, typography / assets / guardrails cards, the Versions and Export
 * tokens dialogs, the confirmed Publish, kit switching via query params, and the read-only agent
 * tool surface.
 */

const KIT_ID = 'BK000000-0000-4000-8000-000000000001';
const OTHER_KIT_ID = 'BK000000-0000-4000-8000-000000000002';
const BRAND_ID = 'BR000000-0000-4000-8000-000000000001';
const V3_ID = 'BV000000-0000-4000-8000-000000000003';
const LOGO_SVG = 'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=';

interface AgentTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

const STYLE: MJBrandKitEntity['StyleObject'] = {
    Palette: [
        { Name: 'Primary', Value: '#1747A6' }, { Name: 'Accent', Value: '#F2A93B' }, { Name: 'Background', Value: '#FFFFFF' }, { Name: 'Surface', Value: '#F2F5FB' },
        { Name: 'Text', Value: '#0E1A33' }, { Name: 'Muted', Value: '#4A5671' }, { Name: 'Border', Value: '#D5DCEA' },
    ],
    Typography: [{ Role: 'Headline', FontFamily: 'Avenir Next', Weight: 700 }, { Role: 'Body', FontFamily: 'Helvetica Neue', Weight: 400 }],
};

const KITS: Partial<MJBrandKitEntity>[] = [
    {
        ID: KIT_ID, Name: 'Northstar Labs Brand Kit', BrandID: BRAND_ID, IsDefault: true, Status: 'Active', CurrentPublishedVersionID: V3_ID, StyleObject: STYLE,
        NeverInventObject: ['Speaker names', 'Ticket prices', 'CE credits'],
        GenerationPolicyObject: { AllowGeneratedImages: true, AllowGeneratedVideo: true, AllowSyntheticPeople: false, MaxGenerationCostPerRun: 4 },
        ConfigurationObject: { WebTokens: { BorderRadiusPx: 10, ButtonStyle: 'pill', Density: 'comfortable' } },
    },
    { ID: OTHER_KIT_ID, Name: 'Harbor Kit', BrandID: null, IsDefault: false, Status: 'Active', CurrentPublishedVersionID: null, StyleObject: null, NeverInventObject: null, GenerationPolicyObject: null, ConfigurationObject: null },
];
const BRANDS: Partial<MJBrandEntity>[] = [{ ID: BRAND_ID, Name: 'Northstar Labs', Slug: 'northstar-labs', Status: 'Active' }];
const VERSIONS: Partial<MJBrandKitVersionEntity>[] = [
    { ID: V3_ID, BrandKitID: KIT_ID, VersionNumber: 3, Status: 'Published', ChangeSummary: 'Summit 2027 palette', PublishedAt: new Date('2027-02-01T00:00:00Z'), PublishedByUser: 'Elena Vance' },
    { ID: 'BV000000-0000-4000-8000-000000000002', BrandKitID: KIT_ID, VersionNumber: 2, Status: 'Superseded', ChangeSummary: 'Typography', PublishedAt: new Date('2027-01-01T00:00:00Z'), PublishedByUser: null },
];
const ASSETS: Partial<MJBrandKitAssetEntity>[] = [
    { ID: 'BA000000-0000-4000-8000-000000000001', BrandKitID: KIT_ID, Name: 'Northstar Primary Logo', AssetType: 'Logo', IsPrimary: true, IsGenerationReference: true, Sequence: 1, FileID: 'F1', ConfigurationObject: { ColorScheme: 'light', PublicURL: LOGO_SVG, AltText: 'Primary logo' } },
    { ID: 'BA000000-0000-4000-8000-000000000002', BrandKitID: KIT_ID, Name: 'Northstar Light Logo', AssetType: 'Logo', IsPrimary: false, IsGenerationReference: true, Sequence: 2, FileID: 'F2', ConfigurationObject: { ColorScheme: 'dark', PublicURL: 'javascript:alert(1)' } },
];
const PAGES: Partial<MJPageEntity>[] = [
    { ID: 'P1', BrandID: BRAND_ID, BrandKitID: KIT_ID, SplitTestID: 'T1', Status: 'Published' },
    { ID: 'P2', BrandID: BRAND_ID, BrandKitID: KIT_ID, SplitTestID: null, Status: 'Draft' },
];
const TESTS: Partial<MJSplitTestEntity>[] = [{ ID: 'T1', Status: 'Running' }];

type Row = Partial<MJBrandKitEntity> | Partial<MJBrandEntity> | Partial<MJBrandKitVersionEntity> | Partial<MJBrandKitAssetEntity> | Partial<MJPageEntity> | Partial<MJSplitTestEntity>;

function createProvider() {
    return CreateFakeProvider<Row>({
        runViewResults: (params: RunViewParams) => {
            switch (params.EntityName) {
                case 'MJ: Brands': return BRANDS;
                case 'MJ: Brand Kits': return KITS;
                case 'MJ: Brand Kit Versions': return VERSIONS;
                case 'MJ: Brand Kit Assets': return ASSETS;
                case 'MJ: Pages': return PAGES;
                case 'MJ: Split Tests': return TESTS;
                default: return [];
            }
        },
    });
}

function createNavigationStub() {
    return {
        QueryParamChanged$: EMPTY,
        ResourceReattached$: EMPTY,
        ObserveTabQueryParams: vi.fn((): Observable<Record<string, string>> => EMPTY),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn(),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(),
    };
}

async function settle(fixture: ComponentFixture<BrandKitsResourceComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(queryParams: Record<string, string> = {}, nav = createNavigationStub()) {
    const notifySpy = vi.spyOn(BrandKitsResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    const fixture = RenderComponentFixture(BrandKitsResourceComponent, {
        imports: [WebStudioDashboardsModule],
        providers: [{ provide: NavigationService, useValue: nav }],
        inputs: { Provider: createProvider(), ParentTabId: 'tab-1' },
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

describe('BrandKitsResourceComponent (DOM)', () => {
    let notify: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        notify = vi.fn();
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: notify } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders the chrome trio, header meta and both columns from real rows, and calls NotifyLoadComplete once', async () => {
        const { fixture, notifySpy } = await render();
        expect(Query(fixture, 'mj-page-layout mj-page-header')).not.toBeNull();
        expect(Query(fixture, 'mj-page-layout mj-page-body [data-testid="bk-grid"]')).not.toBeNull();
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(Query(fixture, '[data-testid="bk-version-badge"]')?.textContent).toContain('v3 · Published');
        expect(Query(fixture, '[data-testid="bk-brand-badge"]')?.textContent).toContain('Northstar Labs');
        expect(Query(fixture, '[data-testid="bk-pins-badge"]')?.textContent).toContain('Pinned by 2 pages · 1 test');
        expect(Query(fixture, '[data-testid="bk-publish"]')?.classList.contains('mj-btn')).toBe(true);
        expect(Query(fixture, '[data-testid="bk-kit-picker"]')).not.toBeNull();
    });

    it('audits the palette live (WCAG AA) and renders swatches, typography, assets and guardrails', async () => {
        const { fixture } = await render();
        expect(Query(fixture, '[data-testid="bk-wcag-status"]')?.textContent).toContain('All text pairs pass AA');
        const swatches = QueryAll(fixture, '[data-testid="bk-swatch"]');
        expect(swatches).toHaveLength(7);
        expect(swatches[0].textContent).toContain('#1747A6');
        expect(swatches[0].textContent).toMatch(/\d+\.\d{2}:1/);
        expect(swatches.some((s) => s.textContent?.includes('Exempt'))).toBe(true);
        expect(QueryAll(fixture, '[data-testid="bk-type-row"]')).toHaveLength(5);
        const assets = QueryAll(fixture, '[data-testid="bk-asset"]');
        expect(assets).toHaveLength(2);
        expect(assets[0].querySelector('img')?.getAttribute('src')).toBe(LOGO_SVG);
        expect(assets[1].querySelector('img')).toBeNull(); // unsafe URL is never bound
        expect(assets[1].querySelector('.bk-asset-preview--dark')).not.toBeNull();
        expect(assets[0].textContent).toContain('Gen Ref');
        expect(QueryAll(fixture, '[data-testid="bk-rule"]')).toHaveLength(3);
        expect(Query(fixture, '[data-testid="bk-policy-grid"]')?.textContent).toContain('$4.00');
    });

    it('opens the Versions and Export tokens dialogs with real history and compiled CSS variables', async () => {
        const { fixture, component } = await render();
        component.ToggleVersionsDialog(true);
        await settle(fixture);
        expect(document.body.querySelector('[data-testid="bk-versions-list"]')?.textContent).toContain('Summit 2027 palette');
        component.ToggleVersionsDialog(false);
        component.ToggleExportTokensDialog(true);
        await settle(fixture);
        const tokens = document.body.querySelector('[data-testid="bk-tokens"]')?.textContent ?? '';
        expect(tokens).toContain('--mj-page-primary: #1747a6;');
        expect(tokens).toContain('--mj-page-button-radius: 999px;');
    });

    it('publishes through BrandKitEngine after a confirm, with the provider and its current user', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const publish = vi.spyOn(BrandKitEngine.Instance, 'PublishBrandKitVersion').mockResolvedValue({ Success: true, SupersededVersionIDs: [V3_ID], Version: { VersionNumber: 4 } } as PublishBrandKitVersionResult);
        const { component } = await render();
        await component.Publish();
        expect(publish).toHaveBeenCalledTimes(1);
        const options = publish.mock.calls[0][0];
        expect(options.brandKitId).toBe(KIT_ID);
        expect(options.provider).toBe(component.ProviderToUse);
        expect(options.publishedByUser).toBe(component.ProviderToUse.CurrentUser);
        expect(notify).toHaveBeenCalledWith('Published Northstar Labs Brand Kit v4.', 'success', 3000);
    });

    it('does not publish when the confirm is cancelled', async () => {
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(false);
        const publish = vi.spyOn(BrandKitEngine.Instance, 'PublishBrandKitVersion');
        const { component } = await render();
        await component.Publish();
        expect(publish).not.toHaveBeenCalled();
    });

    it('honors ?kit= on load and from OnQueryParamsChanged, and writes selection back to the URL', async () => {
        const { fixture, nav, component } = await render({ kit: OTHER_KIT_ID });
        expect(component.SelectedKit?.Name).toBe('Harbor Kit');
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ kit: KIT_ID }, 'popstate');
        await settle(fixture);
        expect(component.SelectedKit?.Name).toBe('Northstar Labs Brand Kit');
        component.OnKitSelected(OTHER_KIT_ID);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { kit: OTHER_KIT_ID }, expect.anything());
    });

    it('never lets a stale failed load overwrite a newer successful one', async () => {
        const { fixture, component } = await render();
        const real = RunView.FromMetadataProvider(component.ProviderToUse);
        let rejectStale: (err: Error) => void = () => undefined;
        const stale = new Promise<never>((_resolve, reject) => { rejectStale = reject; });
        const runViews = vi.fn()
            .mockImplementationOnce(() => stale)
            .mockImplementation((params: RunViewParams[], user?: Parameters<RunView['RunViews']>[1]) => real.RunViews(params, user));
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunViews: runViews } as object as RunView);

        const first = component.LoadData();
        await component.LoadData();
        rejectStale(new Error('stale network failure'));
        await first;
        await settle(fixture);

        expect(component.ErrorMessage).toBeNull();
        expect(component.IsLoading).toBe(false);
        expect(component.SelectedKit?.Name).toBe('Northstar Labs Brand Kit');
    });

    it('embeds <mj-brand-kit-overview> with the selected kit, and its Open kit button opens the record', async () => {
        const { fixture, nav } = await render();
        expect(Query(fixture, 'mj-page-body mj-brand-kit-overview [data-testid="bk-grid"]')).not.toBeNull();
        (Query(fixture, 'mj-brand-kit-overview [data-testid="bk-open-kit"]') as HTMLElement | null)?.click();
        expect(nav.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(nav.OpenEntityRecord.mock.calls[0][0]).toBe('MJ: Brand Kits');
        expect(nav.OpenEntityRecord.mock.calls[0][1].GetValueByFieldName('ID')).toBe(KIT_ID);
    });

    it('opens the kit record through NavigationService', async () => {
        const { nav, component } = await render();
        component.OpenKitRecord();
        expect(nav.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(nav.OpenEntityRecord.mock.calls[0][0]).toBe('MJ: Brand Kits');
    });

    it('publishes agent context and exposes only read-only / navigational tools', async () => {
        const { nav, component } = await render();
        const context = nav.SetAgentContext.mock.calls.at(-1)?.[1] as Record<string, unknown>;
        expect(context).toMatchObject({ Surface: 'Brand Kits', SelectedKitName: 'Northstar Labs Brand Kit', WCAGPassesAA: true, PinnedPageCount: 2 });
        const names = tools(nav).map((t) => t.Name);
        expect(names).toEqual(['RefreshBrandKits', 'SelectBrandKit', 'ToggleVersionsDialog', 'ToggleExportTokensDialog']);
        expect(names.some((n) => /publish|save|delete|edit|upload/i.test(n))).toBe(false);
        const select = (await tools(nav).find((t) => t.Name === 'SelectBrandKit')?.Handler({ kit: 'harbor' })) as { Success: boolean };
        expect(select.Success).toBe(true);
        expect(component.SelectedKit?.ID).toBe(OTHER_KIT_ID);
        const bad = (await tools(nav).find((t) => t.Name === 'ToggleVersionsDialog')?.Handler({ open: 'yes' })) as { Success: boolean };
        expect(bad.Success).toBe(false);
    });

    it('does not silently publish an unreviewed draft version', async () => {
        const { component } = await render();
        component.KitVersions[0].Status = 'Draft';
        vi.spyOn(MJConfirmService.prototype, 'Confirm').mockResolvedValue(true);
        const publish = vi.spyOn(BrandKitEngine.Instance, 'PublishBrandKitVersion')
            .mockResolvedValue({ Success: false, SupersededVersionIDs: [] });
        await component.Publish();
        expect(publish).toHaveBeenCalledTimes(1);
        expect(publish.mock.calls[0][0].sourceDraftVersionId).toBeNull();
    });
});

/** In-memory `MJ: User Settings` behind `UserInfoEngine.Instance` (what the ng-shared pref helpers call). */
function installUserSettings(saved: Record<string, string> = {}) {
    const settings = new Map<string, string>(Object.entries(saved));
    const stub = {
        GetSetting: vi.fn((key: string) => settings.get(key)),
        SetSetting: vi.fn(async (key: string, value: string) => {
            settings.set(key, value);
            return true;
        }),
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(stub as object as UserInfoEngine);
    return stub;
}

function savedPrefs(stub: ReturnType<typeof installUserSettings>): Record<string, unknown> | null {
    const call = stub.SetSetting.mock.calls.filter((c) => c[0] === BRAND_KITS_PREFS_KEY).at(-1);
    return call ? (JSON.parse(call[1]) as Record<string, unknown>) : null;
}

describe('BrandKitsResourceComponent — persisted prefs (DOM)', () => {
    beforeEach(() => {
        vi.spyOn(MJNotificationService, 'Instance', 'get').mockReturnValue({ CreateSimpleNotification: vi.fn() } as Partial<MJNotificationService> as MJNotificationService);
    });

    afterEach(() => {
        CancelPendingUserJsonSetting();
        vi.restoreAllMocks();
    });

    it('restores the last viewed kit and collapsed sections (unknown sections dropped)', async () => {
        installUserSettings({ [BRAND_KITS_PREFS_KEY]: JSON.stringify({ LastKitID: OTHER_KIT_ID, CollapsedSections: ['assets', 'bogus', 'palette'] }) });
        const { component } = await render();
        expect(component.SelectedKit?.Name).toBe('Harbor Kit');
        expect(component.CollapsedSections).toEqual(['assets', 'palette']);
    });

    it('lets a ?kit= deep link beat the saved kit', async () => {
        installUserSettings({ [BRAND_KITS_PREFS_KEY]: JSON.stringify({ LastKitID: OTHER_KIT_ID, CollapsedSections: [] }) });
        const { component } = await render({ kit: KIT_ID });
        expect(component.SelectedKit?.Name).toBe('Northstar Labs Brand Kit');
    });

    it('ignores a saved kit that no longer exists and falls back to the default kit', async () => {
        installUserSettings({ [BRAND_KITS_PREFS_KEY]: JSON.stringify({ LastKitID: 'BK000000-0000-4000-8000-0000000000FF' }) });
        const { component } = await render();
        expect(component.SelectedKit?.ID).toBe(KIT_ID);
    });

    it('survives corrupt saved JSON', async () => {
        installUserSettings({ [BRAND_KITS_PREFS_KEY]: '{not json' });
        const { component } = await render();
        expect(component.SelectedKit?.ID).toBe(KIT_ID);
        expect(component.CollapsedSections).toEqual([]);
    });

    it('persists kit changes and section toggles through the debounced user-setting write', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        component.OnKitSelected(OTHER_KIT_ID);
        component.OnCollapsedSectionsChange(['guardrails', 'nope']);
        expect(stub.SetSetting).not.toHaveBeenCalled(); // debounced
        await FlushPendingUserJsonSetting(BRAND_KITS_PREFS_KEY);
        expect(savedPrefs(stub)).toEqual({ LastKitID: OTHER_KIT_ID, CollapsedSections: ['guardrails'] });
        expect(component.CollapsedSections).toEqual(['guardrails']);
    });

    it('flushes the pending write on destroy and never touches localStorage', async () => {
        const local = vi.spyOn(window.localStorage, 'setItem');
        const stub = installUserSettings();
        const { fixture, component } = await render();
        component.OnCollapsedSectionsChange(['typography']);
        fixture.destroy();
        await Promise.resolve();
        expect(savedPrefs(stub)).toEqual({ LastKitID: KIT_ID, CollapsedSections: ['typography'] });
        expect(local).not.toHaveBeenCalled();
    });

    // Needs the rebuilt @memberjunction/ng-pages dist (CollapsedSections / CollapsedSectionsChange on the widget).
    it('binds CollapsedSections into <mj-brand-kit-overview> and persists its CollapsedSectionsChange', async () => {
        const stub = installUserSettings({ [BRAND_KITS_PREFS_KEY]: JSON.stringify({ CollapsedSections: ['assets'] }) });
        const { fixture } = await render();
        const overview = fixture.debugElement.query(By.css('mj-brand-kit-overview')).componentInstance as {
            CollapsedSections: ReadonlyArray<string>;
            CollapsedSectionsChange: { emit(v: string[]): void };
        };
        expect([...overview.CollapsedSections]).toEqual(['assets']);
        overview.CollapsedSectionsChange.emit(['palette']);
        await FlushPendingUserJsonSetting(BRAND_KITS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ CollapsedSections: ['palette'] });
    });

    it('keeps saved prefs when the tab synchronously replays a ?kit= deep link before they are restored (H1)', async () => {
        const stub = installUserSettings({ [BRAND_KITS_PREFS_KEY]: JSON.stringify({ LastKitID: KIT_ID, CollapsedSections: ['assets', 'palette'] }) });
        const params = { kit: OTHER_KIT_ID };
        const nav = { ...createNavigationStub(), ObserveTabQueryParams: vi.fn(() => of(params)) };
        const { fixture, component } = await render(params, nav);
        expect(component.SelectedKit?.ID).toBe(OTHER_KIT_ID);
        expect(component.CollapsedSections).toEqual(['assets', 'palette']);
        fixture.destroy();
        await FlushPendingUserJsonSetting(BRAND_KITS_PREFS_KEY);
        expect(JSON.parse(stub.GetSetting(BRAND_KITS_PREFS_KEY) ?? '{}')).toEqual({ LastKitID: KIT_ID, CollapsedSections: ['assets', 'palette'] });
    });
});
