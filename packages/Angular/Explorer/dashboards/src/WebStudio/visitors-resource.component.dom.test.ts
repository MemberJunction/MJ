import { ComponentFixture } from '@angular/core/testing';
import { EMPTY } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunViewParams } from '@memberjunction/core';
import { ResourceData } from '@memberjunction/core-entities';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { WebStudioDashboardsModule } from '../web-studio-dashboards.module';
import type { PageLookupRow, StreamEventRow, UserLookupRow, VariantLookupRow, VisitorRow } from './visitors-view-model';
import { VisitorsResourceComponent } from './visitors-resource.component';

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
        ObserveTabQueryParams: vi.fn(() => EMPTY),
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

async function render(queryParams: Record<string, string> = {}) {
    const nav = createNavigationStub();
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
