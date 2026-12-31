import { DatabasePlatform, RunQueryOrderBy } from '@memberjunction/core';
import { AnalyzeTopLevelOrderBy, IsReadOnlyQuery, LexSQL, ReplaceSelectList } from '@memberjunction/sql-parser';
import type { OwnRowCap, SQLLexToken } from '@memberjunction/sql-parser';
import { GetDialect, SQLServerDialect, type SQLDialect } from '@memberjunction/sql-dialect';
import { CountBodyCanSelectConstant, OuterOrderByText, ReadPagingLayout } from './pagingLayout.js';
import type { PagingLayout } from './pagingLayout.js';

/**
 * Result of wrapping SQL with paging directives.
 */
export interface PagingWrappedSQL {
    /** SQL that returns the paged data rows */
    DataSQL: string;
    /** SQL that returns the total row count (without paging) */
    CountSQL: string;
    /** The computed offset (same as startRow input) */
    Offset: number;
    /** The page size (same as maxRows input) */
    PageSize: number;
}

/**
 * How a requested row cap was applied.
 *
 * - `top` / `limit` / `fetch`: a `TOP n`, `LIMIT n`, or `OFFSET 0 ROWS FETCH NEXT n ROWS ONLY`
 *   clause in the statement itself.
 * - `own-cap`: the statement's own cap was already as tight or tighter, so it was left as is.
 * - `derived-table`: the statement was capped as a derived table.
 * - `none`: no cap was applied; {@link RowCapOutcome.Reason} says why.
 */
export type RowCapMethod = 'top' | 'limit' | 'fetch' | 'own-cap' | 'derived-table' | 'none';

/** Whether a requested row cap holds for the rendered SQL, and how. */
export interface RowCapOutcome {
    /** True when the rendered SQL returns at most the requested number of rows. */
    Applied: boolean;
    Method: RowCapMethod;
    /** Why no cap was applied; `null` when one was. */
    Reason: string | null;
}

/** The capped SQL and the outcome, from {@link QueryPagingEngine.ApplyMaxRows}. */
export interface RowCapResult {
    SQL: string;
    Outcome: RowCapOutcome;
}

function capped(sql: string, method: Exclude<RowCapMethod, 'none'>): RowCapResult {
    return { SQL: sql, Outcome: { Applied: true, Method: method, Reason: null } };
}

function notCapped(sql: string, reason: string): RowCapResult {
    return { SQL: sql, Outcome: { Applied: false, Method: 'none', Reason: reason } };
}

/**
 * Handles server-side pagination for query SQL by applying platform-specific
 * paging clauses.
 *
 * The statement is read with MJ's structural parser (`SqlDocument`, see {@link ReadPagingLayout}),
 * and from tokens when the parser cannot read all of it, so paging works on any read statement.
 * The query's own text is kept as written: edits are made by span, and nothing is re-emitted from
 * a syntax tree.
 *
 * **The query's own row cap is part of what it means.** `StartRow` and `MaxRows` page within the
 * capped result, so the smaller of the query's cap and `MaxRows` wins, and the total row count is
 * the size of the capped result. A numeric cap (`TOP n`, `LIMIT n [OFFSET k]`, `OFFSET k … FETCH
 * NEXT n`) is replaced by the page's own clause with the arithmetic folded in; a page past the
 * cap is an empty result. Any other cap (`TOP … PERCENT`, `WITH TIES`, an expression) is kept, and
 * the query is paged as a derived table.
 *
 * **Data SQL** — appends OFFSET/FETCH (SQL Server) or LIMIT/OFFSET (PostgreSQL) to the
 * statement, after its ORDER BY (a default one is added when it has none) and before any clause
 * that must stay last (`OPTION (…)`, `FOR UPDATE`). Column scopes, ORDER BY references and table
 * aliases stay valid because the query is not wrapped.
 *
 * **Count SQL** — puts the query (without its ORDER BY, unless its own cap needs it) in a
 * `[__count]` CTE beside the query's own CTEs and selects `COUNT(*) AS TotalRowCount`. A plain
 * select is counted with its select list replaced by `1 AS [__mj_row]`.
 *
 * A query that ends in `FOR JSON` / `FOR XML` returns a document, not rows, and cannot be paged;
 * asking to page one is an error.
 */
export class QueryPagingEngine {

