/**
 * The database side of the declared columns in one SQL pass: ordering, the records saved before
 * views are written, and the field rows brought up to date after.
 */
import type { EntityInfo, IDeclaredColumnField, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { NormalizeUUID } from '@memberjunction/global';
import type { DeclaredColumnRun } from './declared-column-run';
import { MergeFieldConfiguration, type FieldRow } from './field-settings';
import { PlanCombinedRecords, PlanEntityFieldSync, type EntityFieldPlan, type FieldSyncResult } from './field-sync';
import { SQLLiteral, UpdateFieldSQL } from './field-update-sql';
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
        NamesDecided: run.NamesDecided(entityName),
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

/** The `Configuration` a new column's field row is created with. */
export interface NewFieldConfiguration {
    DeclaredColumn: IDeclaredColumnRecord;
    [key: string]: unknown;
}

/** The `Configuration` a new field starts with: the keys its declaration sets, and CodeGen's record. */
export function NewFieldConfigurationFor(plan: EntityFieldPlan, field: string, record: IDeclaredColumnRecord): NewFieldConfiguration {
    return { ...plan.Settings.get(lower(field))?.Configuration, DeclaredColumn: record };
}

/** What the insert of a declared column's field row takes from its declaration. */
export interface PendingDeclaredField {
    ID?: string;
    /** JSON text. */
    Configuration: string;
}

/** The one source of {@link PendingDeclaredField}, for computed columns and view columns. */
export function PendingFieldFor(plan: EntityFieldPlan, field: string, record: IDeclaredColumnRecord): PendingDeclaredField {
    return { ID: plan.Settings.get(lower(field))?.ID, Configuration: JSON.stringify(NewFieldConfigurationFor(plan, field, record)) };
}

/**
 * The update that saves a new column's record wherever the field already exists. It finds nothing
 * on this database, which has no such field. On another one the logged insert is skipped for that
 * field, so without this the new expression would be live before its sources are recorded. What that
 * field reads now stays recorded as well, until its view is written.
 */
export function NewRecordSQL(entity: EntityInfo, field: string, configuration: NewFieldConfiguration, schema: string, dialect: SQLDialect): string {
    const { DeclaredColumn, ...Keys } = configuration;
    return UpdateFieldSQL({ EntityID: entity.ID, Name: field }, {}, schema, dialect,
        { Keys, Record: { Kind: 'combine', Record: DeclaredColumn, Declaration: 'stored' } });
}

/**
 * The entities whose stored records are not the planned ones: a declared column of the view is new,
 * or its SQL changed. Its columns alone do not always show that the view must be written again.
 */
export function EntitiesWithChangedRecords(run: DeclaredColumnRun, entities: EntityInfo[], rows: ReadonlyMap<string, FieldRow[]>): EntityInfo[] {
    const added = new Set(NewDeclaredFields(run, entities, rows).map(f => f.Entity));
    return entities.filter(entity => {
        const { Records } = FieldPlanFor(run, entity.Name);
        return added.has(entity) || (rows.get(NormalizeUUID(entity.ID)) ?? []).some(row => {
            const record = Records.get(lower(String(row.Name)));
            const stored = typeof row.Configuration === 'string' ? row.Configuration : null;
            return record !== undefined && MergeFieldConfiguration(stored, { DeclaredColumn: record }) !== undefined;
        });
    });
}

/** A field that is about to be created, with its record. */
export interface NewDeclaredField {
    Entity: EntityInfo;
    Name: string;
    Configuration: NewFieldConfiguration;
}

/** The declared columns of `entities`, and the copies of declared columns, that have no field row yet. */
export function NewDeclaredFields(run: DeclaredColumnRun, entities: EntityInfo[], rows: ReadonlyMap<string, FieldRow[]>): NewDeclaredField[] {
    const copies = run.CopiesOfDeclared();
    return entities.flatMap(entity => {
        const plan = FieldPlanFor(run, entity.Name);
        const present = new Set((rows.get(NormalizeUUID(entity.ID)) ?? []).map(r => lower(String(r.Name))));
        const names = [...plan.Columns, ...copies.filter(c => lower(c.EntityName) === lower(entity.Name)).map(c => c.Alias)];
        const missing = new Map(names.filter(n => !present.has(lower(n))).map(n => [lower(n), n]));
        return [...missing].flatMap(([key, Name]) => {
            const record = plan.Records.get(key);
            return record ? [{ Entity: entity, Name, Configuration: NewFieldConfigurationFor(plan, key, record) }] : [];
        });
    });
}

/**
 * What the pass knows about an entity: whether its view was certainly written, the fields whose record
 * must stay as it is, and the fields it created. Names are lower-case.
 */
export interface FieldSyncState {
    ViewWasWritten(entity: EntityInfo): boolean;
    Unfinished(entity: EntityInfo): ReadonlySet<string>;
    Created(entity: EntityInfo): ReadonlySet<string>;
}

/** The statements that finish the fields of every entity whose view was written. */
export function FieldSyncStatements(
    run: DeclaredColumnRun,
    entities: EntityInfo[],
    state: FieldSyncState,
    rows: ReadonlyMap<string, FieldRow[]>,
    schema: string,
    dialect: SQLDialect
): FieldSyncResult {
    const results = entities
        .filter(e => state.ViewWasWritten(e))
        .map(e => PlanEntityFieldSync(rows.get(NormalizeUUID(e.ID)) ?? [], { ...FieldPlanFor(run, e.Name), Unfinished: state.Unfinished(e), Created: state.Created(e) }, schema, dialect));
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
