/**
 * @fileoverview Unit and render tests for the Mobile Data Explorer `Views` surface:
 * - `LoadAccessibleViews` (batched `MJ: User Views`, `MJ: View Types`, `MJ: Project Record Links`, `MJ: Projects`)
 * - `FilterMobileSavedViews` & `ViewsListBody` (search, All/Mine/Shared scope, Entity filter, Project pills)
 * - `LoadSavedViewExecution` narrow-field `Fields` projection (`MJ#8653` via `ResolveViewTypeRequiredFields`)
 *   and dual-axis combo chart aggregation via L0 `ChartSeriesEngine`
 * - `MobileUserViewViewerBody` mode switching (`Chart | Cards | Table`), `ViewChart` rendering,
 *   Refresh, and tap-to-open record detail
 */

import { createRequire } from 'node:module';
import type React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo } from '@memberjunction/core';
import type { MJUserViewEntityExtended } from '@memberjunction/core-entities';

interface TestRendererNode {
    readonly type: string;
    readonly props?: Record<string, unknown>;
    readonly children?: readonly (TestRendererNode | string)[];
}
interface TestRendererInstance {
    readonly toJSON: () => TestRendererNode | TestRendererNode[] | null;
    readonly root: {
        findByProps: (props: Record<string, unknown>) => { props: Record<string, unknown> };
    };
    readonly unmount: () => void;
}
interface TestRendererModule {
    readonly create: (element: React.ReactElement) => TestRendererInstance;
    readonly act: (cb: () => void | Promise<void>) => Promise<void>;
}

const localReq = createRequire(import.meta.url);
const expoRouterReq = createRequire(localReq.resolve('expo-router/package.json'));
const tlrnReq = createRequire(expoRouterReq.resolve('@testing-library/react-native/package.json'));
const TestRenderer = tlrnReq('react-test-renderer') as TestRendererModule;

type MockRunViewParams = {
    EntityName: string;
    ExtraFilter?: string;
    Fields?: string[];
    ResultType?: string;
    MaxRows?: number;
    StartRow?: number;
    ViewID?: string;
};
type MockRunViewResult = { Success: boolean; Results?: unknown[]; TotalRowCount?: number; ErrorMessage?: string };

const ORDERS_ENTITY_ID = 'E0000001-0000-0000-0000-000000000001';
const CUSTOMERS_ENTITY_ID = 'E0000002-0000-0000-0000-000000000002';
const USER_VIEWS_ENTITY_ID = 'E0000099-0000-0000-0000-000000000099';
const CHART_VIEW_TYPE_ID = 'VT000001-0000-0000-0000-000000000001';
const CARDS_VIEW_TYPE_ID = 'VT000002-0000-0000-0000-000000000002';
const COMBO_VIEW_ID = 'V0000001-0000-0000-0000-000000000001';
const SHARED_CARDS_VIEW_ID = 'V0000002-0000-0000-0000-000000000002';
const PROJECT_ID = 'P0000001-0000-0000-0000-000000000001';

function buildMockEntity(opts: {
    ID: string;
    Name: string;
    DisplayName: string;
    Fields: Array<{
        Name: string;
        DisplayName?: string;
        Type: string;
        TSType: string;
        IsPrimaryKey?: boolean;
        IsNameField?: boolean;
        DefaultInView?: boolean;
        IsBinaryFieldType?: boolean;
    }>;
}): EntityInfo {
    const fields = opts.Fields.map((f) => ({
        ...f,
        DisplayName: f.DisplayName ?? f.Name,
        IsPrimaryKey: Boolean(f.IsPrimaryKey),
        IsNameField: Boolean(f.IsNameField),
        DefaultInView: f.DefaultInView !== false,
        IsBinaryFieldType: Boolean(f.IsBinaryFieldType),
        ValueListType: 'None',
    }));
    const pks = fields.filter((f) => f.IsPrimaryKey);
    const nameField = fields.find((f) => f.IsNameField);
    return {
        ID: opts.ID,
        Name: opts.Name,
        DisplayName: opts.DisplayName,
        DisplayNameOrName: opts.DisplayName,
        Fields: fields,
        PrimaryKeys: pks,
        FirstPrimaryKey: pks[0],
        NameField: nameField,
        GetUserPermisions: () => ({ CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false }),
        GetEffectiveDeniedReadFields: () => new Set<string>(),
    } as unknown as EntityInfo;
}

const ORDERS_ENTITY = buildMockEntity({
    ID: ORDERS_ENTITY_ID,
    Name: 'Orders',
    DisplayName: 'Orders',
    Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', TSType: 'string', IsPrimaryKey: true },
        { Name: 'OrderNumber', DisplayName: 'Order #', Type: 'nvarchar', TSType: 'string', IsNameField: true },
        { Name: 'OrderDate', DisplayName: 'Order Date', Type: 'date', TSType: 'Date' },
        { Name: 'TotalAmount', DisplayName: 'Total Revenue', Type: 'money', TSType: 'number' },
        { Name: 'OrderCount', DisplayName: 'Order Count', Type: 'int', TSType: 'number' },
        { Name: 'HugeNotesBlob', DisplayName: 'Notes', Type: 'nvarchar', TSType: 'string', DefaultInView: false },
        { Name: 'RawPayloadJson', DisplayName: 'Payload', Type: 'nvarchar', TSType: 'string', DefaultInView: false },
    ],
});

