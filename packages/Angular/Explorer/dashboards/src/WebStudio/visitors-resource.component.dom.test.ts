import { ComponentFixture, TestBed } from '@angular/core/testing';
import { BehaviorSubject, EMPTY, Observable, of } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunViewParams } from '@memberjunction/core';
import { ResourceData, UserInfoEngine } from '@memberjunction/core-entities';
import { CancelPendingUserJsonSetting, FlushPendingUserJsonSetting, NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { WebStudioDashboardsModule } from '../web-studio-dashboards.module';
import type { PageLookupRow, StreamEventRow, UserLookupRow, VariantLookupRow, VisitorRow } from './visitors-view-model';
import { VisitorsResourceComponent } from './visitors-resource.component';
import { DEFAULT_INSPECTOR_WIDTH_PX, INSPECTOR_KEYBOARD_STEP_PX, MAX_INSPECTOR_WIDTH_PX, MIN_INSPECTOR_WIDTH_PX, VISITORS_PREFS_KEY } from './web-studio-prefs';

/**
 * DOM coverage for Web Studio → Visitors: chrome + toolbar (search + filter popover), KPI cards,
 * the resolved engagement stream (names, page paths, variant keys, machine tint), the profile &
 * consent inspector, pause/resume, the filter query-param round trip, and the read-only agent tools.
 * There is deliberately no workflow/enrollment widget on this surface.
 */

const USER = 'US000000-0000-4000-8000-000000000001';
const ELENA = 'VI000000-0000-4000-8000-000000000001';
const MARCUS = 'VI000000-0000-4000-8000-000000000002';
const ANON = 'VI000000-0000-4000-8000-000000000003';
const LANDING = 'PG000000-0000-4000-8000-000000000001';
const VARIANT_B = 'SV000000-0000-4000-8000-0000000000B0';

interface AgentTool {
    Name: string;
    Handler: (params: Record<string, unknown>) => Promise<unknown>;
}

function visitor(id: string, extra: Partial<VisitorRow>): VisitorRow {
    return {
        ID: id, VisitorKeyHash: `${id.slice(0, 8).toLowerCase()}0123456789abcdef`, PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', ResolutionSource: null, ResolvedAt: null,
        TrackingConsentState: 'Granted', FirstSeenAt: new Date('2027-02-01T09:00:00Z'), LastSeenAt: new Date('2027-02-10T09:00:00Z'), IsErased: false,
        EnrichmentProfileObject: null, FirstTouchAttributionObject: null, LastTouchAttributionObject: null, ...extra,
    };
}

const VISITORS: VisitorRow[] = [
    visitor(ELENA, {
        PrincipalEntity: 'MJ: Users', PrincipalRecordID: USER, IdentityConfidence: 'Verified', ResolutionSource: 'Login',
        FirstTouchAttributionObject: { UTMSource: 'newsletter', UTMMedium: 'email', UTMCampaign: 'summit-2027', PageURL: 'https://summit.northstar-demo.example/summit-2027' },
    }),
    visitor(MARCUS, { IdentityConfidence: 'Self Asserted', ResolutionSource: 'Form Submit', EnrichmentProfileObject: { Provider: 'Form', MatchedAt: '2027-02-02', FullName: 'Marcus Hale' } }),
    visitor(ANON, { TrackingConsentState: 'Unknown' }),
];
const USERS: UserLookupRow[] = [{ ID: USER, Name: 'Elena Vance', Email: 'elena.vance@northstar-demo.example' }];
const PAGES: PageLookupRow[] = [{ ID: LANDING, Name: 'Summit 2027 Landing', Slug: 'summit-2027', ParentPageID: null }];
const VARIANTS: VariantLookupRow[] = [{ ID: VARIANT_B, VariantKey: 'B', Name: 'Save my early-bird seat' }];

function ev(id: string, minutesAgo: number, extra: Partial<StreamEventRow>): StreamEventRow {
    return { ID: id, VisitorID: null, EventType: 'Page View', Channel: 'Web', SourceEntity: 'MJ: Pages', SourceRecordID: LANDING, SplitTestVariantID: null, IsMachineEvent: false, OccurredAt: new Date(Date.UTC(2027, 1, 10, 12) - minutesAgo * 60_000), PageURL: null, UTMSource: null, UTMCampaign: null, ...extra };
}

/** Newest first, as the surface's RunView orders them. */
const EVENTS: StreamEventRow[] = [
    ev('e1', 1, { VisitorID: ELENA, EventType: 'Form Submit', SplitTestVariantID: VARIANT_B }),
    ev('e2', 5, { VisitorID: MARCUS, EventType: 'Page View' }),
    ev('e3', 9, { VisitorID: ANON, EventType: 'Page View', IsMachineEvent: true }),
    ev('e4', 20, { VisitorID: ANON, EventType: 'Split Test Expose', SplitTestVariantID: VARIANT_B, Channel: 'Web' }),
];

function createProvider() {
    return CreateFakeProvider<object>({
        runViewResults: (params: RunViewParams) => {
            switch (params.EntityName) {
                case 'MJ: Visitors': return VISITORS;
                case 'MJ: Engagement Events': return EVENTS;
                case 'MJ: Pages': return PAGES;
                case 'MJ: Split Test Variants': return VARIANTS;
                case 'MJ: Users': return USERS;
                default: return [];
            }
        },
    });
}

function createNavigationStub() {
    return {
        QueryParamChanged$: EMPTY,
        ObserveTabQueryParams: vi.fn((): Observable<Record<string, string>> => EMPTY),
        IsTabShowingResource: vi.fn(() => true),
        UpdateTabQueryParams: vi.fn(),
        SetAgentContext: vi.fn(),
        SetAgentClientTools: vi.fn(),
        OpenEntityRecord: vi.fn(),
    };
}

async function settle(fixture: ComponentFixture<VisitorsResourceComponent>): Promise<void> {
    for (let i = 0; i < 4; i++) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        await fixture.whenStable();
    }
    fixture.detectChanges();
}

