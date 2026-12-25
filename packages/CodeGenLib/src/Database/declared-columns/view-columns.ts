/**
 * Describing entities and view columns the way {@link ComposeColumnSQL} reads them.
 */
import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import type { DeclaredColumnKind, DeclaredTableName } from '@memberjunction/sql-parser';
import type { SourceEntity } from './column-sql';

const TEXT_TYPES = new Set(['char', 'varchar', 'nchar', 'nvarchar', 'text', 'ntext', 'character', 'character varying', 'bpchar', 'citext']);
const INTEGER_TYPES = new Set(['int', 'integer', 'bigint', 'smallint', 'tinyint', 'int2', 'int4', 'int8']);
const NUMBER_TYPES = new Set(['decimal', 'numeric', 'money', 'smallmoney', 'float', 'real', 'double precision', 'float4', 'float8']);

export function ColumnKindOf(sqlType: string | null | undefined): DeclaredColumnKind {
    const type = (sqlType ?? '').trim().toLowerCase();
    if (TEXT_TYPES.has(type)) return 'text';
    if (INTEGER_TYPES.has(type)) return 'integer';
    return NUMBER_TYPES.has(type) ? 'number' : 'other';
}

const lower = (name: string): string => name.toLowerCase();

export function SourceEntityOf(entity: EntityInfo, extraColumns: readonly string[] = []): SourceEntity {
    const columns = new Map(entity.Fields.map((f: EntityFieldInfo) => [lower(f.Name), { Name: f.Name, Kind: ColumnKindOf(f.Type) }]));
    for (const name of extraColumns) {
        if (!columns.has(lower(name))) columns.set(lower(name), { Name: name, Kind: 'other' });
    }
    const key = entity.FirstPrimaryKey?.Name ?? null; // first-pk-ok: a correlated subquery joins on one column, like any foreign-key target
    return { Name: entity.Name, PrimaryKey: key, Columns: columns };
}

/** The entity whose base table or base view `table` names. Without a schema the name must be unique. */
export function EntityForTable(entities: readonly EntityInfo[], table: DeclaredTableName): EntityInfo | null {
    const name = lower(table.Table);
    const matches = entities.filter(e =>
        (!table.Schema || lower(e.SchemaName) === lower(table.Schema)) &&
        (lower(e.BaseTable) === name || lower(e.BaseView) === name));
    return matches.length === 1 ? matches[0] : null;
}
