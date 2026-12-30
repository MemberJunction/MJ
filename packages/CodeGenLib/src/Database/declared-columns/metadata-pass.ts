/**
 * What declarations need before entity fields are read and views are written: computed columns added
 * to the tables or changed there, and the `Fields` settings that shape views. A column that leaves its
 * table, or enters it from the view, is left alone here: its views go first (`computed-moves.ts`).
 */
import type { EntityInfo, IDeclaredColumnRecord } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { LogWarning } from '../../Misc/status_logging';
import {
    DROP_COMPUTED_ADVICE,
    ExpressionTypeSQL,
    IsMovingToTable,
    LoadTableColumns,
    PlanComputedColumns,
    WasComputed,
    type ColumnChange,
    type ComputedColumnAction,
    type ExpressionToStore,
    type TableColumn,
} from './computed-columns';
import { RecordsOf, type DeclaredColumnRun, type EntityColumns } from './declared-column-run';
import { FieldPlanFor, LoadFieldRows, NewFieldConfigurationFor, NewRecordSQL } from './declared-column-pass';
import type { FieldRow } from './field-settings';
import { CombinedRecordSQL, StoredRecord } from './field-sync';
import { UpdateFieldSQL } from './field-update-sql';
import { PlanNamedFieldChanges } from './name-field';
import { ReadableTableColumns, ReadTableState } from './table-state';

/** The database work this step needs, so it can run against a stand-in. */
export interface DeclaredMetadataDatabase {
    Query(sql: string): Promise<FieldRow[]>;
    /** Runs a statement and writes it to the run's SQL log. */
    Execute(sql: string, description: string): Promise<void>;
    ApplyColumnChange(change: ColumnChange): Promise<void>;
    /** See `CodeGenDatabaseProvider.StoredExpression`. */
    StoredExpression(expression: ExpressionToStore): Promise<string | null>;
}

export interface DeclaredMetadataContext {
    Run: DeclaredColumnRun;
    Database: DeclaredMetadataDatabase;
    /** The schema holding MJ's metadata. */
    Schema: string;
    Dialect: SQLDialect;
}

export interface PreparedChange {
    Entity: EntityInfo;
    /** Neither drops nor adds when the table already has the column as declared. */
    Change: ColumnChange;
    Record: IDeclaredColumnRecord;
    /** True when the entity's view can be calculating the column now, so CodeGen must write that view first. */
    AfterViews: boolean;
}

const lower = (name: string): string => name.toLowerCase();

const hasTable = (entity: EntityInfo): boolean => !entity.VirtualEntity && !entity.ExternalDataSourceID;

const textOf = (e: unknown): string => e instanceof Error ? e.message : String(e);

async function expressionType(context: DeclaredMetadataContext, entity: EntityInfo, expression: string): Promise<string> {
    const rows = await context.Database.Query(ExpressionTypeSQL(entity.SchemaName, entity.BaseTable, expression, context.Dialect));
    return String(rows[0].Type);
}

/** Composes one action into the change to make, or records why it cannot be made. */
async function prepareChange(
    context: DeclaredMetadataContext,
    declared: EntityColumns,
    action: ComputedColumnAction,
    columns: readonly TableColumn[]
): Promise<PreparedChange | null> {
    const { Entity: entity } = declared;
    const target = { Schema: entity.SchemaName, Table: entity.BaseTable };
    const name = action.Column.Name;
    const resolved = declared.Columns.find(c => c.Column === action.Column)!;
    const errorsBefore = context.Run.Errors.length;
    const composed = context.Run.Compose(entity, resolved, ReadableTableColumns(entity, columns, context.Dialect));
    if (!composed) {
        // What a view column could read and a table column cannot is fixed by dropping "Computed".
        for (const error of context.Run.Errors.splice(errorsBefore)) {
            context.Run.AddError(error.EntityName, error.ColumnName, `${error.Reason} ${DROP_COMPUTED_ADVICE}`);
        }
        return null;
    }
    if (!composed.OwnTableOnly) {
        context.Run.AddError(entity.Name, name, `a computed column may read only its own table's columns. ${DROP_COMPUTED_ADVICE}`);
        return null;
    }
    try {
        const add = async () => ({
            SQL: composed.SQL,
            Type: context.Run.Platform === 'postgresql' ? await expressionType(context, entity, composed.SQL) : undefined,
        });
        return {
            Entity: entity,
            Change: { ...target, Column: name, Drop: action.Kind === 'replace', ...(action.Kind === 'adopt' ? {} : { Add: await add() }) },
            Record: { Declaration: action.Column, DeclaredIn: resolved.DeclaredIn, Sources: composed.Sources },
            AfterViews: entity.IncludeInAPI && context.Run.WritesView(entity.Name) && IsMovingToTable(action.Column, RecordsOf(entity), columns),
        };
    }
    catch (e) {
        context.Run.AddError(entity.Name, name, `${textOf(e)} ${DROP_COMPUTED_ADVICE}`);
        return null;
    }
}

