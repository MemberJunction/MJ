import { describe, expect, it, vi } from 'vitest';
import type { ComponentFixture } from '@angular/core/testing';
import type { EntityInfo, IMetadataProvider, RunViewParams } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import type { WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { BaseDashboardPart, DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import type { PageLookupRow, StreamEventRow, UserLookupRow, VariantLookupRow, VisitorRow } from '../visitors-view-model';
import {
    LoadWebStudioVisitorsWidget,
    WEB_STUDIO_VISITORS_WIDGET_CLASS,
    WebStudioVisitorsWidgetComponent,
} from './web-studio-visitors-widget.component';

type VisitorFixture = Pick<VisitorRow, 'ID' | 'VisitorKeyHash' | 'PrincipalEntity' | 'PrincipalRecordID' | 'IdentityConfidence' | 'TrackingConsentState' | 'LastSeenAt' | 'EnrichmentProfileObject'>;

const VISITORS: VisitorFixture[] = [
    { ID: 'V1', VisitorKeyHash: 'aaaaaaaaaaaaaaaa', PrincipalEntity: 'MJ: Users', PrincipalRecordID: 'U1', IdentityConfidence: 'Verified', TrackingConsentState: 'Granted', LastSeenAt: new Date('2026-12-15'), EnrichmentProfileObject: null },
    { ID: 'V2', VisitorKeyHash: 'bbbbbbbbbbbbbbbb', PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Anonymous', TrackingConsentState: 'Unknown', LastSeenAt: new Date('2026-12-14'), EnrichmentProfileObject: null },
    { ID: 'V3', VisitorKeyHash: 'cccccccccccccccc', PrincipalEntity: null, PrincipalRecordID: null, IdentityConfidence: 'Self Asserted', TrackingConsentState: 'Granted', LastSeenAt: new Date('2026-12-13'), EnrichmentProfileObject: null },
];

function event(id: string, visitorID: string | null, overrides: Partial<StreamEventRow> = {}): StreamEventRow {
    return {
        ID: id, VisitorID: visitorID, EventType: 'Page View', Channel: 'Web', SourceEntity: 'MJ: Pages', SourceRecordID: 'P1', SplitTestVariantID: null,
        IsMachineEvent: false, OccurredAt: new Date('2026-12-15T10:00:00Z'), PageURL: null, UTMSource: null, UTMCampaign: null, ...overrides,
    };
}

const EVENTS: StreamEventRow[] = [
    event('E1', 'V1', { SplitTestVariantID: 'SV1' }),
    event('E2', 'V2', { EventType: 'Form Submit', IsMachineEvent: true }),
    event('E3', 'V3'),
    event('E4', null, { SourceEntity: null, SourceRecordID: null, PageURL: 'https://example.com/pricing?x=1' }),
];
const PAGES: PageLookupRow[] = [{ ID: 'P1', Name: 'Spring Launch', Slug: 'spring-launch', ParentPageID: null }];
const VARIANTS: VariantLookupRow[] = [{ ID: 'SV1', VariantKey: 'B', Name: 'Variant B' }];
const USERS: Pick<UserLookupRow, 'ID' | 'Name'>[] = [{ ID: 'U1', Name: 'Ada Lovelace' }];

type Row = VisitorFixture | StreamEventRow | PageLookupRow | VariantLookupRow | Pick<UserLookupRow, 'ID' | 'Name'>;

const ALL_ENTITIES = ['MJ: Visitors', 'MJ: Engagement Events', 'MJ: Pages', 'MJ: Split Test Variants', 'MJ: Users'];

async function flushWidgetLoad(fixture: ComponentFixture<WebStudioVisitorsWidgetComponent>): Promise<void> {
    await Promise.resolve();
    for (let i = 0; i < 6; i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges(false);
}

function makeProvider(options: { entityNames?: string[]; events?: StreamEventRow[]; fail?: boolean; queries?: RunViewParams[] } = {}): IMetadataProvider {
    const entities: Array<Partial<EntityInfo>> = (options.entityNames ?? ALL_ENTITIES).map(Name => ({ Name, Fields: [] }));
    return CreateFakeProvider<Row>({
        entities,
        entityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo | undefined,
        runViewResults: (params: RunViewParams): Row[] => {
            options.queries?.push(params);
            if (options.fail) throw new Error('Visitor query exploded');
            switch (params.EntityName) {
                case 'MJ: Visitors': return visitorRows(params);
                case 'MJ: Engagement Events': return options.events ?? EVENTS;
                case 'MJ: Pages': return PAGES;
                case 'MJ: Split Test Variants': return VARIANTS;
                case 'MJ: Users': return USERS;
                default: return [];
            }
        },
    });
}

/** A query's `ExtraFilter` as plain text ('' when absent or platform-specific). */
function filterOf(params: RunViewParams): string {
    return typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
}

/** Visitors a query asks for: an `ID IN (...)` lookup, the identified count, or every visitor. */
function visitorRows(params: RunViewParams): VisitorFixture[] {
    const filter = filterOf(params);
    if (filter.startsWith('ID IN')) return VISITORS.filter(v => filter.includes(`'${v.ID}'`));
    if (filter.includes("IdentityConfidence <> 'Anonymous'")) return VISITORS.filter(v => v.IdentityConfidence !== 'Anonymous');
    return VISITORS;
}

function makeHostProps(overrides: Partial<WidgetHostProps> = {}): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'home',
        placementId: 'web-studio-visitors',
        sizeClass: 'md',
        hostContext: { userId: 'test-user-id' },
        userSettings: {},
        onOpenRecord: vi.fn(),
        onInvokeAction: vi.fn(async () => ({ success: true })),
        onNotify: vi.fn(),
        onSaveUserSettings: vi.fn(),
        ...overrides,
    };
}

function render(provider: IMetadataProvider, setup?: (c: WebStudioVisitorsWidgetComponent) => void) {
    const navSpy = { SwitchToApp: vi.fn(async () => undefined), OpenEntityRecord: vi.fn() };
    const appManagerSpy = { GetAppByName: vi.fn((name: string) => (name === 'Web Studio' ? { ID: 'APP-WS', Name: name } : undefined)) };
    const fixture = RenderComponentFixture(WebStudioVisitorsWidgetComponent, {
        imports: [WebStudioVisitorsWidgetComponent],
        providers: [
            { provide: NavigationService, useValue: navSpy },
            { provide: ApplicationManager, useValue: appManagerSpy },
        ],
        setup: (instance) => {
            instance.Provider = provider;
            setup?.(instance);
        },
    });
    return { fixture, navSpy, appManagerSpy };
}

describe('WebStudioVisitorsWidgetComponent', () => {
    it('registers under BaseDashboardPart and publishes discovery metadata', () => {
        LoadWebStudioVisitorsWidget();
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, WEB_STUDIO_VISITORS_WIDGET_CLASS);
        expect(reg?.SubClass).toBe(WebStudioVisitorsWidgetComponent);
        const meta = WebStudioVisitorsWidgetComponent.WidgetDiscoveryMetadata;
        expect(meta.CompiledWidgetClassName).toBe('WebStudioVisitorsWidget');
        expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect((meta.Properties ?? []).map(p => p.name)).toEqual(['maxEvents']);
    });

    it('counts globally, loads the newest maxEvents events, and resolves exactly their visitors', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ queries }));
        await flushWidgetLoad(fixture);
        expect(queries.map(q => q.EntityName)).toEqual(['MJ: Visitors', 'MJ: Visitors', 'MJ: Engagement Events', 'MJ: Pages', 'MJ: Split Test Variants', 'MJ: Users', 'MJ: Visitors']);
        expect(queries[0]).toMatchObject({ ResultType: 'count_only' });
        expect(queries[0].ExtraFilter).toBeUndefined();
        expect(queries[1]).toMatchObject({ ResultType: 'count_only', ExtraFilter: "IdentityConfidence <> 'Anonymous'" });
        expect(queries[2]).toMatchObject({ OrderBy: 'OccurredAt DESC', MaxRows: 5, ResultType: 'simple' });
        expect(queries[6]).toMatchObject({ ExtraFilter: "ID IN ('V1', 'V2', 'V3')", ResultType: 'entity_object' });

        const comp = fixture.componentInstance;
        expect(comp.VisitorCount).toBe(3);
        expect(comp.IdentifiedCount).toBe(2);
        expect(comp.EventCount).toBe(4);
        expect(QueryAll(fixture, 'mj-stat-tile.wsv-kpi-tile')).toHaveLength(3);
        expect(QueryAll(fixture, 'mj-row.wsv-row')).toHaveLength(4);
        expect(comp.Stream[0]).toMatchObject({ VisitorName: 'Ada Lovelace', Identity: 'Verified', IdentityTone: 'success', Location: '/spring-launch · variant B', Traffic: 'Human' });
        expect(comp.Stream[1]).toMatchObject({ EventType: 'Form Submit', Traffic: 'Machine', Identity: 'Anonymous' });
        expect(comp.Stream[3]).toMatchObject({ VisitorName: 'Unknown visitor', Location: '/pricing' });
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('Ada Lovelace');
        expect(text).toContain('Machine');
        expect(text).toContain('Verified');
    });

    it('loads visitors alone when the optional entities are absent', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ entityNames: ['MJ: Visitors'], queries }));
        await flushWidgetLoad(fixture);
        expect(queries.map(q => q.EntityName)).toEqual(['MJ: Visitors', 'MJ: Visitors']);
        expect(fixture.componentInstance.VisitorCount).toBe(3);
        expect(fixture.componentInstance.IdentifiedCount).toBe(2);
        expect(fixture.componentInstance.EventCount).toBe(0);
        expect(fixture.nativeElement.textContent).toContain('No engagement events yet.');
    });

    it('does nothing when MJ: Visitors is absent', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ entityNames: [], queries }));
        await flushWidgetLoad(fixture);
        expect(queries).toEqual([]);
        expect(fixture.componentInstance.Stream).toEqual([]);
    });

    it('shows the error state when the batch fails', async () => {
        const { fixture } = render(makeProvider({ fail: true }));
        await flushWidgetLoad(fixture);
        expect(fixture.componentInstance.ErrorMessage).toContain('Visitor query exploded');
        expect(QueryAll(fixture, 'mj-card.wsv-error')).toHaveLength(1);
    });

    it('resolves maxEvents from user settings, then panel props, then the input', async () => {
        const { fixture } = render(makeProvider(), c => (c.MaxEvents = 2));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.Stream).toHaveLength(2);
        comp.Panel = { id: 'p', title: 'Visitors', partTypeId: '', config: { type: 'Component', props: { maxEvents: 3 } } };
        expect(comp.EffectiveMaxEvents).toBe(3);
        comp.WidgetHostProps = makeHostProps({ userSettings: { maxEvents: 7 } });
        expect(comp.EffectiveMaxEvents).toBe(7);
    });

    it('navigates through the panel, the widget host, then Explorer navigation', async () => {
        const { fixture, navSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        const item = comp.Stream[0];

        const hostProps = makeHostProps();
        comp.WidgetHostProps = hostProps;
        comp.OnOpenEvent(item);
        expect(hostProps.onOpenRecord).toHaveBeenCalledWith({ entityName: 'MJ: Visitors', primaryKey: [{ fieldName: 'ID', value: 'V1' }], openMode: 'default' });

        comp.WidgetHostProps = null;
        comp.OnOpenEvent(item);
        expect(navSpy.SwitchToApp).toHaveBeenCalledWith('APP-WS', 'Visitors', { visitor: 'V1' });

        comp.Panel = { id: 'panel-1', title: 'Visitors', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        comp.NavigationRequested.subscribe(e => events.push(e));
        comp.OnOpenEvent(item);
        expect(events[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Web Studio', navItemName: 'Visitors' });
    });
    it('keeps visitor display names out of navigation parameters', async () => {
        const { fixture, navSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);

        const component = fixture.componentInstance;
        const item = component.Stream[0];
        component.OnOpenEvent(item);

        expect(JSON.stringify(navSpy.SwitchToApp.mock.calls)).not.toContain(item.VisitorName);
        expect(navSpy.SwitchToApp).toHaveBeenLastCalledWith('APP-WS', 'Visitors', { visitor: 'V1' });

        // A row with no visitor opens Visitors with any earlier visitor target cleared — never a `q`.
        const anonymous = component.Stream[3];
        expect(anonymous.VisitorID).toBeNull();
        component.OnOpenEvent(anonymous);
        expect(navSpy.SwitchToApp).toHaveBeenLastCalledWith('APP-WS', 'Visitors', { visitor: null });

        component.Panel = { id: 'panel-1', title: 'Visitors', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        component.NavigationRequested.subscribe(e => events.push(e));
        component.OnOpenEvent(item);
        expect(JSON.stringify(events[0].request)).not.toContain(item.VisitorName);
        expect(events[0].request).toMatchObject({ queryParams: { visitor: 'V1' } });
    });

    it('resolves only the visitors referenced by the displayed events', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ queries }), c => (c.MaxEvents = 2));
        await flushWidgetLoad(fixture);
        const lookup = queries.find(q => filterOf(q).startsWith('ID IN'));
        expect(lookup?.ExtraFilter).toBe("ID IN ('V1', 'V2')");
        expect(fixture.componentInstance.Stream.map(r => r.Identity)).toEqual(['Verified', 'Anonymous']);
        // KPIs stay global (count_only), independent of how many events are displayed.
        expect(fixture.componentInstance.VisitorCount).toBe(3);
        expect(fixture.componentInstance.IdentifiedCount).toBe(2);
    });

    it('skips the visitor lookup when no displayed event has a visitor', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ queries, events: [event('E9', null)] }));
        await flushWidgetLoad(fixture);
        expect(queries.some(q => filterOf(q).startsWith('ID IN'))).toBe(false);
        expect(fixture.componentInstance.Stream[0].VisitorName).toBe('Unknown visitor');
    });
});
