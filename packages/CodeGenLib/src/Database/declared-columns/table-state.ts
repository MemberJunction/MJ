/**
 * What an entity's table really has: its columns, and whose expression each computed one holds. The
 * records alone do not say, because a run can stop between a table change and its record, and the
 * author of a table can have a computed column of the same name.
 */
import type { EntityInfo, IDeclaredColumn } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import type { ViewColumn } from './column-sql';
import { LoadTableColumns, type ExpressionOrigin, type TableColumn } from './computed-columns';
import { RecordsOf, type EntityColumns } from './declared-column-run';
import type { DeclaredMetadataContext } from './metadata-pass';
import { ColumnKindOf } from './view-columns';

export interface TableState {
    Columns: readonly TableColumn[];
    /** The origin of each computed column, keyed by lower-case name. */
    Origins: ReadonlyMap<string, ExpressionOrigin>;
}

const lower = (name: string): string => name.toLowerCase();

/** A computed expression reads bare table columns; other computed columns are not readable. */
export function ReadableTableColumns(entity: EntityInfo, columns: readonly TableColumn[], dialect: SQLDialect): Map<string, ViewColumn> {
    return new Map(columns.filter(c => !c.IsComputed).map(c => [lower(c.Name), {
        Name: c.Name,
        SQL: dialect.QuoteIdentifier(c.Name),
        Kind: ColumnKindOf(c.Type),
        Sources: [{ Entity: entity.Name, Field: c.Name }],
    }]));
}

/** True when the computed column `stored` has the expression of `declaration`. One that cannot be in a table never matches. */
async function holdsExpressionOf(
    context: DeclaredMetadataContext, entity: EntityInfo, declaration: IDeclaredColumn, stored: TableColumn, columns: readonly TableColumn[]
): Promise<boolean> {
    const readable = ReadableTableColumns(entity, columns, context.Dialect);
    const composed = context.Run.Preview(entity, declaration, readable);
    if (!composed || stored.Expression === null) return false;
    return stored.Expression === await context.Database.StoredExpression({
        Schema: entity.SchemaName, Table: entity.BaseTable, Columns: [...readable.values()].map(c => c.Name), SQL: composed.SQL,
    });
}

/** Reads the entity's table. The database is only asked about computed columns that are declared or have a record. */
export async function ReadTableState(context: DeclaredMetadataContext, declared: EntityColumns): Promise<TableState> {
    const { Entity: entity } = declared;
    const columns = await LoadTableColumns(sql => context.Database.Query(sql), entity.SchemaName, entity.BaseTable, context.Run.Platform, context.Dialect);
    const records = new Map([...RecordsOf(entity)].map(([name, record]) => [lower(name), record]));
    const origins = new Map<string, ExpressionOrigin>();
    for (const stored of columns.filter(c => c.IsComputed)) {
        const key = lower(stored.Name);
        const current = declared.Columns.find(c => lower(c.Column.Name) === key)?.Column;
        const recorded = records.get(key)?.Declaration as IDeclaredColumn | undefined;
        if (current && await holdsExpressionOf(context, entity, current, stored, columns)) origins.set(key, 'declared');
        else if (recorded && await holdsExpressionOf(context, entity, recorded, stored, columns)) origins.set(key, 'recorded');
        else origins.set(key, 'other');
    }
    return { Columns: columns, Origins: origins };
}
