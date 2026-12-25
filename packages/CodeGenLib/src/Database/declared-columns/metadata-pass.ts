/**
 * What declarations need before entity fields are read and views are written: computed columns in
 * the tables, removed columns' records cleared, and the `Fields` settings that shape views.
 */
import type { EntityInfo, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import {
    DROP_COMPUTED_ADVICE,
    ExpressionTypeSQL,
    PlanComputedColumns,
    TableColumnsSQL,
    type ColumnChange,
    type ComputedColumnAction,
    type TableColumn,
} from './computed-columns';
import type { ViewColumn } from './column-sql';
import type { DeclaredColumnRun, EntityColumns } from './declared-column-run';
import { LoadFieldRows } from './declared-column-pass';
import { MergeFieldConfiguration, PlanFieldChanges, type FieldRow } from './field-settings';
import { UpdateFieldSQL } from './field-sync';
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

interface PreparedChange {
    Entity: EntityInfo;
    Change: ColumnChange;
    Record?: IDeclaredColumnRecord;
}

const lower = (name: string): string => name.toLowerCase();

const hasTable = (entity: EntityInfo): boolean => !entity.VirtualEntity && !entity.ExternalDataSourceID;

const recordsOf = (entity: EntityInfo): Map<string, IDeclaredColumnRecord> =>
    new Map(entity.Fields.flatMap(f => {
        const record = f.ConfigurationObject?.DeclaredColumn;
        return record ? [[f.Name, record] as const] : [];
    }));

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
    if (action.Kind === 'drop') return { Entity: entity, Change: { ...target, Column: action.Name, Drop: true } };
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
        };
    }
    catch (e) {
        context.Run.AddError(entity.Name, name, `${e instanceof Error ? e.message : String(e)} ${DROP_COMPUTED_ADVICE}`);
        return null;
    }
}

async function prepareEntity(context: DeclaredMetadataContext, declared: EntityColumns): Promise<PreparedChange[]> {
    const { Entity: entity } = declared;
    if (!hasTable(entity) || (declared.Columns.length === 0 && declared.Removed.length === 0)) return [];
    const sql = TableColumnsSQL(entity.SchemaName, entity.BaseTable, context.Run.Platform, context.Dialect);
    const columns = (await context.Database.Query(sql)).map(row => ({
        Name: String(row.Name),
        IsComputed: row.IsComputed === true || row.IsComputed === 1,
        Type: String(row.Type),
    }));
    const plan = PlanComputedColumns({
        EntityName: entity.Name,
        Platform: context.Run.Platform,
        Declared: declared.Columns.map(c => c.Column),
        Removed: declared.Removed,
        TableColumns: columns,
        Fields: entity.Fields.map(f => f.Name),
        Records: recordsOf(entity),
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
    /** Entities whose table changed. */
    Changed: string[];
    /** The records the new columns' field rows are to be created with. */
    Records: { Entity: EntityInfo; Field: string; Record: IDeclaredColumnRecord }[];
}

/**
 * Brings the tables' computed columns in line with the declarations. Every declaration is composed
 * first, so one that cannot work leaves every table as it was. Problems are kept in `Run.Errors`.
 */
export async function ApplyComputedColumns(context: DeclaredMetadataContext): Promise<ComputedColumnResult> {
    const result: ComputedColumnResult = { Changed: [], Records: [] };
    const prepared: PreparedChange[] = [];
    for (const declared of context.Run.Declaring) prepared.push(...await prepareEntity(context, declared));
    if (context.Run.Errors.length > 0) return result;
    for (const { Entity: entity, Change: change, Record: record } of prepared) {
        try {
            await context.Database.ApplyColumnChange(change);
        }
        catch (e) {
            context.Run.AddError(entity.Name, change.Column, `${e instanceof Error ? e.message : String(e)} ${DROP_COMPUTED_ADVICE}`);
            continue;
        }
        result.Changed.push(entity.Name);
        if (record) result.Records.push({ Entity: entity, Field: change.Column, Record: record });
    }
    return result;
}

/**
 * Writes the records of replaced computed columns, and clears the record of every removed column:
 * a record is what keeps a file-declared field from being deleted.
 */
export async function WriteColumnRecords(context: DeclaredMetadataContext, computed: ComputedColumnResult): Promise<string[]> {
    const changes = new Map<EntityInfo, Map<string, IDeclaredColumnRecord | null>>();
    const set = (entity: EntityInfo, field: string, record: IDeclaredColumnRecord | null): void => {
        const forEntity = changes.get(entity) ?? new Map<string, IDeclaredColumnRecord | null>();
        forEntity.set(lower(field), record);
        changes.set(entity, forEntity);
    };
    for (const { Entity, Removed } of context.Run.Declaring) for (const name of Removed) set(Entity, name, null);
    for (const { Entity, Field, Record } of computed.Records) set(Entity, Field, Record);
    const rows = await LoadFieldRows(sql => context.Database.Query(sql), [...changes.keys()], context.Schema, context.Dialect);
    const changed: string[] = [];
    for (const [entity, records] of changes) {
        for (const row of [...rows.values()].flat().filter(r => lower(String(r.EntityID)) === lower(entity.ID))) {
            const record = records.get(lower(String(row.Name)));
            if (record === undefined) continue;
            const stored = typeof row.Configuration === 'string' ? row.Configuration : null;
            const merged = MergeFieldConfiguration(stored, { DeclaredColumn: record });
            if (merged === undefined) continue;
            await context.Database.Execute(
                UpdateFieldSQL(String(row.ID), { Configuration: merged }, context.Schema, context.Dialect),
                'SQL text to update a declared column record');
            changed.push(entity.Name);
        }
    }
    return changed;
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
                UpdateFieldSQL(String(row.ID), Sets, context.Schema, context.Dialect),
                `SQL text to apply declared settings of ${entity.Name}.${setting.Name}`);
            changed.push(entity.Name);
        }
    }
    return changed;
}