    /**
     * Produces paged DataSQL and CountSQL from resolved query SQL.
     *
     * When `orderBy` is non-empty, DataSQL wraps the statement as a single derived table
     * (`SELECT * FROM (...) AS __mj_sorted ORDER BY ...`) with both the requested sort and the
     * paging clause applied on the outer query. Wrapping avoids SQL Server `Msg 209` ambiguous
     * column errors on JOIN queries that expose shared column names (`ID`, `Name`, etc.), while
     * keeping inner row caps (`TOP`, `LIMIT`, `OFFSET … FETCH`) and their inner `ORDER BY` intact.
     * `CountSQL` is unaffected because sorting never alters total row count.
     *
     * @param resolvedSQL  The fully-resolved SQL (after composition + Nunjucks)
     * @param startRow     0-based row offset
     * @param maxRows      Maximum rows to return (page size)
     * @param platform     Target database platform
     * @param orderBy      Optional pre-validated structured SQL sort columns
     * @returns DataSQL for paged results and CountSQL for total row count
     */
    static WrapWithPaging(
        resolvedSQL: string,
        startRow: number,
        maxRows: number,
        platform: DatabasePlatform,
        orderBy?: ReadonlyArray<RunQueryOrderBy>,
    ): PagingWrappedSQL {
        const cleanedSQL = QueryPagingEngine.stripTrailingSemicolons(resolvedSQL);
        const dialect = QueryPagingEngine.getDialect(platform);
        const shape = ReadPagingLayout(cleanedSQL, dialect);
        if (shape.ReturnsDocument) {
            throw new Error(
                `QueryPagingEngine: this query ends in FOR ${shape.ReturnsDocument.toUpperCase()}, so it returns a document ` +
                'rather than rows and cannot be paged. Run it without StartRow / MaxRows.'
            );
        }

        const hasOrderBy = orderBy != null && orderBy.length > 0;
        const dataSQL = hasOrderBy
            ? QueryPagingEngine.buildOrderedSQL(shape, orderBy, { StartRow: startRow, MaxRows: maxRows }, dialect)
            : QueryPagingEngine.buildDataSQL(shape, startRow, maxRows, dialect);
        const countSQL = QueryPagingEngine.buildCountSQL(shape, dialect);

        return { DataSQL: dataSQL, CountSQL: countSQL, Offset: startRow, PageSize: maxRows };
    }

    /**
     * Validates that `resolvedSQL` is eligible for `OrderBy` wrapping (e.g. rejects `FOR JSON` / `FOR XML`
     * document-returning statements before output-column validation runs).
     */
    static AssertOrderBySupported(resolvedSQL: string, platform: DatabasePlatform): void {
        const cleanedSQL = QueryPagingEngine.stripTrailingSemicolons(resolvedSQL);
        const dialect = QueryPagingEngine.getDialect(platform);
        const shape = ReadPagingLayout(cleanedSQL, dialect);
        if (shape.ReturnsDocument) {
            throw new Error(
                `QueryPagingEngine: this query ends in FOR ${shape.ReturnsDocument.toUpperCase()}, so it returns a document ` +
                'rather than rows and cannot be sorted with OrderBy. Run it without OrderBy.'
            );
        }
    }

    /**
     * Wraps resolved query SQL with an outer `ORDER BY` over a derived table.
     *
     * - Empty / omitted `orderBy` returns the statement (minus trailing semicolons) unchanged.
     * - Leading CTEs (`WITH [RECURSIVE] ...`) stay outside the derived table; trailing query hints
     *   (`OPTION (...)`) and row locks (`FOR UPDATE` / `FOR SHARE`) stay last.
     * - Uncapped statements have their top-level `ORDER BY` stripped from the inner body (eliminating
     *   SQL Server `Msg 1033` and redundant inner sorts).
     * - Capped statements (`TOP`, `LIMIT`, `OFFSET … FETCH`) keep their inner cap and its `ORDER BY`
     *   intact so the outer `ORDER BY` re-sorts the exact capped subset.
     * - Statements ending in `FOR JSON` / `FOR XML` are refused.
     *
     * Callers MUST validate every `Field` against the statement's described output columns and FLS
     * policy before calling this method; identifiers are quoted with the target dialect's
     * {@link SQLDialect.QuoteIdentifier}.
     */
    static WrapWithOrderBy(
        resolvedSQL: string,
        orderBy: ReadonlyArray<RunQueryOrderBy> | undefined,
        platform: DatabasePlatform,
    ): string {
        const cleanedSQL = QueryPagingEngine.stripTrailingSemicolons(resolvedSQL);
        if (!orderBy || orderBy.length === 0) {
            return cleanedSQL;
        }
        const dialect = QueryPagingEngine.getDialect(platform);
        const shape = ReadPagingLayout(cleanedSQL, dialect);
        if (shape.ReturnsDocument) {
            throw new Error(
                `QueryPagingEngine: this query ends in FOR ${shape.ReturnsDocument.toUpperCase()}, so it returns a document ` +
                'rather than rows and cannot be sorted with OrderBy. Run it without OrderBy.'
            );
        }
        return QueryPagingEngine.buildOrderedSQL(shape, orderBy, null, dialect);
    }

