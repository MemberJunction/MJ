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
    ],
});

function createSavedView(viewTypeId: string): MJUserViewEntityExtended {
    return {
        ID: `view-for-${viewTypeId}`,
        Name: 'Saved View',
        EntityID: ORDERS_ENTITY.ID,
        ViewTypeID: viewTypeId,
        WhereClause: '',
        OrderByClause: '',
        SmartFilterEnabled: false,
        PropertiesObject: null,
        DisplayStateObject: { defaultMode: 'grid', viewTypeConfigs: [] },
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

    function setupViewerWithRegistry(viewTypeId: string): {
        viewer: EntityViewerComponent;
        calls: RunViewParams[][];
    } {
        const calls: RunViewParams[][] = [];
        const provider = {
            CurrentUser: { ID: 'user-1' },
            RunViews: vi.fn(async (paramsList: RunViewParams[]): Promise<RunViewResult[]> => {
                calls.push(paramsList);
                return paramsList.map(
                    () =>
                        ({
                            Success: true,
                            Results: [{ ID: 'o-1', Status: 'Open', Region: 'West', Amount: 100 }],
                            RowCount: 1,
                            TotalRowCount: 6185,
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
        viewer.ViewEntity = createSavedView(viewTypeId);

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
});
