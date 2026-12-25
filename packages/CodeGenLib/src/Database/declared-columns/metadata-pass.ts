/**
 * What declarations need before entity fields are read and views are written: computed columns added
 * to the tables or changed there, and the `Fields` settings that shape views. A column that leaves its
 * table, or enters it from the view, is left alone here: its views go first (`computed-moves.ts`).
 */
import type { EntityInfo, IDeclaredColumnRecord } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import {
    DROP_COMPUTED_ADVICE,
    ExpressionTypeSQL,
    IsMovingToTable,
    PlanComputedColumns,
    LoadTableColumns,
    type ColumnChange,
    type ComputedColumnAction,
    type TableColumn,
} from './computed-columns';
import type { ViewColumn } from './column-sql';
import { RecordsOf, type DeclaredColumnRun, type EntityColumns } from './declared-column-run';
import { LoadFieldRows, NewRecordSQL } from './declared-column-pass';
import { PlanFieldChanges, type FieldRow } from './field-settings';
import { CombinedRecordSQL, UpdateFieldSQL } from './field-sync';
import { ColumnKindOf } from './view-columns';

/** The database work this step needs, so it can run against a stand-in. */
export interface DeclaredMetadataDatabase {
    Query(sql: string): Promise<FieldRow[]>;
    /** Runs a statement and writes it to the run's SQL log. */
    Execute(sql: string, description: string): Promise<void>;
    ApplyColumnChange(change: ColumnChange): Promise<void>;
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
    Change: ColumnChange;
    Record: IDeclaredColumnRecord;
    /** True when the entity's view can be calculating the column now, so CodeGen must write that view first. */
    AfterViews: boolean;
}

const lower = (name: string): string => name.toLowerCase();

const hasTable = (entity: EntityInfo): boolean => !entity.VirtualEntity && !entity.ExternalDataSourceID;

const textOf = (e: unknown): string => e instanceof Error ? e.message : String(e);

/** A computed expression reads bare table columns; other computed columns are not readable. */
function tableViewColumns(context: DeclaredMetadataContext, entity: EntityInfo, columns: TableColumn[]): Map<string, ViewColumn> {
    return new Map(columns.filter(c => !c.IsComputed).map(c => [lower(c.Name), {
        Name: c.Name,
        SQL: context.Dialect.QuoteIdentifier(c.Name),
        Kind: ColumnKindOf(c.Type),
        Sources: [{ Entity: entity.Name, Field: c.Name }],
    }]));
}

async function expressionType(context: DeclaredMetadataContext, entity: EntityInfo, expression: string): Promise<string> {
    const rows = await context.Database.Query(ExpressionTypeSQL(entity.SchemaName, entity.BaseTable, expression, context.Dialect));
    return String(rows[0].Type);
}

/** Composes one action into the change to make, or records why it cannot be made. */
async function prepareChange(
    context: DeclaredMetadataContext,
    declared: EntityColumns,
    action: ComputedColumnAction,
    columns: TableColumn[]
): Promise<PreparedChange | null> {
    const { Entity: entity } = declared;
    const target = { Schema: entity.SchemaName, Table: entity.BaseTable };
    const name = action.Column.Name;
    const resolved = declared.Columns.find(c => c.Column === action.Column)!;
    const errorsBefore = context.Run.Errors.length;
    const composed = context.Run.Compose(entity, resolved, tableViewColumns(context, entity, columns));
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
        const type = context.Run.Platform === 'postgresql' ? await expressionType(context, entity, composed.SQL) : undefined;
        return {
            Entity: entity,
            Change: { ...target, Column: name, Drop: action.Kind === 'replace', Add: { SQL: composed.SQL, Type: type } },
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
    const columns = await LoadTableColumns(sql => context.Database.Query(sql), entity.SchemaName, entity.BaseTable, context.Run.Platform, context.Dialect);
    const plan = PlanComputedColumns({
        EntityName: entity.Name,
        Platform: context.Run.Platform,
        Declared: declared.Columns.map(c => c.Column),
        TableColumns: columns,
        Fields: entity.Fields.map(f => f.Name),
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

/**
 * Makes one change. The record goes first, because the new expression is live as soon as the table
 * has it: the old sources stay in the record until the view is written (design §4).
 */
export async function ApplyPreparedChange(context: DeclaredMetadataContext, prepared: PreparedChange, row: FieldRow | undefined): Promise<void> {
    const { Entity: entity, Change: change, Record: record } = prepared;
    const save = async (sql: string | null, description: string): Promise<void> => {
        if (sql !== null) await context.Database.Execute(sql, description);
    };
    const before = row
        ? CombinedRecordSQL(row, record, 'stored', context.Schema, context.Dialect)
        : NewRecordSQL(entity, change.Column, { DeclaredColumn: record }, context.Schema, context.Dialect);
    await save(before, `SQL text to save the sources of ${entity.Name}.${change.Column} before its table changes`);
    await context.Database.ApplyColumnChange(change);
    if (row) {
        await save(CombinedRecordSQL(row, record, 'next', context.Schema, context.Dialect), `SQL text to record the new declaration of ${entity.Name}.${change.Column}`);
    }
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
    const all = [...rows.values()].flat();
    const changed: string[] = [];
    for (const { Entity: entity, Fields: fields } of declaring) {
        for (const setting of fields) {
            const row = all.find(r => lower(String(r.EntityID)) === lower(entity.ID) && lower(String(r.Name)) === lower(setting.Name));
            if (!row) continue;
            const { Sets } = PlanFieldChanges(row, setting.Field);
            if (Object.keys(Sets).length === 0) continue;
            await context.Database.Execute(
                UpdateFieldSQL({ EntityID: entity.ID, Name: String(row.Name) }, Sets, context.Schema, context.Dialect),
                `SQL text to apply declared settings of ${entity.Name}.${setting.Name}`);
            changed.push(entity.Name);
        }
    }
    return changed;
}
