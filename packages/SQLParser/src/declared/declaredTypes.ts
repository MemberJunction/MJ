import type { DatabasePlatform } from '@memberjunction/sql-dialect';

/** A table or view a subquery reads, as the expression names it. */
export interface DeclaredTableName {
    /** `null` when the expression does not name a schema. */
    Schema: string | null;
    Table: string;
}

/** A column a subquery reads from a table. */
export interface DeclaredTableColumn extends DeclaredTableName {
    Column: string;
}

/** A column of the outer entity (`Table` is `null`) or of a subquery's table. */
export interface DeclaredColumnReference {
    Table: DeclaredTableName | null;
    Column: string;
}

/** What a column holds: text, a whole number, another number, or anything else. */
export type DeclaredColumnKind = 'text' | 'integer' | 'number' | 'other';

/** What {@link AnalyzeDeclaredExpression} needs to resolve names. */
export interface DeclaredExpressionContext {
    /** The SQL language the expression is written in. */
    Platform: DatabasePlatform;
    /** The columns of the outer entity. A bare name that no subquery table has must be one of these. */
    OuterColumns: readonly string[];
    /** The columns of a table a subquery reads, or `null` when they are not known. */
    TableColumns(table: DeclaredTableName): readonly string[] | null;
}

/** How to write a parsed expression out. */
export interface DeclaredRenderOptions {
    Platform: DatabasePlatform;
    /**
     * The SQL that stands for an outer column. It is inserted as is, so it must be one
     * self-contained term: parenthesize anything compound.
     */
    OuterColumnSQL(column: string): string;
    /** What a column holds, or `null` when not known. Read only when rendering for another platform. */
    ColumnKind(column: DeclaredColumnReference): DeclaredColumnKind | null;
}

export type DeclaredRenderResult =
    | { IsValid: true; SQL: string; Reason: null }
    | { IsValid: false; SQL: null; Reason: string };

/** A parsed expression that can be written out for either platform. */
export interface DeclaredExpression {
    Render(options: DeclaredRenderOptions): DeclaredRenderResult;
}

/** The outcome for text that parsed. */
export interface DeclaredParsedAnalysis {
    /** `'known'`: every function called reads no table. `'custom'`: see `CustomFunctions`. */
    Status: 'known' | 'custom';
    /** The custom or unknown functions called, as written. Empty when `Status` is `'known'`. */
    CustomFunctions: string[];
    /** The outer entity's columns read, spelled as in {@link DeclaredExpressionContext.OuterColumns}. */
    OuterColumns: string[];
    /** The columns read from tables inside subqueries. */
    TableColumns: DeclaredTableColumn[];
    /** Every table a subquery reads, including one it reads no column of (`COUNT(*)`, `EXISTS`). */
    Tables: DeclaredTableName[];
    /**
     * The names subquery FROM items go by, each once, as written: a table's or derived table's
     * alias, or the name of an unaliased table. A qualifier substituted for an outer column must not
     * equal one of these, ignoring case.
     */
    Aliases: string[];
    Expression: DeclaredExpression;
}

/**
 * `'refused'`: the text is not one scalar expression, or a name in it does not resolve, so it must
 * not be used. `'unreadable'`: the parser cannot read it; `{{Column}}` markers apply.
 */
export interface DeclaredRejectedAnalysis {
    Status: 'refused' | 'unreadable';
    Reason: string;
}

export type DeclaredExpressionAnalysis = DeclaredParsedAnalysis | DeclaredRejectedAnalysis;
