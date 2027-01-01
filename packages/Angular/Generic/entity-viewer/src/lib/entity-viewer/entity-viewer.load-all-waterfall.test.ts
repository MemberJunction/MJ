import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, type IMetadataProvider, type RunViewParams, type RunViewResult } from '@memberjunction/core';
import { UserInfoEngine, type MJUserViewEntityExtended, type MJViewTypeEntity } from '@memberjunction/core-entities';
import { EntityViewerComponent } from './entity-viewer.component';
import { ChartViewType } from '../view-types/descriptors/chart-view-type';
import { PivotViewType } from '../view-types/descriptors/pivot-view-type';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import { CardsViewType } from '../view-types/descriptors/cards-view-type';
import { TimelineViewType } from '../view-types/descriptors/timeline-view-type';
import { KanbanViewType } from '../view-types/descriptors/kanban-view-type';
import { ViewTypeEngine } from '../view-types/view-type.engine';

const CHART_VIEW_TYPE_ID = '11111111-1111-4111-8111-111111111111';
const PIVOT_VIEW_TYPE_ID = '22222222-2222-4222-8222-222222222222';
const GRID_VIEW_TYPE_ID = '33333333-3333-4333-8333-333333333333';

const ORDERS_ENTITY = new EntityInfo({
    ID: 'E0000008-0000-0000-0000-000000000001',
    Name: 'Orders',
    Status: 'Active',
    BaseTable: 'Order',
    BaseView: 'vwOrders',
    Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
        { ID: 'F2', Name: 'Status', Type: 'nvarchar', Length: 50, AllowsNull: true, DefaultInView: true },
        { ID: 'F3', Name: 'Region', Type: 'nvarchar', Length: 50, AllowsNull: true, DefaultInView: false },
        { ID: 'F4', Name: 'Amount', Type: 'decimal', AllowsNull: true, DefaultInView: false },
        { ID: 'F5', Name: 'OrderDate', Type: 'datetimeoffset', AllowsNull: true, DefaultInView: true },
        { ID: 'F6', Name: 'TotalGross', Type: 'decimal', AllowsNull: true, DefaultInView: true },
        { ID: 'F7', Name: 'WideBillingNotes', Type: 'nvarchar', Length: -1, AllowsNull: true, DefaultInView: true },
        { ID: 'F8', Name: 'WideShippingNotes', Type: 'nvarchar', Length: -1, AllowsNull: true, DefaultInView: true },
    ],
});

function createSavedView(
    viewTypeId: string,
    viewTypeConfigs: Array<{ viewTypeId: string; config: Record<string, unknown> }> = [],
    options?: { rawDisplayStateOnly?: boolean }
): MJUserViewEntityExtended {
    const displayStateObj = { defaultMode: 'grid', viewTypeConfigs };
    return {
        ID: `view-for-${viewTypeId}`,
        Name: 'Saved View',
        EntityID: ORDERS_ENTITY.ID,
        ViewTypeID: viewTypeId,
        WhereClause: '',
        OrderByClause: '',
        SmartFilterEnabled: false,
        PropertiesObject: null,
        DisplayState: JSON.stringify(displayStateObj),
        DisplayStateObject: options?.rawDisplayStateOnly ? null : displayStateObj,
    } as unknown as MJUserViewEntityExtended;
}

async function flushAsync(): Promise<void> {
    for (let i = 0; i < 40; i++) {
        await Promise.resolve();
    }
}

