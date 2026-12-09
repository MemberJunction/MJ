import { describe, expect, it } from 'vitest';
import { EntityFieldInfo, EntityInfo } from '../generic/entityInfo';
import { CompositeFilter } from '../generic/filters/compositeFilter';
import {
    CanonicalCompositeFilterKey,
    CompositeFilterSQLCompiler,
} from '../generic/filters/compositeFilterSQL';
import type { CompositeFilterDescriptor, FilterNode } from '../generic/filters/filter.types';

function makeField(name: string, tsType: 'string' | 'number' | 'boolean' | 'Date', sqlType: string): EntityFieldInfo {
    const f = new EntityFieldInfo({
        ID: `golden-${name}`,
        Name: name,
        Sequence: 1,
        Type: sqlType,
        AllowsNull: true,
    });
    Object.defineProperty(f, 'TSType', { value: tsType, configurable: true });
    return f;
}

function makeOrdersEntity(): EntityInfo {
    const entity = new EntityInfo({
        ID: '10000000-0000-0000-0000-000000000099',
        Name: 'Orders',
        BaseTable: 'Order',
        BaseView: 'vwOrders',
        SchemaName: '__mj',
    });
    Object.defineProperty(entity, '_fields', {
        value: [
            makeField('Status', 'string', 'nvarchar'),
            makeField('Amount', 'number', 'decimal'),
            makeField('IsPriority', 'boolean', 'bit'),
            makeField('OrderedAt', 'Date', 'datetimeoffset'),
        ],
        writable: true,
        configurable: true,
    });
    return entity;
}

describe('CompositeFilter legacy golden regression suite (dual-dialect + in-memory)', () => {
    const entity = makeOrdersEntity();

    const goldenCases: Array<{
        name: string;
        filter: CompositeFilterDescriptor;
        sqlServer: string;
        postgres: string;
        literalSqlServer: string;
        evalMatch: Record<string, unknown>;
        evalMiss: Record<string, unknown>;
    }> = [
        {
            name: 'simple equality + numeric threshold + boolean',
            filter: {
                logic: 'and',
                filters: [
                    { field: 'Status', operator: 'eq', value: 'Open' },
                    { field: 'Amount', operator: 'gte', value: 100 },
                    { field: 'IsPriority', operator: 'eq', value: true },
                ],
            },
            sqlServer: '([Status] = @f0) AND ([Amount] >= @f1) AND ([IsPriority] = @f2)',
            postgres: '("Status" = @f0) AND ("Amount" >= @f1) AND ("IsPriority" = @f2)',
            literalSqlServer: `([Status] = 'Open') AND ([Amount] >= 100) AND ([IsPriority] = 1)`,
            evalMatch: { Status: 'Open', Amount: 150, IsPriority: true },
            evalMiss: { Status: 'Open', Amount: 50, IsPriority: true },
        },
        {
            name: 'nested OR with contains, startswith, in, notin, and between',
            filter: {
                logic: 'and',
                filters: [
                    {
                        logic: 'or',
                        filters: [
                            { field: 'Status', operator: 'contains', value: "O'Brien" },
                            { field: 'Status', operator: 'startswith', value: '50%' },
                        ],
                    },
                    { field: 'Amount', operator: 'between', value: [10, 500] },
                    { field: 'Status', operator: 'notin', value: ['Archived', 'Deleted'] },
                ],
            },
            sqlServer: `(([Status] LIKE @f0) OR ([Status] LIKE @f1)) AND ([Amount] BETWEEN @f2 AND @f3) AND ([Status] NOT IN (@f4, @f5))`,
            postgres: `(("Status" LIKE @f0) OR ("Status" LIKE @f1)) AND ("Amount" BETWEEN @f2 AND @f3) AND ("Status" NOT IN (@f4, @f5))`,
            literalSqlServer: `(([Status] LIKE '%O''Brien%') OR ([Status] LIKE '50[%]%')) AND ([Amount] BETWEEN 10 AND 500) AND ([Status] NOT IN ('Archived', 'Deleted'))`,
            evalMatch: { Status: "O'Brien Co", Amount: 250 },
            evalMiss: { Status: 'Other', Amount: 250 },
        },
        {
            name: 'null and empty string checks with source-prefixed entity field',
            filter: {
                logic: 'and',
                filters: [
                    { field: 'Orders.Status', operator: 'isnotempty', value: null },
                    { field: 'OrderedAt', operator: 'isnull', value: null },
                ],
            },
            sqlServer: `([Status] IS NOT NULL AND [Status] <> '') AND ([OrderedAt] IS NULL)`,
            postgres: `("Status" IS NOT NULL AND "Status" <> '') AND ("OrderedAt" IS NULL)`,
            literalSqlServer: `([Status] IS NOT NULL AND [Status] <> '') AND ([OrderedAt] IS NULL)`,
            evalMatch: { Status: 'Open', OrderedAt: null },
            evalMiss: { Status: '', OrderedAt: null },
        },
        {
            name: 'empty group evaluates true and compiles to empty clause',
            filter: { logic: 'and', filters: [] },
            sqlServer: '',
            postgres: '',
            literalSqlServer: '',
            evalMatch: { Status: 'Anything' },
            evalMiss: { Status: 'Anything' },
        },
    ];

    for (const tc of goldenCases) {
        it(`preserves exact SQL, literal SQL, canonical key, and Evaluate semantics for: ${tc.name}`, () => {
            const ss = CompositeFilterSQLCompiler.Compile(tc.filter, entity, {
                platform: 'sqlserver',
                allowSourcePrefix: true,
            });
            const pg = CompositeFilterSQLCompiler.Compile(tc.filter, entity, {
                platform: 'postgresql',
                allowSourcePrefix: true,
            });
            const lit = CompositeFilterSQLCompiler.CompileLiteral(tc.filter, entity, {
                platform: 'sqlserver',
                allowSourcePrefix: true,
                coerceNullBooleanToFalse: true,
            });

            expect(ss.whereClause).toBe(tc.sqlServer);
            expect(pg.whereClause).toBe(tc.postgres);
            expect(lit).toBe(tc.literalSqlServer);

            const cf = CompositeFilter.FromDescriptor(tc.filter);
            expect(CanonicalCompositeFilterKey(tc.filter)).toBe(CanonicalCompositeFilterKey(cf));
            expect(cf.Evaluate({ '': tc.evalMatch, Orders: tc.evalMatch })).toBe(true);
            if (tc.filter.filters.length > 0) {
                expect(cf.Evaluate({ '': tc.evalMiss, Orders: tc.evalMiss })).toBe(false);
            }
        });
    }

    it('preserves legacy degenerate empty FilterState normalization in CompositeFilter while keeping SQL compiler strict', () => {
        for (const emptyShape of [{}, [], { logic: 'and' }, { logic: 'or' }, { filters: [] }] as unknown as FilterNode[]) {
            expect(CompositeFilter.FromDescriptor(emptyShape).Evaluate({ '': { Status: 'Open' } })).toBe(true);
            expect(() => CompositeFilterSQLCompiler.Compile(emptyShape, entity)).toThrow(/Invalid filter descriptor/i);
        }
    });
});
