import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { IsKeyword, LexSQL, SignificantTokens, type SQLLexToken } from '../sqlLexer.js';

/**
 * Rewrites for valid read-only SQL that node-sql-parser's TransactSQL or PostgresQL grammar cannot
 * parse. Each rewrite changes only syntax the grammar lacks, never what the statement reads: every
 * relation, subquery, column and write stays where it was, and a removed span is only keywords,
 * literal row counts or one string literal. The strict validator parses the result only to decide
 * whether a statement is a safe read and to collect its reads; the database still runs the
 * original text. Never use it to produce SQL to run.
 */

/**
 * Aggregates the TransactSQL grammar reads with a dedicated rule that has no `WITHIN GROUP` clause,
 * so `STRING_AGG(x, ', ') WITHIN GROUP (ORDER BY y)` does not parse: the grammar ends the call at its
 * closing parenthesis and reads `WITHIN` as a column alias. Its generic function rule does read
 * `WITHIN GROUP`, which is why `PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY x)` parses.
 */
const WITHIN_GROUP_AGGREGATES = new Set<string>(['STRING_AGG', 'ARRAY_AGG']);

/** Set operators the TransactSQL grammar lacks (it reads only UNION and UNION ALL). */
const UNSUPPORTED_SET_OPERATORS = new Set<string>(['INTERSECT', 'EXCEPT']);

/**
 * Function names the TransactSQL grammar lacks, each with a name it reads that takes the same
 * arguments in the same form: `TRY_CAST(x AS INT)` reads exactly what `CAST(x AS INT)` reads, and
 * `COUNT_BIG(*)` what `COUNT(*)` reads.
 */
const UNSUPPORTED_FUNCTIONS: ReadonlyMap<string, string> = new Map([
    ['TRY_CAST', 'CAST'],
    ['COUNT_BIG', 'COUNT'],
]);

/** Words that follow `RANGE` only in a window frame (`RANGE UNBOUNDED PRECEDING`, `RANGE BETWEEN …`). */
const WINDOW_FRAME_STARTS = new Set<string>(['UNBOUNDED', 'BETWEEN', 'CURRENT']);

/** The gaps one grammar has; each flag turns on the rewrite of that form. */
interface GrammarGaps {
    /** `STRING_AGG … WITHIN GROUP`, `INTERSECT` / `EXCEPT`, `TRY_CAST`, `COUNT_BIG`. */
    FunctionsAndSetOperators: boolean;
    /** `LIKE … ESCAPE '<char>'`, `TOP … WITH TIES`, semicolons before the statement. */
    ClauseKeywords: boolean;
    /** A `RANGE` window frame. */
    RangeFrames: boolean;
    /** `OFFSET <n> ROW[S]` and `FETCH FIRST|NEXT [<n>] ROW[S] ONLY|WITH TIES` with literal counts. */
    OffsetFetch: boolean;
    /** `GROUP BY GROUPING SETS (…)`, empty grouping sets `()` included. */
    GroupingSets: boolean;
    /** `AS MATERIALIZED (` and `AS NOT MATERIALIZED (` in a CTE. */
    CteMaterialization: boolean;
    /**
     * A window `PARTITION BY` whose items are expressions rather than columns or calls, in `OVER (…)`
     * or a `WINDOW` clause, and `OVER (<window name> …)`, which refines a named window.
     */
    WindowSpecs: boolean;
    /** An aggregate's `FILTER (WHERE …)` followed by `OVER (…)` or `OVER <window name>`. */
    FilterBeforeOver: boolean;
    /** Parenthesized multi-column `SELECT … FOR JSON` / `FOR XML` scalar subqueries. */
    ForJsonSubqueries: boolean;
    /** PostgreSQL `ORDER BY` clauses inside aggregate function calls (e.g. `json_agg(x ORDER BY y)`). */
    AggregateOrderBy: boolean;
    /** PostgreSQL unreserved `at` identifier (`at."ID"`) and `AT TIME ZONE '<literal>'`. */
    PostgresAtKeyword: boolean;
    /** PostgreSQL bare `dual`-prefixed identifiers in table positions (grammar misreads them as Oracle `DUAL`). */
    PostgresDualIdentifiers: boolean;
    /** PostgreSQL SQL-standard `SUBSTRING(x FROM pattern)` and `SUBSTRING(x FROM a FOR b)`. */
    PostgresSubstringFromFor: boolean;
    /** Unparenthesized nested `JOIN ... JOIN ... ON ... ON` clauses. */
    NestedJoins: boolean;
}