    /**
     * Applies a row cap to the outermost SELECT: the result returns at most `maxRows` rows.
     *
     * The statement is edited in place, from tokens, so the caller's SQL is kept exactly as
     * written apart from the cap, and SQL the AST parser cannot read is capped the same way:
     *   - No cap of its own: `TOP n` goes after `SELECT [ALL | DISTINCT]` on SQL Server, and
     *     `LIMIT n` at the end on PostgreSQL. A SQL Server set operation (which has no single
     *     SELECT to put TOP on) gets `OFFSET 0 ROWS FETCH NEXT n ROWS ONLY` after its ORDER BY.
     *   - A numeric cap of its own: the tighter of the two wins.
     *   - Any other cap of its own (`TOP … PERCENT`, `WITH TIES`, an expression, caps on more than
     *     one branch): the statement is capped as a derived table.
     * Clauses that must stay last (`OPTION (…)`, `FOR UPDATE`) stay last.
     *
     * A statement that ends in `FOR JSON` / `FOR XML` returns one document built from its rows;
     * it is capped in place (bounding the rows the document is built from) and left unchanged
     * where only a derived table or a set-operation clause could cap it. Anything that is not a
     * single read query (a write, `SELECT … INTO`) is left unchanged; the render pipeline refuses
     * those before this point anyway.
     *
     * Non-positive, non-finite, or fractional `maxRows` are sanitized (`<= 0` and non-finite are
     * no-ops; fractional values are floored).
     */
    static WrapWithMaxRows(
        resolvedSQL: string,
        maxRows: number,
        platform: DatabasePlatform,
    ): string {
        return QueryPagingEngine.ApplyMaxRows(resolvedSQL, maxRows, platform).SQL;
    }

    /**
     * Applies a row cap exactly as {@link WrapWithMaxRows} does, and also reports whether the cap
     * holds and how, so a caller that asked for a cap can tell whether it got one.
     */
    static ApplyMaxRows(resolvedSQL: string, maxRows: number, platform: DatabasePlatform): RowCapResult {
        const cleanedSQL = QueryPagingEngine.stripTrailingSemicolons(resolvedSQL);
        if (!Number.isFinite(maxRows) || maxRows <= 0) return notCapped(cleanedSQL, 'MaxRows is not a positive number');
        if (cleanedSQL.trim().length === 0) return notCapped(cleanedSQL, 'the statement is empty');
        const cap = Math.floor(maxRows);
        const dialect = QueryPagingEngine.getDialect(platform);
        const readCheck = IsReadOnlyQuery(cleanedSQL, dialect);
        if (!readCheck.IsReadOnly) return notCapped(cleanedSQL, `the statement is not a single read query: ${readCheck.Reason}`);

        const shape = ReadPagingLayout(cleanedSQL, dialect);
        const caps = shape.OwnCaps;
        if (caps.length === 0) return QueryPagingEngine.addCap(shape, cap, dialect);
        if (caps.length === 1 && caps[0].Numeric) return QueryPagingEngine.tightenCap(shape, caps[0], cap, dialect);
        return QueryPagingEngine.capAsDerivedTable(shape, cap, dialect);
    }

    /** Caps a statement that has no cap of its own. */
    private static addCap(shape: PagingLayout, cap: number, dialect: SQLDialect): RowCapResult {
        const limit = dialect.LimitClause(cap);
        if (limit.prefix) {
            if (shape.IsSetOperation && shape.ReturnsDocument) {
                return notCapped(shape.Statement, `a set operation that ends in FOR ${shape.ReturnsDocument.toUpperCase()} returns one document and has no single SELECT to cap`);
            }
            if (QueryPagingEngine.capsWithFetch(shape)) return capped(QueryPagingEngine.appendPage(shape, QueryPagingEngine.head(shape), 0, cap, dialect), 'fetch');
            if (shape.SelectListStart === null) return QueryPagingEngine.capAsDerivedTable(shape, cap, dialect);
            const at = shape.SelectListStart;
            return capped(`${shape.Statement.substring(0, at)} ${limit.prefix}${shape.Statement.substring(at)}`, 'top');
        }
        return capped(`${QueryPagingEngine.head(shape)}\n${limit.suffix}${QueryPagingEngine.tail(shape)}`, 'limit');
    }

    /**
     * Whether a statement with no cap of its own, on a dialect that caps with a `TOP` prefix, is
     * capped with `OFFSET 0 ROWS FETCH NEXT n ROWS ONLY` after its ORDER BY instead of `TOP`: a set
     * operation (no single SELECT to put `TOP` on), and an ordered statement with no top-level
     * SELECT (a parenthesized query or `VALUES` list followed by ORDER BY). Wrapping the latter as a
     * derived table would leave its ORDER BY inside with no TOP beside it, which SQL Server refuses.
     */
    private static capsWithFetch(shape: PagingLayout): boolean {
        if (shape.IsSetOperation) return true;
        return shape.SelectListStart === null && shape.OrderBy !== null && shape.ReturnsDocument === null;
    }