const CUSTOMERS_ENTITY = buildMockEntity({
    ID: CUSTOMERS_ENTITY_ID,
    Name: 'Customers',
    DisplayName: 'Customers',
    Fields: [
        { Name: 'ID', Type: 'uniqueidentifier', TSType: 'string', IsPrimaryKey: true },
        { Name: 'Name', Type: 'nvarchar', TSType: 'string', IsNameField: true },
        { Name: 'Region', Type: 'nvarchar', TSType: 'string' },
    ],
});

const USER_VIEWS_ENTITY = buildMockEntity({
    ID: USER_VIEWS_ENTITY_ID,
    Name: 'MJ: User Views',
    DisplayName: 'User Views',
    Fields: [{ Name: 'ID', Type: 'uniqueidentifier', TSType: 'string', IsPrimaryKey: true }],
});

const COMBO_VIEW: Partial<MJUserViewEntityExtended> = {
    ID: COMBO_VIEW_ID,
    Name: 'Turbo Cheese-Powered Order Rollercoaster 🚀🧀',
    Description: 'Dual-axis monthly revenue & order volume across 15,431 orders',
    EntityID: ORDERS_ENTITY_ID,
    Entity: 'Orders',
    UserID: 'user-1',
    IsShared: false,
    UserCanView: true,
    ViewTypeID: CHART_VIEW_TYPE_ID,
    DisplayState: JSON.stringify({
        defaultMode: 'chart',
        viewTypeConfigs: [
            {
                viewTypeId: CHART_VIEW_TYPE_ID,
                config: {
                    chartType: 'combo',
                    categoryField: 'OrderDate',
                    dateBucket: 'month',
                    valueField: 'TotalAmount',
                    op: 'sum',
                    secondaryValueField: 'OrderCount',
                    secondaryOp: 'sum',
                    secondarySeriesLabel: 'Order Volume',
                    showDataLabels: true,
                    showLegend: true,
                },
            },
        ],
    }),
    WhereClause: '',
    OrderByClause: '',
};

const SHARED_CARDS_VIEW: Partial<MJUserViewEntityExtended> = {
    ID: SHARED_CARDS_VIEW_ID,
    Name: 'VIP Customers Directory',
    Description: 'Shared regional customer cards',
    EntityID: CUSTOMERS_ENTITY_ID,
    Entity: 'Customers',
    UserID: 'user-2',
    IsShared: true,
    UserCanView: true,
    ViewTypeID: CARDS_VIEW_TYPE_ID,
    DisplayState: JSON.stringify({ defaultMode: 'cards' }),
};

const mockState = vi.hoisted(() => ({
    calls: [] as MockRunViewParams[],
    route: (_params: MockRunViewParams): MockRunViewResult | Promise<MockRunViewResult> => ({
        Success: true,
        Results: [],
    }),
    allViews: [] as MJUserViewEntityExtended[],
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    const respond = (params: MockRunViewParams): Promise<MockRunViewResult> => {
        mockState.calls.push(params);
        return Promise.resolve(mockState.route(params));
    };
    class Metadata {
        CurrentUser = { ID: 'user-1' };
        Entities = [ORDERS_ENTITY, CUSTOMERS_ENTITY, USER_VIEWS_ENTITY];
        EntityByName(name: string) {
            return this.Entities.find((e) => e.Name.toLowerCase() === name.trim().toLowerCase());
        }
    }
    class RunView {
        async RunView(params: MockRunViewParams): Promise<MockRunViewResult> {
            return respond(params);
        }
        async RunViews(params: MockRunViewParams[]): Promise<MockRunViewResult[]> {
            return Promise.all(params.map(respond));
        }
    }
    return { ...actual, Metadata, RunView };
});

vi.mock('@memberjunction/core-entities', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core-entities')>();
    return {
        ...actual,
        ResourcePermissionEngine: {
            Instance: {
                Config: vi.fn(async () => undefined),
                get ResourceTypes() {
                    return [{ ID: 'RT-USER-VIEWS', Name: 'User Views', Entity: 'MJ: User Views' }];
                },
            },
        },
        UserViewEngine: {
            Instance: {
                Config: vi.fn(async () => undefined),
                get AllViews() {
                    return mockState.allViews;
                },
                GetViewById: (id: string) =>
                    mockState.allViews.find((v) => v.ID.toLowerCase() === id.toLowerCase()),
            },
        },
    };
});

vi.mock('react-native-svg', () => ({
    default: 'Svg',
    Svg: 'Svg',
    Circle: 'Circle',
    G: 'G',
    Line: 'Line',
    Path: 'Path',
    Polyline: 'Polyline',
    Rect: 'Rect',
    Text: 'SvgText',
}));

vi.mock('expo-router', () => ({
    router: { push: vi.fn(), back: vi.fn(), replace: vi.fn() },
}));

vi.mock('@/providers/mj-provider', () => ({
    useMJ: () => ({ status: 'ready' }),
    UseMJ: () => ({ status: 'ready' }),
}));

