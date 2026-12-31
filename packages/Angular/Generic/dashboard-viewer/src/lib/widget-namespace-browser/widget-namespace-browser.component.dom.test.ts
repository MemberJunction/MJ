import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { EntitySearchResult, IMetadataProvider, SearchEntityParams } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import type { WidgetDiscoveryMetadata } from '@memberjunction/dashboards-core';
import {
    Capture,
    Click,
    CreateFakeProvider,
    Query,
    QueryAll,
    RenderComponentFixture,
    Text,
    TypeInto,
} from '@memberjunction/ng-test-utils';
import {
    WIDGET_BROWSER_GROUP_BY_SETTING_KEY,
    WIDGET_BROWSER_PINNED_SETTING_KEY,
    WIDGET_BROWSER_RECENT_SETTING_KEY,
    WidgetNamespaceBrowserComponent,
} from './widget-namespace-browser.component';
import type { WidgetBrowserDataViewItem } from '../models/widget-namespace-tree';

const ORDERS_APP_ID = 'AAAA1111-0000-0000-0000-000000000001';
const HOME_APP_ID = 'AAAA1111-0000-0000-0000-000000000002';

const SAMPLE_WIDGETS: WidgetDiscoveryMetadata[] = [
    {
        ComponentID: 'C1000000-0000-0000-0000-000000000001',
        WidgetId: 'HomePinnedShortcutsWidget',
        Name: 'HomePinnedShortcutsWidget',
        Namespace: 'MJ/Home',
        Version: '1.0.0',
        Title: 'Pinned Shortcuts',
        Description: 'Pinned dashboards, views, and quick shortcuts.',
        Icon: 'fa-solid fa-thumbtack',
        Kind: 'compiled-angular',
        CompiledWidgetClassName: 'HomePinnedShortcutsWidget',
        SupportedSurfaces: ['home', 'dashboard'],
        DefaultColSpan: 6,
        DefaultRowSpan: 2,
        ApplicationID: HOME_APP_ID,
        ApplicationName: 'Home',
        ApplicationIcon: 'fa-solid fa-house',
        Category: 'Workspace',
    },
    {
        ComponentID: 'C1000000-0000-0000-0000-000000000002',
        WidgetId: 'OrdersRevenuePipeline',
        Name: 'OrdersRevenuePipeline',
        Namespace: 'Orders/Widgets',
        Version: '1.0.0',
        Title: 'Orders Pipeline',
        Description: 'Tracks open opportunities and forecasted order revenue.',
        Icon: 'fa-solid fa-cart-shopping',
        Kind: 'compiled-angular',
        CompiledWidgetClassName: 'OrdersRevenuePipeline',
        SupportedSurfaces: ['dashboard'],
        DefaultColSpan: 8,
        DefaultRowSpan: 2,
        ApplicationID: ORDERS_APP_ID,
        ApplicationName: 'Orders',
        ApplicationIcon: 'fa-solid fa-cart-shopping',
        ApplicationColor: '#0076B6',
        Category: 'Sales',
    },
    {
        ComponentID: 'C1000000-0000-0000-0000-000000000003',
        WidgetId: 'analytics/charts/RevenueTrend',
        Name: 'RevenueTrend',
        Namespace: 'analytics/charts',
        Version: '1.0.0',
        Title: 'Revenue Trend Chart',
        Description: '**Monthly** recurring revenue breakdown',
        Icon: 'fa-solid fa-chart-line',
        Kind: 'runtime-spec',
        Language: 'tsx',
        SupportedSurfaces: ['dashboard', 'home', 'companion'],
        DefaultColSpan: 4,
        DefaultRowSpan: 2,
        ApplicationID: null,
        ApplicationName: null,
        Category: null,
    },
];

