import { describe, it, expect, vi } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import type { CellClassParams, ColDef, ColumnState, GridApi, ICellRendererParams } from 'ag-grid-community';
import { EntityInfo } from '@memberjunction/core';
import type { EntityFieldInfo, IMetadataProvider } from '@memberjunction/core';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';
import type { MJUserViewEntity_IColumnFormat as ColumnFormat } from '@memberjunction/core-entities';
import type { GridConditionalFormatRule } from '@memberjunction/viewing-core';

/**
 * Column styles in a saved grid state come from the view's author, not from the viewer.
 * The cell renderer must keep each style value inside the style attribute and drop any
 * value that is not a plain CSS colour.
 */

function makeEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'E0000009-0000-0000-0000-000000000001',
        Name: 'MJ: Test Accounts',
        Status: 'Active',
        BaseTable: 'TestAccount',
        BaseView: 'vwTestAccounts',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, DefaultInView: false },
            { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
        ],
    });
}

function makeGrid(entity: EntityInfo): EntityDataGridComponent {
    const cdr = { detectChanges: () => {}, markForCheck: () => {} } as unknown as ChangeDetectorRef;
    const elementRef = { nativeElement: { querySelector: () => null } } as unknown as ElementRef;
    const ngZone = { run: (fn: () => void) => fn(), runOutsideAngular: (fn: () => void) => fn() } as unknown as NgZone;
    const grid = new EntityDataGridComponent(cdr, elementRef, {} as never, ngZone);
    grid.Provider = { CurrentUser: null } as unknown as IMetadataProvider;
    (grid as unknown as { _entityInfo: EntityInfo })._entityInfo = entity;
    return grid;
}

type FormatterHost = { applyFieldFormatter(colDef: ColDef, field: EntityFieldInfo, format?: ColumnFormat): void };

function buildColDef(format: ColumnFormat): ColDef {
    const entity = makeEntity();
    const grid = makeGrid(entity);
    const field = entity.Fields.find(f => f.Name === 'Title')!;
    const colDef: ColDef = { field: 'Title' };
    (grid as unknown as FormatterHost).applyFieldFormatter(colDef, field, format);
    return colDef;
}

/** Mounts the renderer output the way AG Grid does: as HTML inside a span. */
function renderCell(format: ColumnFormat, value: string): HTMLElement {
    const colDef = buildColDef(format);
    const renderer = colDef.cellRenderer as (p: ICellRendererParams) => string;
    const host = document.createElement('span');
    host.innerHTML = renderer({ value, data: { Title: value } } as ICellRendererParams);
    return host;
}

const MARKUP_VALUE = 'red"><img src=x data-marker="1">';

describe('EntityDataGridComponent cell style from grid state', () => {
    it('keeps a cell colour with markup inside the style attribute', () => {
        const host = renderCell({ cellStyle: { color: MARKUP_VALUE } }, 'Acme');
        expect(host.querySelector('img')).toBeNull();
        expect(host.querySelector('[data-marker]')).toBeNull();
        expect(host.textContent).toBe('Acme');
    });

    it('keeps a cell background colour with markup inside the style attribute', () => {
        const host = renderCell({ cellStyle: { backgroundColor: MARKUP_VALUE } }, 'Acme');
        expect(host.querySelector('img')).toBeNull();
        expect(host.textContent).toBe('Acme');
    });

    it('drops a cell colour that is not a valid CSS colour', () => {
        const host = renderCell({ cellStyle: { color: 'red; background-image: url(x)' } }, 'Acme');
        const styled = host.querySelector('[style]');
        expect(styled?.getAttribute('style') ?? '').not.toContain('background-image');
    });

    it('drops a header colour that is not a valid CSS colour', () => {
        const colDef = buildColDef({ headerStyle: { color: 'red; background-image: url(x)', backgroundColor: '#00ff00' } });
        const headerStyle = (colDef as ColDef & { headerStyle?: Record<string, string> }).headerStyle ?? {};
        expect(headerStyle['color']).toBeUndefined();
        expect(headerStyle['backgroundColor']).toBe('#00ff00');
    });
});