/** What to change in the entity's table. Changes nothing, and keeps what cannot work in `Run.Errors`. */
export async function PrepareTableChanges(context: DeclaredMetadataContext, declared: EntityColumns): Promise<PreparedChange[]> {
    const { Entity: entity } = declared;
    if (!hasTable(entity) || !declared.Columns.some(c => c.Column.Computed)) return [];
    const { Columns: columns, Origins } = await ReadTableState(context, declared);
    const plan = PlanComputedColumns({
        EntityName: entity.Name,
        Platform: context.Run.Platform,
        Declared: declared.Columns.map(c => c.Column),
        TableColumns: columns,
        Origins,
        Records: RecordsOf(entity),
    });
    for (const error of plan.Errors) context.Run.AddError(error.EntityName, error.ColumnName, error.Reason);
    const prepared: PreparedChange[] = [];
    for (const action of plan.Actions) {
        const change = await prepareChange(context, declared, action, columns);
        if (change) prepared.push(change);
    }
    return prepared;
}

export interface ComputedColumnResult {
    /** The columns added or changed, each with the record its field row is created with when it is new. */
    Records: { Entity: EntityInfo; Field: string; Record: IDeclaredColumnRecord }[];
}

const rowOf = (rows: ReadonlyMap<string, FieldRow[]>, entity: EntityInfo, field: string): FieldRow | undefined =>
    rows.get(NormalizeUUID(entity.ID))?.find(r => lower(String(r.Name)) === lower(field));

/** The record with a declaration that has the view calculate the column, for now or because the table refused it. */
function asViewColumn(record: IDeclaredColumnRecord, entering: boolean): IDeclaredColumnRecord {
    if (!record.Declaration) return record;
    const { Computed, ...Declaration } = record.Declaration;
    return { ...record, Declaration, ...(entering ? { EnteringTable: true } : {}) };
}

/**
 * The statement that must run before the table changes, because the new expression is live as soon as
 * the table has it. The old sources stay in the record until the view is written (design §4). The
 * declaration stays too when it is of a computed column. Otherwise the new one is saved, not yet
 * `Computed`, with the mark `EnteringTable`: if the run stops before the record says `Computed`, the
 * mark is what tells the next run that the column in the table is CodeGen's.
 */
function recordBeforeChange(context: DeclaredMetadataContext, row: FieldRow, record: IDeclaredColumnRecord): string | null {
    return WasComputed(StoredRecord(row))
        ? CombinedRecordSQL(row, record, 'stored', context.Schema, context.Dialect)
        : CombinedRecordSQL(row, asViewColumn(record, true), 'next', context.Schema, context.Dialect);
}

/** True unless the catalog shows that the entity's table has no such column. */
export async function MayBeInTable(context: DeclaredMetadataContext, entity: EntityInfo, column: string): Promise<boolean> {
    try {
        const columns = await LoadTableColumns(sql => context.Database.Query(sql), entity.SchemaName, entity.BaseTable, context.Run.Platform, context.Dialect);
        return columns.length === 0 || columns.some(c => lower(c.Name) === lower(column));
    }
    catch (e) {
        LogWarning(`Could not read whether the table of ${entity.Name} has "${column}": ${textOf(e)}`);
        return true;
    }
}

/**
 * Makes the record say again what the table has after a refused change. A new column is not there, so
 * its mark goes: a column of this name that the table's author adds later must not be taken for
 * CodeGen's. A refused replacement leaves the column of a stopped run, so that one's record comes
 * back, mark included. The caller reports the refusal itself.
 */
async function restoreRecord(context: DeclaredMetadataContext, prepared: PreparedChange, row: FieldRow): Promise<void> {
    const { Entity: entity, Change: change, Record: next } = prepared;
    const stored = StoredRecord(row);
    const inTable = await MayBeInTable(context, entity, change.Column);
    if (inTable && !stored?.EnteringTable) return;
    const record = inTable && stored ? stored : asViewColumn(next, false);
    const statement = UpdateFieldSQL({ EntityID: entity.ID, Name: String(row.Name) }, {}, context.Schema, context.Dialect,
        { Record: { Kind: 'combine', Record: record, Declaration: 'next' } });
    try {
        await context.Database.Execute(statement, `SQL text to record that the table change of ${entity.Name}.${change.Column} was refused`);
    }
    catch (e) {
        LogWarning(`The record of ${entity.Name}.${change.Column} still describes the table change that was refused: ${textOf(e)}`);
    }
}

