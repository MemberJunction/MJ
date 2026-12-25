import type { DatabasePlatform } from '@memberjunction/sql-dialect';
import type { DeclaredColumnKind, DeclaredRenderOptions } from './declaredTypes.js';
import { PLATFORM_FACTS } from './platformFacts.js';
import { Refuse, type CallExpr, type CastExpr, type CastType, type ColumnExpr, type Expr, type QueryExpr, type SelectTree } from './expressionTree.js';

/** A column kind, plus NULL, which fits any of them. */
type Kind = DeclaredColumnKind | 'null' | 'unknown';

const NUMERIC: ReadonlySet<Kind> = new Set<Kind>(['integer', 'number', 'null']);
const ARITHMETIC = new Set(['+', '-', '*', '/', '%']);
const EQUALITIES = new Set(['=', '<>', '!=', 'IN', 'NOT IN']);
const COMPARISONS = new Set([...EQUALITIES, '<', '>', '<=', '>=', 'BETWEEN', 'NOT BETWEEN']);

/** The largest whole number SQL Server reads as an integer, not as a decimal. */
const MAX_INTEGER_LITERAL = 2147483647;

/** The characters the longest integer needs, `-9223372036854775808`. A shorter cast gives `*`, an error or a cut-off number. */
const LONGEST_INTEGER = 20;

/** Functions that mean the same on both engines, with the argument count they must have (`null`: any). */
const PORTABLE_FUNCTIONS: ReadonlyMap<string, number | null> = new Map([
    ['CONCAT', null], ['CONCAT_WS', null], ['COALESCE', null], ['NULLIF', 2],
    ['TRIM', 1], ['LTRIM', 1], ['RTRIM', 1], ['UPPER', 1], ['LOWER', 1], ['ABS', 1], ['CEILING', 1], ['FLOOR', 1], ['SIGN', 1],
    ['EXISTS', 1], ['NOT', 1], ['COUNT', 1], ['SUM', 1], ['MIN', 1], ['MAX', 1],
]);

const TEXT_FUNCTIONS = new Set(['CONCAT', 'CONCAT_WS', 'TRIM', 'LTRIM', 'RTRIM', 'UPPER', 'LOWER']);

/** Whole numbers on one engine and decimals on the other, so what is done with the result differs. */
const DECIMAL_FUNCTIONS = new Set(['CEILING', 'FLOOR', 'SIGN', 'SUM']);

/** The kind of a value that is one of several. Text beside anything else is converted, each engine its own way. */
function merge(kinds: Kind[]): Kind {
    const present = new Set(kinds.filter(kind => kind !== 'null'));
    if (present.size === 0) return 'null';
    if (present.size === 1) return [...present][0];
    if (present.has('text') || present.has('unknown')) return 'unknown';
    return [...present].every(kind => NUMERIC.has(kind)) ? 'number' : 'other';
}

/** SQL Server ignores case and trailing spaces when it compares text; PostgreSQL does not. */
const comparesAsText = (kind: Kind): boolean => kind === 'text' || kind === 'unknown';

const isEmptyText = (expr: Expr): boolean => expr.Kind === 'literal' && expr.Type === 'string' && expr.Text === '';

const describe = (kind: Kind): string => (kind === 'unknown' ? 'of unknown type' : kind === 'other' ? 'neither text nor a number' : kind);

/** A sign binds looser than `*`, `/` and `%` on SQL Server, tighter on PostgreSQL. */
function isSigned(expr: Expr): boolean {
    if (expr.Parens) return false;
    return expr.Kind === 'unary' || (expr.Kind === 'literal' && expr.Type === 'number' && /^[-+]/.test(expr.Text));
}

/**
 * What a value can be apart from ordinary text or NULL: `never` blank, `empty`, or only `spaces`,
 * which SQL Server takes for empty and PostgreSQL does not.
 */
type Blankness = 'never' | 'empty' | 'spaces';

const LEVELS: readonly Blankness[] = ['never', 'empty', 'spaces'];
const worst = (values: Blankness[]): Blankness => LEVELS[Math.max(0, ...values.map(value => LEVELS.indexOf(value)))];

function blankness(expr: Expr): Blankness {
    switch (expr.Kind) {
        case 'literal': return expr.Type !== 'string' || expr.Text.replace(/ /g, '') !== '' ? 'never' : expr.Text === '' ? 'empty' : 'spaces';
        case 'column': return expr.Origin.Type === 'derived' && expr.Origin.Item ? blankness(expr.Origin.Item) : 'spaces';
        case 'case': return worst([...expr.Branches.map(branch => branch.Then), ...(expr.Else ? [expr.Else] : [])].map(blankness));
        case 'call': return expr.Args === '*' ? 'spaces' : blanknessOfCall(expr.Known, expr.Args);
        default: return 'spaces';
    }
}

