/**
 * Declared columns stored in the table (`Computed: true`): deciding whether a column is added,
 * replaced or left alone, and the statements that do it (design §4). `computed-moves.ts` handles
 * those that leave the table, or enter it from the view.
 */
import type { IDeclaredColumn, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { DeclarationError, ExpressionFor, type ColumnPlatform } from './column-declaration';
import type { FieldRow } from './field-settings';

/** A column the table has now, read from the database catalog. */
export interface TableColumn {
    Name: string;
    IsComputed: boolean;
    Type: string;
}

export interface ComputedColumnInputs {
    EntityName: string;
    Platform: ColumnPlatform;
    /** The columns declared on the entity, computed or not. */
    Declared: readonly IDeclaredColumn[];
    TableColumns: readonly TableColumn[];
    /** The entity's field names. */
    Fields: readonly string[];
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
}

export type ComputedColumnAction =
    | { Kind: 'add'; Column: IDeclaredColumn }
    | { Kind: 'replace'; Column: IDeclaredColumn };

export interface ComputedColumnPlan {
    Actions: ComputedColumnAction[];
    Errors: DeclarationError[];
}

const lower = (name: string): string => name.toLowerCase();

/** Added to every refusal: a view column has none of a table column's restrictions. */
export const DROP_COMPUTED_ADVICE = 'Remove "Computed" to calculate it in the view instead.';

function recordFor(records: ReadonlyMap<string, IDeclaredColumnRecord>, name: string): IDeclaredColumnRecord | undefined {
    return [...records].find(([field]) => lower(field) === lower(name))?.[1];
}

const wasComputed = (record: IDeclaredColumnRecord | undefined): boolean => record?.Declaration?.Computed === true;

/** True when the record says this computed column is in the table with the expression declared now. */
export function IsComputedAsDeclared(column: IDeclaredColumn, record: IDeclaredColumnRecord | undefined, platform: ColumnPlatform): boolean {
    const applied = record?.Declaration;
    return !!applied && wasComputed(record) &&
        ExpressionFor(applied as IDeclaredColumn, platform).SQL === ExpressionFor(column, platform).SQL;
}

/**
 * True when the column is declared `Computed`, but was applied before and is not in the table as a
 * finished computed column. The view can be calculating it, so the view must be written first.
 */
export function IsMovingToTable(
    column: IDeclaredColumn, records: ReadonlyMap<string, IDeclaredColumnRecord>, table: readonly TableColumn[]
): boolean {
    const record = recordFor(records, column.Name);
    const inTable = table.some(c => lower(c.Name) === lower(column.Name));
    return column.Computed === true && !!record?.Declaration && !(inTable && wasComputed(record));
}

function planColumn(column: IDeclaredColumn, inputs: ComputedColumnInputs, plan: ComputedColumnPlan): void {
    const existing = inputs.TableColumns.find(c => lower(c.Name) === lower(column.Name));
    if (!existing) {
        plan.Actions.push({ Kind: 'add', Column: column });
        return;
    }
    const record = recordFor(inputs.Records, column.Name);
    const known = inputs.Fields.some(f => lower(f) === lower(column.Name));
    // A computed column with no field row, or with the record of a view column, is one this tool
    // added and never finished.
    if (!existing.IsComputed || (!record?.Declaration && known)) {
        plan.Errors.push(new DeclarationError(inputs.EntityName, column.Name, 'its name matches a column the table already has.'));
        return;
    }
    if (!IsComputedAsDeclared(column, record, inputs.Platform)) {
        plan.Actions.push({ Kind: 'replace', Column: column });
    }
}

/**
 * What to add to the table, or change in it, so it holds the computed columns declared. A column
 * whose declaration is merely missing stays in `Declared` (built from its record), so it is left
 * alone. One that is leaving is dropped later, once no view reads it.
 */
export function PlanComputedColumns(inputs: ComputedColumnInputs): ComputedColumnPlan {
    const plan: ComputedColumnPlan = { Actions: [], Errors: [] };
    for (const column of inputs.Declared.filter(c => c.Computed)) planColumn(column, inputs, plan);
    return plan;
}

/** The catalog query for {@link TableColumn} rows. Works for a view too. */
export function TableColumnsSQL(schema: string, table: string, platform: ColumnPlatform, dialect: SQLDialect): string {
    const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
    const qualified = dialect.QuoteSchema(schema, table);
    return platform === 'sqlserver'
        ? `SELECT c.name AS [Name], c.is_computed AS [IsComputed], TYPE_NAME(c.user_type_id) AS [Type] FROM sys.columns c WHERE c.object_id = OBJECT_ID(${literal(qualified)})`
        : `SELECT a.attname AS "Name", a.attgenerated <> '' AS "IsComputed", format_type(a.atttypid, NULL) AS "Type" FROM pg_attribute a ` +
          `WHERE a.attrelid = to_regclass(${literal(qualified)}) AND a.attnum > 0 AND NOT a.attisdropped`;
}

/** Runs {@link TableColumnsSQL}. A table or view that does not exist has no columns. */
export async function LoadTableColumns(
    query: (sql: string) => Promise<FieldRow[]>, schema: string, table: string, platform: ColumnPlatform, dialect: SQLDialect
): Promise<TableColumn[]> {
    return (await query(TableColumnsSQL(schema, table, platform, dialect))).map(row => ({
        Name: String(row.Name),
        IsComputed: row.IsComputed === true || row.IsComputed === 1,
        Type: String(row.Type),
    }));
}

/** The query whose one row gives the type PostgreSQL would give the expression. */
export function ExpressionTypeSQL(schema: string, table: string, expression: string, dialect: SQLDialect): string {
    return `SELECT pg_typeof((SELECT (${expression}) FROM ${dialect.QuoteSchema(schema, table)} LIMIT 1))::text AS "Type"`;
}

/** A column of a table, by name. */
export interface ColumnTarget {
    Schema: string;
    Table: string;
    Column: string;
}

export interface ColumnChange extends ColumnTarget {
    Drop: boolean;
    /** The column to add: its composed expression and, on PostgreSQL, its type. */
    Add?: { SQL: string; Type?: string };
}

export interface ViewName {
    Schema: string;
    Name: string;
}

/**
 * The `ALTER TABLE` statements of one change, in the order they run. Each provider puts them in a
 * statement that also deals with the views that read the table.
 */
export function AlterStatements(change: ColumnChange, platform: ColumnPlatform, dialect: SQLDialect): string[] {
    const table = dialect.QuoteSchema(change.Schema, change.Table);
    const column = dialect.QuoteIdentifier(change.Column);
    const statements = change.Drop ? [`ALTER TABLE ${table} DROP COLUMN ${column}`] : [];
    if (change.Add) {
        statements.push(platform === 'sqlserver'
            ? `ALTER TABLE ${table} ADD ${column} AS (${change.Add.SQL})`
            : `ALTER TABLE ${table} ADD COLUMN ${column} ${change.Add.Type} GENERATED ALWAYS AS (${change.Add.SQL}) STORED`);
    }
    return statements;
}
