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
                case 'MJ: Visitors': return VISITORS;
                case 'MJ: Engagement Events': return options.events ?? EVENTS;
                case 'MJ: Pages': return PAGES;
                case 'MJ: Split Test Variants': return VARIANTS;
                case 'MJ: Users': return USERS;
                default: return [];
            }
        },
    });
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

    it('batches one bounded RunViews and renders KPIs plus the resolved stream', async () => {
        const queries: RunViewParams[] = [];
        const { fixture } = render(makeProvider({ queries }));
        await flushWidgetLoad(fixture);
        expect(queries.map(q => q.EntityName)).toEqual(ALL_ENTITIES);
        expect(queries[0].MaxRows).toBe(200);
        expect(queries[1]).toMatchObject({ OrderBy: 'OccurredAt DESC', MaxRows: 100, ResultType: 'simple' });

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
        expect(queries.map(q => q.EntityName)).toEqual(['MJ: Visitors']);
        expect(fixture.componentInstance.VisitorCount).toBe(3);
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
        expect(navSpy.SwitchToApp).toHaveBeenCalledWith('APP-WS', 'Visitors', { q: 'Ada Lovelace' });

        comp.Panel = { id: 'panel-1', title: 'Visitors', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        comp.NavigationRequested.subscribe(e => events.push(e));
        comp.OnOpenEvent(item);
        expect(events[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Web Studio', navItemName: 'Visitors' });
    });
});