function blanknessOfCall(name: string | null, args: Expr[]): Blankness {
    const values = args.map(blankness);
    switch (name) {
        case 'TRIM':
        case 'LTRIM':
        case 'RTRIM': return values[0] === 'spaces' ? 'empty' : values[0];
        case 'UPPER':
        case 'LOWER': return values[0];
        case 'NULLIF': return values[0] === 'empty' && isEmptyText(args[1]) ? 'never' : values[0];
        case 'COALESCE': return worst(values);
        // A NULL counts as empty text here.
        case 'CONCAT': return worst(['empty', ...values]);
        case 'CONCAT_WS': {
            const [separator, ...parts] = values;
            // Empty parts leave only the separators.
            return separator === 'spaces' && worst(parts) !== 'never' ? 'spaces' : worst(['empty', ...parts]);
        }
        default: return 'spaces';
    }
}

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
                const { Subject: subject } = expr;
                const results = expr.Branches.map(branch => {
                    if (subject) this.compare('=', subject, branch.When);
                    else this.Check(branch.When);
                    return this.Check(branch.Then);
                });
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
        return /^-?\d+$/.test(text) && Math.abs(Number(text)) <= MAX_INTEGER_LITERAL ? 'integer' : 'number';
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
        if (COMPARISONS.has(operator)) {
            (right.Kind === 'list' ? right.Items : [right]).forEach(item => this.compare(operator, left, item));
            return 'other';
        }
        const kinds = [this.Check(left), this.Check(right)];
        if (operator === 'AND' || operator === 'OR') return 'other';
        if (!ARITHMETIC.has(operator)) return this.refuse(`the operator ${operator}`);
        const wrong = kinds.find(kind => !NUMERIC.has(kind));
        if (wrong !== undefined) return this.refuse(`${operator} on a value that is ${describe(wrong)}`);
        if (operator === '/' && kinds.includes('number')) return this.refuse('/ on numbers that are not whole, which keeps another number of decimals,');
        if (operator !== '+' && operator !== '-' && isSigned(right)) return this.refuse(`${operator} before a sign without parentheses`);
        return merge(kinds);
    }

    /** Text may only be tested for being empty, and only when it cannot be made of spaces alone. */
    private compare(operator: string, left: Expr, right: Expr): void {
        const kinds = [this.Check(left), this.Check(right)];
        if (kinds.includes('null') || !kinds.some(comparesAsText)) return;
        const other = isEmptyText(right) ? left : isEmptyText(left) ? right : null;
        if (other && EQUALITIES.has(operator) && blankness(other) !== 'spaces') return;
        this.refuse(`comparing text (${operator}), except a trimmed value with '',`);
    }

    /** Grouping, ordering and removing duplicates compare text too. */
    private refuseText(what: string, kind: Kind): void {
        if (comparesAsText(kind)) this.refuse(`${what} of a value that is ${describe(kind)}`);
    }

    private call(call: CallExpr): Kind {
        const name = call.Known ?? call.Name.map(part => part.Text).join('.');
        const count = call.Known === null ? undefined : PORTABLE_FUNCTIONS.get(call.Known);
        if (count === undefined) return this.refuse(`the function ${name}`);
        if (call.OrderBy.length > 0 || call.Separator) return this.refuse(`ORDER BY or a separator inside ${name}`);
        if (call.Args === '*') return 'integer';
        if (count !== null && call.Args.length !== count) return this.refuse(`${name} with ${call.Args.length} arguments`);
        const kinds = call.Args.map(arg => this.Check(arg));
        if (call.Distinct) this.refuseText('DISTINCT', kinds[0]);
        if (name === 'MIN' || name === 'MAX') this.refuseText(name, kinds[0]);
        if (name === 'NULLIF') this.compare('=', call.Args[0], call.Args[1]);
        if (name === 'CONCAT' || name === 'CONCAT_WS') this.checkConcatenated(name, kinds);
        // A NULL separator gives NULL on PostgreSQL only.
        const [separator] = call.Args;
        if (name === 'CONCAT_WS' && !(separator?.Kind === 'literal' && separator.Type === 'string')) {
            this.refuse('CONCAT_WS with a separator that is not a constant');
        }
        if (TEXT_FUNCTIONS.has(name)) return 'text';
        if (name === 'EXISTS' || name === 'NOT') return 'other';
        if (name === 'COUNT') return 'integer';
        if (DECIMAL_FUNCTIONS.has(name)) return 'number';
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
            if (isText && from === 'integer' && Number(type.Sizes[0] ?? Infinity) < LONGEST_INTEGER) {
                this.refuse(`CAST of a number to ${type.Name} shorter than ${LONGEST_INTEGER}`);
            }
            return isText ? 'text' : isDecimal ? 'number' : 'integer';
        }, this.Check(cast.Operand));
    }

    private query(query: QueryExpr): Kind {
        const kinds = query.Branches.map(branch => this.select(branch.Select));
        const removing = query.Branches.find(branch => branch.SetOperator !== null && branch.SetOperator !== 'UNION ALL');
        if (removing) kinds.forEach(kind => this.refuseText(`${removing.SetOperator}`, kind));
        return merge(kinds);
    }

    private select(select: SelectTree): Kind {
        const capped = select.Top !== null || select.Limit !== null;
        if (select.OrderBy.length > 0) this.refuse('ORDER BY, which sorts NULLs differently,');
        if (capped && (select.Top?.Percent || select.Limit?.Offset)) this.refuse('TOP PERCENT or OFFSET');
        select.From.forEach(source => {
            if (source.Derived) this.Check(source.Derived);
            if (source.On) this.Check(source.On);
        });
        [select.Where, select.Having].forEach(expr => expr && this.Check(expr));
        select.GroupBy.forEach(expr => this.refuseText('GROUP BY', this.Check(expr)));
        const kinds = select.Items.map(item => (item.Expr ? this.Check(item.Expr) : 'other'));
        if (select.Distinct) kinds.forEach(kind => this.refuseText('DISTINCT', kind));
        return kinds[0];
    }
}