/** The gaps of each grammar the rewrites know, keyed by grammar name. */
const GRAMMAR_GAPS: Readonly<Record<string, GrammarGaps>> = {
    TransactSQL: {
        FunctionsAndSetOperators: true, ClauseKeywords: true, RangeFrames: true, OffsetFetch: true,
        GroupingSets: true, CteMaterialization: false, WindowSpecs: false, FilterBeforeOver: false,
        ForJsonSubqueries: true, AggregateOrderBy: false, PostgresAtKeyword: false,
        PostgresDualIdentifiers: false, PostgresSubstringFromFor: false, NestedJoins: false,
    },
    PostgresQL: {
        FunctionsAndSetOperators: false, ClauseKeywords: false, RangeFrames: true, OffsetFetch: true,
        GroupingSets: true, CteMaterialization: true, WindowSpecs: true, FilterBeforeOver: true,
        ForJsonSubqueries: false, AggregateOrderBy: true, PostgresAtKeyword: true,
        PostgresDualIdentifiers: true, PostgresSubstringFromFor: true, NestedJoins: true,
    },
};

/** Replace the tokens `From` through `To` (inclusive) with `Text`. */
interface TokenEdit {
    From: number;
    To: number;
    Text: string;
}

/**
 * `sql` with the gaps of the grammar `dialect` parses with (its `ParserDialect`) rewritten; `sql`
 * itself for a grammar with no known gaps. Each rewrite acts on tokens outside literals, quoted
 * identifiers and comments:
 * - TransactSQL: the name of each {@link WITHIN_GROUP_AGGREGATES} call that `WITHIN GROUP (` follows
 *   is bracket-quoted, so the generic function rule reads it, arguments and ORDER BY included; each
 *   `INTERSECT` / `EXCEPT` becomes `UNION`, which reads the same branches; each call of an
 *   {@link UNSUPPORTED_FUNCTIONS} name is renamed to its stand-in; `ESCAPE '<char>'` after a LIKE
 *   pattern, `WITH TIES` after a TOP clause and semicolons before the statement are dropped; and a
 *   parenthesized scalar `SELECT … FOR JSON` / `FOR XML` subquery is wrapped as
 *   `CASE WHEN EXISTS (… ) THEN NULL END`, so the grammar accepts multi-column JSON/XML projections
 *   without changing `SELECT` count or dropping any column, expression or relation;
 * - TransactSQL and PostgresQL: a `RANGE` window frame becomes a `ROWS` frame with the same bounds;
 *   an `OFFSET <n> ROW[S]` or `FETCH FIRST|NEXT [<n>] ROW[S] ONLY|WITH TIES` clause with a literal
 *   count is dropped; and `GROUPING SETS (` becomes `ROLLUP (`, which the grammar reads with the
 *   same nested sets, each empty set `()` in it reading as `(NULL)`;
 * - PostgresQL: `[NOT] MATERIALIZED` after a CTE's `AS` is dropped; a window's `PARTITION BY` list,
 *   in `OVER (…)` or a `WINDOW … AS (…)` definition, becomes the start of its `ORDER BY` list (the
 *   grammar reads any expression there, but only columns and calls in `PARTITION BY`); the name of
 *   the window `OVER (<name> ORDER BY …)` refines is dropped, a name being no read;
 *   `FILTER (WHERE …) OVER (…)` or `FILTER (WHERE …) OVER <name>` has its two clauses swapped, the
 *   order the grammar reads; an aggregate call's `ORDER BY` becomes additional call arguments with
 *   only `ASC`/`DESC`/`NULLS FIRST|LAST` keywords dropped (preserving every sort expression);
 *   `AT TIME ZONE '<literal>'` is dropped; bare `at` identifiers are double-quoted as `"at"`;
 *   bare `dual`-prefixed identifiers in table positions are double-quoted lowercased so the
 *   grammar does not read their `dual` prefix as Oracle's `DUAL`; `SUBSTRING(x FROM ... [FOR ...])`
 *   becomes `SUBSTRING(x , ... [, ...])`; and unparenthesized nested `JOIN ... JOIN ... ON ... ON`
 *   clauses are parenthesized.
 */
export function RewriteGrammarGaps(sql: string, dialect: SQLParserDialect): string {
    const gaps = GRAMMAR_GAPS[dialect.ParserDialect];
    if (!gaps) return sql;
    const rawTokens = LexSQL(sql, dialect);
    // Never rewrite input with an unterminated literal, quoted identifier, or block comment:
    // deleting a trailing unclosed string (e.g. `AT TIME ZONE '…` or `ESCAPE '…`) would drop the
    // remainder of the statement. Returning `sql` unchanged lets the validator fail closed.
    if (rawTokens.some(t => t.Unterminated === true)) return sql;
    let edited = applyTokenEdits(sql, SignificantTokens(rawTokens), gaps);
    if (gaps.NestedJoins) edited = parenthesizeNestedJoins(edited, dialect);
    return gaps.FilterBeforeOver ? swapFilterBeforeOver(edited, dialect) : edited;
}

