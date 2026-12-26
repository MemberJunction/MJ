import { IdentifierMatches } from '@memberjunction/sql-dialect';
import type { DeclaredExpressionContext, DeclaredTableName } from './declaredTypes.js';
import { Refuse, Unreadable, type ColumnOrigin, type Expr, type SelectItemTree, type SourceTree } from './expressionTree.js';

/** One FROM item, as names resolve against it. */
interface ScopeSource {
    Alias: string | null;
    Table: DeclaredTableName | null;
    /** `null` when the columns are not known. */
    Columns: readonly string[] | null;
    /** A derived table's output items. */
    Items: readonly SelectItemTree[];
}

export interface ResolvedColumn {
    Qualifier: string[];
    Name: string;
    Origin: ColumnOrigin;
    ImpliedQualifier: string | null;
}

const same = (a: string, b: string): boolean => IdentifierMatches(a, b);

/** The column in `columns` that `name` means; `null` when none does. */
function findColumn(name: string, columns: readonly string[]): string | null {
    const matches = columns.filter(column => same(name, column));
    if (matches.length <= 1) return matches[0] ?? null;
    return matches.find(column => column === name) ?? Refuse(`"${name}" matches more than one column`);
}

/** The FROM items visible at one point of the expression, nearest subquery first. */
export class Scope {
    private readonly sources: ScopeSource[] = [];

    private constructor(private readonly context: DeclaredExpressionContext, private readonly parent: Scope | null) {}

    public static Outer(context: DeclaredExpressionContext): Scope {
        return new Scope(context, null);
    }

    public get IsOuter(): boolean {
        return this.parent === null;
    }

    /** The scope of a subquery written here. */
    public Child(): Scope {
        return new Scope(this.context, this);
    }

    public Add(source: SourceTree): void {
        const derived = source.Derived?.Branches[0].Select.Items ?? [];
        const columns = source.Table ? this.context.TableColumns(source.Table) : outputNames(derived);
        this.sources.push({ Alias: source.Alias, Table: source.Table, Columns: columns, Items: derived });
    }

    public Resolve(qualifier: string[], name: string): ResolvedColumn {
        return qualifier.length === 0 ? this.resolveBare(name) : this.resolveQualified(qualifier, name);
    }

    /** True when `name` is an alias or table of this scope or an enclosing one. */
    public NamesSource(name: string): boolean {
        return this.sourceNames().has(name.toUpperCase());
    }

    public HasOuterColumn(name: string): boolean {
        return this.context.OuterColumns.some(column => same(name, column));
    }

    private resolveBare(name: string): ResolvedColumn {
        for (let level: Scope | null = this; level?.parent; level = level.parent) {
            const found = level.resolveAtLevel(name);
            if (found === null) continue;
            this.refuseHiddenQualifier(name, found.ImpliedQualifier, level);
            return found;
        }
        return this.resolveOuter(name);
    }

    /** The column is written with the name of its table, which must not mean another table here. */
    private refuseHiddenQualifier(column: string, qualifier: string | null, owner: Scope): void {
        if (qualifier === null) return;
        let namesakes = 0;
        for (let level: Scope | null = this; level; level = level === owner ? null : level.parent) {
            namesakes += level.sources.filter(source => same(source.Alias ?? source.Table?.Table ?? '', qualifier)).length;
        }
        if (namesakes > 1) Refuse(`"${column}" belongs to one of several tables named "${qualifier}"; give each its own alias`);
    }

    private resolveAtLevel(name: string): ResolvedColumn | null {
        const matches = this.sources.filter(source => source.Columns !== null && findColumn(name, source.Columns) !== null);
        const unknown = this.sources.filter(source => source.Columns === null);
        if (unknown.length > 0) {
            const tables = unknown.map(source => source.Table?.Table ?? source.Alias ?? '(derived table)').join(', ');
            return Refuse(`"${name}" must be qualified: the columns of ${tables} are not known`);
        }
        if (matches.length > 1) return Refuse(`"${name}" is ambiguous: more than one table of the subquery has it; qualify it`);
        return matches.length === 1 ? this.bind(matches[0], [], name) : null;
    }

    private resolveOuter(name: string): ResolvedColumn {
        const column = findColumn(name, this.context.OuterColumns);
        if (column !== null) return { Qualifier: [], Name: column, Origin: { Type: 'outer', ShadowingNames: this.sourceNames() }, ImpliedQualifier: null };
        if (this.NamesSource(name)) return Unreadable(`it uses the whole row of "${name}"`);
        return Refuse(`"${name}" is not a column of this entity or of a subquery's table`);
    }

    private resolveQualified(qualifier: string[], name: string): ResolvedColumn {
        for (let level: Scope | null = this; level; level = level.parent) {
            const matches = level.sources.filter(source => isNamedBy(source, qualifier));
            if (matches.length > 1) return Refuse(`"${qualifier.join('.')}" names more than one table of the subquery`);
            if (matches.length === 1) return this.bind(matches[0], qualifier, name);
        }
        return Refuse(`"${[...qualifier, name].join('.')}" is qualified, but "${qualifier.join('.')}" names no table of a subquery; write outer columns bare`);
    }

    private bind(source: ScopeSource, qualifier: string[], name: string): ResolvedColumn {
        const column = source.Columns === null ? name : findColumn(name, source.Columns);
        if (column === null) return Refuse(`"${name}" is not a column of ${source.Table?.Table ?? source.Alias}`);
        const written = source.Alias !== null && qualifier.length === 1 ? [source.Alias] : qualifier;
        const origin: ColumnOrigin = source.Table
            ? { Type: 'table', Table: source.Table }
            : { Type: 'derived', Item: itemNamed(source.Items, column) };
        return { Qualifier: written, Name: column, Origin: origin, ImpliedQualifier: source.Alias ?? source.Table?.Table ?? null };
    }

    private sourceNames(): Set<string> {
        const names = new Set<string>();
        for (let level: Scope | null = this; level; level = level.parent) {
            for (const source of level.sources) {
                const name = source.Alias ?? source.Table?.Table;
                if (name) names.add(name.toUpperCase());
            }
        }
        return names;
    }
}

/** An alias hides the table's own name, as in SQL. */
function isNamedBy(source: ScopeSource, qualifier: string[]): boolean {
    const [first, second] = qualifier;
    if (source.Alias !== null) return qualifier.length === 1 && same(first, source.Alias);
    if (!source.Table) return false;
    if (qualifier.length === 1) return same(first, source.Table.Table);
    return source.Table.Schema !== null && same(first, source.Table.Schema) && same(second, source.Table.Table);
}

/** The name a select item gives its column, or `null` when it has none. */
export function OutputName(item: SelectItemTree): string | null {
    return item.Alias ?? (item.Expr?.Kind === 'column' ? item.Expr.Name : null);
}

function outputNames(items: readonly SelectItemTree[]): string[] | null {
    return items.map(OutputName).filter((name): name is string => name !== null);
}

function itemNamed(items: readonly SelectItemTree[], name: string): Expr | null {
    return items.find(item => OutputName(item) === name)?.Expr ?? null;
}
