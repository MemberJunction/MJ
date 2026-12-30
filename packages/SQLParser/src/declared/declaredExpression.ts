import { PostgreSQLDialect, SQLServerDialect, type DatabasePlatform, type SQLDialect } from '@memberjunction/sql-dialect';
import { SQLParser } from '../sql-parser.js';
import { IsNode, type ASTNode } from '../strict/aggregateRenderer.js';
import type {
    DeclaredExpression,
    DeclaredExpressionAnalysis,
    DeclaredExpressionContext,
    DeclaredRenderOptions,
    DeclaredRenderResult,
    DeclaredTableColumn,
    DeclaredTableName,
} from './declaredTypes.js';
import { ExpressionStop, Refuse, Unreadable, type Expr } from './expressionTree.js';
import { ListColumnMarkers } from './columnMarkers.js';
import { CheckConditionPlaces } from './conditionPlaces.js';
import { PLATFORM_FACTS } from './platformFacts.js';
import { PortabilityCheck } from './portability.js';
import { ExpressionRenderer, type RenderTarget } from './renderer.js';
import { Scope } from './scope.js';
import { CheckIsOneExpression, CollapseDoubleParentheses, ComparableTokens, HasBackslashInQuotes, QuotedNames, SpaceBeforeParentheses } from './tokenChecks.js';
import { SelectItemParts, TreeReader } from './treeReader.js';

const DIALECTS: Readonly<Record<DatabasePlatform, SQLDialect>> = {
    sqlserver: new SQLServerDialect(),
    postgresql: new PostgreSQLDialect(),
};

/** The only table the expression is parsed against. */
const SCREEN_TABLE = '__mj_declared_screen';

/**
 * Reads one scalar SQL expression with its dialect's grammar and reports what it reads. The author's
 * text is never what {@link DeclaredExpression.Render} returns: the SQL is rebuilt from the parsed
 * tree, and the tree is accepted only when rebuilding it in the author's dialect gives back the
 * author's tokens, so nothing the parser dropped or misread gets through.
 */
export function AnalyzeDeclaredExpression(expression: string, context: DeclaredExpressionContext): DeclaredExpressionAnalysis {
    try {
        return analyze(expression, context);
    } catch (e) {
        if (e instanceof ExpressionStop) return { Status: e.Status, Reason: e.message };
        throw e;
    }
}

function analyze(expression: string, context: DeclaredExpressionContext): DeclaredExpressionAnalysis {
    const dialect = DIALECTS[context.Platform];
    CheckIsOneExpression(expression, dialect);
    if (ListColumnMarkers(expression).length > 0) Unreadable('it has {{Column}} markers');
    if (HasBackslashInQuotes(expression, dialect)) Unreadable('it has a backslash inside quotes, which the parser and the engines read differently');
    const item = parseSingleItem(SpaceBeforeParentheses(expression, dialect), dialect);
    const reader = new TreeReader(context.Platform, QuotedNames(expression, dialect));
    // A name that does not resolve is reported only once the whole text is known to have been read.
    const tree = reader.Read(item, Scope.Outer(context));
    checkFidelity(expression, tree, dialect);
    const custom = [...reader.CustomFunctions];
    return {
        Status: custom.length > 0 ? 'custom' : 'known',
        CustomFunctions: custom,
        OuterColumns: unique(reader.Columns.filter(c => c.Origin.Type === 'outer').map(c => c.Name), name => name),
        TableColumns: unique(
            reader.Columns.flatMap((c): DeclaredTableColumn[] => (c.Origin.Type === 'table' ? [{ ...c.Origin.Table, Column: c.Name }] : [])),
            c => JSON.stringify([c.Schema, c.Table, c.Column]),
        ),
        Tables: unique<DeclaredTableName>(reader.Tables, t => JSON.stringify([t.Schema, t.Table])),
        Aliases: [...reader.Aliases],
        Expression: new ParsedExpression(tree, context.Platform, custom),
    };
}

function unique<T>(items: T[], key: (item: T) => string): T[] {
    return [...new Map(items.map(item => [key(item), item])).values()];
}