/** `sql` with every {@link editAt} edit under `gaps` applied. */
function applyTokenEdits(sql: string, tokens: SQLLexToken[], gaps: GrammarGaps): string {
    let out = sql;
    // Right to left, so an earlier token's offsets still hold after a later span is rewritten.
    for (let k = tokens.length - 1; k >= 0; k--) {
        const edit = editAt(tokens, k, gaps);
        if (edit !== null) {
            out = `${out.substring(0, tokens[edit.From].Start)}${edit.Text}${out.substring(tokens[edit.To].End)}`;
        }
    }
    return out;
}

/** The edit that starts at `tokens[k]` under `gaps`, or null when the token stays. */
function editAt(tokens: SQLLexToken[], k: number, gaps: GrammarGaps): TokenEdit | null {
    const token = tokens[k];
    if (token.Kind === 'semicolon') {
        return gaps.ClauseKeywords && isBeforeStatement(tokens, k) ? { From: k, To: k, Text: '' } : null;
    }
    if (token.Kind === 'open') {
        if (gaps.GroupingSets && isEmptyGroupingSet(tokens, k)) return { From: k, To: k + 1, Text: '(NULL)' };
        if (gaps.ForJsonSubqueries && isScalarForJsonSubqueryOpen(tokens, k)) return { From: k, To: k, Text: ' CASE WHEN EXISTS (' };
        return null;
    }
    if (token.Kind === 'close') {
        return gaps.ForJsonSubqueries && isScalarForJsonSubqueryClose(tokens, k) ? { From: k, To: k, Text: ') THEN NULL END ' } : null;
    }
    if (token.Kind !== 'word') return null;
    const upper = token.Text.toUpperCase();
    return (gaps.FunctionsAndSetOperators ? functionOrSetOperatorEdit(tokens, k, upper) : null)
        ?? (gaps.ClauseKeywords ? clauseKeywordEdit(tokens, k, upper) : null)
        ?? (gaps.RangeFrames ? rangeFrameEdit(tokens, k, upper) : null)
        ?? (gaps.OffsetFetch ? offsetFetchEdit(tokens, k, upper) : null)
        ?? (gaps.CteMaterialization ? cteMaterializationEdit(tokens, k, upper) : null)
        ?? (gaps.WindowSpecs ? partitionEdit(tokens, k, upper) ?? baseWindowEdit(tokens, k) : null)
        ?? (gaps.AggregateOrderBy ? aggregateOrderByEdit(tokens, k, upper) : null)
        ?? (gaps.PostgresAtKeyword ? postgresAtKeywordEdit(tokens, k, upper) : null)
        ?? (gaps.PostgresDualIdentifiers ? postgresDualIdentifierEdit(tokens, k, upper) : null)
        ?? (gaps.PostgresSubstringFromFor ? postgresSubstringFromForEdit(tokens, k, upper) : null)
        ?? (gaps.GroupingSets && upper === 'GROUPING' && isGroupingSetsList(tokens, k + 2) ? { From: k, To: k + 1, Text: 'ROLLUP' } : null);
}

/** The edit for a set operator, an unsupported function name or a WITHIN GROUP aggregate at `tokens[k]`. */
function functionOrSetOperatorEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (UNSUPPORTED_SET_OPERATORS.has(upper)) return { From: k, To: k, Text: 'UNION' };
    const standIn = UNSUPPORTED_FUNCTIONS.get(upper);
    if (standIn && isUnqualifiedCall(tokens, k)) return { From: k, To: k, Text: standIn };
    if (isWithinGroupAggregateCall(tokens, k)) return { From: k, To: k, Text: `[${tokens[k].Text}]` };
    return null;
}

/** The edit for `ESCAPE '<char>'` or `WITH TIES` after a TOP clause at `tokens[k]`. */
function clauseKeywordEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    const next = tokens[k + 1];
    if (upper === 'ESCAPE' && next?.Kind === 'string' && !next.Unterminated) return { From: k, To: k + 1, Text: '' };
    if (upper === 'WITH' && IsKeyword(next, 'TIES') && isAfterTopClause(tokens, k)) return { From: k, To: k + 1, Text: '' };
    return null;
}

/** The edit that turns a `RANGE` window frame at `tokens[k]` into a `ROWS` frame. */
function rangeFrameEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    const next = tokens[k + 1];
    if (upper !== 'RANGE' || next?.Kind !== 'word' || !WINDOW_FRAME_STARTS.has(next.Text.toUpperCase())) return null;
    return { From: k, To: k, Text: 'ROWS' };
}

/**
 * The edit that drops `OFFSET <n> ROW[S]` or `FETCH FIRST|NEXT [<n>] ROW[S] ONLY|WITH TIES` starting
 * at `tokens[k]`. Only a literal count is dropped, so a count that is an expression (a subquery
 * among them) always stays to be read.
 */
function offsetFetchEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (upper === 'OFFSET') {
        return tokens[k + 1]?.Kind === 'number' && isRowWord(tokens[k + 2]) ? { From: k, To: k + 2, Text: '' } : null;
    }
    if (upper !== 'FETCH' || !(IsKeyword(tokens[k + 1], 'FIRST') || IsKeyword(tokens[k + 1], 'NEXT'))) return null;
    let i = k + 2;
    if (tokens[i]?.Kind === 'number') i++;
    if (!isRowWord(tokens[i])) return null;
    if (IsKeyword(tokens[i + 1], 'ONLY')) return { From: k, To: i + 1, Text: '' };
    if (IsKeyword(tokens[i + 1], 'WITH') && IsKeyword(tokens[i + 2], 'TIES')) return { From: k, To: i + 2, Text: '' };
    return null;
}

/** Whether `tokens[open]` opens the list of a `GROUPING SETS (…)` clause. */
function isGroupingSetsList(tokens: SQLLexToken[], open: number): boolean {
    return tokens[open]?.Kind === 'open' && IsKeyword(tokens[open - 1], 'SETS') && IsKeyword(tokens[open - 2], 'GROUPING');
}

/** Whether `tokens[k]` opens an empty set `()` that is one item of a `GROUPING SETS` list. */
function isEmptyGroupingSet(tokens: SQLLexToken[], k: number): boolean {
    const before = tokens[k - 1]?.Kind;
    if (tokens[k + 1]?.Kind !== 'close' || (before !== 'open' && before !== 'comma')) return false;
    return isGroupingSetsList(tokens, enclosingOpenIndex(tokens, k));
}

/**
 * The edit that drops `MATERIALIZED` or `NOT MATERIALIZED` between a CTE's `AS` and its opening
 * parenthesis, starting at `tokens[k]`.
 */
function cteMaterializationEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (!IsKeyword(tokens[k - 1], 'AS')) return null;
    if (upper === 'MATERIALIZED' && tokens[k + 1]?.Kind === 'open') return { From: k, To: k, Text: '' };
    if (upper === 'NOT' && IsKeyword(tokens[k + 1], 'MATERIALIZED') && tokens[k + 2]?.Kind === 'open') return { From: k, To: k + 1, Text: '' };
    return null;
}

/** Words that may follow the name of the window an `OVER (<name> …)` specification refines. */
const REFINED_WINDOW_CLAUSES = new Set<string>(['ORDER', 'ROWS', 'RANGE', 'GROUPS']);

/**
 * Whether `tokens[open]` opens a window specification: the parenthesis of `OVER (…)`, or of a
 * `WINDOW` clause's `<name> AS (…)`.
 */
function isWindowSpecOpen(tokens: SQLLexToken[], open: number): boolean {
    return open >= 1 && (IsKeyword(tokens[open - 1], 'OVER') || IsKeyword(tokens[open - 1], 'AS'));
}

/**
 * The edit for a window's `PARTITION BY` at `tokens[k]`, which becomes `ORDER BY`, or for the
 * `ORDER BY` of a window that starts with `PARTITION BY`, which becomes the comma that continues
 * the list the partition items now start.
 */
function partitionEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if ((upper !== 'PARTITION' && upper !== 'ORDER') || !IsKeyword(tokens[k + 1], 'BY')) return null;
    const open = enclosingOpenIndex(tokens, k);
    if (!isWindowSpecOpen(tokens, open) || !IsKeyword(tokens[open + 1], 'PARTITION')) return null;
    if (upper === 'PARTITION') return open + 1 === k ? { From: k, To: k, Text: 'ORDER' } : null;
    return { From: k, To: k + 1, Text: ',' };
}

/**
 * The edit that drops the window name at `tokens[k]` from `OVER (<name> ORDER BY …)` (or a frame,
 * or nothing after it), which refines the named window.
 */
function baseWindowEdit(tokens: SQLLexToken[], k: number): TokenEdit | null {
    const open = k - 1;
    if (tokens[k].Kind !== 'word' || tokens[open]?.Kind !== 'open' || !IsKeyword(tokens[open - 1], 'OVER')) return null;
    const next = tokens[k + 1];
    const refines = next?.Kind === 'close' || (next?.Kind === 'word' && REFINED_WINDOW_CLAUSES.has(next.Text.toUpperCase()));
    return refines && !REFINED_WINDOW_CLAUSES.has(tokens[k].Text.toUpperCase()) ? { From: k, To: k, Text: '' } : null;
}

/**
 * `sql` with each `FILTER (…) OVER (…)` written as `OVER (…) FILTER (…)`. A swap keeps the text's
 * length, so the offsets of an enclosing pair, swapped after the pairs inside it, still hold.
 */
