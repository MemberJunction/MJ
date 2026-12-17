import { describe, expect, it, vi } from 'vitest';
import type { ComponentFixture } from '@angular/core/testing';
import type { EntityInfo, IMetadataProvider, RunViewParams } from '@memberjunction/core';
import type { RunViewResult } from '@memberjunction/core';
import type { MJPageEntity } from '@memberjunction/core-entities';
import { MJGlobal } from '@memberjunction/global';
import type { WidgetHostProps } from '@memberjunction/interactive-component-types';
import { ApplicationManager } from '@memberjunction/ng-base-application';
import { BaseDashboardPart, DashboardNavRequestEvent } from '@memberjunction/ng-dashboard-viewer';
import { NavigationService } from '@memberjunction/ng-shared';
import { CreateFakeProvider, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import {
    LoadWebStudioPagesWidget,
    WEB_STUDIO_PAGES_WIDGET_CLASS,
    WebStudioPagesWidgetComponent,
} from './web-studio-pages-widget.component';

interface PageRow {
    ID: string;
    Name: string;
    Slug: string;
    Status: MJPageEntity['Status'];
    __mj_UpdatedAt: Date;
}

const PAGES: PageRow[] = [
    { ID: 'P1', Name: 'Spring Launch', Slug: 'spring-launch', Status: 'Published', __mj_UpdatedAt: new Date('2026-12-10') },
    { ID: 'P2', Name: 'Pricing', Slug: 'pricing', Status: 'Draft', __mj_UpdatedAt: new Date('2026-12-09') },
    { ID: 'P3', Name: 'Webinar', Slug: 'webinar', Status: 'Paused', __mj_UpdatedAt: new Date('2026-12-08') },
    { ID: 'P4', Name: 'Careers', Slug: 'careers', Status: 'Published', __mj_UpdatedAt: new Date('2026-12-07') },
];

async function flushWidgetLoad(fixture: ComponentFixture<WebStudioPagesWidgetComponent>): Promise<void> {
    await Promise.resolve();
    for (let i = 0; i < 6; i++) {
        await new Promise<void>(resolve => setTimeout(resolve, 0));
    }
    fixture.detectChanges(false);
}

function makeProvider(options: { rows?: PageRow[]; hasEntity?: boolean; fail?: boolean; onQuery?: () => void } = {}): IMetadataProvider {
    const entities: Array<Partial<EntityInfo>> = options.hasEntity === false ? [] : [{ Name: 'MJ: Pages', Fields: [] }];
    return CreateFakeProvider<PageRow>({
        entities,
        entityByName: (name: string) => entities.find(e => e.Name === name) as EntityInfo | undefined,
        runViewResults: (params: RunViewParams): PageRow[] => {
            options.onQuery?.();
            if (options.fail) throw new Error('Pages query exploded');
            return params.EntityName === 'MJ: Pages' ? (options.rows ?? PAGES) : [];
        },
    });
}

function makeHostProps(overrides: Partial<WidgetHostProps> = {}): WidgetHostProps {
    return {
        componentRole: 'widget',
        surface: 'home',
        placementId: 'web-studio-pages',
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

function render(provider: IMetadataProvider, setup?: (c: WebStudioPagesWidgetComponent) => void) {
    const navSpy = { SwitchToApp: vi.fn(async () => undefined), OpenEntityRecord: vi.fn() };
    const appManagerSpy = { GetAppByName: vi.fn((name: string) => (name === 'Web Studio' ? { ID: 'APP-WS', Name: name } : undefined)) };
    const fixture = RenderComponentFixture(WebStudioPagesWidgetComponent, {
        imports: [WebStudioPagesWidgetComponent],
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

describe('WebStudioPagesWidgetComponent', () => {
    it('registers under BaseDashboardPart and publishes discovery metadata', () => {
        LoadWebStudioPagesWidget();
        const reg = MJGlobal.Instance.ClassFactory.GetRegistration(BaseDashboardPart, WEB_STUDIO_PAGES_WIDGET_CLASS);
        expect(reg?.SubClass).toBe(WebStudioPagesWidgetComponent);
        const meta = WebStudioPagesWidgetComponent.WidgetDiscoveryMetadata;
        expect(meta.CompiledWidgetClassName).toBe('WebStudioPagesWidget');
        expect(meta.Kind).toBe('compiled-angular');
        expect(meta.SupportedSurfaces).toEqual(['home', 'dashboard']);
        expect(meta.DefaultColSpan).toBe(6);
        expect(meta.Category).toBe('Web Studio');
        expect((meta.Properties ?? []).map(p => p.name)).toEqual(['maxPages']);
    });

    it('renders Published / Draft / Paused tiles and the recent page rows with status badges', async () => {
        const { fixture } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.PublishedCount).toBe(2);
        expect(comp.DraftCount).toBe(1);
        expect(comp.PausedCount).toBe(1);
        expect(QueryAll(fixture, 'mj-stat-tile.wsp-kpi-tile')).toHaveLength(3);
        expect(QueryAll(fixture, 'mj-row.wsp-row')).toHaveLength(4);
        const text = fixture.nativeElement.textContent as string;
        expect(text).toContain('Spring Launch');
        expect(text).toContain('/spring-launch');
        expect(text).toContain('Paused');
        expect(comp.RecentPages[0].Tone).toBe('success');
        expect(comp.RecentPages[2].Tone).toBe('warning');
    });

    it('shows the empty state when there are no pages', async () => {
        const { fixture } = render(makeProvider({ rows: [] }));
        await flushWidgetLoad(fixture);
        expect(QueryAll(fixture, 'mj-row.wsp-row')).toHaveLength(0);
        expect(fixture.nativeElement.textContent).toContain('No Web Studio pages yet.');
    });

    it('shows the error state when the query fails', async () => {
        const { fixture } = render(makeProvider({ fail: true }));
        await flushWidgetLoad(fixture);
        expect(fixture.componentInstance.ErrorMessage).toContain('Pages query exploded');
        expect(QueryAll(fixture, 'mj-card.wsp-error')).toHaveLength(1);
    });

    it('skips the query when MJ: Pages is absent from metadata', async () => {
        const onQuery = vi.fn();
        const { fixture } = render(makeProvider({ hasEntity: false, onQuery }));
        await flushWidgetLoad(fixture);
        expect(onQuery).not.toHaveBeenCalled();
        expect(fixture.componentInstance.RecentPages).toEqual([]);
        expect(fixture.componentInstance.ErrorMessage).toBeNull();
    });

    it('resolves maxPages from user settings, then panel props, then the input', async () => {
        const { fixture } = render(makeProvider(), c => (c.MaxPages = 3));
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        expect(comp.EffectiveMaxPages).toBe(3);
        expect(comp.RecentPages).toHaveLength(3);
        comp.Panel = { id: 'p', title: 'Pages', partTypeId: '', config: { type: 'Component', props: { maxPages: 2 } } };
        expect(comp.EffectiveMaxPages).toBe(2);
        comp.WidgetHostProps = makeHostProps({ userSettings: { maxPages: 1 } });
        expect(comp.EffectiveMaxPages).toBe(1);
        comp.WidgetHostProps = makeHostProps({ userSettings: { maxPages: 0 } });
        expect(comp.EffectiveMaxPages).toBe(2);
    });

    it('opens Web Studio / Pages through the dashboard viewer when hosted in a panel', async () => {
        const { fixture, navSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        comp.Panel = { id: 'panel-1', title: 'Pages', partTypeId: '', config: { type: 'Component' } };
        const events: DashboardNavRequestEvent[] = [];
        comp.NavigationRequested.subscribe(e => events.push(e));
        comp.OnOpenPage(comp.RecentPages[0]);
        expect(events).toHaveLength(1);
        // The string-only OpenNavItem contract carries the stale-variant removal as an empty value.
        expect(events[0].request).toMatchObject({ type: 'OpenNavItem', appName: 'Web Studio', navItemName: 'Pages', queryParams: { page: 'P1', panel: 'compose', variant: '' } });
        expect(navSpy.SwitchToApp).not.toHaveBeenCalled();
    });

    it('falls back to the widget host record opener, then Explorer navigation', async () => {
        const { fixture, navSpy, appManagerSpy } = render(makeProvider());
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        const hostProps = makeHostProps();
        comp.WidgetHostProps = hostProps;
        comp.OnOpenPage(comp.RecentPages[1]);
        expect(hostProps.onOpenRecord).toHaveBeenCalledWith({ entityName: 'MJ: Pages', primaryKey: [{ fieldName: 'ID', value: 'P2' }], openMode: 'default' });

        comp.WidgetHostProps = null;
        comp.OnOpenPage(comp.RecentPages[1]);
        expect(appManagerSpy.GetAppByName).toHaveBeenCalledWith('Web Studio');
        expect(navSpy.SwitchToApp).toHaveBeenCalledWith('APP-WS', 'Pages', { page: 'P2', panel: 'compose', variant: null });

        appManagerSpy.GetAppByName.mockReturnValue(undefined);
        comp.OnOpenPage(comp.RecentPages[1]);
        expect(navSpy.OpenEntityRecord).toHaveBeenCalledTimes(1);
        expect(navSpy.OpenEntityRecord.mock.calls[0][0]).toBe('MJ: Pages');
    });
    it('runs ONE load when the dashboard renderer sets Panel before ngOnInit', async () => {
        let queries = 0;
        const panel = { id: 'panel-1', title: 'Pages', partTypeId: '', config: { type: 'Component' as const } };
        const { fixture } = render(makeProvider({ onQuery: () => queries++ }), c => {
            // ComponentPartComponent assigns Panel (→ onPanelChanged) before Angular runs ngOnInit.
            c.Panel = panel;
            c.Panel = { ...panel, title: 'Pages (renamed)' };
        });
        await flushWidgetLoad(fixture);
        expect(queries).toBe(1);
        expect(fixture.componentInstance.RecentPages).toHaveLength(4);
    });

    it('never shows a superseded response, nor touches state after destroy', async () => {
        const pending: Array<(rows: PageRow[]) => void> = [];
        const provider = makeProvider();
        const deferred = provider as IMetadataProvider & { RunView: (p: RunViewParams) => Promise<RunViewResult> };
        deferred.RunView = () =>
            new Promise<RunViewResult>(resolve => pending.push(rows => resolve({ Success: true, Results: rows, RowCount: rows.length, TotalRowCount: rows.length } as RunViewResult)));
        const { fixture } = render(provider);
        await flushWidgetLoad(fixture);
        const comp = fixture.componentInstance;
        void comp.loadContent(); // a second, newer load while the first is in flight
        expect(pending).toHaveLength(2);

        pending[1]([PAGES[0]]); // newest resolves first
        await flushWidgetLoad(fixture);
        pending[0](PAGES); // the stale response lands last
        await flushWidgetLoad(fixture);
        expect(comp.RecentPages.map(p => p.ID)).toEqual(['P1']);
        expect(comp.IsLoading).toBe(false);

        void comp.loadContent();
        fixture.destroy();
        pending[2](PAGES);
        await new Promise<void>(resolve => setTimeout(resolve, 0));
        expect(comp.RecentPages.map(p => p.ID)).toEqual(['P1']);
    });
});
