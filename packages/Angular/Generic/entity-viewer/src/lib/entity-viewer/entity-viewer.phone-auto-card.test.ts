import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import { EntityInfo, type IMetadataProvider, type RunViewResult } from '@memberjunction/core';
import { UserInfoEngine, type MJUserViewEntityExtended, type MJViewTypeEntity } from '@memberjunction/core-entities';
import { EntityViewerComponent } from './entity-viewer.component';
import { GridViewType } from '../view-types/descriptors/grid-view-type';
import { CardsViewType } from '../view-types/descriptors/cards-view-type';
import { ViewTypeEngine } from '../view-types/view-type.engine';

const GRID_VIEW_TYPE_ID = '33333333-3333-4333-8333-333333333333';
const CARDS_VIEW_TYPE_ID = '44444444-4444-4444-8444-444444444444';

const CONTACTS_ENTITY = new EntityInfo({
    ID: 'E0000009-0000-0000-0000-000000000001',
    Name: 'Contacts',
    Status: 'Active',
    BaseTable: 'Contact',
    BaseView: 'vwContacts',
    Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', IsPrimaryKey: true, AllowsNull: false },
        { ID: 'F2', Name: 'Name', Type: 'nvarchar', Length: 100, AllowsNull: true, DefaultInView: true },
    ],
});

function stubPhoneViewport(isPhone: boolean): void {
    const mockMql = {
        matches: isPhone,
        media: '(max-width: 768px)',
        onchange: null,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
    vi.stubGlobal('window', {
        matchMedia: vi.fn(() => mockMql),
    });
}

function createViewer(options: {
    viewTypeIdInput?: string | null;
    savedViewTypeId?: string | null;
    userDefaultViewTypeId?: string | null;
} = {}): EntityViewerComponent {
    const provider = {
        CurrentUser: { ID: 'user-1' },
        RunViews: vi.fn(async (): Promise<RunViewResult[]> => [
            { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 } as unknown as RunViewResult,
        ]),
    } as unknown as IMetadataProvider;

    const gridDescriptor = new GridViewType();
    const cardsDescriptor = new CardsViewType();

    vi.spyOn(ViewTypeEngine, 'Instance', 'get').mockReturnValue({
        Config: vi.fn(async () => undefined),
        EnsureAvailabilityData: vi.fn(async () => undefined),
        GetAvailableViewTypeRows: vi.fn(() => [
            { ViewType: { ID: GRID_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: gridDescriptor },
            { ViewType: { ID: CARDS_VIEW_TYPE_ID } as MJViewTypeEntity, Descriptor: cardsDescriptor },
        ]),
    } as unknown as ViewTypeEngine);

    const savedSetting = options.userDefaultViewTypeId
        ? JSON.stringify({ viewTypeId: options.userDefaultViewTypeId })
        : undefined;

    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue({
        Config: vi.fn(async () => undefined),
        GetSetting: vi.fn(() => savedSetting),
        SetSettingDebounced: vi.fn(),
    } as unknown as UserInfoEngine);

    const cdr = { detectChanges: vi.fn(), markForCheck: vi.fn() } as unknown as ChangeDetectorRef;
    const ngZone = {
        run: <T>(fn: () => T) => fn(),
        runOutsideAngular: <T>(fn: () => T) => fn(),
    } as unknown as NgZone;
    const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef<HTMLElement>;

    const viewer = new EntityViewerComponent(cdr, ngZone, elementRef);
    viewer.Provider = provider;
    viewer.Entity = CONTACTS_ENTITY;
    if (options.viewTypeIdInput) {
        viewer.ViewTypeID = options.viewTypeIdInput;
    }
    if (options.savedViewTypeId) {
        viewer.ViewEntity = {
            ID: 'saved-view-1',
            Name: 'Grid Saved View',
            EntityID: CONTACTS_ENTITY.ID,
            ViewTypeID: options.savedViewTypeId,
            WhereClause: '',
            OrderByClause: '',
            SmartFilterEnabled: false,
            PropertiesObject: null,
            DisplayStateObject: { defaultMode: 'grid', viewTypeConfigs: [] },
        } as unknown as MJUserViewEntityExtended;
    }
    return viewer;
}

async function flushAsyncInit(): Promise<void> {
    await new Promise<void>(resolve => setTimeout(resolve, 0));
}

describe('EntityViewerComponent phone viewport auto-Card view', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('defaults to CardsViewType on phone viewports (<= 768px) when no view mode was explicitly chosen', async () => {
        stubPhoneViewport(true);
        const viewer = createViewer();
        viewer.ngOnInit();
        await flushAsyncInit();

        expect(viewer.ActiveViewTypeKey).toBe('CardsViewType');
    });

    it('allows switching back to GridViewType on phone viewports and keeps the explicit choice', async () => {
        stubPhoneViewport(true);
        const viewer = createViewer();
        viewer.ngOnInit();
        await flushAsyncInit();

        expect(viewer.ActiveViewTypeKey).toBe('CardsViewType');

        const gridOption = viewer.AvailableViewTypes.find(o => o.key === 'GridViewType');
        expect(gridOption).toBeDefined();
        viewer.SelectViewType(gridOption!);

        expect(viewer.ActiveViewTypeKey).toBe('GridViewType');
    });

    it('honors an explicit ViewTypeID input even on phone viewports', async () => {
        stubPhoneViewport(true);
        const viewer = createViewer({ viewTypeIdInput: GRID_VIEW_TYPE_ID });
        viewer.ngOnInit();
        await flushAsyncInit();

        expect(viewer.ActiveViewTypeKey).toBe('GridViewType');
    });

    it('honors a saved UserView ViewTypeID even on phone viewports', async () => {
        stubPhoneViewport(true);
        const viewer = createViewer({ savedViewTypeId: GRID_VIEW_TYPE_ID });
        viewer.ngOnInit();
        await flushAsyncInit();

        expect(viewer.ActiveViewTypeKey).toBe('GridViewType');
    });

    it('keeps GridViewType as the default on desktop viewports (> 768px)', async () => {
        stubPhoneViewport(false);
        const viewer = createViewer();
        viewer.ngOnInit();
        await flushAsyncInit();

        expect(viewer.ActiveViewTypeKey).toBe('GridViewType');
    });
});