/** Makes one change, with its record before and after. A field with no row yet is created with its record. */
export async function ApplyPreparedChange(context: DeclaredMetadataContext, prepared: PreparedChange, row: FieldRow | undefined): Promise<void> {
    const { Entity: entity, Change: change, Record: record } = prepared;
    const save = async (sql: string | null, description: string): Promise<void> => {
        if (sql !== null) await context.Database.Execute(sql, description);
    };
    const created = NewRecordSQL(entity, change.Column, NewFieldConfigurationFor(FieldPlanFor(context.Run, entity.Name), change.Column, record), context.Schema, context.Dialect);
    const recordAfter = row ? CombinedRecordSQL(row, record, 'next', context.Schema, context.Dialect) : null;
    if (change.Drop || change.Add) {
        await save(row ? recordBeforeChange(context, row, record) : created, `SQL text to save the sources of ${entity.Name}.${change.Column} before its table changes`);
        try {
            await context.Database.ApplyColumnChange(change);
        }
        catch (e) {
            if (row && !WasComputed(StoredRecord(row))) await restoreRecord(context, prepared, row);
            throw e;
        }
        await save(recordAfter, `SQL text to record the new declaration of ${entity.Name}.${change.Column}`);
        return;
    }
    LogWarning(`Declared column "${change.Column}" on ${entity.Name} is in the table already, so this run's log does not add it. Another database needs it from your own migration, or from the log of the run that stopped after adding it.`);
    await save(row ? recordAfter : created, `SQL text to record that the table has ${entity.Name}.${change.Column} as declared`);
}

/**
 * Adds the declared computed columns to the tables, and changes those whose expression changed. One
 * the view calculates now is only checked: the SQL pass adds it, after writing the view.
 * Every declaration is composed first: when one cannot work, the result is null and every table is as
 * it was. After that a failed change does not stop the others. Problems are kept in `Run.Errors`.
 */
export async function ApplyComputedColumns(context: DeclaredMetadataContext): Promise<ComputedColumnResult | null> {
    const result: ComputedColumnResult = { Records: [] };
    const prepared: PreparedChange[] = [];
    for (const declared of context.Run.Declaring) prepared.push(...(await PrepareTableChanges(context, declared)).filter(p => !p.AfterViews));
    if (context.Run.Errors.length > 0) return null;
    const entities = [...new Set(prepared.map(p => p.Entity))];
    const rows = await LoadFieldRows(sql => context.Database.Query(sql), entities, context.Schema, context.Dialect);
    for (const change of prepared) {
        const { Entity: entity, Change: { Column: field }, Record: record } = change;
        try {
            await ApplyPreparedChange(context, change, rowOf(rows, entity, field));
        }
        catch (e) {
            context.Run.AddError(entity.Name, field, `${textOf(e)} ${DROP_COMPUTED_ADVICE}`);
            continue;
        }
        result.Records.push({ Entity: entity, Field: field, Record: record });
    }
    return result;
}

/**
 * Applies `Fields` to the field rows that already exist, before views are generated from them.
 * Properties that describe the column are checked later, against the finished view.
 */
export async function ApplyFieldSettings(context: DeclaredMetadataContext): Promise<string[]> {
    const declaring = context.Run.Declaring.filter(d => d.Fields.length > 0);
    const rows = await LoadFieldRows(sql => context.Database.Query(sql), declaring.map(d => d.Entity), context.Schema, context.Dialect);
    const changed: string[] = [];
    for (const { Entity: entity, Fields: fields } of declaring) {
        for (const setting of fields) {
            const row = rowOf(rows, entity, setting.Name);
            if (!row) continue;
            const { Sets } = PlanNamedFieldChanges(row, setting.Field, rows.get(NormalizeUUID(entity.ID)) ?? [], context.Run.NamesDecided(entity.Name));
            if (Object.keys(Sets).length === 0) continue;
            await context.Database.Execute(
                UpdateFieldSQL({ EntityID: entity.ID, Name: String(row.Name) }, Sets, context.Schema, context.Dialect),
                `SQL text to apply declared settings of ${entity.Name}.${setting.Name}`);
            changed.push(entity.Name);
        }
    }
    return changed;
}