function swapFilterBeforeOver(sql: string, dialect: SQLParserDialect): string {
    const tokens = SignificantTokens(LexSQL(sql, dialect));
    let out = sql;
    for (let k = tokens.length - 1; k >= 0; k--) {
        const pair = filterOverPair(tokens, k);
        if (pair === null) continue;
        const [filterClose, over, overClose] = pair;
        const filter = out.substring(tokens[k].Start, tokens[filterClose].End);
        const gap = out.substring(tokens[filterClose].End, tokens[over].Start);
        const window = out.substring(tokens[over].Start, tokens[overClose].End);
        out = `${out.substring(0, tokens[k].Start)}${window}${gap}${filter}${out.substring(tokens[overClose].End)}`;
    }
    return out;
}

/**
 * For a `FILTER (…)` at `tokens[k]` that ends a call and that `OVER (…)` or `OVER <name>` follows:
 * the indexes of the FILTER clause's closing parenthesis, of `OVER`, and of the window's last token.
 */
function filterOverPair(tokens: SQLLexToken[], k: number): [number, number, number] | null {
    if (!IsKeyword(tokens[k], 'FILTER') || tokens[k - 1]?.Kind !== 'close' || tokens[k + 1]?.Kind !== 'open') return null;
    const filterClose = matchingCloseIndex(tokens, k + 1);
    const over = filterClose + 1;
    if (filterClose === -1 || !IsKeyword(tokens[over], 'OVER')) return null;
    const window = tokens[over + 1];
    if (window?.Kind === 'word') return [filterClose, over, over + 1];
    if (window?.Kind !== 'open') return null;
    const overClose = matchingCloseIndex(tokens, over + 1);
    return overClose === -1 ? null : [filterClose, over, overClose];
}

/** Whether `token` is `ROW` or `ROWS`. */
function isRowWord(token: SQLLexToken | undefined): boolean {
    return IsKeyword(token, 'ROW') || IsKeyword(token, 'ROWS');
}

/** Whether every token before `tokens[k]` is a semicolon too: separators ahead of the statement. */
function isBeforeStatement(tokens: SQLLexToken[], k: number): boolean {
    for (let i = 0; i < k; i++) {
        if (tokens[i].Kind !== 'semicolon') return false;
    }
    return true;
}

/** Whether `tokens[k]` is called (`(` follows) and is not qualified (no `.` before it). */
function isUnqualifiedCall(tokens: SQLLexToken[], k: number): boolean {
    return tokens[k - 1]?.Kind !== 'dot' && tokens[k + 1]?.Kind === 'open';
}

/**
 * Whether the `WITH` at `tokens[k]` ends a TOP clause: `TOP n`, `TOP (expr)`, or either followed
 * by `PERCENT`.
 */
function isAfterTopClause(tokens: SQLLexToken[], k: number): boolean {
    let end = k - 1;
    if (IsKeyword(tokens[end], 'PERCENT')) end--;
    const last = tokens[end];
    if (last?.Kind === 'number') return IsKeyword(tokens[end - 1], 'TOP');
    if (last?.Kind !== 'close') return false;
    const open = matchingOpenIndex(tokens, end);
    return open > 0 && IsKeyword(tokens[open - 1], 'TOP');
}

/** Whether `tokens[k]` names an unqualified {@link WITHIN_GROUP_AGGREGATES} call that `WITHIN GROUP (` follows. */
function isWithinGroupAggregateCall(tokens: SQLLexToken[], k: number): boolean {
    if (!WITHIN_GROUP_AGGREGATES.has(tokens[k].Text.toUpperCase()) || !isUnqualifiedCall(tokens, k)) return false;
    const close = matchingCloseIndex(tokens, k + 1);
    return close !== -1
        && IsKeyword(tokens[close + 1], 'WITHIN')
        && IsKeyword(tokens[close + 2], 'GROUP')
        && tokens[close + 3]?.Kind === 'open';
}

/** Keywords before `(` that introduce a table source, predicate or set branch rather than a scalar expression. */
const NON_SCALAR_SUBQUERY_PREDECESSORS = new Set<string>([
    'EXISTS', 'FROM', 'JOIN', 'APPLY', 'AS', 'IN', 'ANY', 'ALL', 'SOME', 'UNION', 'INTERSECT', 'EXCEPT',
]);

/**
 * PostgreSQL aggregate function names whose call syntax allows an `ORDER BY` tail inside the
 * argument list (`json_agg(x ORDER BY y)`, `string_agg(x, ',' ORDER BY y)`). Restricting the
 * rewrite to known aggregates guarantees clause/constructor forms like `ARRAY(…)` and `LATERAL (…)`
 * are never rewritten.
 */