async function render(queryParams: Record<string, string> = {}, nav = createNavigationStub()) {
    const notifySpy = vi.spyOn(VisitorsResourceComponent.prototype as object as { NotifyLoadComplete: () => void }, 'NotifyLoadComplete');
    const fixture = RenderComponentFixture(VisitorsResourceComponent, {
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

describe('VisitorsResourceComponent (DOM)', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('renders chrome + toolbar, the live badge, KPI cards, and calls NotifyLoadComplete once', async () => {
        const { fixture, notifySpy } = await render();
        expect(Query(fixture, 'mj-page-layout mj-page-header mj-page-search')).not.toBeNull();
        expect(Query(fixture, 'mj-page-header mj-filter-popover')).not.toBeNull();
        expect(notifySpy).toHaveBeenCalledTimes(1);
        expect(Query(fixture, '[data-testid="vs-live"]')?.textContent).toContain('Live · newest first');
        expect(Query(fixture, '[data-testid="vs-kpi-visitors"]')?.textContent?.trim()).toBe('3');
        expect(Query(fixture, '[data-testid="vs-kpi-identified"]')?.textContent?.trim()).toBe('2');
        expect(Query(fixture, '[data-testid="vs-kpi-events"]')?.textContent?.trim()).toBe('4');
        expect(Query(fixture, '[data-testid="vs-kpi-machine"]')?.textContent).toContain('25.0%');
        expect(fixture.nativeElement.textContent).not.toMatch(/workflow|enrol/i);
    });

    it('resolves names, page paths and variant keys, and tints machine rows', async () => {
        const { fixture } = await render();
        const rows = QueryAll(fixture, '[data-testid="vs-row"]');
        expect(rows).toHaveLength(4);
        expect(rows[0].textContent).toContain('Elena Vance');
        expect(rows[0].textContent).toContain('Verified');
        expect(rows[0].textContent).toContain('/summit-2027');
        expect(rows[0].querySelector('.vs-variant')?.textContent).toBe('B');
        expect(rows[1].textContent).toContain('Marcus Hale');
        expect(rows[2].classList.contains('vs-row--machine')).toBe(true);
        expect(rows[2].textContent).toContain('Machine');
    });

    it('selects a visitor from a stream row into the profile & consent inspector', async () => {
        const { fixture, component } = await render();
        expect(Query(fixture, '[data-testid="vs-profile-name"]')?.textContent).toContain('Elena Vance'); // newest human event
        expect(Query(fixture, '[data-testid="vs-profile"]')?.textContent).toContain('newsletter / email');
        component.SelectRow(component.FilteredRows[1]);
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="vs-profile-name"]')?.textContent).toContain('Marcus Hale');
        expect(Query(fixture, '[data-testid="vs-profile"]')?.textContent).toContain('Form Submit');
        expect(Query(fixture, '[data-testid="vs-inspector"]')?.textContent).toContain('Self Asserted');
    });

    it('filters by search + traffic, pushes the filters to the URL, and restores them from query params', async () => {
        const { fixture, nav, component } = await render({ traffic: 'Machine' });
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e3']);
        expect(Query(fixture, '[data-testid="vs-count"]')?.textContent).toContain('1');
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: 'Verified', Channel: null });
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e1']);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { type: null, identity: 'Verified', traffic: null, channel: null }, expect.anything());
        component.OnSearch('marcus');
        expect(component.FilteredRows).toHaveLength(0);
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ q: 'expose' }, 'popstate');
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e4']);
    });

    it('pauses and resumes the stream', async () => {
        const { fixture, component } = await render();
        component.ToggleStreamPause();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="vs-live"]')?.textContent).toContain('Paused');
        expect(Query(fixture, '[data-testid="vs-pause"]')?.textContent).toContain('Resume stream');
        component.ToggleStreamPause();
        await settle(fixture);
        expect(component.IsPaused).toBe(false);
    });

    it('exposes read-only tools and an aggregate-only agent context (no visitor PII)', async () => {
        const { nav, component } = await render();
        expect(tools(nav).map((t) => t.Name)).toEqual(['RefreshVisitors', 'SearchEngagementEvents', 'FilterVisitorsByTraffic', 'FilterVisitorsByIdentity', 'ToggleStreamPause']);
        const traffic = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByTraffic')?.Handler({ traffic: 'Machine' })) as { Success: boolean };
        expect(traffic.Success).toBe(true);
        expect(component.Filters.Traffic).toBe('Machine');
        const bad = (await tools(nav).find((t) => t.Name === 'FilterVisitorsByIdentity')?.Handler({ identity: 'Robot' })) as { Success: boolean };
        expect(bad.Success).toBe(false);
        const context = JSON.stringify(nav.SetAgentContext.mock.calls.at(-1)?.[1]);
        expect(context).toContain('"Surface":"Visitors"');
        expect(context).not.toMatch(/Elena|Marcus|northstar-demo|0123456789abcdef/);
    });

    it('keeps visitor search terms out of agent context and tab URL params', async () => {
        const { component, nav } = await render();
        const urlCallsBefore = nav.UpdateTabQueryParams.mock.calls.length;
        component.OnSearch('ana@northstar-demo.example');
        expect(JSON.stringify(nav.SetAgentContext.mock.calls.at(-1)?.[1])).not.toContain('ana@northstar-demo.example');
        expect(nav.UpdateTabQueryParams.mock.calls.length).toBe(urlCallsBefore);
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
    const call = stub.SetSetting.mock.calls.filter((c) => c[0] === VISITORS_PREFS_KEY).at(-1);
    return call ? (JSON.parse(call[1]) as Record<string, unknown>) : null;
}

function saved(prefs: Record<string, unknown>): Record<string, string> {
    return { [VISITORS_PREFS_KEY]: JSON.stringify(prefs) };
}

function splitter(fixture: ComponentFixture<VisitorsResourceComponent>): HTMLElement {
    const el = Query(fixture, '[data-testid="vs-splitter"]') as HTMLElement | null;
    if (!el) throw new Error('splitter not rendered');
    return el;
}

function pointer(type: string, clientX: number, button = 0): PointerEvent {
    // jsdom lacks the PointerEvent constructor; a MouseEvent carries clientX/button and dispatches under the pointer* type.
    return new MouseEvent(type, { clientX, button, bubbles: true, cancelable: true }) as PointerEvent;
}

describe('VisitorsResourceComponent — persisted layout, pause + filters (DOM)', () => {
    afterEach(() => {
        CancelPendingUserJsonSetting();
        vi.restoreAllMocks();
    });

    it('renders an accessible splitter at the default width when nothing is saved', async () => {
        installUserSettings();
        const { fixture, component } = await render();
        const handle = splitter(fixture);
        expect(handle.getAttribute('role')).toBe('separator');
        expect(handle.getAttribute('aria-orientation')).toBe('vertical');
        expect(handle.getAttribute('tabindex')).toBe('0');
        expect(handle.getAttribute('aria-valuenow')).toBe(String(DEFAULT_INSPECTOR_WIDTH_PX));
        expect(handle.getAttribute('aria-valuemin')).toBe(String(MIN_INSPECTOR_WIDTH_PX));
        expect(handle.getAttribute('aria-valuemax')).toBe(String(MAX_INSPECTOR_WIDTH_PX));
        expect(component.IsPaused).toBe(false);
        expect(component.InspectorCollapsed).toBe(false);
    });

    it('restores width (clamped), collapsed, paused and filters from the saved prefs', async () => {
        installUserSettings(saved({ InspectorWidthPx: 9000, InspectorCollapsed: true, IsPaused: true, Filters: { SearchText: '', EventType: null, IdentityConfidence: null, Traffic: 'Machine', Channel: null } }));
        const { fixture, nav, component } = await render();
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        expect(component.InspectorCollapsed).toBe(true);
        expect(Query(fixture, '[data-testid="vs-inspector"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-splitter"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-main"]')?.classList.contains('vs-main--inspector-collapsed')).toBe(true);
        expect(component.IsPaused).toBe(true);
        expect(Query(fixture, '[data-testid="vs-live"]')?.textContent).toContain('Paused');
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e3']);
        // Restored dropdown filters are mirrored to the URL so the tab deep-links the same view.
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { type: null, identity: null, traffic: 'Machine', channel: null }, expect.anything());
    });

    it('lets filter query params override the saved filters entirely', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'marcus', Traffic: 'Machine' } }));
        const { component } = await render({ identity: 'Verified' });
        expect(component.Filters).toEqual({ SearchText: '', EventType: null, IdentityConfidence: 'Verified', Traffic: null, Channel: null });
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e1']);
    });

    it('uses saved search text when no filter params are present (without pushing it to the URL)', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'expose' } }));
        const { nav, component } = await render();
        expect(component.Filters.SearchText).toBe('expose');
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e4']);
        expect(nav.UpdateTabQueryParams).not.toHaveBeenCalled();
    });

    it('persists search, filter, reset and query-param filter changes', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        component.OnSearch('elena');
        component.OnFilterValuesChange({ Traffic: 'Human', EventType: null, IdentityConfidence: null, Channel: 'Web' });
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toEqual({ SearchText: 'elena', EventType: null, IdentityConfidence: null, Traffic: 'Human', Channel: 'Web' });
        component.ResetFilters();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toEqual({ SearchText: 'elena', EventType: null, IdentityConfidence: null, Traffic: null, Channel: null });
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ type: 'Page View' }, 'popstate');
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)?.['Filters']).toMatchObject({ SearchText: '', EventType: 'Page View' });
    });

    it('persists the stream pause state', async () => {
        const stub = installUserSettings();
        const { component } = await render();
        component.ToggleStreamPause();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ IsPaused: true });
    });

    it('resizes with ArrowLeft (wider) / ArrowRight (narrower), clamps at the limits, and resets on double-click', async () => {
        const stub = installUserSettings();
        const { fixture, component } = await render();
        const handle = splitter(fixture);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + INSPECTOR_KEYBOARD_STEP_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX - INSPECTOR_KEYBOARD_STEP_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }));
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        handle.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        fixture.detectChanges();
        expect(handle.getAttribute('aria-valuenow')).toBe(String(MIN_INSPECTOR_WIDTH_PX));
        handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorWidthPx: DEFAULT_INSPECTOR_WIDTH_PX });
    });

    it('drags via window pointer listeners (left widens), clamps, persists on release and removes its listeners', async () => {
        const stub = installUserSettings();
        const add = vi.spyOn(window, 'addEventListener');
        const remove = vi.spyOn(window, 'removeEventListener');
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800));
        expect(component.IsResizingInspector).toBe(true);
        expect(add.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        window.dispatchEvent(pointer('pointermove', 760));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + 40);
        window.dispatchEvent(pointer('pointermove', 0));
        expect(component.InspectorWidthPx).toBe(MAX_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointer('pointermove', 2000));
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointer('pointerup', 2000));
        expect(component.IsResizingInspector).toBe(false);
        expect(remove.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        window.dispatchEvent(pointer('pointermove', 700)); // listener gone — no further change
        expect(component.InspectorWidthPx).toBe(MIN_INSPECTOR_WIDTH_PX);
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorWidthPx: MIN_INSPECTOR_WIDTH_PX });
    });

    it('ignores non-primary buttons and removes in-flight drag listeners on destroy, flushing the pending write', async () => {
        const stub = installUserSettings();
        const remove = vi.spyOn(window, 'removeEventListener');
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800, 2));
        expect(component.IsResizingInspector).toBe(false);
        splitter(fixture).dispatchEvent(pointer('pointerdown', 800));
        window.dispatchEvent(pointer('pointermove', 780));
        component.ToggleStreamPause();
        fixture.destroy();
        await Promise.resolve();
        expect(remove.mock.calls.map((c) => c[0])).toEqual(expect.arrayContaining(['pointermove', 'pointerup']));
        const width = component.InspectorWidthPx;
        window.dispatchEvent(pointer('pointermove', 100));
        expect(component.InspectorWidthPx).toBe(width);
        expect(savedPrefs(stub)).toMatchObject({ IsPaused: true });
    });

    it('collapses and expands the inspector from the toggle button (aria-expanded) and persists it', async () => {
        const stub = installUserSettings();
        const { fixture, component } = await render();
        const toggle = () => Query(fixture, '[data-testid="vs-inspector-toggle"]') as HTMLButtonElement;
        expect(toggle().getAttribute('aria-expanded')).toBe('true');
        toggle().click();
        fixture.detectChanges();
        expect(component.InspectorCollapsed).toBe(true);
        expect(toggle().getAttribute('aria-expanded')).toBe('false');
        expect(Query(fixture, '[data-testid="vs-inspector"]')).toBeNull();
        expect(Query(fixture, '[data-testid="vs-splitter"]')).toBeNull();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(savedPrefs(stub)).toMatchObject({ InspectorCollapsed: true });
        toggle().click();
        fixture.detectChanges();
        expect(Query(fixture, '[data-testid="vs-inspector"]')).not.toBeNull();
    });

    it('preserves saved layout when the tab synchronously replays a deep link (H1)', async () => {
        const stub = installUserSettings(saved({ InspectorWidthPx: 511, InspectorCollapsed: true, IsPaused: true }));
        const params = { traffic: 'Machine' };
        const nav = { ...createNavigationStub(), ObserveTabQueryParams: vi.fn(() => of(params)) };
        const { fixture, component } = await render(params, nav);
        expect(component.Filters.Traffic).toBe('Machine'); // the staged deep link was applied over the restored prefs
        expect(component.InspectorWidthPx).toBe(511);
        fixture.destroy();
        await FlushPendingUserJsonSetting(VISITORS_PREFS_KEY);
        expect(JSON.parse(stub.GetSetting(VISITORS_PREFS_KEY) ?? '{}')).toMatchObject({ InspectorWidthPx: 511, InspectorCollapsed: true, IsPaused: true });
    });

    it('selects ?visitor=<VisitorID> after load, and again when the param changes later (H2)', async () => {
        installUserSettings(saved({ InspectorCollapsed: true }));
        const { fixture, component } = await render({ visitor: MARCUS.toLowerCase() });
        expect(component.SelectedVisitorID).toBe(MARCUS);
        expect(component.InspectorCollapsed).toBe(false); // the navigation asked to show this visitor
        expect(Query(fixture, '[data-testid="vs-profile-name"]')?.textContent).toContain('Marcus Hale');
        const access = component as object as { OnQueryParamsChanged(p: Record<string, string>, s: 'popstate' | 'deeplink'): void };
        access.OnQueryParamsChanged({ visitor: ANON }, 'popstate');
        expect(component.SelectedVisitorID).toBe(ANON);
        expect(component.Filters.SearchText).toBe(''); // an opaque ID — never turned into a search
    });

    it('ignores a ?visitor= that matches no loaded visitor', async () => {
        installUserSettings();
        const { component } = await render({ visitor: 'VI000000-0000-4000-8000-0000000000FF' });
        expect(component.SelectedVisitorID).toBe(ELENA); // default: newest human event
    });

    it('keeps restored and typed search text when its own filter sync echoes back through the tab (M3)', async () => {
        installUserSettings(saved({ Filters: { SearchText: 'expose', Traffic: 'Human' } }));
        const nav = echoingNavigationStub();
        const { component } = await render({}, nav);
        expect(nav.UpdateTabQueryParams).toHaveBeenCalledWith('tab-1', { type: null, identity: null, traffic: 'Human', channel: null }, expect.anything());
        expect(component.Filters).toMatchObject({ SearchText: 'expose', Traffic: 'Human' });
        component.OnSearch('elena');
        component.OnFilterValuesChange({ Traffic: null, EventType: null, IdentityConfidence: 'Verified', Channel: null });
        expect(component.Filters).toMatchObject({ SearchText: 'elena', IdentityConfidence: 'Verified', Traffic: null });
        expect(component.FilteredRows.map((r) => r.EventID)).toEqual(['e1']);
        // External navigation is still a complete filter state.
        nav.Emit({ channel: 'Web' });
        expect(component.Filters).toMatchObject({ SearchText: '', IdentityConfidence: null, Channel: 'Web' });
        // Search text never reaches the URL.
        expect(JSON.stringify(nav.UpdateTabQueryParams.mock.calls)).not.toMatch(/expose|elena|"q"/);
    });

    it('gives each instance a unique inspector id and drops aria-controls while the inspector is collapsed (L3)', async () => {
        installUserSettings();
        const first = await render();
        const id = (f: typeof first.fixture) => (Query(f, '[data-testid="vs-inspector"]') as HTMLElement).id;
        const secondFixture = TestBed.createComponent(VisitorsResourceComponent); // a second instance, never initialized
        const secondID = secondFixture.componentInstance.InspectorElementId;
        secondFixture.destroy();
        expect(id(first.fixture)).toBe(first.component.InspectorElementId);
        expect(secondID).not.toBe(first.component.InspectorElementId);
        const toggle = Query(first.fixture, '[data-testid="vs-inspector-toggle"]') as HTMLButtonElement;
        expect(toggle.getAttribute('aria-controls')).toBe(id(first.fixture));
        expect(splitter(first.fixture).getAttribute('aria-controls')).toBe(id(first.fixture));
        toggle.click();
        first.fixture.detectChanges();
        expect(toggle.getAttribute('aria-controls')).toBeNull();
    });

    it('ends the drag on window blur and ignores moves from another pointer (L2)', async () => {
        installUserSettings();
        const { fixture, component } = await render();
        splitter(fixture).dispatchEvent(pointerWithId('pointerdown', 800, 7));
        window.dispatchEvent(pointerWithId('pointermove', 700, 9)); // a second pointer — ignored
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX);
        window.dispatchEvent(pointerWithId('pointermove', 780, 7));
        expect(component.InspectorWidthPx).toBe(DEFAULT_INSPECTOR_WIDTH_PX + 20);
        window.dispatchEvent(pointerWithId('pointerup', 780, 9)); // another pointer's release does not end this drag
        expect(component.IsResizingInspector).toBe(true);
        window.dispatchEvent(new Event('blur'));
        expect(component.IsResizingInspector).toBe(false);
    });
});

/** A pointer event carrying a `pointerId` (jsdom has no PointerEvent constructor). */
function pointerWithId(type: string, clientX: number, pointerId: number): PointerEvent {
    const event = pointer(type, clientX);
    Object.defineProperty(event, 'pointerId', { value: pointerId });
    return event;
}

/**
 * A navigation stub whose tab params live in a BehaviorSubject: `UpdateTabQueryParams` merges (null
 * removes) and re-emits, so the component receives the echo of its own URL writes like in Explorer.
 */
function echoingNavigationStub() {
    const params$ = new BehaviorSubject<Record<string, string>>({});
    const merge = (_tabId: string, update: Record<string, string | null>): void => {
        const next = { ...params$.value };
        for (const [key, value] of Object.entries(update)) {
            if (value == null) delete next[key];
            else next[key] = value;
        }
        params$.next(next);
    };
    return {
        ...createNavigationStub(),
        ObserveTabQueryParams: vi.fn(() => params$.asObservable()),
        UpdateTabQueryParams: vi.fn(merge),
        Emit: (next: Record<string, string>) => params$.next(next),
    };
}
