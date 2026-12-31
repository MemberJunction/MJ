import { IsNode, AGGREGATE_FUNCTIONS, DATE_PART_FUNCTIONS, DATE_PARTS, SCALAR_FUNCTIONS, type ASTNode } from '../strict/aggregateRenderer.js';
import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import { PLATFORM_FACTS } from './platformFacts.js';
import type { DeclaredTableName } from './declaredTypes.js';
import { OutputName, type Scope } from './scope.js';
import {
    Refuse,
    Unreadable,
    type CaseExpr,
    type CastType,
    type ColumnExpr,
    type Expr,
    type NamePart,
    type OrderItem,
    type QueryExpr,
    type SelectItemTree,
    type SelectTree,
    type SourceTree,
} from './expressionTree.js';

/** Words the grammars may read as a function or alias although the database reads them as syntax. */
const SYNTAX_WORDS = new Set([
    'TOP', 'SELECT', 'DISTINCT', 'ALL', 'CONVERT', 'TRY_CONVERT', 'NATURAL', 'CROSS', 'LATERAL', 'ONLY', 'OUTER', 'INNER', 'FULL',
    'LEFT', 'RIGHT', 'JOIN', 'APPLY', 'PIVOT', 'UNPIVOT', 'TABLESAMPLE', 'WITH', 'FOR', 'OPTION', 'USING', 'WINDOW',
]);

/** Niladic functions both grammars read as a column name; all are reserved words. */
const NILADIC_WORDS = new Set(['USER', 'CURRENT_USER', 'SESSION_USER', 'SYSTEM_USER']);

/** Functions that take a date part first and are not in the shared list of known functions. */
const OTHER_DATE_PART_FUNCTIONS = new Set(['DATENAME', 'DATETRUNC', 'DATEDIFF_BIG', 'DATE_BUCKET']);

const JOINS = new Set(['INNER JOIN', 'JOIN', 'LEFT JOIN', 'LEFT OUTER JOIN', 'RIGHT JOIN', 'RIGHT OUTER JOIN', 'FULL JOIN', 'FULL OUTER JOIN', 'CROSS JOIN']);

const BINARY_OPERATORS = new Set([
    '+', '-', '*', '/', '%', '||', '=', '<>', '!=', '<', '>', '<=', '>=', 'AND', 'OR',
    'IS', 'IS NOT', 'LIKE', 'NOT LIKE', 'ILIKE', 'NOT ILIKE', 'IN', 'NOT IN', 'BETWEEN', 'NOT BETWEEN',
]);

const UNARY_OPERATORS = new Set(['-', '+', '~', 'NOT', 'NOT EXISTS']);