/** The node of the one item of `SELECT <expression> FROM <screen table>`. */
function parseSingleItem(expression: string, dialect: SQLDialect): ASTNode {
    const ast: unknown = SQLParser.ParseSQL(`SELECT ${expression} FROM ${SCREEN_TABLE}`, dialect);
    const statements: unknown[] = Array.isArray(ast) ? ast : [ast];
    const select = statements[0];
    if (statements.length !== 1 || !IsNode(select) || !Array.isArray(select.columns)) return Unreadable('the parser cannot read it');
    if (select.columns.length !== 1 || !readsOnlyScreenTable(select)) return Unreadable('the parser cannot read it as one expression');
    const item: unknown = select.columns[0];
    const parts = IsNode(item) ? SelectItemParts(item) : null;
    if (!parts || !IsNode(parts.Expr)) return Unreadable('the parser cannot read it as one expression');
    if (selectsStar(parts.Expr)) return Refuse('it selects *, which is not one value');
    if (parts.Alias) return Refuse('it gives the result an alias, or has text after the expression');
    return parts.Expr;
}

function selectsStar(expr: ASTNode): boolean {
    return expr.type === 'star' || (expr.type === 'column_ref' && expr.column === '*');
}

function readsOnlyScreenTable(select: ASTNode): boolean {
    const clauses = [select.where, select.groupby, select.having, select.orderby, select._next];
    const from: unknown = Array.isArray(select.from) && select.from.length === 1 ? select.from[0] : null;
    return clauses.every(clause => !clause) && IsNode(from) && from.table === SCREEN_TABLE;
}

/** Rebuilds the tree in its own dialect and requires the author's tokens back. */
function checkFidelity(expression: string, tree: Expr, dialect: SQLDialect): void {
    const rebuilt = new ExpressionRenderer({
        Dialect: dialect,
        OuterColumnSQL: column => dialect.QuoteIdentifier(column),
        CastType: type => type,
        AllowsShorthandCast: true,
        RowCap: null,
        QualifiesColumns: false,
    }).Render(tree);
    const written = ComparableTokens(expression, dialect);
    const read = ComparableTokens(rebuilt, dialect);
    // Only the author's side is reduced, so parentheses the rebuild adds (`ANY((SELECT …))`) never match.
    if (sameTokens(written, read) || sameTokens(CollapseDoubleParentheses(written), read)) return;
    const at = written.findIndex((token, index) => token !== read[index]);
    Unreadable(`the parser did not read it exactly, near "${written[at >= 0 ? at : written.length - 1]}"`);
}

function sameTokens(a: string[], b: string[]): boolean {
    return a.length === b.length && a.every((token, index) => token === b[index]);
}

class ParsedExpression implements DeclaredExpression {
    constructor(
        private readonly tree: Expr,
        private readonly source: DatabasePlatform,
        private readonly customFunctions: string[],
    ) {}

    public Render(options: DeclaredRenderOptions): DeclaredRenderResult {
        try {
            const target = this.targetFor(options);
            return { IsValid: true, SQL: new ExpressionRenderer(target).Render(this.tree), Reason: null };
        } catch (e) {
            if (e instanceof ExpressionStop) return { IsValid: false, SQL: null, Reason: e.message };
            throw e;
        }
    }

    private targetFor(options: DeclaredRenderOptions): RenderTarget {
        const target = {
            Dialect: DIALECTS[options.Platform],
            OuterColumnSQL: (column: string) => options.OuterColumnSQL(column),
            QualifiesColumns: true,
        };
        if (options.Platform === this.source) return { ...target, CastType: type => type, AllowsShorthandCast: true, RowCap: null };
        if (this.customFunctions.length > 0) {
            Refuse(`the custom functions ${this.customFunctions.join(', ')} cannot be translated; add a ${options.Platform} expression`);
        }
        const check = new PortabilityCheck(options.Platform, column => options.ColumnKind(column));
        check.Check(this.tree);
        if (!PLATFORM_FACTS[options.Platform].HasBooleanLiterals) CheckConditionPlaces(this.tree, options.Platform);
        return {
            ...target,
            CastType: type => check.CastType(type),
            AllowsShorthandCast: false,
            RowCap: PLATFORM_FACTS[options.Platform].RowCap,
        };
    }
}
