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

export function UpdateFieldSQL(id: string, sets: Record<string, FieldValue>, schema: string, dialect: SQLDialect): string {
    const assignments = Object.entries(sets)
        .map(([column, value]) => `${dialect.QuoteIdentifier(column)} = ${SQLLiteral(value, dialect)}`)
        .join(', ');
    return `UPDATE ${dialect.QuoteSchema(schema, 'EntityField')} SET ${assignments} WHERE ${dialect.QuoteIdentifier('ID')} = ${SQLLiteral(id, dialect)}`;
}

const textOf = (value: FieldValue | undefined): string | null => (typeof value === 'string' ? value : null);

/** What to do with a stored record this run has nothing for: clear it, or leave it. */
function staleRecordChange(stored: IDeclaredColumnRecord | undefined, plan: EntityFieldPlan): null | undefined {
    if (!stored || (plan.KeepCopies && !stored.Declaration)) return undefined;
    return null;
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
    const record = plan.Records.get(lower(name));
    const configuration: ConfigurationChanges = {
        Keys: settings?.Configuration,
        DeclaredColumn: record ?? staleRecordChange(recordIn(row), plan),
    };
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
        if (Object.keys(sets).length > 0) result.Statements.push(UpdateFieldSQL(String(row.ID), sets, schema, dialect));
    }
    return result;
}

/**
 * The records to save before a view is rewritten: for every column whose sources change, the old
 * declaration with both source lists, so the field stays protected if the view fails.
 */
export function PlanCombinedRecords(rows: FieldRow[], plan: EntityFieldPlan, schema: string, dialect: SQLDialect): string[] {
    return rows.flatMap(row => {
        const next = plan.Records.get(lower(String(row.Name)));
        const current = recordIn(row);
        // A field with no record yet gets one before its view changes.
        if (!next) return [];
        const sources = UniqueSources([...(current?.Sources ?? []), ...next.Sources]);
        const combined: IDeclaredColumnRecord = current ? { ...current, Sources: sources } : { ...next, Sources: sources };
        const merged = MergeFieldConfiguration(textOf(row.Configuration), { DeclaredColumn: combined });
        return merged === undefined ? [] : [UpdateFieldSQL(String(row.ID), { Configuration: merged }, schema, dialect)];
    });
}
