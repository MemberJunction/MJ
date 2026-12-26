/**
 * Describing entities and view columns the way {@link ComposeColumnSQL} reads them.
 */
import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import type { DeclaredColumnKind, DeclaredTableName } from '@memberjunction/sql-parser';
import type { SourceColumn, SourceEntity } from './column-sql';

const TEXT_TYPES = new Set(['varchar', 'nvarchar', 'text', 'ntext', 'character varying', 'citext']);
const INTEGER_TYPES = new Set(['int', 'integer', 'bigint', 'smallint', 'tinyint', 'int2', 'int4', 'int8']);
const NUMBER_TYPES = new Set(['decimal', 'numeric', 'float', 'real', 'double precision', 'float4', 'float8']);

const OTHER_TYPES = new Set([
    'bit', 'boolean', 'bool', 'uniqueidentifier', 'uuid', 'date', 'time', 'datetime', 'datetime2', 'smalldatetime', 'datetimeoffset',
    'timestamp', 'timestamptz', 'timestamp with time zone', 'timestamp without time zone', 'time with time zone', 'time without time zone',
    'binary', 'varbinary', 'image', 'bytea', 'rowversion',
]);

/**
 * What a column holds, or null when that is not certain: a type of the database's own can be text.
 * Null too for fixed-length text, whose padding PostgreSQL drops when it is joined, and for `money`,
 * which SQL Server rounds after every step.
 */
export function ColumnKindOf(sqlType: string | null | undefined): DeclaredColumnKind | null {
    const type = (sqlType ?? '').trim().toLowerCase();
    if (TEXT_TYPES.has(type)) return 'text';
    if (INTEGER_TYPES.has(type)) return 'integer';
    if (NUMBER_TYPES.has(type)) return 'number';
    return OTHER_TYPES.has(type) ? 'other' : null;
}

const lower = (name: string): string => name.toLowerCase();

/** True when `table` names the view of `entity`, which has more columns than its table. */
export function NamesView(entity: EntityInfo, table: DeclaredTableName): boolean {
    return lower(entity.BaseView) === lower(table.Table) && lower(entity.BaseTable) !== lower(table.Table);
}

/**
 * The entity with the columns its view has, or only those its `table` has. The difference matters:
 * the database reads a name that a subquery's table lacks from the outer row.
 */
export function SourceEntityOf(entity: EntityInfo, extraColumns: readonly string[] = [], from: 'view' | 'table' = 'view'): SourceEntity {
    const fields = entity.Fields.filter(f => from === 'view' || !f.IsVirtual || f.IsComputed);
    const columns = new Map<string, SourceColumn>(fields.map((f: EntityFieldInfo) => [lower(f.Name), { Name: f.Name, Kind: ColumnKindOf(f.Type) }]));
    for (const name of extraColumns) {
        if (!columns.has(lower(name))) columns.set(lower(name), { Name: name, Kind: null });
    }
    const key = entity.FirstPrimaryKey?.Name ?? null; // first-pk-ok: a correlated subquery joins on one column, like any foreign-key target
    return { Name: entity.Name, PrimaryKey: key, Columns: columns, IsView: from === 'view' };
}

/** The entity whose base table or base view `table` names. Without a schema the name must be unique. */
export function EntityForTable(entities: readonly EntityInfo[], table: DeclaredTableName): EntityInfo | null {
    const name = lower(table.Table);
    const matches = entities.filter(e =>
        (!table.Schema || lower(e.SchemaName) === lower(table.Schema)) &&
        (lower(e.BaseTable) === name || lower(e.BaseView) === name));
    return matches.length === 1 ? matches[0] : null;
}