    /** Lowers a numeric cap of the query's own to `cap`, or leaves it when it is already tighter. */
    private static tightenCap(shape: PagingLayout, own: OwnRowCap, cap: number, dialect: SQLDialect): RowCapResult {
        if (own.Rows !== null && own.Rows <= cap) return capped(shape.Statement, 'own-cap');
        const statement = shape.Statement;
        if (own.Form === 'top') {
            return capped(`${statement.substring(0, own.Start)}${dialect.LimitClause(cap).prefix}${statement.substring(own.End)}`, 'top');
        }
        const limit = dialect.LimitClause(cap, own.Skip);
        return capped(`${statement.substring(0, own.Start)}${limit.suffix}${QueryPagingEngine.tail(shape)}`, QueryPagingEngine.suffixMethod(limit.suffix));
    }

    /** How a row-limit suffix from the dialect's `LimitClause` caps rows: `FETCH` or `LIMIT`. */
    private static suffixMethod(suffix: string): 'fetch' | 'limit' {
        return /\bFETCH\b/i.test(suffix) ? 'fetch' : 'limit';
    }

    /**
     * Caps the statement as a derived table, for shapes that cannot be capped in place. The
     * query's CTEs stay in front and its trailing clause stays last. Its ORDER BY stays inside,
     * where SQL Server allows it beside the query's own TOP; a set operation's ORDER BY is
     * repeated outside (see {@link derivedTableParts}).
     */
    private static capAsDerivedTable(shape: PagingLayout, cap: number, dialect: SQLDialect): RowCapResult {
        const statement = shape.Statement;
        if (shape.ReturnsDocument) {
            return notCapped(statement, `the statement ends in FOR ${shape.ReturnsDocument.toUpperCase()}, which cannot appear inside a derived table`);
        }
        const prefix = statement.substring(0, shape.MainStart);
        const { Inner: inner, OuterOrderBy: outerOrderBy } = QueryPagingEngine.derivedTableParts(shape, dialect);
        const orderBy = outerOrderBy ? `\n${outerOrderBy}` : '';
        const limit = dialect.LimitClause(cap);
        const top = limit.prefix ? `${limit.prefix} ` : '';
        const suffix = limit.suffix ? `\n${limit.suffix}` : '';
        const sql = `${prefix}SELECT ${top}* FROM (\n${inner}\n) AS ${dialect.QuoteIdentifier('_mj_capped')}${orderBy}${suffix}${QueryPagingEngine.tail(shape)}`;
        return capped(sql, 'derived-table');
    }

    /**
     * Splits the main statement into the body of a derived table and the ORDER BY to put outside it.
     *
     * Only a set operation's ORDER BY goes outside: it orders the combined result, which a derived
     * table does not preserve. Outside, the set operation's table aliases are out of scope, so its
     * column references lose their qualifiers (`a.Name` → `Name`) and name the derived table's
     * output columns instead.
     *
     * The ORDER BY is cut from the inside, where SQL Server rejects it. When the set operation also
     * has its own `OFFSET … FETCH` / `LIMIT` after that ORDER BY, that cap still has to pick the
     * rows, so the inside becomes a second derived table that applies it with the same, unqualified,
     * ORDER BY. Keeping the set operation's own text there instead would put its branches' `TOP`
     * and its `OFFSET` in one subquery, which SQL Server refuses even though it accepts them as a
     * whole statement.
     */
    private static derivedTableParts(shape: PagingLayout, dialect: SQLDialect): { Inner: string; OuterOrderBy: string } {
        const statement = shape.Statement;
        const orderBy = shape.IsSetOperation ? shape.OrderBy : null;
        if (!orderBy) {
            return { Inner: statement.substring(shape.MainStart, shape.TailStart).trim(), OuterOrderBy: '' };
        }
        const body = statement.substring(shape.MainStart, orderBy.Start).trim();
        const outerOrderBy = OuterOrderByText(shape, dialect)
            ?? QueryPagingEngine.unqualifyColumnReferences(statement.substring(orderBy.Start, orderBy.End).trim(), dialect);
        const ownClauseCap = statement.substring(orderBy.End, shape.TailStart).trim();
        const inner = ownClauseCap
            ? `SELECT * FROM (\n${body}\n) AS ${dialect.QuoteIdentifier('_mj_set')}\n${outerOrderBy}\n${ownClauseCap}`
            : body;
        return { Inner: inner, OuterOrderBy: outerOrderBy };
    }

    /**
     * The token-level fallback of {@link OuterOrderByText}, for a statement the structural parser
     * could not read: drops the table or schema qualifier from every dotted column name in `sql`, keeping its last
     * part: `a.Name` → `Name`, `[dbo].[A].[Name]` → `[Name]`. A dotted name followed by `(` is a
     * function call such as `dbo.fnLen(Name)`, whose schema SQL Server requires, so it is kept.
     * Whitespace, comments and every other token are kept as written.
     */
    private static unqualifyColumnReferences(sql: string, dialect: SQLDialect): string {
        const tokens = LexSQL(sql, dialect);
        let result = '';
        let i = 0;
        while (i < tokens.length) {
            const end = QueryPagingEngine.dottedNameEnd(tokens, i);
            if (end > i && !QueryPagingEngine.isFollowedByOpenParen(tokens, end)) {
                result += tokens[end - 1].Text;
            } else {
                for (let k = i; k < Math.max(end, i + 1); k++) result += tokens[k].Text;
            }
            i = Math.max(end, i + 1);
        }
        return result;
    }

