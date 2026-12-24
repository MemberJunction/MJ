/**
 * Declared columns stored in the table (`Computed: true`): deciding whether a column is added,
 * replaced, dropped or left alone, and the statements that do it (design §4).
 */
import type { IDeclaredColumn, IDeclaredColumnRecord } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import { DeclarationError, ExpressionFor, type ColumnPlatform } from './column-declaration';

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
    /** Applied columns that are being removed. */
    Removed: readonly string[];
    TableColumns: readonly TableColumn[];
    /** The entity's field names. */
    Fields: readonly string[];
    Records: ReadonlyMap<string, IDeclaredColumnRecord>;
}

export type ComputedColumnAction =
    | { Kind: 'add'; Column: IDeclaredColumn }
    | { Kind: 'replace'; Column: IDeclaredColumn }
    | { Kind: 'drop'; Name: string };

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

function planColumn(column: IDeclaredColumn, inputs: ComputedColumnInputs, plan: ComputedColumnPlan): void {
    const existing = inputs.TableColumns.find(c => lower(c.Name) === lower(column.Name));
    if (!existing) {
        plan.Actions.push({ Kind: 'add', Column: column });
        return;
    }
    const record = recordFor(inputs.Records, column.Name);
    const known = inputs.Fields.some(f => lower(f) === lower(column.Name));
    // A computed column with no field row is one this tool added and never finished.
    if (!existing.IsComputed || (!wasComputed(record) && known)) {
        plan.Errors.push(new DeclarationError(inputs.EntityName, column.Name, 'its name matches a column the table already has.'));
        return;
    }
    const applied = record?.Declaration;
    if (!applied || ExpressionFor(applied as IDeclaredColumn, inputs.Platform).SQL !== ExpressionFor(column, inputs.Platform).SQL) {
        plan.Actions.push({ Kind: 'replace', Column: column });
    }
}

/**
 * What to do to the table so its computed columns match the declarations. A column whose
 * declaration is merely missing stays in `Declared` (built from its record), so it is left alone.
 */
export function PlanComputedColumns(inputs: ComputedColumnInputs): ComputedColumnPlan {
    const plan: ComputedColumnPlan = { Actions: [], Errors: [] };
    for (const column of inputs.Declared.filter(c => c.Computed)) planColumn(column, inputs, plan);
    const stillComputed = new Set(inputs.Declared.filter(c => c.Computed).map(c => lower(c.Name)));
    // Removed outright, or now calculated in the view: either way the table column goes.
    const leaving = [...inputs.Removed, ...inputs.Declared.filter(c => !c.Computed).map(c => c.Name)];
    for (const name of leaving.filter(n => !stillComputed.has(lower(n)))) {
        const existing = inputs.TableColumns.find(c => lower(c.Name) === lower(name));
        if (existing?.IsComputed && wasComputed(recordFor(inputs.Records, name))) {
            plan.Actions.push({ Kind: 'drop', Name: existing.Name });
        }
    }
    return plan;
}

/** The catalog query for {@link TableColumn} rows. */
export function TableColumnsSQL(schema: string, table: string, platform: ColumnPlatform, dialect: SQLDialect): string {
    const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
    const qualified = dialect.QuoteSchema(schema, table);
    return platform === 'sqlserver'
        ? `SELECT c.name AS [Name], c.is_computed AS [IsComputed], TYPE_NAME(c.user_type_id) AS [Type] FROM sys.columns c WHERE c.object_id = OBJECT_ID(${literal(qualified)})`
        : `SELECT a.attname AS "Name", a.attgenerated <> '' AS "IsComputed", format_type(a.atttypid, NULL) AS "Type" FROM pg_attribute a ` +
          `WHERE a.attrelid = to_regclass(${literal(qualified)}) AND a.attnum > 0 AND NOT a.attisdropped`;
}

/** The query whose one row gives the type PostgreSQL would give the expression. */
export function ExpressionTypeSQL(schema: string, table: string, expression: string, dialect: SQLDialect): string {
    return `SELECT pg_typeof((SELECT (${expression}) FROM ${dialect.QuoteSchema(schema, table)} LIMIT 1))::text AS "Type"`;
}

export interface ColumnChange {
    Schema: string;
    Table: string;
    Column: string;
    Drop: boolean;
    /** The column to add: its composed expression and, on PostgreSQL, its type. */
    Add?: { SQL: string; Type?: string };
}

/** The `ALTER TABLE` statements of one change, in the order they run. */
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

/**
 * One SQL Server statement for the change. A drop and re-add happens in one transaction, each in
 * its own `EXEC` because a batch cannot be compiled against a column it is about to replace.
 */
export function SQLServerChangeSQL(statements: string[]): string {
    if (statements.length === 1) return statements[0];
    const calls = statements.map(s => `    EXEC(N'${s.replace(/'/g, "''")}');`).join('\n');
    return `SET XACT_ABORT ON;\nBEGIN TRANSACTION;\n${calls}\nCOMMIT TRANSACTION`;
}
