/**
 * Bringing `EntityField` rows in line with the declarations: the properties set by `Field` and
 * `Fields`, the pinned name field, and CodeGen's `DeclaredColumn` records.
 */
import type { IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { MergeFieldConfiguration, PlanFieldChanges, type ConfigurationChanges, type FieldRow, type FieldValue } from './field-settings';
import { UniqueSources } from './column-sql';

/** What one entity's fields should look like. */
export interface EntityFieldPlan {
    EntityName: string;
    /** `Field` of each declared column and each `Fields` entry, keyed by lower-case field name. */
    Settings: ReadonlyMap<string, IDeclaredColumnField>;
    /** CodeGen's records, keyed by lower-case field name. */
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
    /** Keep the records of copied columns: CodeGen writes no view that could tell what they copy. */
    KeepCopies?: boolean;
    /** Declared columns, which must each have a field. */
    Columns: readonly string[];
    /** Lower-case names of fields whose record must stay as stored: their change is not finished. */
    Unfinished?: ReadonlySet<string>;
}

export interface FieldSyncResult {
    Statements: string[];
    Failures: string[];
}

const lower = (name: string): string => name.toLowerCase();

export function SQLLiteral(value: FieldValue, dialect: SQLDialect): string {
    if (value === null) return 'NULL';
    if (typeof value === 'boolean') return dialect.BooleanLiteral(value);
    if (typeof value === 'number') return String(value);
    const text = value instanceof Date ? value.toISOString() : value;
    return `${dialect.StringLiteralPrefix(text)}${dialect.QuoteStringLiteral(text)}`;
}

/** Names an `EntityField` row the same way on every database. */
export interface FieldKey {
    EntityID: string;
    Name: string;
}

const keyOf = (row: FieldRow): FieldKey => ({ EntityID: String(row.EntityID), Name: String(row.Name) });

/**
 * An update of one field row, found by entity and name: the statement is logged as a migration, and
 * another database can have the same field under another ID.
 */
export function UpdateFieldSQL(field: FieldKey, sets: Record<string, FieldValue>, schema: string, dialect: SQLDialect): string {
    const assignments = Object.entries(sets)
        .map(([column, value]) => `${dialect.QuoteIdentifier(column)} = ${SQLLiteral(value, dialect)}`)
        .join(', ');
    return `UPDATE ${dialect.QuoteSchema(schema, 'EntityField')} SET ${assignments} ` +
        `WHERE ${dialect.QuoteIdentifier('EntityID')} = ${SQLLiteral(field.EntityID, dialect)} AND ${dialect.QuoteIdentifier('Name')} = ${SQLLiteral(field.Name, dialect)}`;
}

const textOf = (value: FieldValue | undefined): string | null => (typeof value === 'string' ? value : null);

/**
 * What to do with a stored record this run has nothing for: clear it, or leave it. One with a
 * `Declaration` belongs to a removed column, and {@link ClearRecordSQL} clears it when that is done.
 */
function staleRecordChange(stored: IDeclaredColumnRecord | undefined, plan: EntityFieldPlan): null | undefined {
    return !stored || stored.Declaration || plan.KeepCopies ? undefined : null;
}

function recordIn(row: FieldRow): IDeclaredColumnRecord | undefined {
    const text = textOf(row.Configuration);
    if (!text) return undefined;
    try {
        return (JSON.parse(text) as { DeclaredColumn?: IDeclaredColumnRecord }).DeclaredColumn;
    }
    catch {
        return undefined;
    }
}

/** The writes for one field row. */
function syncRow(row: FieldRow, plan: EntityFieldPlan, pinnedName: string | undefined, result: FieldSyncResult): Record<string, FieldValue> {
    const name = String(row.Name);
    const settings = plan.Settings.get(lower(name));
    const changes = settings ? PlanFieldChanges(row, settings) : { Sets: {}, Mismatches: [] };
    result.Failures.push(...changes.Mismatches.map(m => `${plan.EntityName}.${name}: ${m}`));
    const sets: Record<string, FieldValue> = { ...changes.Sets };
    // Another field gives way to the declared name when CodeGen only guessed it, or it is a declared
    // column that no longer says it is the name.
    const guessed = row.AutoUpdateIsNameField === true || row.AutoUpdateIsNameField === 1;
    const ours = guessed || plan.Columns.some(c => lower(c) === lower(name));
    const isName = row.IsNameField === true || row.IsNameField === 1;
    if (pinnedName && lower(name) !== pinnedName && isName && ours) sets.IsNameField = false;
    const configuration: ConfigurationChanges = { Keys: settings?.Configuration };
    if (!plan.Unfinished?.has(lower(name))) {
        configuration.DeclaredColumn = plan.Records.get(lower(name)) ?? staleRecordChange(recordIn(row), plan);
    }
    try {
        const merged = MergeFieldConfiguration(textOf(row.Configuration), configuration);
        if (merged !== undefined) sets.Configuration = merged;
    }
    catch (e) {
        result.Failures.push(`${plan.EntityName}.${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return sets;
}

/** The statements that make an entity's field rows follow its plan. None when they already do. */
export function PlanEntityFieldSync(rows: FieldRow[], plan: EntityFieldPlan, schema: string, dialect: SQLDialect): FieldSyncResult {
    const result: FieldSyncResult = { Statements: [], Failures: [] };
    const present = new Set(rows.map(r => lower(String(r.Name))));
    for (const column of plan.Columns.filter(c => !present.has(lower(c)))) {
        result.Failures.push(`${plan.EntityName}.${column}: the declared column has no field, so it was not created in the view or table.`);
    }
    const pinnedName = [...plan.Settings].find(([, field]) => field.IsNameField === true)?.[0];
    for (const row of rows) {
        const sets = syncRow(row, plan, pinnedName, result);
        if (Object.keys(sets).length > 0) result.Statements.push(UpdateFieldSQL(keyOf(row), sets, schema, dialect));
    }
    return result;
}

/**
 * The update that adds the sources of `next` to those stored for the field, or null when they are
 * all there. Run it with the `stored` declaration before the column starts to give the values of
 * `next`, so the field stays protected whatever happens after, and with the `next` one once the
 * table has it. Throws when the stored `Configuration` cannot be read.
 */
export function CombinedRecordSQL(
    row: FieldRow, next: IDeclaredColumnRecord, declaration: 'stored' | 'next', schema: string, dialect: SQLDialect
): string | null {
    const stored = recordIn(row);
    const record = declaration === 'stored' && stored ? stored : next;
    const Sources = UniqueSources([...(stored?.Sources ?? []), ...next.Sources]);
    const merged = MergeFieldConfiguration(textOf(row.Configuration), { DeclaredColumn: { ...record, Sources } });
    return merged === undefined ? null : UpdateFieldSQL(keyOf(row), { Configuration: merged }, schema, dialect);
}

/** The update that ends a removed column's protection, or null when no record is stored. */
export function ClearRecordSQL(row: FieldRow, schema: string, dialect: SQLDialect): string | null {
    const merged = MergeFieldConfiguration(textOf(row.Configuration), { DeclaredColumn: null });
    return merged === undefined ? null : UpdateFieldSQL(keyOf(row), { Configuration: merged }, schema, dialect);
}

/** The records to save before a view is rewritten, for every column whose sources change. */
export function PlanCombinedRecords(rows: FieldRow[], plan: EntityFieldPlan, schema: string, dialect: SQLDialect): string[] {
    return rows.flatMap(row => {
        const next = plan.Records.get(lower(String(row.Name)));
        const statement = next ? CombinedRecordSQL(row, next, 'stored', schema, dialect) : null;
        return statement === null ? [] : [statement];
    });
}