    /**
     * The index just past the dotted name (`part.part[.part…]`) that starts at `start`, or `start`
     * when no name of two or more parts starts there.
     */
    private static dottedNameEnd(tokens: SQLLexToken[], start: number): number {
        if (!QueryPagingEngine.isNamePart(tokens[start])) return start;
        let end = start + 1;
        while (tokens[end]?.Kind === 'dot' && QueryPagingEngine.isNamePart(tokens[end + 1])) end += 2;
        return end > start + 1 ? end : start;
    }

    /** Whether the next token at or after `index`, other than whitespace and comments, opens a parenthesis. */
    private static isFollowedByOpenParen(tokens: SQLLexToken[], index: number): boolean {
        let k = index;
        while (tokens[k]?.Kind === 'whitespace' || tokens[k]?.Kind === 'comment') k++;
        return tokens[k]?.Kind === 'open';
    }

    /** Whether a token can be one part of a dotted name: a bare word or a quoted identifier. */
    private static isNamePart(token: SQLLexToken | undefined): boolean {
        return token?.Kind === 'word' || token?.Kind === 'identifier';
    }

    /**
     * Determines whether the given params indicate paging should be applied.
     *
     * A `MaxRows` on its own is enough — a caller asking only to cap a result, rather than
     * to walk pages, still gets the ceiling applied in SQL. Without that, such a call falls
     * through to the provider's full-fetch-then-slice path, where the database returns every
     * row and the whole set crosses the network before being trimmed.
     *
     * Matches how RunView decides the same question (`BuildTotalRowCountSQL` treats rows as
     * limited when `usingPagination || maxRowsForQuery > 0`).
     *
     * An absent `StartRow` means page zero; see {@link ResolveStartRow}. A negative one is
     * rejected.
     */
    static ShouldPage(startRow: number | undefined, maxRows: number | undefined): boolean {
        return maxRows != null && maxRows > 0 && (startRow == null || startRow >= 0);
    }

    /**
     * The offset to page from: the caller's `StartRow`, or 0 when they named none.
     *
     * Kept beside {@link ShouldPage} so the two cannot drift — every site acting on a true
     * `ShouldPage` needs a concrete offset, and `StartRow` is not guaranteed to be set.
     */
    static ResolveStartRow(startRow: number | undefined): number {
        return startRow != null && startRow >= 0 ? startRow : 0;
    }

    // ════════════════════════════════════════════════════════════════════
    // Data SQL
    // ════════════════════════════════════════════════════════════════════

    /** Removes trailing semicolons and whitespace; a statement-ending `;` cannot precede a paging clause. */
    private static stripTrailingSemicolons(sql: string): string {
        // A loop from the end rather than a `[\s;]+$` regex, which backtracks on long whitespace runs.
        let end = sql.length;
        while (end > 0 && (sql[end - 1] === ';' || /\s/.test(sql[end - 1]))) end--;
        return sql.substring(0, end);
    }

    /**
     * Builds the SQL for one page. A query without a cap of its own gets the paging clause
     * appended; a single numeric cap is replaced by the page's clause with the arithmetic folded
     * in; anything else is paged as a derived table.
     */
    private static buildDataSQL(shape: PagingLayout, startRow: number, maxRows: number, dialect: SQLDialect): string {
        const caps = shape.OwnCaps;
        if (caps.length === 0) {
            return QueryPagingEngine.appendPage(shape, QueryPagingEngine.head(shape), startRow, maxRows, dialect);
        }
        if (caps.length === 1 && caps[0].Numeric) {
            return QueryPagingEngine.pageWithinCap(shape, caps[0], startRow, maxRows, dialect);
        }
        return QueryPagingEngine.wrapAndPage(shape, startRow, maxRows, dialect);
    }

    /** The statement up to the clause that must stay last. */
    private static head(shape: PagingLayout): string {
        return shape.Statement.substring(0, shape.TailStart).trimEnd();
    }

    /** The clause that must stay last (`OPTION (…)`, `FOR UPDATE`), with its leading newline, or ''. */
    private static tail(shape: PagingLayout): string {
        const tail = shape.Statement.substring(shape.TailStart).trim();
        return tail ? `\n${tail}` : '';
    }

