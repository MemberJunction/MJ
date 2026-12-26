import type { SQLDialect } from '@memberjunction/sql-dialect';
import { LexSQL, SignificantTokens } from '../sqlLexer.js';
import {
    Refuse,
    type CallExpr,
    type CaseExpr,
    type CastExpr,
    type CastType,
    type ColumnExpr,
    type Expr,
    type OrderItem,
    type QueryExpr,
    type SelectTree,
    type SourceTree,
} from './expressionTree.js';
import { PLATFORM_FACTS } from './platformFacts.js';

/** What differs between the dialect the tree came from and the one it is written for. */
export interface RenderTarget {
    Dialect: SQLDialect;
    OuterColumnSQL(column: string): string;
    CastType(type: CastType): CastType;
    /** `CAST(…)` in place of `::` where the target has no shorthand. */
    AllowsShorthandCast: boolean;
    /** How a row cap is written; `null` keeps the form the author used. */
    RowCap: 'top' | 'limit' | null;
    /**
     * Writes a subquery's bare column with the name of its table. A column the table turns out not to
     * have is then an error; written bare, the database would quietly read the outer row's column.
     */
    QualifiesColumns: boolean;
}

/** After UNION and its kind, ORDER BY takes only the names of the result's columns. */
function asOutputName(item: OrderItem): OrderItem {
    return item.Expr.Kind === 'column' ? { ...item, Expr: { ...item.Expr, ImpliedQualifier: null } } : item;
}

/**
 * Writes an {@link Expr} out. Parentheses appear only where the author wrote them, so the database
 * applies its own precedence to the same tokens, whatever grouping the parser assumed.
 */
export class ExpressionRenderer {
    constructor(private readonly target: RenderTarget) {}

    public Render(expr: Expr): string {
        // A subquery writes its own parentheses.
        const sql = this.renderNode(expr);
        return expr.Parens && expr.Kind !== 'query' && expr.Kind !== 'list' ? `(${sql})` : sql;
    }

    private renderNode(expr: Expr): string {
        switch (expr.Kind) {
            case 'literal': return this.renderLiteral(expr.Type, expr.Text);
            case 'keyword': return expr.Text;
            case 'column': return this.renderColumn(expr);
            case 'binary': return this.renderBinary(expr.Operator, expr.Left, expr.Right);
            // The space keeps a minus before a negative number from forming the comment marker `--`.
            case 'unary': return `${expr.Operator} ${this.Render(expr.Operand)}`;
            case 'call': return this.renderCall(expr);
            case 'list': return `(${this.renderAll(expr.Items)})`;
            case 'case': return this.renderCase(expr);
            case 'cast': return this.renderCast(expr);
            case 'query': return this.renderQuery(expr);
        }
    }

    private renderAll(items: Expr[]): string {
        return items.map(item => this.Render(item)).join(', ');
    }

    private renderLiteral(type: 'string' | 'number' | 'bool' | 'null', text: string): string {
        if (type !== 'string') return text;
        const quoted = this.target.Dialect.QuoteStringLiteral(text);
        return `${PLATFORM_FACTS[this.target.Dialect.PlatformKey].NationalLiteralPrefix}${quoted}`;
    }

    private renderColumn(column: ColumnExpr): string {
        if (column.Origin.Type !== 'outer') {
            const implied = this.target.QualifiesColumns && column.Qualifier.length === 0 && column.ImpliedQualifier !== null ? [column.ImpliedQualifier] : [];
            return [...implied, ...column.Qualifier, column.Name].map(part => this.target.Dialect.QuoteIdentifier(part)).join('.');
        }
        const sql = this.target.OuterColumnSQL(column.Name);
        this.checkNotCaptured(sql, column.Origin.ShadowingNames);
        return sql;
    }

    /** A substituted `x.[y]` inside a subquery that itself has an `x` would read the wrong table. */
    private checkNotCaptured(sql: string, shadowing: ReadonlySet<string>): void {
        if (shadowing.size === 0) return;
        const tokens = SignificantTokens(LexSQL(sql, this.target.Dialect));
        for (let i = 0; i + 1 < tokens.length; i++) {
            const name = tokens[i].Kind === 'identifier' ? tokens[i].Text.slice(1, -1) : tokens[i].Text;
            if (tokens[i + 1].Text === '.' && shadowing.has(name.toUpperCase())) {
                Refuse(`a subquery uses the name "${name}", which the SQL for an outer column also uses; rename the subquery's alias`);
            }
        }
    }

    private renderBinary(operator: string, left: Expr, right: Expr): string {
        const leftSQL = this.Render(left);
        if (operator.endsWith('BETWEEN') && right.Kind === 'list') {
            return `${leftSQL} ${operator} ${this.Render(right.Items[0])} AND ${this.Render(right.Items[1])}`;
        }
        // `IN (SELECT …)` arrives as a list holding one query, which brings its own parentheses.
        const isInQuery = operator.endsWith('IN') && right.Kind === 'list' && right.Items.length === 1 && right.Items[0].Kind === 'query';
        const rightSQL = isInQuery && right.Kind === 'list' ? this.Render(right.Items[0]) : this.Render(right);
        return `${leftSQL} ${operator} ${rightSQL}`;
    }