const PG_ORDERED_AGGREGATES = new Set<string>([
    'ARRAY_AGG', 'JSON_AGG', 'JSONB_AGG', 'JSON_OBJECT_AGG', 'JSONB_OBJECT_AGG',
    'JSON_OBJECT_AGG_STRICT', 'JSONB_OBJECT_AGG_STRICT',
    'JSON_OBJECT_AGG_UNIQUE', 'JSONB_OBJECT_AGG_UNIQUE',
    'JSON_OBJECT_AGG_UNIQUE_STRICT', 'JSONB_OBJECT_AGG_UNIQUE_STRICT',
    'STRING_AGG', 'XMLAGG',
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX',
    'BOOL_AND', 'BOOL_OR', 'EVERY',
    'BIT_AND', 'BIT_OR', 'BIT_XOR',
    'RANGE_AGG', 'RANGE_INTERSECT_AGG',
    'STDDEV', 'STDDEV_POP', 'STDDEV_SAMP',
    'VARIANCE', 'VAR_POP', 'VAR_SAMP',
]);

/** Keywords that can be edited inside an aggregate function call's `ORDER BY` tail. */
const AGGREGATE_ORDER_TAIL_WORDS = new Set<string>(['ORDER', 'ASC', 'DESC', 'NULLS']);

/** Whether `tokens[open]` opens a scalar `(SELECT … FOR JSON|XML …)` subquery. */
function isScalarForJsonSubqueryOpen(tokens: SQLLexToken[], open: number): boolean {
    if (!IsKeyword(tokens[open + 1], 'SELECT')) return false;
    const before = tokens[open - 1];
    if (before?.Kind === 'word' && NON_SCALAR_SUBQUERY_PREDECESSORS.has(before.Text.toUpperCase())) return false;
    const close = matchingCloseIndex(tokens, open);
    if (close === -1) return false;
    const innerDepth = tokens[open].Depth + 1;
    for (let i = close - 2; i > open; i--) {
        if (tokens[i].Depth === innerDepth && IsKeyword(tokens[i], 'FOR')
            && (IsKeyword(tokens[i + 1], 'JSON') || IsKeyword(tokens[i + 1], 'XML'))) {
            return true;
        }
    }
    return false;
}

/** Whether `tokens[close]` closes a scalar `(SELECT … FOR JSON|XML …)` subquery. */
function isScalarForJsonSubqueryClose(tokens: SQLLexToken[], close: number): boolean {
    const open = matchingOpenIndex(tokens, close);
    return open !== -1 && isScalarForJsonSubqueryOpen(tokens, open);
}

/** Whether `tokens[open]` opens a known PostgreSQL aggregate function call. */
function isAggregateCallOpen(tokens: SQLLexToken[], open: number): boolean {
    const callee = tokens[open - 1];
    return callee?.Kind === 'word' && PG_ORDERED_AGGREGATES.has(callee.Text.toUpperCase());
}

/**
 * The index of `ORDER` in `agg(args ORDER BY …)` opened at `tokens[open]`, or -1 when `tokens[open]`
 * has no top-level `ORDER BY` after at least one argument, or contains a `SELECT`/`WITH` keyword
 * at argument depth (refusing subquery/set-operation forms).
 */
function findAggregateOrderByIndex(tokens: SQLLexToken[], open: number): number {
    const close = matchingCloseIndex(tokens, open);
    if (close === -1) return -1;
    const argDepth = tokens[open].Depth + 1;
    let orderIdx = -1;
    for (let i = open + 1; i < close; i++) {
        if (tokens[i].Depth !== argDepth) continue;
        if (IsKeyword(tokens[i], 'SELECT') || IsKeyword(tokens[i], 'WITH')) return -1;
        if (orderIdx === -1 && i >= open + 2 && i < close - 1
            && IsKeyword(tokens[i], 'ORDER') && IsKeyword(tokens[i + 1], 'BY')) {
            orderIdx = i;
        }
    }
    return orderIdx;
}

/** Whether `tokens[k]` immediately starts a sort item (right after `BY` or `,`). */
function isStartOfOrderItem(tokens: SQLLexToken[], k: number): boolean {
    const prev = tokens[k - 1];
    return prev?.Kind === 'comma' || IsKeyword(prev, 'BY');
}

/**
 * The edit for `ORDER BY` or its trailing `ASC`/`DESC`/`NULLS FIRST|LAST` inside a PostgreSQL
 * aggregate call (`json_agg(x ORDER BY y DESC)` → `json_agg(x , y )`).
 */
function aggregateOrderByEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (!AGGREGATE_ORDER_TAIL_WORDS.has(upper)) return null;
    const open = enclosingOpenIndex(tokens, k);
    if (open === -1 || !isAggregateCallOpen(tokens, open)) return null;
    const orderIdx = findAggregateOrderByIndex(tokens, open);
    if (orderIdx === -1) return null;
    if (k === orderIdx) return { From: k, To: k + 1, Text: ' , ' };
    if (k <= orderIdx + 1 || isStartOfOrderItem(tokens, k)) return null;
    const next = tokens[k + 1];
    if (upper === 'ASC' || upper === 'DESC') {
        const endsItem = next?.Kind === 'comma' || next?.Kind === 'close' || IsKeyword(next, 'NULLS');
        return endsItem ? { From: k, To: k, Text: ' ' } : null;
    }
    if (upper === 'NULLS' && (IsKeyword(next, 'FIRST') || IsKeyword(next, 'LAST'))) {
        const after = tokens[k + 2];
        return after?.Kind === 'comma' || after?.Kind === 'close' ? { From: k, To: k + 1, Text: ' ' } : null;
    }
    return null;
}

/**
 * The edit for PostgreSQL `AT`: drops `AT TIME ZONE '<literal>'` (only when the string literal is
 * properly terminated, preserving non-literal zone expressions), leaves `AT LOCAL` alone, and
 * double-quotes bare `at` identifiers (e.g. table alias `at."ID"`) with space padding on any side
 * not adjacent to `.` (node-sql-parser requires `"at"."ID"` / `t."at"` without spaces around `.`,
 * while padding non-dot sides prevents gluing adjacent quoted identifiers or words).
 */
function postgresAtKeywordEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (upper !== 'AT') return null;
    if (IsKeyword(tokens[k + 1], 'TIME') && IsKeyword(tokens[k + 2], 'ZONE')) {
        const zone = tokens[k + 3];
        return zone?.Kind === 'string' && !zone.Unterminated ? { From: k, To: k + 3, Text: ' ' } : null;
    }
    if (IsKeyword(tokens[k + 1], 'LOCAL')) return null;
    const padLeft = tokens[k - 1]?.Kind === 'dot' ? '' : ' ';
    const padRight = tokens[k + 1]?.Kind === 'dot' ? '' : ' ';
    return { From: k, To: k, Text: `${padLeft}"${tokens[k].Text.toLowerCase()}"${padRight}` };
}

/**
 * Quotes bare PostgreSQL identifiers starting with `dual` (case-insensitive) in table-reference
 * positions (`FROM`, `JOIN`, `,`, `(` and not after `.`), folded to lowercase so PostgreSQL's
 * unquoted identifier matching is preserved. node-sql-parser's PostgreSQL grammar matches the
 * first 4 characters of `dual...` as Oracle's `DUAL` without a word-boundary check.
 */
function postgresDualIdentifierEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (!upper.startsWith('DUAL')) return null;
    const prev = tokens[k - 1];
    if (prev?.Kind === 'dot') return null;
    const afterTableIntro = IsKeyword(prev, 'FROM') || IsKeyword(prev, 'JOIN') || prev?.Kind === 'comma' || prev?.Kind === 'open';
    if (!afterTableIntro) return null;
    const padLeft = prev?.Kind === 'open' ? '' : ' ';
    const padRight = tokens[k + 1]?.Kind === 'dot' ? '' : ' ';
    return { From: k, To: k, Text: `${padLeft}"${tokens[k].Text.toLowerCase()}"${padRight}` };
}

/**
 * Rewrites `FROM` / `FOR` directly inside an unqualified PostgreSQL `SUBSTRING(...)` call to
 * commas (`SUBSTRING(x FROM pattern)` -> `SUBSTRING(x , pattern)`, `SUBSTRING(x FROM a FOR b)` ->
 * `SUBSTRING(x , a , b)`). Refuses to rewrite if a `SELECT` or `WITH` sits directly at argument
 * depth, and never touches `FROM`/`FOR` inside nested calls or subqueries.
 */
function postgresSubstringFromForEdit(tokens: SQLLexToken[], k: number, upper: string): TokenEdit | null {
    if (upper !== 'FROM' && upper !== 'FOR') return null;
    const open = enclosingOpenIndex(tokens, k);
    if (open < 1 || !IsKeyword(tokens[open - 1], 'SUBSTRING') || tokens[open - 2]?.Kind === 'dot') return null;
    if (k <= open + 1) return null;
    const close = matchingCloseIndex(tokens, open);
    if (close === -1) return null;
    const argDepth = tokens[open].Depth + 1;
    for (let i = open + 1; i < close; i++) {
        if (tokens[i].Depth === argDepth && (IsKeyword(tokens[i], 'SELECT') || IsKeyword(tokens[i], 'WITH'))) return null;
    }
    return { From: k, To: k, Text: ' , ' };
}

