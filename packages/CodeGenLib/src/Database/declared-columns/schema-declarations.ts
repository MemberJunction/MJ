/**
 * Merges the schema declarations an entity carries in `Configuration.AdditionalSchemaInfo`
 * with the external `additionalSchemaInfo.json` file.
 *
 * The result has the file's own shape (schema names as keys, one object per table, plus the
 * top-level sections), so every reader of the file reads both places. Entries match on their
 * own key; for the same entry in both, `Configuration` wins as a whole.
 */
import type { IEntityAdditionalSchemaInfo, IFieldSettings } from '@memberjunction/core';

/** A config object in the shape of `additionalSchemaInfo.json`. */
export type SchemaInfoConfig = Record<string, unknown>;

/** The parts of an entity the merge reads. */
export interface DeclaringEntity {
    Name: string;
    SchemaName: string;
    BaseTable: string;
    AdditionalSchemaInfo: IEntityAdditionalSchemaInfo;
}

/** One table's entry in the file shape. */
type TableEntry = Record<string, unknown> & { TableName: string };

type ListEntry = Record<string, unknown>;

/** Top-level keys of the file that are not schema names. */
const SECTION_KEYS: ReadonlySet<string> = new Set([
    '$schema', 'description', 'version', 'VirtualEntities', 'ISARelationships', 'MaterializedBaseViews',
    'Entities', 'Tables', 'Schemas',
]);

const same = (a: unknown, b: unknown): boolean =>
    typeof a === 'string' && typeof b === 'string' && a.trim().toLowerCase() === b.trim().toLowerCase();

const isObject = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value);

const objects = (value: unknown): ListEntry[] => (Array.isArray(value) ? value.filter(isObject) : []);

/** True when a file `Fields` entry is a field setting (`{ Name, Field }`) rather than a value list (`{ FieldName }`). */
export function IsFieldSettingsEntry(entry: unknown): entry is IFieldSettings & ListEntry {
    return isObject(entry) && typeof entry.Name === 'string' && isObject(entry.Field);
}

/** One entry holding everything two entries for the same table declare. */
function combineTables(first: TableEntry, second: TableEntry): TableEntry {
    const combined: TableEntry = { ...first };
    for (const [property, value] of Object.entries(second)) {
        if (property === 'TableName') continue;
        const current = combined[property];
        combined[property] = Array.isArray(current) && Array.isArray(value) ? [...current, ...value] : value;
    }
    return combined;
}

const tableKey = (schema: string, table: string): string => `${schema.trim()}.${table.trim()}`.toLowerCase();

/**
 * The file's table entries by schema, whichever of its two formats it uses, with a table listed
 * more than once combined into one entry. The legacy flat `Tables` array carries the schema on
 * each entry.
 */
export function FileTables(file: SchemaInfoConfig | null): Array<{ SchemaName: string; Table: TableEntry }> {
    if (!file) return [];
    const isTable = (t: ListEntry): t is TableEntry => typeof t.TableName === 'string';
    const listed = Array.isArray(file.Tables)
        ? objects(file.Tables).filter(isTable).map(Table => ({
            SchemaName: typeof Table.SchemaName === 'string' ? Table.SchemaName : 'dbo',
            Table,
        }))
        : Object.entries(file)
            .filter(([key, value]) => !SECTION_KEYS.has(key) && Array.isArray(value))
            .flatMap(([SchemaName, value]) => objects(value).filter(isTable).map(Table => ({ SchemaName, Table })));
    const tables = new Map<string, { SchemaName: string; Table: TableEntry }>();
    for (const entry of listed) {
        const key = tableKey(entry.SchemaName, entry.Table.TableName);
        const known = tables.get(key);
        tables.set(key, known ? { SchemaName: known.SchemaName, Table: combineTables(known.Table, entry.Table) } : entry);
    }
    return [...tables.values()];
}

/** The file's entry for one table. */
export function FileTableFor(file: SchemaInfoConfig | null, schemaName: string, tableName: string): TableEntry | undefined {
    const key = tableKey(schemaName, tableName);
    return FileTables(file).find(t => tableKey(t.SchemaName, t.Table.TableName) === key)?.Table;
}

/**
 * Combines two lists whose entries match on `keyOf`. An entry in both keeps `preferred`'s whole
 * object, and the loss of the file's is logged.
 */
function mergeList(
    fileList: ListEntry[],
    preferred: ReadonlyArray<object>,
    keyOf: (entry: ListEntry) => string | null,
    describe: (key: string) => string,
    log: (message: string) => void
): ListEntry[] {
    const wins = preferred.filter(isObject);
    const taken = new Set(wins.map(keyOf).filter((k): k is string => k !== null));
    const kept = fileList.filter(entry => {
        const key = keyOf(entry);
        if (key === null || !taken.has(key)) return true;
        log(`${describe(key)} is declared in both Configuration and additionalSchemaInfo.json; Configuration is used.`);
        return false;
    });
    return [...kept, ...wins];
}

const keyFrom = (property: string) => (entry: ListEntry): string | null => {
    const value = entry[property];
    return typeof value === 'string' ? value.trim().toLowerCase() : null;
};

/** File `Fields` entries hold two kinds; value lists and settings never replace each other. */
const valueListKey = (entry: ListEntry): string | null => (IsFieldSettingsEntry(entry) ? null : keyFrom('FieldName')(entry));

