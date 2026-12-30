/**
 * Bringing `EntityField` rows in line with the declarations: the properties set by `Field` and
 * `Fields`, the pinned name field, and CodeGen's `DeclaredColumn` records.
 */
import type { IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { MergeFieldConfiguration, type ConfigurationChanges, type FieldRow, type FieldValue } from './field-settings';
import { ReleaseGuessedNameSQL, UpdateFieldSQL, type ConfigurationPatch, type FieldKey } from './field-update-sql';
import { PlanNamedFieldChanges, type NamedFieldChanges } from './name-field';

/** What one entity's fields should look like. */
export interface EntityFieldPlan {
    EntityName: string;
    /** `Field` of each declared column and each `Fields` entry, keyed by lower-case field name. */
    Settings: ReadonlyMap<string, IDeclaredColumnField>;
    /** Lower-case names of the fields whose name mark the declarations decide. */
    NamesDecided: ReadonlySet<string>;
    /** CodeGen's records, keyed by lower-case field name. */
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
    /** Keep the records of copied columns: CodeGen writes no view that could tell what they copy. */
    KeepCopies?: boolean;
    /** Declared columns, which must each have a field. */
    Columns: readonly string[];
    /** Lower-case names of fields whose record must stay as stored: their change is not finished. */
    Unfinished?: ReadonlySet<string>;
    /**
     * Lower-case names of fields this run created. They have their record here, but another database
     * may have had the field, with an earlier record, so theirs is written even when it looks right.
     */
    Created?: ReadonlySet<string>;
}

export interface FieldSyncResult {
    Statements: string[];
    Failures: string[];
}

const lower = (name: string): string => name.toLowerCase();

const keyOf = (row: FieldRow): FieldKey => ({ EntityID: String(row.EntityID), Name: String(row.Name) });

const textOf = (value: FieldValue | undefined): string | null => (typeof value === 'string' ? value : null);

/**
 * What to do with a stored record this run has nothing for: clear it, or leave it. One with a
 * `Declaration` belongs to a removed column, and {@link ClearRecordSQL} clears it when that is done.
 */
function staleRecordChange(stored: IDeclaredColumnRecord | undefined, plan: EntityFieldPlan): null | undefined {
    return !stored || stored.Declaration || plan.KeepCopies ? undefined : null;
}

/** CodeGen's record in a field row, or undefined when there is none that can be read. */
export function StoredRecord(row: FieldRow): IDeclaredColumnRecord | undefined {
    const text = textOf(row.Configuration);
    if (!text) return undefined;
    try {
        return (JSON.parse(text) as { DeclaredColumn?: IDeclaredColumnRecord }).DeclaredColumn;
    }
    catch {
        return undefined;
    }
}

/** The change that makes the row's `Configuration` follow the plan, or undefined when it does already. */
function configurationPatch(row: FieldRow, plan: EntityFieldPlan): ConfigurationPatch | undefined {
    const name = lower(String(row.Name));
    const changes: ConfigurationChanges = { Keys: plan.Settings.get(name)?.Configuration };
    const planned = plan.Records.get(name);
    if (!plan.Unfinished?.has(name)) changes.DeclaredColumn = planned ?? staleRecordChange(StoredRecord(row), plan);
    const changed = MergeFieldConfiguration(textOf(row.Configuration), changes) !== undefined;
    const record = changes.DeclaredColumn;
    if (!changed && !(record && plan.Created?.has(name))) return undefined;
    if (record === undefined) return { Keys: changes.Keys };
    return { Keys: changes.Keys, Record: record === null ? { Kind: 'clear' } : { Kind: 'replace', Record: record } };
}

/** The statements for one field row. */
function syncRow(row: FieldRow, rows: readonly FieldRow[], plan: EntityFieldPlan, pinnedName: string | undefined, result: FieldSyncResult, schema: string, dialect: SQLDialect): string[] {
    const name = String(row.Name);
    const settings = plan.Settings.get(lower(name));
    const changes: NamedFieldChanges = settings ? PlanNamedFieldChanges(row, settings, rows, plan.NamesDecided) : { Sets: {}, Mismatches: [] };
    result.Failures.push(...changes.Mismatches.map(m => `${plan.EntityName}.${name}: ${m}`));
    const sets = { ...changes.Sets };
    // Another field gives way to the declared name when CodeGen only guessed it, or it is a declared
    // column that no longer says it is the name.
    const guessed = row.AutoUpdateIsNameField === true || row.AutoUpdateIsNameField === 1;
    const declared = plan.Columns.some(c => lower(c) === lower(name));
    const isName = row.IsNameField === true || row.IsNameField === 1;
    const givesWay = !!pinnedName && lower(name) !== pinnedName && isName;
    if (givesWay && declared) sets.IsNameField = false;
    const release = givesWay && !declared && guessed ? [ReleaseGuessedNameSQL(keyOf(row), schema, dialect)] : [];
    let patch: ConfigurationPatch | undefined;
    try {
        patch = configurationPatch(row, plan);
    }
    catch (e) {
        result.Failures.push(`${plan.EntityName}.${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
    return patch || Object.keys(sets).length > 0 ? [...release, UpdateFieldSQL(keyOf(row), sets, schema, dialect, patch)] : release;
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
        result.Statements.push(...syncRow(row, rows, plan, pinnedName, result, schema, dialect));
    }
    return result;
}

/**
 * The update that adds the sources of `next` to those stored for the field, or null when the stored
 * record is `next` already. It is needed even when the sources are all here, because another database
 * can have fewer. Run it with the `stored` declaration before the column starts to give the values of
 * `next`, so the field stays protected whatever happens after, and with the `next` one once the table
 * has it. Throws when the stored `Configuration` cannot be read.
 */
export function CombinedRecordSQL(
    row: FieldRow, next: IDeclaredColumnRecord, declaration: 'stored' | 'next', schema: string, dialect: SQLDialect
): string | null {
    if (MergeFieldConfiguration(textOf(row.Configuration), { DeclaredColumn: next }) === undefined) return null;
    return UpdateFieldSQL(keyOf(row), {}, schema, dialect, { Record: { Kind: 'combine', Record: next, Declaration: declaration } });
}

/** The update that ends a removed column's protection, or null when no record is stored. */
export function ClearRecordSQL(row: FieldRow, schema: string, dialect: SQLDialect): string | null {
    const merged = MergeFieldConfiguration(textOf(row.Configuration), { DeclaredColumn: null });
    return merged === undefined ? null : UpdateFieldSQL(keyOf(row), {}, schema, dialect, { Record: { Kind: 'clear' } });
}

/** The records to save before a view is rewritten, for every column whose sources change. */
export function PlanCombinedRecords(rows: FieldRow[], plan: EntityFieldPlan, schema: string, dialect: SQLDialect): string[] {
    return rows.flatMap(row => {
        const next = plan.Records.get(lower(String(row.Name)));
        const statement = next ? CombinedRecordSQL(row, next, 'stored', schema, dialect) : null;
        return statement === null ? [] : [statement];
    });
}
