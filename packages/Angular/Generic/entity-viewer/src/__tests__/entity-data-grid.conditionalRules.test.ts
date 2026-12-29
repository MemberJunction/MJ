import { describe, it, expect } from 'vitest';
import type { ChangeDetectorRef, ElementRef, NgZone } from '@angular/core';
import type { CellClassParams, CellStyle } from 'ag-grid-community';
import { EntityInfo } from '@memberjunction/core';
import type { IMetadataProvider } from '@memberjunction/core';
import type {
    MJUserViewEntity_IColumnConditionalRule as ColumnConditionalRule,
    ViewGridState,
} from '@memberjunction/core-entities';
import type { GridConditionalFormatRule } from '@memberjunction/viewing-core';
import { EntityDataGridComponent } from '../lib/entity-data-grid/entity-data-grid.component';

/**
 * Regression test for #6345:
 * EntityDataGridComponent must read and apply User View GridState
 * `columnSettings[].format.conditionalRules` when building column definitions
 * so value/status styling configured in view JSON actually renders.
 */

function makeEntity(): EntityInfo {
    return new EntityInfo({
        ID: 'E0000009-0000-0000-0000-000000006345',
        Name: 'MJ: Test Deals',
        Status: 'Active',
        BaseTable: 'TestDeal',
        BaseView: 'vwTestDeals',
        Fields: [
            { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', SQLFullType: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true, DefaultInView: false },
            { ID: 'F2', Name: 'Status', Type: 'nvarchar', Length: 50, AllowsNull: true, DefaultInView: true },
            { ID: 'F3', Name: 'Amount', Type: 'decimal', SQLFullType: 'decimal(18,2)', AllowsNull: true, DefaultInView: true },
            { ID: 'F4', Name: 'Score', Type: 'int', SQLFullType: 'int', AllowsNull: true, DefaultInView: true },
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

function applyGridState(grid: EntityDataGridComponent, columnSettings: ViewGridState['columnSettings']): void {
    grid.GridState = { columnSettings };
}

function getCellStyleFn(
    grid: EntityDataGridComponent,
    fieldName: string
): (params: CellClassParams) => CellStyle | null | undefined {
    const colDef = grid.AgColumnDefs.find(c => c.field === fieldName);
    expect(colDef).toBeDefined();
    expect(typeof colDef!.cellStyle).toBe('function');
    return colDef!.cellStyle as (params: CellClassParams) => CellStyle | null | undefined;
}

function makeParams(value: unknown): CellClassParams {
    return { value } as CellClassParams;
}

describe('EntityDataGridComponent GridState format.conditionalRules (#6345)', () => {
    it('applies matching equals rule styles from GridState columnSettings[].format.conditionalRules', () => {
        const grid = makeGrid(makeEntity());
        const rules: ColumnConditionalRule[] = [
            {
                condition: 'equals',
                value: 'Abandoned',
                style: { color: '#991b1b', backgroundColor: '#fee2e2', bold: true },
            },
            {
                condition: 'equals',
                value: 'Won',
                style: { color: '#065f46', backgroundColor: '#d1fae5', italic: true, underline: true },
            },
        ];

        applyGridState(grid, [
            {
                ID: 'F2',
                Name: 'Status',
                DisplayName: 'Status',
                orderIndex: 0,
                format: { conditionalRules: rules },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Status');
        const abandoned = styleFn(makeParams('abandoned'));
        expect(abandoned?.['color']).toBe('#991b1b');
        expect(abandoned?.['backgroundColor']).toBe('#fee2e2');
        expect(abandoned?.['fontWeight']).toBe('bold');
        expect(abandoned?.['fontStyle']).toBe('');
        expect(abandoned?.['textDecoration']).toBe('');

        const won = styleFn(makeParams('Won'));
        expect(won?.['color']).toBe('#065f46');
        expect(won?.['backgroundColor']).toBe('#d1fae5');
        expect(won?.['fontWeight']).toBe('');
        expect(won?.['fontStyle']).toBe('italic');
        expect(won?.['textDecoration']).toBe('underline');

        // Unmatched / recycled cell explicitly clears inline styles
        const open = styleFn(makeParams('Open'));
        expect(open).toEqual({
            fontWeight: '',
            fontStyle: '',
            textDecoration: '',
            color: '',
            backgroundColor: '',
        });
    });

    it('evaluates rules in order and applies first matching rule', () => {
        const grid = makeGrid(makeEntity());
        applyGridState(grid, [
            {
                ID: 'F3',
                Name: 'Amount',
                DisplayName: 'Amount',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        { condition: 'greaterThanOrEqual', value: '1000', style: { backgroundColor: '#d1fae5' } },
                        { condition: 'greaterThan', value: 100, style: { backgroundColor: '#fef3c7' } },
                    ],
                },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Amount');
        expect(styleFn(makeParams(1000))?.['backgroundColor']).toBe('#d1fae5');
        expect(styleFn(makeParams(500))?.['backgroundColor']).toBe('#fef3c7');
        expect(styleFn(makeParams(50))?.['backgroundColor']).toBe('');
    });

    it('supports numeric comparison conditions including string inputs from the config panel', () => {
        const grid = makeGrid(makeEntity());
        applyGridState(grid, [
            {
                ID: 'F4',
                Name: 'Score',
                DisplayName: 'Score',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        { condition: 'lessThan', value: '10', style: { color: '#991b1b' } },
                        { condition: 'lessThanOrEqual', value: 20, style: { color: '#92400e' } },
                        { condition: 'between', value: '30', value2: '50' as unknown as number, style: { color: '#1e40af' } },
                        { condition: 'greaterThan', value: 80, style: { color: '#065f46' } },
                    ],
                },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Score');
        expect(styleFn(makeParams(5))?.['color']).toBe('#991b1b');
        expect(styleFn(makeParams(20))?.['color']).toBe('#92400e');
        expect(styleFn(makeParams(40))?.['color']).toBe('#1e40af');
        expect(styleFn(makeParams(90))?.['color']).toBe('#065f46');
        expect(styleFn(makeParams(25))?.['color']).toBe('');
        expect(styleFn(makeParams(null))?.['color']).toBe('');
    });

    it('supports string, notEquals, notContains, isEmpty, and isNotEmpty conditions', () => {
        const grid = makeGrid(makeEntity());
        const notContainsRule = {
            condition: 'notContains',
            value: 'active',
            style: { backgroundColor: '#fee2e2' },
        } as unknown as ColumnConditionalRule;

        applyGridState(grid, [
            {
                ID: 'F2',
                Name: 'Status',
                DisplayName: 'Status',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        { condition: 'isEmpty', style: { backgroundColor: '#f3f4f6' } },
                        { condition: 'startsWith', value: 'pend', style: { backgroundColor: '#fef3c7' } },
                        { condition: 'endsWith', value: 'won', style: { backgroundColor: '#d1fae5' } },
                        { condition: 'contains', value: 'review', style: { backgroundColor: '#dbeafe' } },
                        { condition: 'notEquals', value: 'Active', style: { color: '#991b1b' } },
                        notContainsRule,
                        { condition: 'isNotEmpty', style: { bold: true } },
                    ],
                },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Status');
        expect(styleFn(makeParams(null))?.['backgroundColor']).toBe('#f3f4f6');
        expect(styleFn(makeParams('   '))?.['backgroundColor']).toBe('#f3f4f6');
        expect(styleFn(makeParams('Pending Approval'))?.['backgroundColor']).toBe('#fef3c7');
        expect(styleFn(makeParams('Closed Won'))?.['backgroundColor']).toBe('#d1fae5');
        expect(styleFn(makeParams('In Review'))?.['backgroundColor']).toBe('#dbeafe');
        expect(styleFn(makeParams('Abandoned'))?.['color']).toBe('#991b1b');
        expect(styleFn(makeParams('Active'))?.['fontWeight']).toBe('bold');
        expect(styleFn(makeParams('Active'))?.['color']).toBe('');
    });

    it('supports notContains when it is reached before a fallback rule', () => {
        const grid = makeGrid(makeEntity());
        applyGridState(grid, [
            {
                ID: 'F2',
                Name: 'Status',
                DisplayName: 'Status',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        {
                            condition: 'notContains',
                            value: 'open',
                            style: { backgroundColor: '#fee2e2' },
                        } as unknown as ColumnConditionalRule,
                    ],
                },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Status');
        expect(styleFn(makeParams('Abandoned'))?.['backgroundColor']).toBe('#fee2e2');
        expect(styleFn(makeParams('Open Deal'))?.['backgroundColor']).toBe('');
        expect(styleFn(makeParams(null))?.['backgroundColor']).toBe('');
    });

    it('sanitizes unsafe CSS color values in conditional rules', () => {
        const grid = makeGrid(makeEntity());
        applyGridState(grid, [
            {
                ID: 'F2',
                Name: 'Status',
                DisplayName: 'Status',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        {
                            condition: 'equals',
                            value: 'Bad',
                            style: {
                                color: 'red; background-image: url(x)',
                                backgroundColor: 'red"><img src=x>',
                                bold: true,
                            },
                        },
                    ],
                },
            },
        ]);

        const styleFn = getCellStyleFn(grid, 'Status');
        const result = styleFn(makeParams('Bad'));
        expect(result?.['color']).toBe('');
        expect(result?.['backgroundColor']).toBe('');
        expect(result?.['fontWeight']).toBe('bold');
    });

    it('composes cleanly with runtime ConditionalFormatRules on the same column', () => {
        const grid = makeGrid(makeEntity());
        grid.RowData = [{ ID: '1', Status: 'Abandoned', Score: 100 }];
        applyGridState(grid, [
            {
                ID: 'F4',
                Name: 'Score',
                DisplayName: 'Score',
                orderIndex: 0,
                format: {
                    conditionalRules: [
                        {
                            condition: 'greaterThanOrEqual',
                            value: 50,
                            style: { color: '#065f46', bold: true },
                        },
                    ],
                },
            },
        ]);
        const v2Rule: GridConditionalFormatRule = {
            id: 'heat-score',
            field: 'Score',
            op: 'gte',
            value: 0,
            style: 'heatmap',
            tone: 'brand',
        };
        grid.ConditionalFormatRules = [v2Rule];

        const styleFn = getCellStyleFn(grid, 'Score');
        const high = styleFn(makeParams(100));
        expect(high?.['color']).toBe('#065f46');
        expect(high?.['fontWeight']).toBe('bold');
        expect(String(high?.['backgroundColor'] ?? '')).toContain('color-mix(');
    });
});
