import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import type { DeclaredColumnKind, DeclaredRenderOptions } from './declaredTypes.js';
import { PLATFORM_FACTS } from './platformFacts.js';
import { Refuse, type CallExpr, type CastExpr, type CastType, type ColumnExpr, type Expr, type QueryExpr, type SelectTree } from './expressionTree.js';

/** A column kind, plus NULL, which fits any of them. */
type Kind = DeclaredColumnKind | 'null' | 'unknown';

const NUMERIC: ReadonlySet<Kind> = new Set<Kind>(['integer', 'number', 'null']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const COMPARISONS = new Set(['=', '<>', '!=', '<', '>', '<=', '>=', 'AND', 'OR', 'IN', 'NOT IN', 'BETWEEN', 'NOT BETWEEN']);

/** Functions that mean the same on both engines, with the argument count they must have (`null`: any). */
const PORTABLE_FUNCTIONS: ReadonlyMap<string, number | null> = new Map([
    ['CONCAT', null], ['CONCAT_WS', null], ['COALESCE', null], ['NULLIF', 2], ['REPLACE', 3],
    ['TRIM', 1], ['LTRIM', 1], ['RTRIM', 1], ['UPPER', 1], ['LOWER', 1], ['ABS', 1], ['CEILING', 1], ['FLOOR', 1], ['SIGN', 1],
    ['EXISTS', 1], ['NOT', 1], ['COUNT', 1], ['SUM', 1], ['MIN', 1], ['MAX', 1],
]);

const TEXT_FUNCTIONS = new Set(['CONCAT', 'CONCAT_WS', 'REPLACE', 'TRIM', 'LTRIM', 'RTRIM', 'UPPER', 'LOWER']);

function merge(kinds: Kind[]): Kind {
    const present = new Set(kinds.filter(kind => kind !== 'null'));
    if (present.size === 0) return 'null';
    if (present.has('text')) return 'text';
    if (present.has('unknown')) return 'unknown';
    if (present.size === 1) return [...present][0];
    return [...present].every(kind => NUMERIC.has(kind)) ? 'number' : 'other';
}

const describe = (kind: Kind): string => (kind === 'unknown' ? 'of unknown type' : kind === 'other' ? 'neither text nor a number' : kind);

/**
 * Refuses a tree that would not mean the same on `target`. Fails closed: whatever is not listed
 * here is refused.
 */
export class PortabilityCheck {
    constructor(private readonly target: DatabasePlatform, private readonly columnKind: DeclaredRenderOptions['ColumnKind']) {}

    /** Checks `expr` and returns what it evaluates to. */
    public Check(expr: Expr): Kind {
        switch (expr.Kind) {
            case 'literal': return this.literal(expr.Type, expr.Text);
            case 'column': return this.column(expr);
            case 'keyword': return this.refuse(`${expr.Text}`);
            case 'unary': return this.unary(expr.Operator, this.Check(expr.Operand));
            case 'binary': return this.binary(expr.Operator, expr.Left, expr.Right);
            case 'call': return this.call(expr);
            case 'case': {
                if (expr.Subject) this.Check(expr.Subject);
                const results = expr.Branches.map(branch => (this.Check(branch.When), this.Check(branch.Then)));
                return merge([...results, expr.Else ? this.Check(expr.Else) : 'null']);
            }
            case 'cast': return this.cast(expr);
            case 'list': return merge(expr.Items.map(item => this.Check(item)));
            case 'query': return this.query(expr);
        }
    }

    /** The type a portable CAST is written with on the target. */
    public CastType(type: CastType): CastType {
        const [size] = type.Sizes;
        const names = PLATFORM_FACTS[this.target].CastNames;
        switch (type.Name) {
            case 'INT':
            case 'INTEGER': return { Name: names.Integer, Sizes: [] };
            case 'BIGINT':
            case 'SMALLINT': return { Name: type.Name, Sizes: [] };
            case 'DECIMAL':
            case 'NUMERIC': return type.Sizes.length === 2 ? type : this.refuse(`CAST to ${type.Name} without a precision and scale`);
            case 'VARCHAR':
            case 'NVARCHAR':
                if (size === undefined) return this.refuse(`CAST to ${type.Name} without a length`);
                if (size === 'MAX') return names.MaxVarchar ?? this.refuse('CAST to VARCHAR(MAX)');
                return { Name: names.Varchar, Sizes: type.Sizes };
            case 'TEXT': return names.Text ?? this.refuse('CAST to TEXT');
            default: return this.refuse(`CAST to ${type.Name}`);
        }
    }

    private refuse(what: string): never {
        return Refuse(`${what} does not mean the same on ${this.target}; add an expression for that platform`);
    }

    private literal(type: 'string' | 'number' | 'bool' | 'null', text: string): Kind {
        if (type === 'bool') return this.refuse(text);
        if (type === 'string') return 'text';
        if (type === 'null') return 'null';
        return /^-?\d+$/.test(text) ? 'integer' : 'number';
    }

    private column(column: ColumnExpr): Kind {
        const origin = column.Origin;
        if (origin.Type === 'derived') return origin.Item ? this.Check(origin.Item) : 'unknown';
        const table = origin.Type === 'table' ? origin.Table : null;
        return this.columnKind({ Table: table, Column: column.Name }) ?? 'unknown';
    }

    private unary(operator: string, operand: Kind): Kind {
        if (operator === 'NOT' || operator === 'NOT EXISTS') return 'other';
        if (operator === '~') return this.refuse('the operator ~');
        return NUMERIC.has(operand) ? operand : this.refuse(`unary ${operator} on a value that is ${describe(operand)}`);
    }

    private binary(operator: string, left: Expr, right: Expr): Kind {
        if (operator === 'IS' || operator === 'IS NOT') {
            this.Check(left);
            return right.Kind === 'literal' && right.Type === 'null' ? 'other' : this.refuse(`${operator} with anything but NULL`);
        }
        const kinds = [this.Check(left), this.Check(right)];
        if (COMPARISONS.has(operator)) return 'other';
        if (!ARITHMETIC.has(operator)) return this.refuse(`the operator ${operator}`);
        const wrong = kinds.find(kind => !NUMERIC.has(kind));
        if (wrong !== undefined) return this.refuse(`${operator} on a value that is ${describe(wrong)}`);
        return merge(kinds);
    }

    private call(call: CallExpr): Kind {
        const name = call.Known ?? call.Name.map(part => part.Text).join('.');
        const count = call.Known === null ? undefined : PORTABLE_FUNCTIONS.get(call.Known);
        if (count === undefined) return this.refuse(`the function ${name}`);
        if (call.OrderBy.length > 0 || call.Separator) return this.refuse(`ORDER BY or a separator inside ${name}`);
        if (call.Args === '*') return 'integer';
        if (count !== null && call.Args.length !== count) return this.refuse(`${name} with ${call.Args.length} arguments`);
        const kinds = call.Args.map(arg => this.Check(arg));
        if (name === 'CONCAT' || name === 'CONCAT_WS') this.checkConcatenated(name, kinds);
        // A NULL separator gives NULL on PostgreSQL only.
        const [separator] = call.Args;
        if (name === 'CONCAT_WS' && !(separator?.Kind === 'literal' && separator.Type === 'string')) {
            this.refuse('CONCAT_WS with a separator that is not a constant');
        }
        if (TEXT_FUNCTIONS.has(name)) return 'text';
        if (name === 'EXISTS' || name === 'NOT') return 'other';
        if (name === 'COUNT') return 'integer';
        return name === 'NULLIF' ? kinds[0] : merge(kinds);
    }

    /** Booleans, dates, identifiers and fractions turn into different text on each engine. */
    private checkConcatenated(name: string, kinds: Kind[]): void {
        const wrong = kinds.find(kind => kind !== 'text' && kind !== 'integer' && kind !== 'null');
        if (wrong !== undefined) this.refuse(`${name} of a value that is ${describe(wrong)}`);
    }

    private cast(cast: CastExpr): Kind {
        return cast.Types.reduce((from: Kind, type) => {
            const to = this.CastType(type).Name;
            const isText = to === 'VARCHAR' || to === 'NVARCHAR' || to === 'TEXT';
            const isDecimal = to === 'DECIMAL' || to === 'NUMERIC';
            const allowed = isText ? ['text', 'integer', 'null'] : isDecimal ? ['integer', 'number', 'null'] : ['integer', 'null'];
            if (!allowed.includes(from)) this.refuse(`CAST to ${type.Name} of a value that is ${describe(from)}`);
            return isText ? 'text' : isDecimal ? 'number' : 'integer';
        }, this.Check(cast.Operand));
    }

    private query(query: QueryExpr): Kind {
        return merge(query.Branches.map(branch => this.select(branch.Select)));
    }

    private select(select: SelectTree): Kind {
        const capped = select.Top !== null || select.Limit !== null;
        if (select.OrderBy.length > 0) this.refuse('ORDER BY, which sorts NULLs differently,');
        if (capped && (select.Top?.Percent || select.Limit?.Offset)) this.refuse('TOP PERCENT or OFFSET');
        select.From.forEach(source => {
            if (source.Derived) this.Check(source.Derived);
            if (source.On) this.Check(source.On);
        });
        [select.Where, select.Having, ...select.GroupBy].forEach(expr => expr && this.Check(expr));
        const kinds = select.Items.map(item => (item.Expr ? this.Check(item.Expr) : 'other'));
        return kinds[0];
    }
}