describe('EntityViewerComponent single-fetch Chart/Pivot cold load', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('declares RequiresAllRecords = true only on Chart and Pivot descriptors (Grid/Cards/Timeline/Kanban remain paginated)', () => {
        expect(new ChartViewType().RequiresAllRecords).toBe(true);
        expect(new PivotViewType().RequiresAllRecords).toBe(true);
        expect(new GridViewType().RequiresAllRecords).toBe(false);
        expect(new CardsViewType().RequiresAllRecords).toBe(false);
        expect(new TimelineViewType().RequiresAllRecords).toBe(false);
        expect(new KanbanViewType().RequiresAllRecords).toBe(false);
    });

    function setupViewerWithRegistry(
        viewTypeId: string,
        viewTypeConfigs: Array<{ viewTypeId: string; config: Record<string, unknown> }> = [],
        options?: { rawDisplayStateOnly?: boolean; useViewIdInput?: boolean; explicitViewTypeInput?: string }
    ): {
        viewer: EntityViewerComponent;
        calls: RunViewParams[][];
    } {
        const calls: RunViewParams[][] = [];
        const savedView = createSavedView(viewTypeId, viewTypeConfigs, options);
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: vi.fn(async () => ({
                ...savedView,
                Load: vi.fn(async () => true),
            })),
            RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
                calls.push(paramsList);
                return paramsList.map(
                    () =>
                        ({
                            Success: true,
                            Results: [{ ID: 'o-1', Status: 'Open', Region: 'West', Amount: 100, OrderDate: '2026-01-01', TotalGross: 250 }],
                            RowCount: 1,
                            TotalRowCount: 15431,
                        }) as unknown as RunViewResult
                );
            }),
        } as unknown as IMetadataProvider;

        const gridDescriptor = new GridViewType();
        const chartDescriptor = new ChartViewType();
        const pivotDescriptor = new PivotViewType();

        vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
            Config: vi.fn(async () => undefined),
            EnsureAvailabilityData: vi.fn(async () => undefined),
            GetAvailableViewTypeRows: vi.fn(() => [
                { ViewType: { ID: GRID_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: gridDescriptor },
                { ViewType: { ID: CHART_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: chartDescriptor },
                { ViewType: { ID: PIVOT_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: pivotDescriptor },
            ]),
        } as unknown as ViewTypeEngine);

        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            Config: vi.fn(async () => undefined),
            GetSetting: vi.fn(() => undefined),
        } as unknown as UserInfoEngine);

        const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
        const ngZone = {
            run: <T>(fn: () => T) => fn(),
            runOutsideAngular: <T>(fn: () => T) => fn(),
        } as unknown as NgZone;
        const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef<HTMLElement>;

        const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
        viewer.Provider = provider;
        viewer.Entity = ORDERS_ENTITY;
        if (options?.useViewIdInput) {
            viewer.ViewID = savedView.ID;
        } else {
            viewer.ViewEntity = savedView;
        }
        if (options?.explicitViewTypeInput) {
            viewer.ViewTypeID = options.explicitViewTypeInput;
        }

        return { viewer, calls };
    }

    it('issues a single LoadAll RunViews call (bounded by LOAD_ALL_MAX_RECORDS) on cold load of a Chart view', async () => {
        const { viewer, calls } = setupViewerWithRegistry(CHART_VIEW_TYPE_ID);

        viewer.ngOnInit();
        await flushAsync();

        // Simulate ChartViewRenderer emitting dataRequest({ loadAll: true }) after mount
        (viewer as unknown as { onDynamicDataRequest: (req: { loadAll?: boolean }) => void }).onDynamicDataRequest({
            loadAll: true,
        });
        await flushAsync();

        expect(calls).toHaveLength(1);
        expect(calls[0][0].MaxRows).toBe(10000);
        expect(calls[0][0].StartRow).toBe(0);
        expect(calls[0][0].Fields).toEqual(expect.arrayContaining(['ID', 'Status', 'Region', 'Amount']));
        expect(viewer.ActiveViewTypeKey).toBe('ChartViewType');
    });

    it('issues a single LoadAll RunViews call on cold load of a Pivot view', async () => {
        const { viewer, calls } = setupViewerWithRegistry(PIVOT_VIEW_TYPE_ID);

        viewer.ngOnInit();
        await flushAsync();

        // Simulate PivotViewRenderer emitting dataRequest({ loadAll: true }) after mount
        (viewer as unknown as { onDynamicDataRequest: (req: { loadAll?: boolean }) => void }).onDynamicDataRequest({
            loadAll: true,
        });
        await flushAsync();

        expect(calls).toHaveLength(1);
        expect(calls[0][0].MaxRows).toBe(10000);
        expect(calls[0][0].StartRow).toBe(0);
        expect(viewer.ActiveViewTypeKey).toBe('PivotViewType');
    });

    it('keeps Grid cold load paginated (MaxRows: 100) and resets Chart -> Grid back to paginated mode', async () => {
        const { viewer: gridViewer, calls: gridCalls } = setupViewerWithRegistry(GRID_VIEW_TYPE_ID);
        gridViewer.ngOnInit();
        await flushAsync();

        expect(gridCalls).toHaveLength(1);
        expect(gridCalls[0][0].MaxRows).toBe(100);
        expect(gridViewer.ActiveViewTypeKey).toBe('GridViewType');

        // Switching from Chart -> Grid resets LoadAll to false and fetches paginated rows
        const { viewer: chartViewer, calls: chartCalls } = setupViewerWithRegistry(CHART_VIEW_TYPE_ID);
        chartViewer.ngOnInit();
        await flushAsync();
        expect(chartCalls).toHaveLength(1);
        expect(chartCalls[0][0].MaxRows).toBe(10000);

        chartViewer.SelectViewTypeById(GRID_VIEW_TYPE_ID);
        await flushAsync();

        expect(chartCalls).toHaveLength(2);
        expect(chartCalls[1][0].MaxRows).toBe(100);
        expect(chartViewer.ActiveViewTypeKey).toBe('GridViewType');
    });

    it('narrows Combo Chart first RunView to [ID, OrderDate, TotalGross] (never wide columns) and reloads cleanly on Chart Studio field edit or view switch', async () => {
        const comboConfig = {
            chartType: 'combo',
            categoryField: 'OrderDate',
            valueField: 'TotalGross',
            secondaryValueField: 'TotalGross',
            dateBucket: 'month',
            op: 'sum',
            secondaryOp: 'avg',
        };
        const pivotConfig = {
            rowFields: ['Region'],
            columnFields: ['Status'],
            values: [{ field: 'Amount', op: 'sum' }],
        };
        const { viewer, calls } = setupViewerWithRegistry(
            CHART_VIEW_TYPE_ID,
            [
                { viewTypeId: CHART_VIEW_TYPE_ID, config: comboConfig },
                { viewTypeId: PIVOT_VIEW_TYPE_ID, config: pivotConfig },
            ],
            { rawDisplayStateOnly: true },
        );

        viewer.ngOnInit();
        await flushAsync();

        // First RunView is already narrowed strictly to ['ID', 'OrderDate', 'TotalGross']
        expect(calls).toHaveLength(1);
        expect(calls[0][0].MaxRows).toBe(10000);
        expect(calls[0][0].Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
        expect(calls[0][0].Fields).not.toContain('WideBillingNotes');

        // Editing a non-field Chart option (chartType: 'bar') does NOT trigger a redundant reload
        viewer.OnDataViewerDisplayConfigChange({
            viewTypeConfigs: [
                {
                    viewTypeId: 'Chart',
                    config: { ...comboConfig, chartType: 'bar' },
                },
            ],
        });
        await flushAsync();
        expect(calls).toHaveLength(1);

        // Picking a new categoryField ('Region') in Chart Studio invalidates LastFieldsSignature and reloads
        viewer.OnDataViewerDisplayConfigChange({
            viewTypeConfigs: [
                {
                    viewTypeId: 'Chart',
                    config: { ...comboConfig, categoryField: 'Region' },
                },
            ],
        });
        await flushAsync();
        expect(calls).toHaveLength(2);
        expect(calls[1][0].Fields).toEqual(['ID', 'Region', 'TotalGross']);

        // Switching narrowed Chart -> narrowed Pivot (both RequiresAllRecords = true) detects FieldsSignature change and reloads!
        viewer.SelectViewTypeById(PIVOT_VIEW_TYPE_ID);
        await flushAsync();
        expect(calls).toHaveLength(3);
        expect(calls[2][0].MaxRows).toBe(10000);
        expect(calls[2][0].Fields).toEqual(['ID', 'Region', 'Status', 'Amount']);

        // Switching narrowed Pivot -> Grid resets pagination and loads Grid columns (including WideBillingNotes)
        viewer.SelectViewTypeById(GRID_VIEW_TYPE_ID);
        await flushAsync();
        expect(calls).toHaveLength(4);
        expect(calls[3][0].MaxRows).toBe(100);
        expect(calls[3][0].Fields).toEqual(expect.arrayContaining(['ID', 'Status', 'WideBillingNotes']));
    });

    it('awaits [ViewID] loading and resolves [ViewTypeID] by name before the very first RunView (zero un-narrowed initial fetch)', async () => {
        const comboConfig = {
            chartType: 'combo',
            categoryField: 'OrderDate',
            valueField: 'TotalGross',
            secondaryValueField: 'TotalGross',
        };
        const { viewer, calls } = setupViewerWithRegistry(
            CHART_VIEW_TYPE_ID,
            [{ viewTypeId: CHART_VIEW_TYPE_ID, config: comboConfig }],
            { useViewIdInput: true, explicitViewTypeInput: 'Chart' },
        );

        viewer.ngOnInit();
        await flushAsync();

        expect(calls).toHaveLength(1);
        expect(viewer.ActiveViewTypeKey).toBe('ChartViewType');
        expect(calls[0][0].MaxRows).toBe(10000);
        expect(calls[0][0].Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
    });

    it('recovers cleanly when loadViewById rejects and prevents out-of-order ViewID A->B races (M2, m4)', async () => {
        const calls: RunViewParams[][] = [];
        let resolveViewA!: (ok: boolean) => void;
        let resolveViewB!: (ok: boolean) => void;
        const viewA = createSavedView(CHART_VIEW_TYPE_ID, [
            { viewTypeId: CHART_VIEW_TYPE_ID, config: { chartType: 'bar', categoryField: 'Status', valueField: 'Amount', op: 'sum' } },
        ]);
        viewA.ID = 'view-A';
        const viewB = createSavedView(PIVOT_VIEW_TYPE_ID, [
            { viewTypeId: PIVOT_VIEW_TYPE_ID, config: { rowFields: ['Region'], columnFields: ['Status'], values: [{ field: 'TotalGross', op: 'sum' }] } },
        ]);
        viewB.ID = 'view-B';

        let loadMode: 'reject' | 'race' = 'reject';
        const provider = {
            CurrentUser: { ID: 'user-1' },
            GetEntityObject: vi.fn(async () => {
                if (loadMode === 'reject') {
                    throw new Error('Network unavailable');
                }
                return {
                    Load: vi.fn((id: string) =>
                        new Promise<boolean>((resolve) => {
                            if (id === 'view-A') resolveViewA = resolve;
                            else resolveViewB = resolve;
                        })
                    ),
                };
            }),
            RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
                calls.push(paramsList);
                return paramsList.map(
                    () =>
                        ({
                            Success: true,
                            Results: [{ ID: 'o-1', Status: 'Open', Region: 'West', Amount: 100, TotalGross: 250 }],
                            RowCount: 1,
                            TotalRowCount: 1,
                        }) as unknown as RunViewResult
                );
            }),
        } as unknown as IMetadataProvider;

        vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
            Config: vi.fn(async () => undefined),
            EnsureAvailabilityData: vi.fn(async () => undefined),
            GetAvailableViewTypeRows: vi.fn(() => [
                { ViewType: { ID: GRID_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: new GridViewType() },
                { ViewType: { ID: CHART_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: new ChartViewType() },
                { ViewType: { ID: PIVOT_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: new PivotViewType() },
            ]),
        } as unknown as ViewTypeEngine);
        vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
            Config: vi.fn(async () => undefined),
            GetSetting: vi.fn(() => undefined),
        } as unknown as UserInfoEngine);

        const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
        const ngZone = { run: <T>(fn: () => T) => fn(), runOutsideAngular: <T>(fn: () => T) => fn() } as unknown as NgZone;
        const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef<HTMLElement>;

        const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
        viewer.Provider = provider;
        viewer.Entity = ORDERS_ENTITY;
        viewer.ViewID = 'view-broken';
        viewer.ngOnInit();
        await flushAsync();

        // Even though loadViewById threw, deferReload() cleared _reloadDeferred and loaded cleanly
        expect(calls).toHaveLength(1);

        // Now test A->B race where A resolves AFTER B: B must win and A must be discarded!
        loadMode = 'race';
        provider.GetEntityObject = vi.fn(async () => {
            const obj: Record<string, unknown> = {
                Load: vi.fn(async (id: string) => {
                    const target = id === 'view-A' ? viewA : viewB;
                    const ok = await new Promise<boolean>((resolve) => {
                        if (id === 'view-A') resolveViewA = resolve;
                        else resolveViewB = resolve;
                    });
                    Object.assign(obj, target);
                    return ok;
                }),
            };
            return obj;
        }) as unknown as IMetadataProvider['GetEntityObject'];

        viewer.ViewID = 'view-A';
        await Promise.resolve();
        viewer.ViewID = 'view-B';
        await flushAsync();

        resolveViewB(true);
        await flushAsync();
        expect(viewer.ViewEntity?.ID).toBe('view-B');
        expect(viewer.ActiveViewTypeKey).toBe('PivotViewType');

        // Late-resolving view-A is ignored
        resolveViewA(true);
        await flushAsync();
        expect(viewer.ViewEntity?.ID).toBe('view-B');
        expect(viewer.ActiveViewTypeKey).toBe('PivotViewType');
    });

    it('updates _gridState BEFORE checking required fields on Grid column un-hide and settles without redundant reloads (M3)', async () => {
        const { viewer, calls } = setupViewerWithRegistry(GRID_VIEW_TYPE_ID);
        viewer.GridState = {
            columnSettings: [
                { Name: 'Status', hidden: false },
                { Name: 'Region', hidden: true },
            ],
        };
        viewer.ngOnInit();
        await flushAsync();

        expect(calls).toHaveLength(1);
        expect(calls[0][0].Fields).toContain('Status');
        expect(calls[0][0].Fields).not.toContain('Region');

        // Un-hide Region via onDynamicConfigChanged -> _gridState MUST update BEFORE refreshIfRequiredFieldsChanged()
        (viewer as unknown as { onDynamicConfigChanged: (id: string, cfg: Record<string, unknown>) => void }).onDynamicConfigChanged(
            GRID_VIEW_TYPE_ID,
            {
                gridState: {
                    columnSettings: [
                        { Name: 'Status', hidden: false },
                        { Name: 'Region', hidden: false },
                    ],
                },
            },
        );
        await flushAsync();

        expect(calls).toHaveLength(2);
        expect(calls[1][0].Fields).toContain('Region');

        // Repeating the exact same config settles cleanly with ZERO extra reloads
        (viewer as unknown as { onDynamicConfigChanged: (id: string, cfg: Record<string, unknown>) => void }).onDynamicConfigChanged(
            GRID_VIEW_TYPE_ID,
            {
                gridState: {
                    columnSettings: [
                        { Name: 'Status', hidden: false },
                        { Name: 'Region', hidden: false },
                    ],
                },
            },
        );
        await flushAsync();
        expect(calls).toHaveLength(2);
    });

    it('expands narrowed Chart to full fields when client-side FilterText is entered and narrows back when cleared (R2-M1)', async () => {
        const comboConfig = {
            chartType: 'combo',
            categoryField: 'OrderDate',
            valueField: 'TotalGross',
            secondaryValueField: 'TotalGross',
            op: 'sum',
            secondaryOp: 'avg',
        };
        const { viewer, calls } = setupViewerWithRegistry(CHART_VIEW_TYPE_ID, [
            { viewTypeId: CHART_VIEW_TYPE_ID, config: comboConfig },
        ]);
        viewer.Config = { serverSideFiltering: false };

        viewer.ngOnInit();
        await flushAsync();

        // Initial load is narrowed strictly to ['ID', 'OrderDate', 'TotalGross']
        expect(calls).toHaveLength(1);
        expect(calls[0][0].Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
        expect(calls[0][0].Fields).not.toContain('WideBillingNotes');

        // Typing client-side FilterText expands fields so non-chart columns are searchable
        viewer.FilterText = 'cheese';
        await flushAsync();
        expect(calls).toHaveLength(2);
        expect(calls[1][0].Fields).toEqual(expect.arrayContaining(['ID', 'OrderDate', 'TotalGross', 'WideBillingNotes']));

        // Editing search text while already expanded (*) does NOT trigger redundant refetches
        viewer.FilterText = 'cheddar';
        await flushAsync();
        expect(calls).toHaveLength(2);

        // Clearing FilterText restores the narrowed projection cleanly
        viewer.FilterText = '';
        await flushAsync();
        expect(calls).toHaveLength(3);
        expect(calls[2][0].Fields).toEqual(['ID', 'OrderDate', 'TotalGross']);
    });
});