    /** Appends ORDER BY (when the statement has none), the paging clause and the trailing clause. */
    private static appendPage(shape: PagingLayout, head: string, offset: number, rows: number, dialect: SQLDialect): string {
        const orderBy = shape.OrderBy ? '' : `\nORDER BY ${QueryPagingEngine.defaultOrderBy(shape, dialect)}`;
        const limit = dialect.LimitClause(rows, offset);
        return `${head}${orderBy}\n${limit.suffix}${QueryPagingEngine.tail(shape)}`;
    }

    /**
     * The ORDER BY to page by when the statement has none: the dialect's
     * {@link SQLDialect.SelectListPagingOrderBy} for a set operation or SELECT DISTINCT when it
     * has one (a platform that only accepts select-list items there), otherwise its
     * {@link SQLDialect.DefaultPagingOrderBy}.
     */
    private static defaultOrderBy(shape: PagingLayout, dialect: SQLDialect): string {
        const selectListOrderBy = dialect.SelectListPagingOrderBy;
        if (selectListOrderBy !== null && (shape.IsSetOperation || shape.IsDistinct)) return selectListOrderBy;
        return dialect.DefaultPagingOrderBy;
    }

    /**
     * Pages within a numeric cap of the query's own: the page starts `startRow` rows into the
     * capped result and stops at the cap. A page that starts at or past the cap is empty.
     */
    private static pageWithinCap(shape: PagingLayout, cap: OwnRowCap, startRow: number, maxRows: number, dialect: SQLDialect): string {
        const remaining = cap.Rows === null ? maxRows : cap.Rows - startRow;
        const rows = Math.min(maxRows, remaining);
        if (rows <= 0) return QueryPagingEngine.emptyResultSQL(dialect);
        const statement = shape.Statement;
        const capEnd = cap.Form === 'top' ? cap.End : shape.TailStart;
        const head = (statement.substring(0, cap.Start) + statement.substring(capEnd, shape.TailStart)).trimEnd();
        return QueryPagingEngine.appendPage(shape, head, cap.Skip + startRow, rows, dialect);
    }

    /**
     * Pages a query whose own cap cannot be reasoned about as a row count (`TOP … PERCENT`, `WITH
     * TIES`, an expression, or a cap on more than one branch of a set operation) by selecting the
     * page from it as a derived table. Its CTEs stay in front, its trailing clause stays last, and
     * the ORDER BY of a set operation is repeated outside (see {@link derivedTableParts}).
     */
    private static wrapAndPage(shape: PagingLayout, startRow: number, maxRows: number, dialect: SQLDialect): string {
        const statement = shape.Statement;
        const prefix = statement.substring(0, shape.MainStart);
        const { Inner: inner, OuterOrderBy: outerOrderBy } = QueryPagingEngine.derivedTableParts(shape, dialect);
        const orderBy = outerOrderBy
            || (dialect.PagingRequiresOrderBy ? `ORDER BY ${dialect.DefaultPagingOrderBy}` : '');
        const limit = dialect.LimitClause(maxRows, startRow);
        const page = `SELECT * FROM (\n${inner}\n) AS ${dialect.QuoteIdentifier('__mj_page')}${orderBy ? `\n${orderBy}` : ''}\n${limit.suffix}`;
        return `${prefix}${page}${QueryPagingEngine.tail(shape)}`;
    }

    /**
     * Wraps a statement in a single derived table (`__mj_sorted`) with caller-requested `ORDER BY`
     * and optional outer paging. Uniform derived-table wrapping avoids SQL Server `Msg 209`
     * (ambiguous column name across JOINs), `Msg 145` (`SELECT DISTINCT`), and `Msg 8120`
     * (`GROUP BY`), and keeps inner row caps (`TOP`, `LIMIT`, `OFFSET … FETCH`) intact.
     */
    private static buildOrderedSQL(
        shape: PagingLayout,
        orderBy: ReadonlyArray<RunQueryOrderBy>,
        paging: { StartRow: number; MaxRows: number } | null,
        dialect: SQLDialect,
    ): string {
        const orderClauses = orderBy.map(item => {
            const field = typeof item?.Field === 'string' ? item.Field.trim() : '';
            if (!field) {
                throw new Error('QueryPagingEngine: OrderBy entry must specify a non-empty Field name.');
            }
            if (item.Direction !== 'ASC' && item.Direction !== 'DESC') {
                throw new Error(
                    `QueryPagingEngine: OrderBy Direction for '${field}' must be 'ASC' or 'DESC', received '${String(item.Direction)}'.`
                );
            }
            return `${dialect.QuoteIdentifier(field)} ${item.Direction}`;
        });

        const statement = shape.Statement;
        const prefix = statement.substring(0, shape.MainStart);
        const prefixSep = prefix.length > 0 && !/\s$/.test(prefix) ? '\n' : '';
        const tail = QueryPagingEngine.tail(shape);

        let inner: string;
        if (shape.OwnCaps.length === 0 && !shape.IsDistinctOn) {
            // Uncapped (and not PostgreSQL DISTINCT ON, whose ORDER BY selects which row wins per key):
            // strip top-level ORDER BY to avoid SQL Server Msg 1033 and redundant inner sort.
            const innerEnd = shape.OrderBy ? shape.OrderBy.Start : shape.TailStart;
            inner = statement.substring(shape.MainStart, innerEnd).trim();
        } else if (QueryPagingEngine.hasSetOperationOwnClauseCap(shape)) {
            // Set operation with its own ORDER BY + OFFSET/FETCH or LIMIT: wrap the set operation
            // inside an inner derived table (`_mj_set`) so the cap applies to the combined set rather
            // than the final branch alone.
            inner = QueryPagingEngine.derivedTableParts(shape, dialect).Inner;
        } else if (shape.IsSetOperation && shape.OwnCaps.every(c => c.Form === 'top')) {
            // Set operation with branch TOPs only: strip trailing set-op ORDER BY (Msg 1033).
            const innerEnd = shape.OrderBy ? shape.OrderBy.Start : shape.TailStart;
            inner = statement.substring(shape.MainStart, innerEnd).trim();
        } else {
            // Capped (TOP, LIMIT, OFFSET…FETCH, etc.) or DISTINCT ON: preserve cap / DISTINCT ON + its ORDER BY inside.
            inner = statement.substring(shape.MainStart, shape.TailStart).trim();
        }

        const alias = dialect.QuoteIdentifier('__mj_sorted');
        const limitSuffix = paging ? `\n${dialect.LimitClause(paging.MaxRows, paging.StartRow).suffix}` : '';
        return `${prefix}${prefixSep}SELECT * FROM (\n${inner}\n) AS ${alias}\nORDER BY ${orderClauses.join(', ')}${limitSuffix}${tail}`;
    }

