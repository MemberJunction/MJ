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
    /**
     * The expression of a computed column as the database stores it, with the type on PostgreSQL.
     * Null for any other column.
     */
    Expression: string | null;
}

/**
 * Whose expression a computed column of the table has: the one declared now, the one in CodeGen's
 * record, or neither.
 */
export type ExpressionOrigin = 'declared' | 'recorded' | 'other';

export interface ComputedColumnInputs {
    EntityName: string;
    Platform: ColumnPlatform;
    /** The columns declared on the entity, computed or not. */
    Declared: readonly IDeclaredColumn[];
    TableColumns: readonly TableColumn[];
    /** The origin of each computed column in the table, keyed by lower-case name. */
    Origins: ReadonlyMap<string, ExpressionOrigin>;
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
}

/** `adopt` leaves the table alone: its author already has the column as declared there, and only the record has to say so. */
export interface ComputedColumnAction {
    Kind: 'add' | 'replace' | 'adopt';
    Column: IDeclaredColumn;
}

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

export const WasComputed = (record: IDeclaredColumnRecord | undefined): boolean => record?.Declaration?.Computed === true;

/**
 * True when CodeGen put this computed column in the table. Either its record says so, or a run that
 * stopped while adding it left the record marked, and the column has a declared or recorded
 * expression. Any other computed column belongs to the author of the table, also one with the very
 * expression that the record of a view column names.
 */
export function IsOwnComputedColumn(record: IDeclaredColumnRecord | undefined, origin: ExpressionOrigin | undefined): boolean {
    return WasComputed(record) || (record?.EnteringTable === true && origin !== undefined && origin !== 'other');
}

/** True when the record says this computed column is in the table with the expression declared now. */
function isRecordedAsDeclared(column: IDeclaredColumn, record: IDeclaredColumnRecord | undefined, platform: ColumnPlatform): boolean {
    const applied = record?.Declaration;
    return !!applied && WasComputed(record) &&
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
    return column.Computed === true && !!record?.Declaration && !(inTable && WasComputed(record));
}

function planColumn(column: IDeclaredColumn, inputs: ComputedColumnInputs, plan: ComputedColumnPlan): void {
    const existing = inputs.TableColumns.find(c => lower(c.Name) === lower(column.Name));
    if (!existing) {
        plan.Actions.push({ Kind: 'add', Column: column });
        return;
    }
    const record = recordFor(inputs.Records, column.Name);
    const origin = inputs.Origins.get(lower(column.Name));
    if (!existing.IsComputed || !IsOwnComputedColumn(record, origin)) {
        if (existing.IsComputed && origin === 'declared') {
            plan.Actions.push({ Kind: 'adopt', Column: column });
            return;
        }
        // A run that stopped before the field row existed left no record, so the column can be CodeGen's own.
        const advice = existing.IsComputed && !record?.Declaration ? ' If a CodeGen run that stopped added it, drop it from the table and run again.' : '';
        plan.Errors.push(new DeclarationError(inputs.EntityName, column.Name, `its name matches a column the table already has.${advice}`));
        return;
    }
    // A record that is behind the table means an earlier run stopped. The change is made again, so
    // that this run's log has it for other databases.
    if (origin !== 'declared' || !isRecordedAsDeclared(column, record, inputs.Platform)) {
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
        ? `SELECT c.name AS [Name], c.is_computed AS [IsComputed], TYPE_NAME(c.user_type_id) AS [Type], cc.definition AS [Expression] FROM sys.columns c ` +
          `LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id WHERE c.object_id = OBJECT_ID(${literal(qualified)})`
        : `SELECT a.attname AS "Name", a.attgenerated <> '' AS "IsComputed", format_type(a.atttypid, NULL) AS "Type", ` +
          `CASE WHEN a.attgenerated <> '' THEN pg_get_expr(d.adbin, d.adrelid) || '::' || format_type(a.atttypid, NULL) END AS "Expression" ` +
          `FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum ` +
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
        Expression: typeof row.Expression === 'string' ? row.Expression : null,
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

/** The expression a computed column would have, to be read back as the database stores it. */
export interface ExpressionToStore {
    Schema: string;
    Table: string;
    /** The columns of the table that an expression can read. */
    Columns: readonly string[];
    SQL: string;
}

/**
 * How long a table change waits for a lock when the session has no limit of its own. While it waits,
 * every later query on the table queues behind it, so it must be short. It is long enough for ordinary
 * statements to finish, and shorter than CodeGen's 120 second request timeout on SQL Server, which
 * would end the run's wait without saying why.
 */
export const COLUMN_CHANGE_LOCK_WAIT_MS = 30_000;

/** Ends the error of a change that ran into the limit. */
export const TABLE_IN_USE_REASON = 'The table, or a view or function that reads it, was in use for longer than the lock timeout. The next run tries again.';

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