const PLAIN_NAME = /^[\p{L}_][\p{L}\p{N}_$#]*$/u;

/** Refuses a node that holds something under a key the reader does not read. */
function assertRead(node: ASTNode, ...read: string[]): void {
    for (const [key, value] of Object.entries(node)) {
        const holdsSomething = typeof value === 'object' && value !== null;
        if (key !== 'type' && !read.includes(key) && holdsSomething) Unreadable(`it uses ${key.replace(/_/g, ' ').toUpperCase()}`);
    }
}

function asNode(value: unknown): ASTNode {
    return IsNode(value) ? value : Unreadable('it has a part the parser did not describe');
}

function asList(value: unknown): unknown[] {
    return Array.isArray(value) ? value : Unreadable('it has a list the parser did not describe');
}

const isAbsent = (value: unknown): value is null | undefined => value === null || value === undefined;

/** A select item's expression and alias. PostgresQL gives some `::` casts as the item itself. */
export function SelectItemParts(item: ASTNode): { Expr: unknown; Alias: unknown } {
    return { Expr: item.type === 'cast' ? item : item.expr, Alias: item.as };
}

/** Reads a node-sql-parser tree into {@link Expr}, resolving every name and collecting what is read. */
export class TreeReader {
    public readonly CustomFunctions = new Set<string>();
    public readonly Columns: ColumnExpr[] = [];
    public readonly Tables: DeclaredTableName[] = [];
    public readonly Aliases = new Set<string>();

    constructor(private readonly platform: DatabasePlatform, private readonly quotedNames: ReadonlySet<string>) {}

    public Read(value: unknown, scope: Scope): Expr {
        const node = asNode(value);
        const parens = node.parentheses === true;
        if ('ast' in node) return this.readQuery(node, scope, true);
        switch (node.type) {
            case 'column_ref': return this.readColumn(node, scope);
            case 'double_quote_string': return this.column([], this.name(node.value), scope, parens);
            case 'single_quote_string':
            case 'var_string': return this.readString(node);
            case 'number':
            case 'bigint': return { Kind: 'literal', Type: 'number', Text: String(node.value), Parens: parens };
            case 'bool': return this.readBool(node);
            case 'null': return { Kind: 'literal', Type: 'null', Text: 'NULL', Parens: parens };
            case 'binary_expr': return this.readBinary(node, scope);
            case 'unary_expr': return this.readUnary(node, scope);
            case 'case': return this.readCase(node, scope);
            case 'cast': return this.readCast(node, scope);
            case 'function': return this.readFunction(node, scope);
            case 'aggr_func': return this.readAggregate(node, scope);
            case 'expr_list':
                assertRead(node, 'value');
                return { Kind: 'list', Items: asList(node.value).map(item => this.Read(item, scope)), Parens: parens };
            default: return Unreadable(`it uses ${String(node.type)}, which is not supported`);
        }
    }

    private readString(node: ASTNode): Expr {
        assertRead(node);
        const raw = typeof node.value === 'string' ? node.value : Unreadable('it has a string the parser could not read');
        return { Kind: 'literal', Type: 'string', Text: raw.replace(/''/g, "'"), Parens: node.parentheses === true };
    }

    private readBool(node: ASTNode): Expr {
        if (!PLATFORM_FACTS[this.platform].HasBooleanLiterals) return Unreadable('SQL Server has no TRUE or FALSE');
        return { Kind: 'literal', Type: 'bool', Text: node.value ? 'TRUE' : 'FALSE', Parens: node.parentheses === true };
    }

    /** A name the database would read as one identifier. */
    private name(value: unknown): string {
        if (typeof value !== 'string') return Unreadable('it has a name the parser could not read');
        if (!PLAIN_NAME.test(value) && !this.quotedNames.has(value)) return Unreadable(`it has "${value}", which the parser misread as a name`);
        return value;
    }

    private readColumn(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'column');
        if (node.db) return Unreadable('it names a column with a database');
        const raw = IsNode(node.column) && IsNode(node.column.expr) ? node.column.expr.value : node.column;
        if (raw === '*') return Unreadable('it uses * where one value is expected');
        const qualifier = [node.schema, node.table].filter(part => !isAbsent(part)).map(part => this.name(part));
        const name = this.name(raw);
        const parens = node.parentheses === true;
        if (qualifier.length === 0 && !this.quotedNames.has(name) && NILADIC_WORDS.has(name.toUpperCase())) {
            return { Kind: 'keyword', Text: name, Parens: parens };
        }
        return this.column(qualifier, name, scope, parens);
    }

    private column(qualifier: string[], name: string, scope: Scope, parens: boolean): ColumnExpr {
        const column: ColumnExpr = { Kind: 'column', ...scope.Resolve(qualifier, name), Parens: parens };
        this.Columns.push(column);
        return column;
    }

    private readBinary(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'left', 'right');
        const operator = String(node.operator).toUpperCase();
        if (!BINARY_OPERATORS.has(operator)) return Unreadable(`it uses the operator ${operator}`);
        const right = this.Read(node.right, scope);
        if (operator.endsWith('BETWEEN') && (right.Kind !== 'list' || right.Items.length !== 2)) return Unreadable('it uses BETWEEN without two bounds');
        return { Kind: 'binary', Operator: operator, Left: this.Read(node.left, scope), Right: right, Parens: node.parentheses === true };
    }

    private readUnary(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'expr');
        const operator = String(node.operator).toUpperCase();
        if (!UNARY_OPERATORS.has(operator)) return Unreadable(`it uses the operator ${operator}`);
        const operand = operator === 'NOT EXISTS' ? this.readQuery(asNode(node.expr), scope, false) : this.Read(node.expr, scope);
        return { Kind: 'unary', Operator: operator, Operand: operand, Parens: node.parentheses === true };
    }

    private readCase(node: ASTNode, scope: Scope): CaseExpr {
        assertRead(node, 'expr', 'args');
        const result: CaseExpr = {
            Kind: 'case',
            Subject: isAbsent(node.expr) ? null : this.Read(node.expr, scope),
            Branches: [],
            Else: null,
            Parens: node.parentheses === true,
        };
        for (const value of asList(node.args)) {
            const branch = asNode(value);
            assertRead(branch, 'cond', 'result');
            if (branch.type === 'when') result.Branches.push({ When: this.Read(branch.cond, scope), Then: this.Read(branch.result, scope) });
            else result.Else = this.Read(branch.result, scope);
        }
        return result;
    }

    private readCast(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'expr', 'target');
        // PostgreSQL leaves the keyword out for some `::` casts.
        if (!isAbsent(node.keyword) && String(node.keyword).toLowerCase() !== 'cast') return Unreadable(`it uses ${String(node.keyword)}`);
        return {
            Kind: 'cast',
            Operand: this.Read(node.expr, scope),
            Types: asList(node.target).map(target => this.readType(asNode(target))),
            Shorthand: node.symbol === '::',
            Parens: node.parentheses === true,
        };
    }

    private readType(target: ASTNode): CastType {
        assertRead(target, 'suffix');
        if (Array.isArray(target.suffix) && target.suffix.length > 0) return Unreadable('it casts with a type suffix');
        if (typeof target.dataType !== 'string') return Unreadable('it casts to a type the parser could not read');
        const sizes = [target.length, target.scale].filter(size => !isAbsent(size)).map(size => String(size).toUpperCase());
        return { Name: target.dataType.toUpperCase(), Sizes: sizes };
    }

    private readNameParts(node: ASTNode): NamePart[] {
        const name = asNode(node.name);
        const parts = [...(name.schema ? [name.schema] : []), ...asList(name.name)];
        return parts.map(value => {
            const part = asNode(value);
            const quoted = part.type !== 'default' && part.type !== 'origin';
            return { Text: quoted ? String(part.value) : this.name(part.value), Quoted: quoted };
        });
    }

    private readFunction(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'name', 'args');
        const name = this.readNameParts(node);
        const upper = name.length === 1 && !name[0].Quoted ? name[0].Text.toUpperCase() : '';
        const parens = node.parentheses === true;
        if (SYNTAX_WORDS.has(upper) && upper !== 'LEFT' && upper !== 'RIGHT') return Unreadable(`it uses ${upper}, which is not supported`);
        if (isAbsent(node.args)) return { Kind: 'keyword', Text: name.map(part => part.Text).join('.'), Parens: parens };
        if (upper !== 'EXISTS' && upper !== 'NOT' && AGGREGATE_FUNCTIONS.has(upper) && scope.IsOuter) return refuseOuterAggregate(upper);
        const known = this.knownName(upper);
        if (known === null) this.noteCustom(name, scope);
        const args = asNode(node.args);
        assertRead(args, 'value');
        return {
            Kind: 'call', Name: name, Known: known, Args: this.readArguments(upper, known, asList(args.value), scope),
            Distinct: false, OrderBy: [], Separator: null, Parens: parens,
        };
    }

    private readArguments(upper: string, known: string | null, values: unknown[], scope: Scope): Expr[] {
        if (known === 'EXISTS') return values.map(value => this.readQuery(asNode(value), scope, false));
        const takesDatePart = PLATFORM_FACTS[this.platform].TakesDatePartKeyword &&
            (known === null ? OTHER_DATE_PART_FUNCTIONS.has(upper) : DATE_PART_FUNCTIONS.has(known));
        const datePart = takesDatePart ? datePartOf(values[0]) : null;
        const read = values.slice(datePart ? 1 : 0).map(value => this.Read(value, scope));
        return datePart ? [datePart, ...read] : read;
    }

    private knownName(upper: string): string | null {
        if (upper === 'EXISTS') return upper;
        if (PLATFORM_FACTS[this.platform].MissingFunctions.has(upper)) return null;
        return SCALAR_FUNCTIONS.has(upper) || AGGREGATE_FUNCTIONS.has(upper) ? upper : null;
    }

    private noteCustom(name: NamePart[], scope: Scope): void {
        // `Column.method()` reads like `schema.function()`, and would hide the column.
        const first = name[0].Text;
        if (name.length > 1 && (scope.NamesSource(first) || scope.HasOuterColumn(first))) Unreadable(`it calls a method on "${first}"`);
        this.CustomFunctions.add(name.map(part => part.Text).join('.'));
    }

    private readAggregate(node: ASTNode, scope: Scope): Expr {
        assertRead(node, 'args');
        const upper = String(node.name).toUpperCase();
        if (scope.IsOuter) return refuseOuterAggregate(upper);
        const args = asNode(node.args);
        assertRead(args, 'expr', 'separator', 'orderby');
        const inner = asNode(args.expr);
        return {
            Kind: 'call',
            Name: [{ Text: upper, Quoted: false }],
            Known: AGGREGATE_FUNCTIONS.has(upper) ? upper : Unreadable(`it uses the aggregate ${upper}`),
            Args: inner.type === 'star' ? '*' : [this.Read(inner, scope)],
            Distinct: String(args.distinct).toUpperCase() === 'DISTINCT',
            OrderBy: isAbsent(args.orderby) ? [] : this.readOrder(args.orderby, scope),
            Separator: isAbsent(args.separator) ? null : this.readSeparator(asNode(args.separator), scope),
            Parens: node.parentheses === true,
        };
    }

    private readSeparator(separator: ASTNode, scope: Scope): Expr {
        assertRead(separator, 'delimiter');
        return this.Read(separator.delimiter, scope);
    }

    private readOrder(value: unknown, scope: Scope, aliases: readonly string[] = []): OrderItem[] {
        return asList(value).map(entry => {
            const item = asNode(entry);
            assertRead(item, 'expr');
            return {
                Expr: this.outputReference(item.expr, aliases) ?? this.Read(item.expr, scope),
                Direction: typeof item.type === 'string' ? item.type : null,
                Nulls: typeof item.nulls === 'string' ? item.nulls : null,
            };
        });
    }

    /** An ORDER BY item that is a select item's name sorts by that item, not by a column. */
    private outputReference(value: unknown, aliases: readonly string[]): Expr | null {
        if (!IsNode(value) || value.type !== 'column_ref' || value.table) return null;
        const name = IsNode(value.column) && IsNode(value.column.expr) ? value.column.expr.value : value.column;
        const alias = aliases.find(candidate => typeof name === 'string' && candidate.toUpperCase() === name.toUpperCase());
        return alias === undefined ? null : { Kind: 'column', Qualifier: [], Name: alias, Origin: { Type: 'derived', Item: null }, ImpliedQualifier: null, Parens: false };
    }

    private readQuery(node: ASTNode, scope: Scope, scalar: boolean): QueryExpr {
        const query: QueryExpr = { Kind: 'query', Branches: [], Parens: true };
        let operator: string | null = null;
        for (let select: unknown = node.ast; !isAbsent(select); ) {
            const branch = asNode(select);
            query.Branches.push({ SetOperator: operator, Select: this.readSelect(branch, scope.Child(), scalar) });
            operator = typeof branch.set_op === 'string' ? branch.set_op.toUpperCase() : null;
            select = branch._next;
        }
        return query;
    }

    /** `scalar` is false for EXISTS, the one place `*` reads no column value. */
    private readSelect(select: ASTNode, scope: Scope, scalar: boolean): SelectTree {
        if (select.type !== 'select') return Unreadable('it has a subquery that is not a SELECT');
        assertRead(select, 'options', 'distinct', 'columns', 'into', 'from', 'where', 'groupby', 'having', 'top', 'orderby', 'limit', '_next');
        if (!isAbsent(select.options)) return Unreadable('it uses SELECT options');
        if (IsNode(select.into) && select.into.position) return Refuse('it uses SELECT INTO');
        const from = isAbsent(select.from) ? [] : this.readFrom(asList(select.from), scope);
        const items = asList(select.columns).map(item => this.readItem(asNode(item), scope, scalar));
        const aliases = items.map(OutputName).filter((_, index) => items[index].Alias !== null).filter((name): name is string => name !== null);
        return {
            Distinct: readDistinct(select.distinct),
            Top: isAbsent(select.top) ? null : readTop(asNode(select.top)),
            Items: items,
            From: from,
            Where: isAbsent(select.where) ? null : this.Read(select.where, scope),
            GroupBy: this.readGroupBy(select.groupby, scope),
            Having: isAbsent(select.having) ? null : this.Read(select.having, scope),
            OrderBy: isAbsent(select.orderby) ? [] : this.readOrder(select.orderby, scope, aliases),
            Limit: readLimit(select.limit),
        };
    }

    private readItem(item: ASTNode, scope: Scope, scalar: boolean): SelectItemTree {
        if (item.type !== 'cast') assertRead(item, 'expr');
        const parts = SelectItemParts(item);
        const expr = asNode(parts.Expr);
        const isStar = expr.type === 'star' || (expr.type === 'column_ref' && expr.column === '*' && !expr.table);
        if (isStar && scalar) return Unreadable('it selects * in a subquery, which hides the columns read');
        return { Expr: isStar ? null : this.Read(expr, scope), Alias: isAbsent(parts.Alias) ? null : this.name(parts.Alias) };
    }

    /** Sources join the scope one by one; a derived table sees only the enclosing queries. */
    private readFrom(from: unknown[], scope: Scope): SourceTree[] {
        const sources = from.map(value => {
            const node = asNode(value);
            const source = 'expr' in node ? this.readDerived(node, scope) : this.readTable(node);
            scope.Add(source);
            const goesBy = source.Alias ?? source.Table?.Table;
            if (goesBy) this.Aliases.add(goesBy);
            return { source, on: node.on };
        });
        return sources.map(({ source, on }) => ({ ...source, On: isAbsent(on) ? null : this.Read(on, scope) }));
    }

    private readDerived(node: ASTNode, scope: Scope): SourceTree {
        assertRead(node, 'expr', 'on');
        const inner = asNode(node.expr);
        if (!('ast' in inner)) return Unreadable('it reads from something that is not a table or a subquery');
        return { ...this.readSourceNames(node), Table: null, Derived: this.readQuery(inner, scope, true), On: null };
    }

    private readTable(node: ASTNode): SourceTree {
        assertRead(node, 'on');
        if (node.schema) return Unreadable('it names a table with a database');
        const table = { Schema: isAbsent(node.db) ? null : this.name(node.db), Table: this.name(node.table) };
        this.Tables.push(table);
        return { ...this.readSourceNames(node), Table: table, Derived: null, On: null };
    }

    private readSourceNames(node: ASTNode): { Join: string | null; Alias: string | null } {
        const join = typeof node.join === 'string' ? node.join.toUpperCase() : null;
        if (join !== null && !JOINS.has(join)) return Unreadable(`it uses ${join}`);
        const alias = isAbsent(node.as) ? null : this.name(node.as);
        if (alias !== null && SYNTAX_WORDS.has(alias.toUpperCase())) return Unreadable(`it uses ${alias.toUpperCase()}, which is not supported`);
        return { Join: join, Alias: alias };
    }

    private readGroupBy(value: unknown, scope: Scope): Expr[] {
        if (isAbsent(value)) return [];
        if (Array.isArray(value)) return value.map(item => this.Read(item, scope));
        const group = asNode(value);
        assertRead(group, 'columns', 'modifiers');
        if (asList(group.modifiers ?? []).some(modifier => !isAbsent(modifier))) return Unreadable('it uses a GROUP BY modifier');
        return asList(group.columns).map(item => this.Read(item, scope));
    }
}

