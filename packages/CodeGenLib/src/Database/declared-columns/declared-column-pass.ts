/**
 * The database side of the declared columns in one SQL pass: ordering, the records saved before
 * views are written, and the field rows brought up to date after.
 */
import type { EntityInfo, IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { NormalizeUUID } from '@memberjunction/global';
import type { DeclaredColumnRun } from './declared-column-run';
import type { FieldRow } from './field-settings';
import { PlanCombinedRecords, PlanEntityFieldSync, SQLLiteral, type EntityFieldPlan, type FieldSyncResult } from './field-sync';
import { OrderViews, type ViewDependency } from './view-order';

const lower = (name: string): string => name.toLowerCase();

/** The entities whose field rows the run has something to say about. */
export function EntitiesWithFieldPlans(run: DeclaredColumnRun, entities: EntityInfo[]): EntityInfo[] {
    const records = run.Records();
    return entities.filter(e => records.has(lower(e.Name)) || run.For(e.Name) !== undefined ||
        e.Fields.some(f => f.ConfigurationObject?.DeclaredColumn));
}

export function FieldPlanFor(run: DeclaredColumnRun, entityName: string): EntityFieldPlan {
    const declared = run.For(entityName);
    const settings = new Map<string, IDeclaredColumnField>();
    for (const setting of declared?.Fields ?? []) settings.set(lower(setting.Name), setting.Field);
    for (const { Column } of declared?.Columns ?? []) {
        if (Column.Field) settings.set(lower(Column.Name), { ...settings.get(lower(Column.Name)), ...Column.Field });
    }
    return {
        EntityName: entityName,
        KeepCopies: !run.WritesView(entityName),
        Settings: settings,
        Records: run.Records().get(lower(entityName)) ?? new Map<string, IDeclaredColumnRecord>(),
        Columns: (declared?.Columns ?? []).map(c => c.Column.Name),
    };
}

/** The field rows of `entities`, as the database holds them now, keyed by normalized entity ID. */
export async function LoadFieldRows(
    query: (sql: string) => Promise<FieldRow[]>,
    entities: EntityInfo[],
    schema: string,
    dialect: SQLDialect
): Promise<Map<string, FieldRow[]>> {
    const rows = new Map<string, FieldRow[]>();
    if (entities.length === 0) return rows;
    const ids = entities.map(e => SQLLiteral(e.ID, dialect)).join(', ');
    const sql = `SELECT * FROM ${dialect.QuoteSchema(schema, 'EntityField')} WHERE ${dialect.QuoteIdentifier('EntityID')} IN (${ids})`;
    for (const row of await query(sql)) {
        const key = NormalizeUUID(String(row.EntityID));
        rows.set(key, [...(rows.get(key) ?? []), row]);
    }
    return rows;
}

/** The statements that save both source lists before any view changes. */
export function CombinedRecordStatements(
    run: DeclaredColumnRun,
    entities: EntityInfo[],
    rows: ReadonlyMap<string, FieldRow[]>,
    schema: string,
    dialect: SQLDialect
): string[] {
    return entities.flatMap(e => PlanCombinedRecords(rows.get(NormalizeUUID(e.ID)) ?? [], FieldPlanFor(run, e.Name), schema, dialect));
}

/** The statements that finish the fields of every entity whose view was written. */
export function FieldSyncStatements(
    run: DeclaredColumnRun,
    entities: EntityInfo[],
    failedViews: ReadonlySet<string>,
    rows: ReadonlyMap<string, FieldRow[]>,
    schema: string,
    dialect: SQLDialect
): FieldSyncResult {
    const results = entities
        .filter(e => !failedViews.has(e.Name))
        .map(e => PlanEntityFieldSync(rows.get(NormalizeUUID(e.ID)) ?? [], FieldPlanFor(run, e.Name), schema, dialect));
    return { Statements: results.flatMap(r => r.Statements), Failures: results.flatMap(r => r.Failures) };
}

/**
 * The entities to generate after all the others, in the order their views need: every view that
 * joins or reads a declared column, and every view that joins one of those.
 */
export function EntitiesNeedingViewOrder(entities: EntityInfo[], dependencies: ViewDependency[]): EntityInfo[] {
    const byId = new Map(entities.map(e => [NormalizeUUID(e.ID), e]));
    const late = new Set(dependencies.filter(d => d.Declared && d.From !== d.To).map(d => d.From));
    let grew = late.size > 0;
    while (grew) {
        grew = false;
        for (const d of dependencies.filter(d => late.has(d.To) && !late.has(d.From))) {
            late.add(d.From);
            grew = true;
        }
    }
    const ordered = OrderViews([...byId.keys()], dependencies, key => byId.get(key)!.Name);
    return ordered.filter(key => late.has(key)).map(key => byId.get(key)!);
}

/** Schema names, a schema after every schema its views join, since batch files run per schema. */
export function OrderSchemas(schemas: string[], entities: EntityInfo[], dependencies: ViewDependency[]): string[] {
    const schemaOf = new Map(entities.map(e => [NormalizeUUID(e.ID), e.SchemaName]));
    const edges = dependencies.flatMap(d => {
        const From = schemaOf.get(d.From);
        const To = schemaOf.get(d.To);
        return From && To && From !== To ? [{ From, To, Declared: false }] : [];
    });
    return OrderViews(schemas, edges, name => name);
}