/** Keywords that end a FROM clause at the current parenthesis depth. */
const FROM_CLAUSE_ENDERS = new Set<string>([
    'SELECT', 'WHERE', 'GROUP', 'HAVING', 'WINDOW', 'ORDER', 'LIMIT', 'OFFSET', 'FETCH',
    'UNION', 'INTERSECT', 'EXCEPT', 'FOR', 'INTO', 'VALUES', 'SET',
]);

/** Join modifier keywords skipped when checking whether a JOIN is preceded by CROSS or NATURAL. */
const JOIN_MODIFIERS = new Set<string>(['OUTER', 'LEFT', 'RIGHT', 'FULL', 'INNER']);

/** Open nested join awaiting its matching `ON` / `USING` clause. */
interface JoinFrame {
    RhsStart: number;
    Wrapped: boolean;
}

/** Insertion at a character offset in `sql`. */
interface OffsetInsertion {
    Offset: number;
    Text: string;
}

/** Whether the `JOIN` at `tokens[k]` requires an `ON` or `USING` clause (not `CROSS` or `NATURAL`). */
function isConditionalJoin(tokens: SQLLexToken[], k: number): boolean {
    let i = k - 1;
    while (i >= 0 && tokens[i].Kind === 'word' && JOIN_MODIFIERS.has(tokens[i].Text.toUpperCase())) i--;
    return !IsKeyword(tokens[i], 'CROSS') && !IsKeyword(tokens[i], 'NATURAL');
}

/**
 * Parenthesizes unparenthesized nested joins (`LEFT JOIN b JOIN c ON c.id = b.c_id ON b.a_id = a.id`
 * -> `LEFT JOIN (b JOIN c ON c.id = b.c_id ) ON b.a_id = a.id`) while leaving flat joins and
 * already-parenthesized joins untouched. Stacks are tracked per parenthesis depth so subqueries
 * and nested parentheses never interfere with outer joins.
 */
function parenthesizeNestedJoins(sql: string, dialect: SQLParserDialect): string {
    const tokens = SignificantTokens(LexSQL(sql, dialect));
    const stacks = new Map<number, JoinFrame[]>();
    const insertions: OffsetInsertion[] = [];
    for (let k = 0; k < tokens.length; k++) {
        const token = tokens[k];
        if (token.Kind === 'close') {
            stacks.delete(token.Depth + 1);
            continue;
        }
        if (token.Kind !== 'word') continue;
        const upper = token.Text.toUpperCase();
        if (FROM_CLAUSE_ENDERS.has(upper)) {
            stacks.delete(token.Depth);
            continue;
        }
        const stack = stacks.get(token.Depth);
        if (upper === 'JOIN') {
            const active = stack ?? [];
            if (active.length > 0 && !active[active.length - 1].Wrapped) {
                active[active.length - 1].Wrapped = true;
                insertions.push({ Offset: tokens[active[active.length - 1].RhsStart].Start, Text: ' (' });
            }
            if (isConditionalJoin(tokens, k) && k + 1 < tokens.length) {
                active.push({ RhsStart: k + 1, Wrapped: false });
            }
            if (active.length > 0) stacks.set(token.Depth, active);
        } else if ((upper === 'ON' || upper === 'USING') && stack && stack.length > 0) {
            const frame = stack.pop();
            if (frame?.Wrapped) insertions.push({ Offset: token.Start, Text: ') ' });
        }
    }
    if (insertions.length === 0) return sql;
    let out = sql;
    for (let i = insertions.length - 1; i >= 0; i--) {
        const { Offset, Text } = insertions[i];
        out = `${out.substring(0, Offset)}${Text}${out.substring(Offset)}`;
    }
    return out;
}

/** The index of the `close` token that ends the parenthesis opened at `tokens[open]`, or -1. */
function matchingCloseIndex(tokens: SQLLexToken[], open: number): number {
    const depth = tokens[open].Depth;
    for (let i = open + 1; i < tokens.length; i++) {
        if (tokens[i].Kind === 'close' && tokens[i].Depth === depth) return i;
    }
    return -1;
}

/** The index of the `open` token of the parenthesis `tokens[k]` sits inside, or -1 at the top level. */
function enclosingOpenIndex(tokens: SQLLexToken[], k: number): number {
    const depth = tokens[k].Depth - 1;
    for (let i = k - 1; i >= 0; i--) {
        if (tokens[i].Kind === 'open' && tokens[i].Depth === depth) return i;
    }
    return -1;
}

/** The index of the `open` token that the parenthesis closed at `tokens[close]` began with, or -1. */
function matchingOpenIndex(tokens: SQLLexToken[], close: number): number {
    const depth = tokens[close].Depth;
    for (let i = close - 1; i >= 0; i--) {
        if (tokens[i].Kind === 'open' && tokens[i].Depth === depth) return i;
    }
    return -1;
}