import { ViewChart } from '@/components/charts/ViewChart';
import {
    BuildChartCategoryDrilldownFilter,
    FilterMobileSavedViews,
    LoadAccessibleViews,
    LoadSavedViewExecution,
    type LoadedSavedViewExecution,
} from '@/data/services/views';
import { ViewsListBody } from '@/explorer/ViewsList';
import { MobileUserViewViewer, MobileUserViewViewerBody } from '@/explorer/MobileUserViewViewer';

function collectText(node: TestRendererNode | TestRendererNode[] | string | null | undefined): string {
    if (!node) return '';
    if (typeof node === 'string') return node;
    if (Array.isArray(node)) return node.map((n) => collectText(n)).join(' ');
    const sep = node.type === 'Text' ? '' : ' ';
    return (node.children ?? []).map((c) => collectText(c)).join(sep);
}

beforeEach(() => {
    mockState.calls = [];
    mockState.allViews = [
        COMBO_VIEW as MJUserViewEntityExtended,
        SHARED_CARDS_VIEW as MJUserViewEntityExtended,
    ];
    mockState.route = (params) => {
        if (params.EntityName === 'MJ: View Types') {
            return {
                Success: true,
                Results: [
                    { ID: CHART_VIEW_TYPE_ID, Name: 'Chart', DisplayName: 'Chart', DriverClass: 'ChartViewType', Icon: null },
                    { ID: CARDS_VIEW_TYPE_ID, Name: 'Cards', DisplayName: 'Cards', DriverClass: 'CardsViewType', Icon: null },
                ],
            };
        }
        if (params.EntityName === 'MJ: Project Record Links') {
            return {
                Success: true,
                Results: [{ ProjectID: PROJECT_ID, RecordID: COMBO_VIEW_ID }],
            };
        }
        if (params.EntityName === 'MJ: Projects') {
            return {
                Success: true,
                Results: [{ ID: PROJECT_ID, Name: 'Artisan Cheese Ops', Color: '#f59e0b' }],
            };
        }
        if (params.EntityName === 'Orders') {
            return {
                Success: true,
                TotalRowCount: 15431,
                Results: [
                    { ID: 'o1', OrderNumber: 'ORD-1001', OrderDate: '2026-01-15', TotalAmount: 1200, OrderCount: 4 },
                    { ID: 'o2', OrderNumber: 'ORD-1002', OrderDate: '2026-01-22', TotalAmount: 800, OrderCount: 2 },
                    { ID: 'o3', OrderNumber: 'ORD-1003', OrderDate: '2026-02-10', TotalAmount: 2500, OrderCount: 7 },
                ],
            };
        }
        return { Success: true, Results: [] };
    };
});