const SAMPLE_DATA_VIEWS: WidgetBrowserDataViewItem[] = [
    {
        PartTypeName: 'View',
        Key: 'builtin:view',
        Title: 'Entity View',
        Description: 'Display a saved entity view.',
        Icon: 'fa-solid fa-table',
        Category: 'Data',
        AppKey: '__data_views__',
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
    {
        PartTypeName: 'Query',
        Key: 'builtin:query',
        Title: 'Saved Query',
        Description: 'Run a saved SQL query.',
        Icon: 'fa-solid fa-database',
        Category: 'Data',
        AppKey: '__data_views__',
        AppLabel: 'Data & Views',
        AppIcon: 'fa-solid fa-table-columns',
    },
];

function createMockProvider(
    searchHandler?: (params: SearchEntityParams) => Promise<EntitySearchResult[]>,
): IMetadataProvider {
    const provider = CreateFakeProvider();
    Object.defineProperty(provider, 'Applications', {
        value: [
            { ID: ORDERS_APP_ID, Name: 'Orders', Icon: 'fa-solid fa-cart-shopping', Color: '#0076B6', Description: 'Order fulfillment and billing' },
            { ID: HOME_APP_ID, Name: 'Home', Icon: 'fa-solid fa-house', Color: '#00A3E0', Description: 'Personal workspace' },
        ],
        configurable: true,
    });
    Object.assign(provider, { GetEntityObject: vi.fn() });
    if (searchHandler) {
        Object.assign(provider, { SearchEntity: vi.fn(searchHandler) });
    }
    return provider;
}

describe('WidgetNamespaceBrowserComponent (DOM)', () => {
    let settingsMap: Record<string, string>;
    let setSettingDebouncedSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        settingsMap = {};
        const uiEngine = UserInfoEngine.Instance;
        vi.spyOn(uiEngine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(uiEngine, 'GetSetting').mockImplementation((key: string) => settingsMap[key]);
        setSettingDebouncedSpy = vi.spyOn(uiEngine, 'SetSettingDebounced').mockImplementation((key: string, value: string) => {
            settingsMap[key] = value;
        });
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('renders Option A desktop dialog with namespace tree sidebar, breadcrumbs, inspector, and persists By Namespace <-> By App via UserInfoEngine (zero localStorage)', async () => {
        const localStorageSetSpy = vi.spyOn(Storage.prototype, 'setItem');
        const provider = createMockProvider();

        const fixture = RenderComponentFixture(WidgetNamespaceBrowserComponent, {
            imports: [WidgetNamespaceBrowserComponent],
            inputs: {
                Mode: 'dialog',
                Provider: provider,
                Widgets: SAMPLE_WIDGETS,
                DataViews: SAMPLE_DATA_VIEWS,
                ForceCompact: false,
            },
        });
        fixture.detectChanges();
        await Promise.resolve();
        fixture.detectChanges();

        // Accessible dialog + tree roles
        expect(Query(fixture, '[role="dialog"]')?.getAttribute('aria-label')).toBe('Part Gallery');
        expect(Query(fixture, '[role="tree"]')).not.toBeNull();
        expect(Query(fixture, '[data-testid="wnb-inspector-pane"]')).not.toBeNull();
        expect(Text(fixture, '[data-testid="wnb-count-badge"]')).toContain('5 available');

        // Tree has Data & Views, MJ, Analytics, Orders roots with MJ: Applications hover title
        const ordersTreeItem = Query(fixture, '[role="treeitem"][data-node-key="orders"]');
        expect(ordersTreeItem).not.toBeNull();
        expect(ordersTreeItem?.getAttribute('title')).toBe('Order fulfillment and billing');

        // Select Analytics node -> breadcrumbs update & only Revenue Trend Chart displays
        Click(fixture, '[role="treeitem"][data-node-key="analytics"]');
        fixture.detectChanges();
        expect(Text(fixture, '[data-testid="wnb-breadcrumbs"]')).toContain('Analytics');
        const cards = QueryAll(fixture, 'article.wnb-card');
        expect(cards).toHaveLength(1);
        expect(cards[0].getAttribute('data-widget-id')).toBe('analytics/charts/RevenueTrend');
        // Markdown stripped cleanly
        expect(cards[0].textContent).toContain('Monthly recurring revenue breakdown');
        expect(cards[0].textContent).not.toContain('**Monthly**');

        // Inspector shows selected widget metadata & 12-col footprint preview
        const inspector = Query(fixture, '[data-testid="wnb-inspector-pane"]');
        expect(inspector?.textContent).toContain('Revenue Trend Chart');
        expect(inspector?.textContent).toContain('analytics/charts');
        expect(inspector?.textContent).toContain('4 / 12 cols');
        expect(QueryAll(fixture, '.wnb-span-cell.is-on')).toHaveLength(4);

        // Toggle By Namespace -> By App persists via UserInfoEngine (NOT localStorage)
        Click(fixture, 'button[data-groupby="app"]');
        fixture.detectChanges();
        expect(settingsMap[WIDGET_BROWSER_GROUP_BY_SETTING_KEY]).toBe('app');
        expect(setSettingDebouncedSpy).toHaveBeenCalled();
        expect(localStorageSetSpy).not.toHaveBeenCalled();

        // Clicking Add emits WidgetAdded
        const added = Capture(fixture.componentInstance.WidgetAdded);
        Click(fixture, 'article.wnb-card[data-widget-id="OrdersRevenuePipeline"] button.wnb-add-btn');
        expect(added).toHaveLength(1);
        expect(added[0].WidgetId).toBe('OrdersRevenuePipeline');
    });

    it('collapses cleanly to Option B compact root pills & sub-namespace drill-down strip below 640px', async () => {
        const provider = createMockProvider();
        const fixture = RenderComponentFixture(WidgetNamespaceBrowserComponent, {
            imports: [WidgetNamespaceBrowserComponent],
            inputs: {
                Mode: 'dialog',
                Provider: provider,
                Widgets: SAMPLE_WIDGETS,
                DataViews: SAMPLE_DATA_VIEWS,
                ForceCompact: true,
            },
        });
        fixture.detectChanges();

        expect(Query(fixture, '[data-testid="wnb-tree-pane"]')).toBeNull();
        expect(Query(fixture, '[data-testid="wnb-inspector-pane"]')).toBeNull();
        expect(Query(fixture, '[data-testid="wnb-compact-nav"]')).not.toBeNull();

        // Click Analytics root pill -> shows drill-down strip with Charts sub-pill
        Click(fixture, '.wnb-root-pill[data-node-key="analytics"]');
        fixture.detectChanges();
        const drillStrip = Query(fixture, '[data-testid="wnb-drill-strip"]');
        expect(drillStrip).not.toBeNull();
        expect(drillStrip?.textContent).toContain('Charts');

        // Drill into Charts sub-pill -> updates breadcrumbs & card list
        Click(fixture, '.wnb-sub-pill[data-node-key="analytics/charts"]');
        fixture.detectChanges();
        expect(Text(fixture, '[data-testid="wnb-breadcrumbs"]')).toContain('Charts');
        expect(QueryAll(fixture, 'article.wnb-card')).toHaveLength(1);
    });

    it('executes debounced hybrid semantic search via Provider.SearchEntity with instant lexical fallback and Escape closes dialog', async () => {
        vi.useFakeTimers();
        const searchSpy = vi.fn(async (_params: SearchEntityParams): Promise<EntitySearchResult[]> => [
            {
                entityRecordDocumentId: 'erd-orders',
                recordId: 'c1000000-0000-0000-0000-000000000002', // lowercase UUID matching OrdersRevenuePipeline
                score: 0.025,
                matchType: 'semantic',
                components: { semantic: 0.81 },
            },
            {
                entityRecordDocumentId: 'erd-unauthorized',
                recordId: '99999999-9999-9999-9999-999999999999', // must be excluded by intersection
                score: 0.05,
                matchType: 'hybrid',
                components: { lexical: 0.9, semantic: 0.9 },
            },
        ]);
        const provider = createMockProvider(searchSpy);

        const fixture = RenderComponentFixture(WidgetNamespaceBrowserComponent, {
            imports: [WidgetNamespaceBrowserComponent],
            inputs: {
                Mode: 'dialog',
                Provider: provider,
                Widgets: SAMPLE_WIDGETS,
                DataViews: SAMPLE_DATA_VIEWS,
                ForceCompact: false,
            },
        });
        fixture.detectChanges();

        // Type natural-language intent query with 0 local lexical hits
        TypeInto(fixture, 'input.wnb-search-input', 'deals closing this month');
        fixture.detectChanges();
        expect(QueryAll(fixture, 'article.wnb-card')).toHaveLength(0);

        // Advance past debounce timer -> SearchEntity fires and surfaces semantic match
        await vi.advanceTimersByTimeAsync(250);
        fixture.detectChanges();

        expect(searchSpy).toHaveBeenCalledTimes(1);
        const cards = QueryAll(fixture, 'article.wnb-card');
        expect(cards).toHaveLength(1);
        expect(cards[0].getAttribute('data-widget-id')).toBe('OrdersRevenuePipeline');
        expect(cards[0].textContent).toContain('Semantic');

        // Pressing Escape emits CloseRequested
        const closed = Capture(fixture.componentInstance.CloseRequested);
        fixture.nativeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        expect(closed).toHaveLength(1);
    });

    it('supports Dashboard Studio palette mode with click-to-add, drag payload, and Pinned & Recent persistence via UserInfoEngine', async () => {
        const provider = createMockProvider();
        const fixture = RenderComponentFixture(WidgetNamespaceBrowserComponent, {
            imports: [WidgetNamespaceBrowserComponent],
            inputs: {
                Mode: 'palette',
                Title: 'Parts Palette',
                Provider: provider,
                Widgets: SAMPLE_WIDGETS,
                DataViews: SAMPLE_DATA_VIEWS,
                EnableDrag: true,
            },
        });
        fixture.detectChanges();
        await Promise.resolve();
        fixture.detectChanges();

        expect(Query(fixture, '[data-testid="wnb-palette"]')).not.toBeNull();

        // Expand Orders branch and click + to add Orders Pipeline -> records in Recent via UserInfoEngine
        Click(fixture, '.wnb-palette-branch[data-node-key="orders"]');
        fixture.detectChanges();

        const added = Capture(fixture.componentInstance.WidgetAdded);
        Click(fixture, '.wnb-palette-leaf[data-widget-id="OrdersRevenuePipeline"] button.wnb-leaf-add');
        fixture.detectChanges();

        expect(added).toHaveLength(1);
        expect(added[0].WidgetId).toBe('OrdersRevenuePipeline');
        expect(settingsMap[WIDGET_BROWSER_RECENT_SETTING_KEY]).toContain('OrdersRevenuePipeline');
        expect(Query(fixture, '[data-testid="wnb-palette-pinned-recent"]')).not.toBeNull();

        // Pin Orders Pipeline -> persisted via UserInfoEngine
        Click(fixture, '[data-testid="wnb-palette-pinned-recent"] .wnb-leaf-pin');
        fixture.detectChanges();
        expect(settingsMap[WIDGET_BROWSER_PINNED_SETTING_KEY]).toContain('OrdersRevenuePipeline');
    });

    it('supports keyboard navigation (ArrowDown, ArrowRight, Enter) in the ARIA tree', () => {
        const provider = createMockProvider();
        const fixture = RenderComponentFixture(WidgetNamespaceBrowserComponent, {
            imports: [WidgetNamespaceBrowserComponent],
            inputs: {
                Mode: 'dialog',
                Provider: provider,
                Widgets: SAMPLE_WIDGETS,
                DataViews: SAMPLE_DATA_VIEWS,
                ForceCompact: false,
            },
        });
        fixture.detectChanges();

        const firstItem = Query(fixture, '[role="treeitem"][data-node-key="__all__"]') as HTMLElement;
        firstItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
        fixture.detectChanges();
        expect(fixture.componentInstance.FocusedTreeKey).toBe('__data_views__');

        const dataViewsItem = Query(fixture, '[role="treeitem"][data-node-key="__data_views__"]') as HTMLElement;
        dataViewsItem.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
        fixture.detectChanges();
        expect(fixture.componentInstance.SelectedNodeKey).toBe('__data_views__');
        expect(QueryAll(fixture, 'article.wnb-card[data-part-kind="data-view"]')).toHaveLength(2);
    });
});