    /** A statement that returns no rows, for a page that starts past the query's own cap. */
    private static emptyResultSQL(dialect: SQLDialect): string {
        return `SELECT NULL AS ${dialect.QuoteIdentifier('__mj_empty')} WHERE 1 = 0`;
    }

    // ════════════════════════════════════════════════════════════════════
    // Count SQL
    // ════════════════════════════════════════════════════════════════════

    /**
     * Builds the count query: the main statement in a `[__count]` CTE placed after the query's
     * own CTEs (a CTE body cannot contain its own WITH), and `SELECT COUNT(*) AS TotalRowCount`.
     * The ORDER BY is removed — it does not change a count, and SQL Server forbids it in a CTE —
     * unless the query's own cap needs it to choose its rows. A trailing `OPTION (…)` stays last.
     */
    private static buildCountSQL(statement: PagingLayout, dialect: SQLDialect): string {
        const shape = QueryPagingEngine.countLayout(statement, dialect);
        const countCTEName = dialect.QuoteIdentifier('__count');
        const body = QueryPagingEngine.countBody(shape, dialect);
        const keyword = dialect.Grammar.RecursiveKeyword;
        const recursive = shape.Recursive && keyword !== null ? `${keyword} ` : '';
        const allCTEs = [...shape.CTEDefinitions, `${countCTEName} AS (\n${body}\n)`];
        const hint = shape.TailIsQueryHint ? QueryPagingEngine.tail(shape) : '';
        return `WITH ${recursive}${allCTEs.join(',\n')}\nSELECT COUNT(*) AS TotalRowCount FROM ${countCTEName}${hint}`;
    }

    /**
     * The statement the count query counts. A plain select (one block, not DISTINCT, no GROUP BY,
     * HAVING, WINDOW or QUALIFY, no cap of its own, and no aggregate or row-producing function in
     * its select list) is counted with its select list replaced by one named constant column: the
     * row count is the same, the database reads less, and duplicate or unnamed output columns,
     * which a CTE refuses, no longer matter. Any other statement is counted as written.
     */
    private static countLayout(shape: PagingLayout, dialect: SQLDialect): PagingLayout {
        if (!CountBodyCanSelectConstant(shape)) return shape;
        const parsed = shape.Parsed;
        if (parsed === null) return shape;
        const replaced = ReplaceSelectList(parsed.Document, `1 AS ${dialect.QuoteIdentifier('__mj_row')}`);
        return replaced.Applied ? ReadPagingLayout(replaced.Text, dialect) : shape;
    }

