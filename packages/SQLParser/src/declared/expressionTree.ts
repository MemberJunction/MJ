import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import type { DeclaredTableName } from './declaredTypes.js';

/** The typed tree a declared expression is read into. Every part of it was understood. */
export type Expr =
    | LiteralExpr
    | KeywordExpr
    | ColumnExpr
    | BinaryExpr
    | UnaryExpr
    | CallExpr
    | ListExpr
    | CaseExpr
    | CastExpr
    | QueryExpr;

/** `Parens`: the author wrote parentheses around the node. */
interface ExprBase {
    Parens: boolean;
}

export interface LiteralExpr extends ExprBase {
    Kind: 'literal';
    Type: 'string' | 'number' | 'bool' | 'null';
    /** The value: a string's characters unescaped, a number as written. */
    Text: string;
}

/** A bare keyword that reads no column: a niladic function or a date part. */
export interface KeywordExpr extends ExprBase {
    Kind: 'keyword';
    Text: string;
}

export type ColumnOrigin =
    | { Type: 'outer'; ShadowingNames: ReadonlySet<string> }
    | { Type: 'table'; Table: DeclaredTableName }
    | { Type: 'derived'; Item: Expr | null };

export interface ColumnExpr extends ExprBase {
    Kind: 'column';
    /** The alias, table or schema and table written before the name. */
    Qualifier: string[];
    Name: string;
    Origin: ColumnOrigin;
    /** What the subquery's source goes by, or `null` for an outer column or a select item's name. */
    ImpliedQualifier: string | null;
}

export interface BinaryExpr extends ExprBase {
    Kind: 'binary';
    Operator: string;
    Left: Expr;
    /** A {@link ListExpr} for IN and BETWEEN. */
    Right: Expr;
}

export interface UnaryExpr extends ExprBase {
    Kind: 'unary';
    Operator: string;
    Operand: Expr;
}

export interface NamePart {
    Text: string;
    Quoted: boolean;
}

export interface CallExpr extends ExprBase {
    Kind: 'call';
    Name: NamePart[];
    /** The upper-case name when the function is known to read no tables, else `null`. */
    Known: string | null;
    /** `'*'` for `COUNT(*)`. */
    Args: Expr[] | '*';
    Distinct: boolean;
    OrderBy: OrderItem[];
    Separator: Expr | null;
}

export interface ListExpr extends ExprBase {
    Kind: 'list';
    Items: Expr[];
}

export interface CaseExpr extends ExprBase {
    Kind: 'case';
    Subject: Expr | null;
    Branches: { When: Expr; Then: Expr }[];
    Else: Expr | null;
}

export interface CastType {
    Name: string;
    Sizes: string[];
}

export interface CastExpr extends ExprBase {
    Kind: 'cast';
    Operand: Expr;
    /** Applied left to right; more than one only for `x::a::b`. */
    Types: CastType[];
    Shorthand: boolean;
}

export interface QueryExpr extends ExprBase {
    Kind: 'query';
    /** `SetOperator` joins a branch to the one before it; `null` on the first. */
    Branches: { SetOperator: string | null; Select: SelectTree }[];
}

export interface OrderItem {
    Expr: Expr;
    Direction: string | null;
    Nulls: string | null;
}

export interface SourceTree {
    Join: string | null;
    On: Expr | null;
    Alias: string | null;
    Table: DeclaredTableName | null;
    Derived: QueryExpr | null;
}

export interface SelectItemTree {
    /** `null` for `*`. */
    Expr: Expr | null;
    Alias: string | null;
}

export interface SelectTree {
    Distinct: boolean;
    Top: { Count: string; Parens: boolean; Percent: boolean } | null;
    Items: SelectItemTree[];
    From: SourceTree[];
    Where: Expr | null;
    GroupBy: Expr[];
    Having: Expr | null;
    OrderBy: OrderItem[];
    Limit: { Count: string; Offset: string | null } | null;
}

/** Stops reading or writing an expression; the public entry points turn it into a result. */
export class ExpressionStop extends Error {
    constructor(public readonly Status: 'refused' | 'unreadable', reason: string) {
        super(reason);
    }
}

export function Refuse(reason: string): never {
    throw new ExpressionStop('refused', reason);
}

/** Refuses a translation, and asks for the author's own expression instead. */
export function RefuseOn(target: DatabasePlatform, what: string): never {
    return Refuse(`${what} does not mean the same on ${target}; add an expression for that platform`);
}

export function Unreadable(reason: string): never {
    throw new ExpressionStop('unreadable', reason);
}