function mergeTable(
    fileTable: TableEntry | undefined,
    entity: DeclaringEntity,
    log: (message: string) => void
): TableEntry {
    const info = entity.AdditionalSchemaInfo;
    const table: TableEntry = { ...(fileTable ?? {}), TableName: fileTable?.TableName ?? entity.BaseTable };
    const list = (property: string): ListEntry[] => objects(table[property]);
    const named = (section: string) => (key: string) => `${section} "${key}" on ${entity.Name}`;
    if (info.PrimaryKey) {
        if (list('PrimaryKey').length > 0) log(`PrimaryKey on ${entity.Name} is declared in both Configuration and additionalSchemaInfo.json; Configuration is used.`);
        table.PrimaryKey = info.PrimaryKey;
    }
    if (info.ForeignKeys) {
        table.ForeignKeys = mergeList(list('ForeignKeys'), info.ForeignKeys, keyFrom('FieldName'), named('Foreign key'), log);
    }
    if (info.OrganicKeys) {
        table.OrganicKeys = mergeList(list('OrganicKeys'), info.OrganicKeys, keyFrom('Name'), named('Organic key'), log);
    }
    if (info.ProposedIndexes) {
        table.ProposedIndexes = mergeList(list('ProposedIndexes'), info.ProposedIndexes, keyFrom('Name'), named('Proposed index'), log);
    }
    if (info.ValueLists) {
        table.Fields = mergeList(list('Fields'), info.ValueLists, valueListKey, named('Value list'), log);
    }
    return table;
}

const hasTableSections = (info: IEntityAdditionalSchemaInfo): boolean =>
    !!(info.PrimaryKey || info.ForeignKeys || info.OrganicKeys || info.ProposedIndexes || info.ValueLists);

/** ISARelationships with each entity's `ParentEntity` replacing the file's entry for that child. */
function mergeParents(file: ListEntry[], entities: DeclaringEntity[], log: (message: string) => void): ListEntry[] {
    let result = file;
    for (const entity of entities) {
        const parent = entity.AdditionalSchemaInfo.ParentEntity;
        if (!parent) continue;
        result = result.filter(entry => {
            const isThis = (same(entry.ChildEntity, entity.Name) || same(entry.ChildEntity, entity.BaseTable)) &&
                (entry.SchemaName === undefined || same(entry.SchemaName, entity.SchemaName));
            if (isThis) log(`ParentEntity on ${entity.Name} is declared in both Configuration and additionalSchemaInfo.json; Configuration is used.`);
            return !isThis;
        });
        result.push({ ChildEntity: entity.Name, ParentEntity: parent, SchemaName: entity.SchemaName });
    }
    return result;
}

/** MaterializedBaseViews with each entity's `MaterializedBaseView` replacing the file's entry for it. */
function mergeMaterializations(file: ListEntry[], entities: DeclaringEntity[], log: (message: string) => void): ListEntry[] {
    let result = file;
    for (const entity of entities) {
        const declared = entity.AdditionalSchemaInfo.MaterializedBaseView;
        if (!declared) continue;
        result = result.filter(entry => {
            const isThis = same(entry.EntityName, entity.Name) ||
                (same(entry.BaseTable, entity.BaseTable) && (entry.SchemaName === undefined || same(entry.SchemaName, entity.SchemaName)));
            if (isThis) log(`MaterializedBaseView on ${entity.Name} is declared in both Configuration and additionalSchemaInfo.json; Configuration is used.`);
            return !isThis;
        });
        result.push({ ...declared, EntityName: entity.Name });
    }
    return result;
}

/**
 * The file and every entity's `Configuration.AdditionalSchemaInfo` as one config in the file's
 * shape. Returns `file` unchanged (possibly null) when no entity declares anything.
 */
export function MergeSchemaDeclarations(
    file: SchemaInfoConfig | null,
    entities: DeclaringEntity[],
    log: (message: string) => void
): SchemaInfoConfig | null {
    if (entities.length === 0) return file;

    const merged: SchemaInfoConfig = {};
    for (const [key, value] of Object.entries(file ?? {})) {
        if (SECTION_KEYS.has(key)) merged[key] = value;
    }
    delete merged.Tables;

    const tables = new Map<string, { SchemaName: string; Table: TableEntry }>();
    for (const entry of FileTables(file)) {
        tables.set(tableKey(entry.SchemaName, entry.Table.TableName), entry);
    }
    for (const entity of entities.filter(e => hasTableSections(e.AdditionalSchemaInfo))) {
        const key = tableKey(entity.SchemaName, entity.BaseTable);
        const existing = tables.get(key);
        tables.set(key, { SchemaName: existing?.SchemaName ?? entity.SchemaName, Table: mergeTable(existing?.Table, entity, log) });
    }
    for (const { SchemaName, Table } of tables.values()) {
        const list = (merged[SchemaName] as TableEntry[] | undefined) ?? [];
        list.push(Table);
        merged[SchemaName] = list;
    }

    const parents = mergeParents(objects(file?.ISARelationships), entities, log);
    if (parents.length > 0) merged.ISARelationships = parents;
    const materialized = mergeMaterializations(objects(file?.MaterializedBaseViews), entities, log);
    if (materialized.length > 0) merged.MaterializedBaseViews = materialized;
    return merged;
}

/** The columns and field settings the file declares for one table. */
export function FileColumnDeclarations(
    file: SchemaInfoConfig | null,
    schemaName: string,
    tableName: string
): { NewColumns: unknown[] | undefined; Fields: IFieldSettings[] } {
    const table = FileTableFor(file, schemaName, tableName);
    return {
        NewColumns: Array.isArray(table?.NewColumns) ? table.NewColumns : undefined,
        Fields: objects(table?.Fields).filter(IsFieldSettingsEntry),
    };
}