    /**
     * The main statement as the count query sees it. With a cap of its own the statement is kept
     * whole (its ORDER BY picks the capped rows, and is legal in a CTE beside TOP or OFFSET),
     * except that a set operation's trailing ORDER BY is dropped; otherwise the ORDER BY is cut.
     *
     * A set operation with both branch `TOP`s and its own `OFFSET` / `LIMIT` cannot be kept whole:
     * SQL Server refuses the two in one CTE. It is counted through the same second derived table
     * the data query uses (see {@link derivedTableParts}).
     */
    private static countBody(shape: PagingLayout, dialect: SQLDialect): string {
        const statement = shape.Statement;
        if (QueryPagingEngine.hasSetOperationOwnClauseCap(shape)) {
            const orderBy = shape.OrderBy!;
            const body = statement.substring(shape.MainStart, orderBy.Start).trim();
            const ownClauseCap = statement.substring(orderBy.End, shape.TailStart).trim();
            if (dialect.PagingRequiresOrderBy) {
                // On SQL Server, OFFSET … FETCH has no WITH TIES so the count does not depend on order,
                // and using the neutral paging ORDER BY (`ORDER BY (SELECT NULL)`) avoids scoping issues
                // when the UNION's ORDER BY references pre-alias source columns.
                return `SELECT * FROM (\n${body}\n) AS ${dialect.QuoteIdentifier('_mj_set')}\nORDER BY ${dialect.DefaultPagingOrderBy}\n${ownClauseCap}`;
            }
            // On PostgreSQL, a trailing cap may be `FETCH FIRST N ROWS WITH TIES`, which requires the
            // written ORDER BY and whose row count depends on it; PostgreSQL UNION ORDER BY already
            // references output column names directly.
            const writtenOrderBy = OuterOrderByText(shape, dialect) ?? statement.substring(orderBy.Start, orderBy.End).trim();
            return `SELECT * FROM (\n${body}\n) AS ${dialect.QuoteIdentifier('_mj_set')}\n${writtenOrderBy}\n${ownClauseCap}`;
        }
        const capped = shape.OwnCaps.length > 0;
        const keepsOrderBy = capped && !(shape.IsSetOperation && shape.OwnCaps.every(c => c.Form === 'top'));
        const end = shape.OrderBy && !keepsOrderBy ? shape.OrderBy.Start : shape.TailStart;
        const body = statement.substring(shape.MainStart, end).trim();
        if (shape.OrderBy && !keepsOrderBy && shape.OrderBy.End < shape.TailStart) {
            // The query's own LIMIT / OFFSET clause follows the ORDER BY being cut; keep it.
            return `${body} ${statement.substring(shape.OrderBy.End, shape.TailStart).trim()}`.trim();
        }
        return body;
    }

    /** Whether a set operation ordered by its own ORDER BY has a trailing `OFFSET … FETCH` / `LIMIT` clause cap. */
    private static hasSetOperationOwnClauseCap(shape: PagingLayout): boolean {
        return shape.IsSetOperation && shape.OrderBy !== null
            && shape.OwnCaps.some(c => c.Form === 'clause');
    }

    // ════════════════════════════════════════════════════════════════════
    // SQL analysis helpers — delegate to shared orderByAnalyzer
    // ════════════════════════════════════════════════════════════════════

    /**
     * Extracts the top-level ORDER BY clause from SQL, ignoring ORDER BY
     * inside subqueries, block comments, line comments, single-quoted strings,
     * and bracket/double-quoted identifiers.
     *
     * Preserves the public static API for existing callers and tests.
     */
    static ExtractOrderBy(
        sql: string,
        dialect: SQLDialect | string = new SQLServerDialect()
    ): { sqlWithoutOrder: string; orderByClause: string | null } {
        const resolvedDialect = typeof dialect === 'string'
            ? QueryPagingEngine.getDialect(dialect as DatabasePlatform)
            : dialect;
        const analysis = AnalyzeTopLevelOrderBy(sql, resolvedDialect);
        return {
            sqlWithoutOrder: analysis.SqlWithoutOrderBy,
            orderByClause: analysis.OrderByClause,
        };
    }

    /** @deprecated Use {@link ExtractOrderBy}. */
    static extractOrderBy(
        sql: string,
        dialect: SQLDialect | string = new SQLServerDialect()
    ): { sqlWithoutOrder: string; orderByClause: string | null } {
        return this.ExtractOrderBy(sql, dialect);
    }

    /**
     * Strips a TOP N or TOP (N) clause from the beginning of a SELECT statement.
     * @deprecated Not used by the paging engine. Use `SqlDocument.Parse(sql, dialect).RowCaps()` to
     * find a statement's `TOP`, and an `EditSet` to remove it.
     */
    static StripTopClause(sql: string): { sql: string; topRemoved: boolean } {
        const topRegex = /^(SELECT\s+(?:DISTINCT\s+)?)TOP\s+(?:\(\s*\d+\s*\)|\d+)\s+/i;
        const match = sql.match(topRegex);
        if (!match) return { sql, topRemoved: false };
        return { sql: match[1] + sql.substring(match[0].length), topRemoved: true };
    }

    /** @deprecated Use {@link StripTopClause}. */
    static stripTopClause(sql: string): { sql: string; topRemoved: boolean } {
        return this.StripTopClause(sql);
    }

    // ════════════════════════════════════════════════════════════════════
    // Dialect resolution
    // ════════════════════════════════════════════════════════════════════

    private static getDialect(platform: DatabasePlatform): SQLDialect {
        return GetDialect(platform);
    }
}