function refuseOuterAggregate(name: string): never {
    return Refuse(`it uses the aggregate ${name} outside a subquery, so it is not one value per row`);
}

/** The date-part keyword a date function starts with, or `null`. */
function datePartOf(value: unknown): Expr | null {
    if (!IsNode(value) || value.type !== 'column_ref' || value.table || typeof value.column !== 'string') return null;
    return DATE_PARTS.has(value.column.toLowerCase()) ? { Kind: 'keyword', Text: value.column, Parens: false } : null;
}

/** TransactSQL gives `'DISTINCT'` or null; PostgresQL gives `{ type: 'DISTINCT' | null }`. */
function readDistinct(value: unknown): boolean {
    if (IsNode(value)) assertRead(value);
    const type = IsNode(value) ? value.type : value;
    if (isAbsent(type)) return false;
    return type === 'DISTINCT' ? true : Unreadable(`it uses ${String(type)}`);
}

function readTop(top: ASTNode): SelectTree['Top'] {
    assertRead(top);
    return { Count: String(top.value), Parens: top.parentheses === true, Percent: Boolean(top.percent) };
}

function readLimit(value: unknown): SelectTree['Limit'] {
    if (isAbsent(value)) return null;
    const limit = asNode(value);
    const values = asList(limit.value).map(entry => asNode(entry));
    if (values.length === 0) return null;
    if (values.some(entry => entry.type !== 'number')) return Unreadable('it uses a LIMIT that is not a number');
    const separator = limit.seperator;
    if (values.length === 2 && separator !== 'offset') return Unreadable('it uses LIMIT with two values');
    return { Count: String(values[0].value), Offset: values.length === 2 ? String(values[1].value) : null };
}