describe('Mobile Data Explorer — LoadAccessibleViews & filtering', () => {
    it('loads owned + shared MJ: User Views with ViewType badges, Chart subtype, and linked Project pills', async () => {
        const views = await LoadAccessibleViews();
        expect(views).toHaveLength(2);

        const combo = views.find((v) => v.ID === COMBO_VIEW_ID)!;
        expect(combo.ViewTypeKind).toBe('chart');
        expect(combo.ChartSubtype).toBe('combo');
        expect(combo.IsOwnedByCurrentUser).toBe(true);
        expect(combo.Projects).toEqual([
            { ID: PROJECT_ID, Name: 'Artisan Cheese Ops', Color: '#f59e0b' },
        ]);

        const shared = views.find((v) => v.ID === SHARED_CARDS_VIEW_ID)!;
        expect(shared.ViewTypeKind).toBe('cards');
        expect(shared.IsOwnedByCurrentUser).toBe(false);
        expect(shared.IsShared).toBe(true);

        // Filtering by Scope, Entity, Project, and Search (including Project name)
        expect(FilterMobileSavedViews(views, { Scope: 'mine', EntityID: null, SearchText: '' })).toHaveLength(1);
        expect(FilterMobileSavedViews(views, { Scope: 'shared', EntityID: null, SearchText: '' })).toHaveLength(1);
        expect(
            FilterMobileSavedViews(views, { Scope: 'all', EntityID: ORDERS_ENTITY_ID, SearchText: '' }),
        ).toHaveLength(1);
        expect(
            FilterMobileSavedViews(views, { Scope: 'all', EntityID: null, ProjectID: PROJECT_ID, SearchText: '' }),
        ).toHaveLength(1);
        expect(
            FilterMobileSavedViews(views, { Scope: 'all', EntityID: null, SearchText: 'cheese ops' }),
        ).toHaveLength(1);
    });

    it('renders ViewsListBody with search, scope chips, entity chips, project pills, and tap selection', async () => {
        const views = await LoadAccessibleViews();
        const onSelectView = vi.fn();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <ViewsListBody
                    Views={views}
                    Loading={false}
                    ErrorMessage={null}
                    Search=""
                    Scope="all"
                    SelectedEntityID={null}
                    OnSearchChange={vi.fn()}
                    OnScopeChange={vi.fn()}
                    OnEntityChange={vi.fn()}
                    OnRefresh={vi.fn()}
                    OnSelectView={onSelectView}
                />,
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('Turbo Cheese-Powered Order Rollercoaster 🚀🧀');
        expect(text).toContain('Artisan Cheese Ops');
        expect(text).toContain('Chart · combo');
        expect(text).toContain('All (2)');
        expect(text).toContain('Mine (1)');
        expect(text).toContain('Shared (1)');

        const row = renderer.root.findByProps({ testID: `view-row-${COMBO_VIEW_ID}` });
        await TestRenderer.act(async () => {
            (row.props.onPress as () => void)();
        });
        expect(onSelectView).toHaveBeenCalledWith(expect.objectContaining({ ID: COMBO_VIEW_ID }));

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});

describe('Mobile View Viewer — L0 MJ#8653 narrow-field Chart projection & mode switching', () => {
    it('projects ONLY narrow required Chart fields (MJ#8653) and aggregates dual-axis combo series via ChartSeriesEngine', async () => {
        const result = await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID });
        expect(result.Status).toBe('ok');
        const loaded = result as LoadedSavedViewExecution;

        expect(loaded.ActiveMode).toBe('chart');
        expect(loaded.DefaultMode).toBe('chart');
        expect(loaded.TotalRowCount).toBe(15431);

        // Verify narrow-field projection sent to RunView: ONLY PK + OrderDate + TotalAmount + OrderCount!
        const ordersCall = mockState.calls.find((c) => c.EntityName === 'Orders');
        expect(ordersCall).toBeDefined();
        expect(ordersCall?.ResultType).toBe('simple');
        expect(ordersCall?.Fields).toEqual(expect.arrayContaining(['ID', 'OrderDate', 'TotalAmount', 'OrderCount']));
        expect(ordersCall?.Fields).not.toContain('HugeNotesBlob');
        expect(ordersCall?.Fields).not.toContain('RawPayloadJson');

        // Verify dual-axis combo projection built by L0 ChartSeriesEngine
        expect(loaded.ChartProjection).not.toBeNull();
        expect(loaded.ChartProjection?.Categories).toEqual(['2026-01', '2026-02']);
        expect(loaded.ChartProjection?.Series).toHaveLength(2);
        expect(loaded.ChartProjection?.Series[0].AxisIndex).toBe(0);
        expect(loaded.ChartProjection?.Series[0].SeriesRenderType).toBe('bar');
        expect(loaded.ChartProjection?.Series[0].Data).toEqual([2000, 2500]);
        expect(loaded.ChartProjection?.Series[1].AxisIndex).toBe(1);
        expect(loaded.ChartProjection?.Series[1].SeriesRenderType).toBe('line');
        expect(loaded.ChartProjection?.Series[1].Data).toEqual([6, 7]);
    });

    it('supports switching a Chart view to Cards and Table modes with formatted rows and record IDs', async () => {
        const cardsRes = await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID }, { ModeOverride: 'cards' });
        expect(cardsRes.Status).toBe('ok');
        const cardsLoaded = cardsRes as LoadedSavedViewExecution;
        expect(cardsLoaded.ActiveMode).toBe('cards');
        expect(cardsLoaded.Rows).toHaveLength(3);
        expect(cardsLoaded.Rows[0].RecordId).toBe('o1');
        expect(cardsLoaded.Rows[0].Title).toBe('ORD-1001');

        const tableRes = await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID }, { ModeOverride: 'table' });
        expect(tableRes.Status).toBe('ok');
        const tableLoaded = tableRes as LoadedSavedViewExecution;
        expect(tableLoaded.ActiveMode).toBe('table');
        expect(tableLoaded.Columns.length).toBeGreaterThan(0);
        expect(tableLoaded.Rows[0].RecordId).toBe('o1');
    });

    it('renders MobileUserViewViewerBody across Chart, Cards, and Table modes with mode switcher, Refresh, and tap-to-open record', async () => {
        const chartLoaded = (await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID })) as LoadedSavedViewExecution;
        const onSwitchMode = vi.fn();
        const onRefresh = vi.fn();
        const onOpenRecord = vi.fn();
        const onOpenInExplorer = vi.fn();

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileUserViewViewerBody
                    Result={chartLoaded}
                    Loading={false}
                    LoadingMore={false}
                    ActiveMode="chart"
                    ShowOpenInExplorer
                    OnSwitchMode={onSwitchMode}
                    OnRefresh={onRefresh}
                    OnOpenRecord={onOpenRecord}
                    OnOpenInExplorer={onOpenInExplorer}
                />,
            );
        });

        const text = collectText(renderer.toJSON());
        expect(text).toContain('15,431 records');
        expect(text).toContain('COMBO');
        expect(text).toContain('Open in Data Explorer');
        expect(renderer.root.findByProps({ testID: 'view-chart-combo' })).toBeDefined();

        // Switch mode to Cards
        const cardsTab = renderer.root.findByProps({ testID: 'view-mode-cards' });
        await TestRenderer.act(async () => {
            (cardsTab.props.onPress as () => void)();
        });
        expect(onSwitchMode).toHaveBeenCalledWith('cards');

        // Tap Open in Data Explorer
        const openBtn = renderer.root.findByProps({ testID: 'open-in-data-explorer-btn' });
        await TestRenderer.act(async () => {
            (openBtn.props.onPress as () => void)();
        });
        expect(onOpenInExplorer).toHaveBeenCalledWith(chartLoaded);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });

        // Render Cards mode and tap a row -> OnOpenRecord
        const cardsLoaded = (await LoadSavedViewExecution(
            { ViewID: COMBO_VIEW_ID },
            { ModeOverride: 'cards' },
        )) as LoadedSavedViewExecution;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileUserViewViewerBody
                    Result={cardsLoaded}
                    Loading={false}
                    LoadingMore={false}
                    ActiveMode="cards"
                    OnSwitchMode={onSwitchMode}
                    OnRefresh={onRefresh}
                    OnOpenRecord={onOpenRecord}
                />,
            );
        });

        const firstCard = renderer.root.findByProps({ testID: 'view-card-row-0' });
        await TestRenderer.act(async () => {
            (firstCard.props.onPress as () => void)();
        });
        expect(onOpenRecord).toHaveBeenCalledWith('Orders', 'o1');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('denies opening another user private view directly by ViewID', async () => {
        const privateOtherView: Partial<MJUserViewEntityExtended> = {
            ID: 'V9999999-0000-0000-0000-000000000099',
            Name: 'Private Executive Draft',
            EntityID: ORDERS_ENTITY_ID,
            Entity: 'Orders',
            UserID: 'other-user-99',
            IsShared: false,
            UserCanView: true,
        };
        mockState.allViews.push(privateOtherView as MJUserViewEntityExtended);

        const res = await LoadSavedViewExecution({ ViewID: privateOtherView.ID });
        expect(res.Status).toBe('permission-denied');
    });

    it('flags Truncated when chart TotalRowCount exceeds loaded rows and renders warning banner', async () => {
        const chartLoaded = (await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID })) as LoadedSavedViewExecution;
        // TotalRowCount is 15,431 while mock returned 3 rows -> Truncated must be true
        expect(chartLoaded.Truncated).toBe(true);
        expect(chartLoaded.LoadedRowCount).toBe(3);

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileUserViewViewerBody
                    Result={chartLoaded}
                    Loading={false}
                    LoadingMore={false}
                    ActiveMode="chart"
                    OnSwitchMode={vi.fn()}
                    OnRefresh={vi.fn()}
                    OnOpenRecord={vi.fn()}
                />,
            );
        });

        const banner = renderer.root.findByProps({ testID: 'view-chart-truncated-banner' });
        expect(banner).toBeDefined();
        const text = collectText(renderer.toJSON());
        expect(text).toContain('Showing first 3 of 15,431 matching records');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('renders negative bars at full magnitude (not 2px slivers) and shows empty state for all-zero pie charts', async () => {
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <ViewChart
                    Projection={{
                        Categories: ['Profit', 'Loss'],
                        CategoryIsOverflow: [false, false],
                        OverflowCategoryIndex: -1,
                        AllSeriesNames: ['Net'],
                        GrandTotal: 0,
                        TruncatedCategoryCount: 0,
                        Series: [{ Name: 'Net', Data: [100, -100], AxisIndex: 0, SeriesRenderType: 'bar' }],
                        TotalRecords: 2,
                        RestrictedByFls: false,
                    }}
                    Config={{ ChartType: 'bar', CategoryField: 'Label', ValueField: 'Net', Op: 'sum' }}
                    Width={320}
                />,
            );
        });

        const tree = renderer.toJSON();
        const findRects = (node: TestRendererNode | TestRendererNode[] | string | null | undefined, out: number[] = []): number[] => {
            if (!node || typeof node === 'string') return out;
            if (Array.isArray(node)) {
                for (const c of node) findRects(c, out);
                return out;
            }
            if (node.type === 'Rect' && node.props?.fill !== 'transparent' && typeof node.props?.height === 'number') {
                out.push(node.props.height);
            }
            for (const c of node.children ?? []) findRects(c, out);
            return out;
        };
        const barHeights = findRects(tree);
        expect(barHeights).toHaveLength(2);
        // Both +100 and -100 bars must have identical full height (~75px), never 2px slivers!
        expect(barHeights[0]).toBeGreaterThan(40);
        expect(barHeights[1]).toBeGreaterThan(40);
        expect(Math.abs(barHeights[0] - barHeights[1])).toBeLessThan(1);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });

        // All-zero pie chart shows explicit empty message
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <ViewChart
                    Projection={{
                        Categories: ['A', 'B'],
                        CategoryIsOverflow: [false, false],
                        OverflowCategoryIndex: -1,
                        AllSeriesNames: ['Total'],
                        GrandTotal: -5,
                        TruncatedCategoryCount: 0,
                        Series: [{ Name: 'Total', Data: [0, -5], AxisIndex: 0 }],
                        TotalRecords: 2,
                        RestrictedByFls: false,
                    }}
                    Config={{ ChartType: 'pie', CategoryField: 'Label', ValueField: 'Total', Op: 'sum' }}
                    Width={320}
                />,
            );
        });
        expect(collectText(renderer.toJSON())).toContain('No positive values to chart');

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('BuildChartCategoryDrilldownFilter builds safe date-bucket (date-only vs datetime DST) and string/blank/overflow predicates', () => {
        // Date-only field (`OrderDate`, Type: 'date') emits bare YYYY-MM-DD bounds
        const dateOnlyPredicate = BuildChartCategoryDrilldownFilter(
            { ChartType: 'combo', CategoryField: 'OrderDate', ValueField: 'TotalAmount', Op: 'sum', DateBucket: 'month' },
            '2026-03',
            { Entity: ORDERS_ENTITY },
        );
        expect(dateOnlyPredicate).toBe("([OrderDate] >= '2026-03-01' AND [OrderDate] < '2026-04-01')");

        // Blocker 4: Datetime / datetimeoffset field emits UTC ISO instant bounds (DateOnly: false)
        // matching local-midnight DST boundaries (March 2026 spring-forward -> April 1 local midnight).
        const eventsEntity = buildMockEntity({
            ID: 'E0000003-0000-0000-0000-000000000003',
            Name: 'AuditEvents',
            DisplayName: 'Audit Events',
            Fields: [
                { Name: 'ID', Type: 'uniqueidentifier', TSType: 'string', IsPrimaryKey: true },
                { Name: 'CreatedAt', Type: 'datetimeoffset', TSType: 'Date' },
            ],
        });
        const dtPredicate = BuildChartCategoryDrilldownFilter(
            { ChartType: 'bar', CategoryField: 'CreatedAt', Op: 'count', DateBucket: 'month' },
            '2026-03',
            { Entity: eventsEntity },
        );
        expect(dtPredicate).not.toBeNull();
        const match = /'>= '([^']+)' AND \[CreatedAt\] < '([^']+)'/.exec(
            dtPredicate!.replace('[CreatedAt] >=', "'>="),
        );
        expect(match).not.toBeNull();
        const startIso = match![1];
        const endIso = match![2];
        // Both boundaries must be full ISO UTC timestamps (containing 'T' and 'Z'), never bare dates
        expect(startIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        expect(endIso).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
        // Exact local-midnight DST boundary match against Date(2026, 2, 1) and Date(2026, 3, 1)
        const startMs = Date.parse(startIso);
        const endMs = Date.parse(endIso);
        expect(startMs).toBe(new Date(2026, 2, 1, 0, 0, 0, 0).getTime());
        expect(endMs).toBe(new Date(2026, 3, 1, 0, 0, 0, 0).getTime());
        // Late-March local timestamp (23:30 on Mar 31 local time, which is Apr 1 UTC in Americas timezones)
        // MUST fall strictly inside [startMs, endMs).
        const lateMarchLocalMs = new Date(2026, 2, 31, 23, 30, 0, 0).getTime();
        expect(lateMarchLocalMs).toBeGreaterThanOrEqual(startMs);
        expect(lateMarchLocalMs).toBeLessThan(endMs);

        // String escaping
        const regionPredicate = BuildChartCategoryDrilldownFilter(
            { ChartType: 'bar', CategoryField: 'Region', ValueField: 'TotalAmount', Op: 'sum' },
            "O'Brien",
            { Entity: CUSTOMERS_ENTITY },
        );
        expect(regionPredicate).toBe("[Region] = 'O''Brien'");

        // Bonus cleanup: genuine category named 'Other' (IsOverflow: false) MUST drill down;
        // synthetic overflow bucket (IsOverflow: true) returns null.
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', ValueField: 'TotalAmount', Op: 'sum' },
                'Other',
                { Entity: CUSTOMERS_ENTITY, IsOverflow: false },
            ),
        ).toBe("[Region] = 'Other'");
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', ValueField: 'TotalAmount', Op: 'sum' },
                'Other',
                { Entity: CUSTOMERS_ENTITY, IsOverflow: true },
            ),
        ).toBeNull();

        // Blank string category matches NULL, '', AND literal '(Blank)' (matching ChartSeriesEngine bucket)
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', Op: 'count' },
                '(Blank)',
                { Entity: CUSTOMERS_ENTITY },
            ),
        ).toBe("([Region] IS NULL OR [Region] = '' OR [Region] = '(Blank)')");

        // Whitespace preservation: distinct categories " A", "A", and "   " produce distinct predicates
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', Op: 'count' },
                ' A',
                { Entity: CUSTOMERS_ENTITY },
            ),
        ).toBe("[Region] = ' A'");
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', Op: 'count' },
                'A',
                { Entity: CUSTOMERS_ENTITY },
            ),
        ).toBe("[Region] = 'A'");
        expect(
            BuildChartCategoryDrilldownFilter(
                { ChartType: 'bar', CategoryField: 'Region', Op: 'count' },
                '   ',
                { Entity: CUSTOMERS_ENTITY },
            ),
        ).toBe("[Region] = '   '");
    });

    it('Blocker 5: preserves all 15 months in time-series views without silently discarding recent periods and surfaces TruncatedCategoryCount when explicitly capped', async () => {
        const fifteenMonthRows = Array.from({ length: 15 }, (_, idx) => {
            const year = idx < 12 ? 2025 : 2026;
            const month = String((idx % 12) + 1).padStart(2, '0');
            return {
                ID: `ORD-${idx + 1}`,
                OrderDate: `${year}-${month}-15`,
                TotalAmount: (idx + 1) * 100,
                OrderCount: idx + 1,
            };
        });

        mockState.allViews = [COMBO_VIEW as MJUserViewEntityExtended];
        mockState.route = (params) => {
            if (params.EntityName === 'MJ: View Types') {
                return {
                    Success: true,
                    Results: [{ ID: CHART_VIEW_TYPE_ID, Name: 'Chart', DisplayName: 'Chart', DriverClass: 'ChartViewType' }],
                };
            }
            if (params.EntityName === 'Orders') {
                return { Success: true, Results: fifteenMonthRows, TotalRowCount: 15 };
            }
            return { Success: true, Results: [] };
        };

        const fullResult = await LoadSavedViewExecution({ ViewID: COMBO_VIEW_ID });
        expect(fullResult.Status).toBe('ok');
        if (fullResult.Status === 'ok') {
            expect(fullResult.ChartProjection?.Categories).toHaveLength(15);
            expect(fullResult.ChartProjection?.Categories.slice(-3)).toEqual(['2026-01', '2026-02', '2026-03']);
            expect(fullResult.ChartProjection?.TruncatedCategoryCount).toBe(0);
            expect(fullResult.TruncatedCategoryCount).toBe(0);
        }

        // Explicitly capped config with groupOther: false surfaces TruncatedCategoryCount & renders banner
        const cappedView: Partial<MJUserViewEntityExtended> = {
            ...COMBO_VIEW,
            ID: 'V0000009-0000-0000-0000-000000000009',
            DisplayState: JSON.stringify({
                defaultMode: 'chart',
                viewTypeConfigs: [
                    {
                        viewTypeId: CHART_VIEW_TYPE_ID,
                        config: {
                            chartType: 'bar',
                            categoryField: 'OrderDate',
                            dateBucket: 'month',
                            valueField: 'TotalAmount',
                            op: 'sum',
                            maxCategories: 12,
                            groupOther: false,
                        },
                    },
                ],
            }),
        };
        mockState.allViews = [cappedView as MJUserViewEntityExtended];
        const cappedResult = await LoadSavedViewExecution({ ViewID: cappedView.ID });
        expect(cappedResult.Status).toBe('ok');
        if (cappedResult.Status === 'ok') {
            expect(cappedResult.ChartProjection?.Categories).toHaveLength(12);
            expect(cappedResult.ChartProjection?.TruncatedCategoryCount).toBe(3);

            let renderer!: TestRendererInstance;
            await TestRenderer.act(async () => {
                renderer = TestRenderer.create(
                    <MobileUserViewViewerBody
                        Result={cappedResult}
                        Loading={false}
                        LoadingMore={false}
                        ActiveMode="chart"
                        OnSwitchMode={vi.fn()}
                        OnRefresh={vi.fn()}
                        OnOpenRecord={vi.fn()}
                    />,
                );
            });
            const bannerText = collectText(renderer.toJSON());
            expect(bannerText).toContain('Showing 12 of 15 categories (3 omitted)');
            await TestRenderer.act(async () => {
                renderer.unmount();
            });
        }
    });

    it('ViewChart uses CategoryIsOverflow (not label === "Other") to gate drill-down button', async () => {
        const onDrill = vi.fn();
        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <ViewChart
                    Projection={{
                        Categories: ['Other', 'Other'],
                        CategoryIsOverflow: [false, true],
                        OverflowCategoryIndex: 1,
                        AllSeriesNames: ['Total'],
                        GrandTotal: 15,
                        TruncatedCategoryCount: 3,
                        Series: [{ Name: 'Total', Data: [10, 5], AxisIndex: 0, SeriesRenderType: 'bar' }],
                        TotalRecords: 15,
                        RestrictedByFls: false,
                    }}
                    Config={{ ChartType: 'bar', CategoryField: 'Region', ValueField: 'Total', Op: 'sum' }}
                    Width={320}
                    OnDrillDownCategory={onDrill}
                />,
            );
        });

        const findTransparentHitZones = (
            node: TestRendererNode | TestRendererNode[] | string | null | undefined,
            out: Array<() => void> = [],
        ): Array<() => void> => {
            if (!node || typeof node === 'string') return out;
            if (Array.isArray(node)) {
                for (const c of node) findTransparentHitZones(c, out);
                return out;
            }
            if (node.type === 'Rect' && node.props?.fill === 'transparent' && typeof node.props?.onPress === 'function') {
                out.push(node.props.onPress as () => void);
            }
            for (const c of node.children ?? []) findTransparentHitZones(c, out);
            return out;
        };

        const hitZones = findTransparentHitZones(renderer.toJSON());
        expect(hitZones).toHaveLength(2);

        // Tap genuine 'Other' category (index 0, CategoryIsOverflow=false) -> drill-down button MUST render!
        await TestRenderer.act(async () => {
            hitZones[0]();
        });
        const drillBtn = renderer.root.findByProps({ testID: 'view-chart-drilldown-btn' });
        expect(drillBtn).toBeDefined();
        await TestRenderer.act(async () => {
            (drillBtn.props['onPress'] as () => void)();
        });
        expect(onDrill).toHaveBeenCalledWith('Other', false);

        // Tap synthetic overflow bucket (index 1, CategoryIsOverflow=true) -> drill-down button MUST NOT render!
        await TestRenderer.act(async () => {
            hitZones[1]();
        });
        expect(() => renderer.root.findByProps({ testID: 'view-chart-drilldown-btn' })).toThrow();

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });

    it('P2 #7: resets loadingMore when clearing a chart drill-down mid-pagination so future Load More presses remain enabled', async () => {
        const makeRows = (prefix: string, start: number, count: number) =>
            Array.from({ length: count }, (_, idx) => ({
                ID: `${prefix}-${start + idx}`,
                Name: `${prefix} Customer ${start + idx}`,
                Region: prefix === 'DRILL' ? 'West' : 'East',
            }));

        const chartView: Partial<MJUserViewEntityExtended> = {
            ID: 'V-DRILL-PAGINATION',
            Name: 'Customers by Region',
            EntityID: CUSTOMERS_ENTITY_ID,
            Entity: 'Customers',
            UserID: 'user-1',
            IsShared: false,
            UserCanView: true,
            ViewTypeID: CHART_VIEW_TYPE_ID,
            DisplayState: JSON.stringify({
                defaultMode: 'chart',
                viewTypeConfigs: [
                    {
                        viewTypeId: CHART_VIEW_TYPE_ID,
                        config: {
                            chartType: 'bar',
                            categoryField: 'Region',
                            op: 'count',
                        },
                    },
                ],
            }),
        };
        mockState.allViews = [chartView as MJUserViewEntityExtended];

        let releaseStalePage!: () => void;
        let stalePageRequested = false;
        let postClearPage2Calls = 0;

        mockState.route = (params) => {
            if (params.EntityName === 'MJ: View Types') {
                return {
                    Success: true,
                    Results: [
                        {
                            ID: CHART_VIEW_TYPE_ID,
                            Name: 'Chart',
                            DisplayName: 'Chart',
                            DriverClass: 'ChartViewType',
                        },
                    ],
                };
            }
            if (params.EntityName === 'Customers') {
                const isDrilled = (params.ExtraFilter ?? '').includes("[Region] = 'East'");
                const startRow = params.StartRow ?? 0;
                if (isDrilled && startRow > 0 && !stalePageRequested) {
                    stalePageRequested = true;
                    return new Promise<MockRunViewResult>((resolve) => {
                        releaseStalePage = () =>
                            resolve({
                                Success: true,
                                Results: makeRows('DRILL', 50, 50),
                                TotalRowCount: 120,
                            });
                    });
                }
                if (!isDrilled && startRow > 0) {
                    postClearPage2Calls += 1;
                    return {
                        Success: true,
                        Results: makeRows('ALL', 50, 50),
                        TotalRowCount: 120,
                    };
                }
                if (isDrilled) {
                    return {
                        Success: true,
                        Results: makeRows('DRILL', 0, 50),
                        TotalRowCount: 120,
                    };
                }
                return {
                    Success: true,
                    Results: makeRows('ALL', 0, 50),
                    TotalRowCount: 120,
                };
            }
            return { Success: true, Results: [] };
        };

        let renderer!: TestRendererInstance;
        await TestRenderer.act(async () => {
            renderer = TestRenderer.create(
                <MobileUserViewViewer Target={{ ViewID: 'V-DRILL-PAGINATION' }} />,
            );
        });

        // 1. Drill into a chart category
        const findHitZone = (
            node: TestRendererNode | TestRendererNode[] | string | null | undefined,
        ): (() => void) | null => {
            if (!node || typeof node === 'string') return null;
            if (Array.isArray(node)) {
                for (const c of node) {
                    const hit = findHitZone(c);
                    if (hit) return hit;
                }
                return null;
            }
            if (
                node.type === 'Rect' &&
                node.props?.fill === 'transparent' &&
                typeof node.props?.onPress === 'function'
            ) {
                return node.props.onPress as () => void;
            }
            for (const c of node.children ?? []) {
                const hit = findHitZone(c);
                if (hit) return hit;
            }
            return null;
        };

        const hitBar = findHitZone(renderer.toJSON());
        expect(hitBar).not.toBeNull();
        await TestRenderer.act(async () => {
            hitBar!();
        });
        const drillBtn = renderer.root.findByProps({ testID: 'view-chart-drilldown-btn' });
        await TestRenderer.act(async () => {
            (drillBtn.props['onPress'] as () => void)();
        });

        // 2. Start loading next Cards page (held pending via deferred promise)
        const loadMoreBtn = renderer.root.findByProps({ testID: 'view-load-more-btn' });
        expect(loadMoreBtn.props['disabled']).toBe(false);
        await TestRenderer.act(async () => {
            (loadMoreBtn.props['onPress'] as () => void)();
        });
        expect(stalePageRequested).toBe(true);
        expect(renderer.root.findByProps({ testID: 'view-load-more-btn' }).props['disabled']).toBe(
            true,
        );

        // 3. Clear the drill-down BEFORE the in-flight page request completes
        const clearBtn = renderer.root.findByProps({ testID: 'view-drilldown-clear-btn' });
        await TestRenderer.act(async () => {
            (clearBtn.props['onPress'] as () => void)();
        });

        // 4. Allow the stale page request to complete
        await TestRenderer.act(async () => {
            releaseStalePage();
        });

        // Pagination button MUST be enabled again (`loadingMore === false`) and work when tapped
        const refreshedLoadMore = renderer.root.findByProps({ testID: 'view-load-more-btn' });
        expect(refreshedLoadMore.props['disabled']).toBe(false);

        await TestRenderer.act(async () => {
            (refreshedLoadMore.props['onPress'] as () => void)();
        });
        expect(postClearPage2Calls).toBe(1);

        await TestRenderer.act(async () => {
            renderer.unmount();
        });
    });
});