describe('EntityDataGridComponent P2 — column unpinning & conditional heatmap reset', () => {
    function makeScoreEntity(): EntityInfo {
        return new EntityInfo({
            ID: 'E0000009-0000-0000-0000-000000000002',
            Name: 'MJ: Test Deals',
            Status: 'Active',
            BaseTable: 'TestDeal',
            BaseView: 'vwTestDeals',
            Fields: [
                { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, DefaultInView: false },
                { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 100, AllowsNull: false, DefaultInView: true },
                { ID: 'F3', Name: 'Score', Type: 'int', SQLFullType: 'int', AllowsNull: true, DefaultInView: true },
            ],
        });
    }

    it('explicitly sets pinned: null on columnDefs and applyColumnState when pins are cleared or unpinned', () => {
        const entity = makeScoreEntity();
        const grid = makeGrid(entity);
        const applyColumnState = vi.fn();
        const setGridOption = vi.fn();
        const refreshHeader = vi.fn();
        (grid as unknown as { gridApi: Partial<GridApi> }).gridApi = {
            isDestroyed: () => false,
            applyColumnState,
            setGridOption,
            refreshHeader,
            getColumnState: () => [{ colId: 'Title', pinned: 'left' } as ColumnState],
        };

        grid.AgColumnDefs = [{ field: 'Title', pinned: 'left' }, { field: 'Score', pinned: 'right' }];
        grid.PinnedLeftFields = ['Title'];
        grid.PinnedRightFields = ['Score'];
        applyColumnState.mockClear();

        // Clear all pins -> AG Grid MUST receive explicit pinned: null (never undefined)
        grid.PinnedLeftFields = [];
        grid.PinnedRightFields = [];

        expect(grid.AgColumnDefs[0].pinned).toBeNull();
        expect(grid.AgColumnDefs[1].pinned).toBeNull();
        expect(applyColumnState).toHaveBeenCalled();
        const lastCall = applyColumnState.mock.calls[applyColumnState.mock.calls.length - 1][0] as { state: ColumnState[] };
        expect(lastCall.state).toEqual([
            { colId: 'Title', pinned: null },
            { colId: 'Score', pinned: null },
        ]);
    });

    it('explicitly clears backgroundColor and conditional inline styles when a heatmap cell value becomes null', () => {
        const entity = makeScoreEntity();
        const grid = makeGrid(entity);
        const rule: GridConditionalFormatRule = {
            id: 'r-heat',
            field: 'Score',
            operator: 'gte',
            value: 0,
            style: 'heatmap',
            tone: 'brand',
        };
        grid.RowData = [{ ID: '1', Title: 'High', Score: 100 }, { ID: '2', Title: 'Empty', Score: null }];
        grid.ConditionalFormatRules = [rule];

        const scoreCol = grid.AgColumnDefs.find((c) => c.field === 'Score');
        expect(scoreCol).toBeDefined();
        const styleFn = scoreCol!.cellStyle as (params: CellClassParams) => Record<string, string> | null;

        // First render with numeric value -> heatmap background applied
        const matchedStyle = styleFn({ value: 100 } as CellClassParams);
        expect(matchedStyle?.['backgroundColor']).toContain('color-mix(');

        // Recycled cell now receives null -> MUST explicitly reset backgroundColor / color / fontWeight to ''
        const clearedStyle = styleFn({ value: null } as CellClassParams);
        expect(clearedStyle).not.toBeNull();
        expect(clearedStyle?.['backgroundColor']).toBe('');
        expect(clearedStyle?.['--mj-cf-intensity']).toBe('');
        expect(clearedStyle?.['color']).toBe('');
        expect(clearedStyle?.['fontWeight']).toBe('');
    });
});