    private renderCall(call: CallExpr): string {
        const name = call.Known ?? call.Name.map(part => (part.Quoted ? this.target.Dialect.QuoteIdentifier(part.Text) : part.Text)).join('.');
        const args = call.Args;
        if (args === '*') return `${name}(*)`;
        // EXISTS and IN-style single subqueries use the subquery's own parentheses.
        if (call.Known === 'EXISTS') return `${name} ${this.renderAll(args)}`;
        const [first, ...rest] = args;
        // The parser reads `NOT (x)` as a call.
        if (call.Known === 'NOT' && first && rest.length === 0) return `NOT (${this.Render(first)})`;
        const separator = call.Separator ? `, ${this.Render(call.Separator)}` : '';
        const order = call.OrderBy.length > 0 ? ` ORDER BY ${this.renderOrder(call.OrderBy)}` : '';
        return `${name}(${call.Distinct ? 'DISTINCT ' : ''}${this.renderAll(args)}${separator}${order})`;
    }

    private renderCase(node: CaseExpr): string {
        const subject = node.Subject ? ` ${this.Render(node.Subject)}` : '';
        const branches = node.Branches.map(b => ` WHEN ${this.Render(b.When)} THEN ${this.Render(b.Then)}`).join('');
        const otherwise = node.Else ? ` ELSE ${this.Render(node.Else)}` : '';
        return `CASE${subject}${branches}${otherwise} END`;
    }

    private renderCast(cast: CastExpr): string {
        const types = cast.Types.map(type => this.target.CastType(type))
            .map(type => (type.Sizes.length > 0 ? `${type.Name}(${type.Sizes.join(', ')})` : type.Name));
        const operand = this.Render(cast.Operand);
        if (cast.Shorthand && this.target.AllowsShorthandCast) return [operand, ...types].join('::');
        return types.reduce((inner, type) => `CAST(${inner} AS ${type})`, operand);
    }

    private renderQuery(query: QueryExpr): string {
        const branches = query.Branches.map(b => `${b.SetOperator ? `${b.SetOperator} ` : ''}${this.renderSelect(b.Select, query.Branches.length > 1)}`);
        return `(${branches.join(' ')})`;
    }

    private renderSelect(select: SelectTree, inSet: boolean): string {
        const quote = (name: string): string => this.target.Dialect.QuoteIdentifier(name);
        const items = select.Items.map(item => `${item.Expr ? this.Render(item.Expr) : '*'}${item.Alias === null ? '' : ` AS ${quote(item.Alias)}`}`);
        const cap = this.rowCap(select);
        const parts = ['SELECT', select.Distinct ? 'DISTINCT' : '', cap.Top, items.join(', ')];
        if (select.From.length > 0) parts.push(`FROM ${select.From.map((source, i) => this.renderSource(source, i)).join('')}`);
        if (select.Where) parts.push(`WHERE ${this.Render(select.Where)}`);
        if (select.GroupBy.length > 0) parts.push(`GROUP BY ${this.renderAll(select.GroupBy)}`);
        if (select.Having) parts.push(`HAVING ${this.Render(select.Having)}`);
        if (select.OrderBy.length > 0) parts.push(`ORDER BY ${this.renderOrder(inSet ? select.OrderBy.map(asOutputName) : select.OrderBy)}`);
        parts.push(cap.Limit);
        return parts.filter(part => part.length > 0).join(' ');
    }

    private rowCap(select: SelectTree): { Top: string; Limit: string } {
        const count = select.Top?.Count ?? select.Limit?.Count;
        if (count === undefined) return { Top: '', Limit: '' };
        const form = this.target.RowCap ?? (select.Top ? 'top' : 'limit');
        if (form === 'limit') {
            const offset = select.Limit?.Offset;
            return { Top: '', Limit: `LIMIT ${count}${offset ? ` OFFSET ${offset}` : ''}` };
        }
        const top = select.Top?.Parens ? `TOP (${count})` : `TOP ${count}`;
        return { Top: `${top}${select.Top?.Percent ? ' PERCENT' : ''}`, Limit: '' };
    }

    private renderSource(source: SourceTree, index: number): string {
        const { Dialect } = this.target;
        let from = source.Derived ? this.Render(source.Derived) : '';
        if (source.Table) {
            const { Schema, Table } = source.Table;
            from = Schema === null ? Dialect.QuoteIdentifier(Table) : Dialect.QuoteSchema(Schema, Table);
        }
        const alias = source.Alias === null ? '' : ` AS ${Dialect.QuoteIdentifier(source.Alias)}`;
        const on = source.On ? ` ON ${this.Render(source.On)}` : '';
        const join = index === 0 ? '' : source.Join === null ? ', ' : ` ${source.Join} `;
        return `${join}${from}${alias}${on}`;
    }

    private renderOrder(items: OrderItem[]): string {
        return items
            .map(item => [this.Render(item.Expr), item.Direction, item.Nulls].filter(Boolean).join(' '))
            .join(', ');
    }
}
