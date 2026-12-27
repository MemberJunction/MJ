import type { SQLParserDialect } from '@memberjunction/sql-dialect';
import { NodeSqlAstifyChecked } from '../legacy/nodeSqlParserCore.js';
import { SQLParser, type SQLStatementKind } from '../sql-parser.js';
import { RenderAggregateExpression } from './aggregateRenderer.js';
import { CLAUSE_WRAPPER_TABLE, CollectReads, WrapperFromItem, type ReadableParse } from './statementReads.js';
import { StrictGrammarOf, StrictParsingDialect } from './strictDialect.js';
import { RewriteGrammarGaps } from './grammarGapRewrites.js';
import { LexSQL } from '../sqlLexer.js';
import type {
    StrictAggregateResult,
    StrictFilterOptions,
    StrictParseOptions,
    StrictRefusal,
    StrictStatementReads,
    StrictValidationResult,
} from './strictTypes.js';
import {
    IsSingleTypedStatement,
    SetOperationSelectsInto,
    TopLevelHasWriteStatement,
    TopLevelStatementKind,
    TreeContainsWriteNode,
    WhereColumnReferences,
} from './treeFacts.js';

/** The sentence each refusal reports. */
const REFUSAL_REASONS: Readonly<Record<StrictRefusal, string>> = {
    NoGrammar: 'NoGrammar: the dialect has no grammar to check the SQL with',
    Unparseable: 'Unparseable: the SQL could not be parsed',
    WriteStatement: 'WriteStatement: the SQL contains a write, DDL or permission statement',
    NotPlainSelect: 'NotPlainSelect: the SQL is not a single plain SELECT',
    NestedWrite: 'NestedWrite: the SQL contains a write or DDL statement nested in a CTE or subquery',
};

/** Subset of Peggy's syntax error shape carrying line/column stop location. */
interface ParserSyntaxError {
    message?: string;
    location?: { start?: { line?: number; column?: number } };
}

/** A parse the validator reads its facts from. A `SQLParser` is one. */
interface ParsedTree extends ReadableParse {
    readonly StatementKind: SQLStatementKind;
    readonly HasWriteStatement: boolean;
}

/** What one strict parse read: the tree when the text parsed, or the reason it did not. */
type StrictParse = { SQL: string } & (
    | { Tree: ParsedTree; Refusal: null; Reason: null }
    | { Tree: null; Refusal: 'NoGrammar' | 'Unparseable'; Reason?: string }
);

/**
 * SECURITY — the strict, fail-closed reader for SQL that untrusted callers supply: a WHERE or
 * ORDER BY fragment, an aggregate expression, or a whole read statement. Text the dialect's grammar
 * cannot read is refused, never guessed at, so use it only where refusing unparseable input is
 * correct, and never to rewrite SQL MJ owns.
 *
 * The grammar is the dialect's grammar facet (`Grammar.ParserGrammar`: TransactSQL, PostgresQL,
 * MySQL, Snowflake, Hive), or the `ParserDialect` of a dialect without the facet. A dialect whose
 * facet names no grammar is refused (`'NoGrammar'`).
 *
 * Every result carries the facts a screen decides on (statement kind, top-level and nested
 * writes, the relations read, the column references) as plain MJ types, so a caller never reads
 * a parse tree.
 */
export class StrictFragmentValidator {
    /**
     * Reads a WHERE fragment as the predicate of `SELECT 1 FROM __mj_clause_screen WHERE …`. With
     * {@link StrictParseOptions.CollectReads}, the reads leave out that wrapper's own FROM item.
     */
    public static ValidateFilter(filter: string, dialect: SQLParserDialect, options?: StrictFilterOptions): StrictValidationResult {
        const body = options?.Placement === 'AsWritten' ? filter : `(${filter})`;
        return StrictFragmentValidator.validateWrapped(`SELECT 1 FROM ${CLAUSE_WRAPPER_TABLE} WHERE ${body}`, dialect, options);
    }

    /**
     * Reads an ORDER BY list as the ORDER BY of `SELECT 1 FROM __mj_clause_screen ORDER BY …`.
     * With {@link StrictParseOptions.CollectReads}, the reads leave out that wrapper's own FROM item.
     */
    public static ValidateOrderBy(orderBy: string, dialect: SQLParserDialect, options?: StrictParseOptions): StrictValidationResult {
        return StrictFragmentValidator.validateWrapped(`SELECT 1 FROM ${CLAUSE_WRAPPER_TABLE} ORDER BY ${orderBy}`, dialect, options);
    }

    /**
     * Reads a whole statement, which is valid when it is one read-only SELECT, or a set operation
     * (UNION, UNION ALL, INTERSECT, EXCEPT) whose branches are all read-only SELECTs. A fragment
     * validator never accepts a set operation: there it is a fragment breaking out of its wrapper.
     */
    public static ValidateReadOnlyStatement(sql: string, dialect: SQLParserDialect, options?: StrictParseOptions): StrictValidationResult {
        return StrictFragmentValidator.resultOf(StrictFragmentValidator.parse(sql, dialect, options), options, false, true);
    }

    /**
     * Whether `expression` may be placed as one item of an aggregate SELECT list —
     * `SELECT <expression> AS [Agg_0] FROM <entity view> WHERE …` — for an entity whose columns are
     * `columns`, and the SQL to run for it: exactly one aggregate call (COUNT, SUM, AVG, MIN, MAX,
     * STDEV, VAR, STRING_AGG, …) over the given columns, constants, operators, CASE, CAST and a
     * fixed set of pure scalar functions. The caller's text is never run:
     * {@link StrictAggregateResult.SQL} is rebuilt from the checked parse tree with the dialect's
     * quoting, so the database runs exactly the expression that was checked.
     */
    public static ValidateAggregateExpression(expression: string, dialect: SQLParserDialect, columns: Iterable<string>): StrictAggregateResult {
        return RenderAggregateExpression(expression, dialect, columns);
    }

    /**
     * Every FROM item an already-parsed statement reads, and the number of SELECTs in its tree,
     * walking the whole tree with CTE scope. `skip` is a FROM item node of `parser`'s own tree to
     * leave out.
     */
    public static CollectStatementReads(parser: SQLParser, skip?: object): StrictStatementReads {
        return CollectReads(parser, skip);
    }

    /**
     * True when a parse tree (such as `SQLParser.AST`) holds a write, DDL or DCL statement at any
     * depth. Any other value holds none.
     */
    public static ContainsWriteNode(tree: unknown): boolean {
        return TreeContainsWriteNode(tree);
    }

    /** Validates a fragment already placed in its parse wrapper, whose own FROM item the reads leave out. */
    private static validateWrapped(wrapped: string, dialect: SQLParserDialect, options: StrictParseOptions | undefined): StrictValidationResult {
        return StrictFragmentValidator.resultOf(StrictFragmentValidator.parse(wrapped, dialect, options), options, true, false);
    }

    /**
     * Parses `sql` with the dialect's grammar: through a `SQLParser`, with its fallbacks, or, when
     * fallbacks are not allowed, with the single direct reading `SQLParser.ParseSQL` makes.
     *
     * Text holding an unterminated token (a string, quoted identifier, block comment or dollar quote
     * that runs to the end of the input) is refused as unparseable before any parse, on every path:
     * a grammar may read such a token as swallowing the rest of the text, so the facts read would
     * not describe what the database runs.
     */
    private static parse(sql: string, dialect: SQLParserDialect, options: StrictParseOptions | undefined): StrictParse {
        const grammar = StrictGrammarOf(dialect);
        if (grammar === null) return { SQL: sql, Tree: null, Refusal: 'NoGrammar' };
        const unterminatedReason = StrictFragmentValidator.unterminatedTokenReason(sql, dialect);
        if (unterminatedReason !== null) return { SQL: sql, Tree: null, Refusal: 'Unparseable', Reason: unterminatedReason };
        const parsing = StrictParsingDialect(dialect, grammar);
        const tree = options?.AllowFallbackParse === false ? StrictFragmentValidator.directTree(sql, parsing) : StrictFragmentValidator.fallbackTree(sql, parsing);
        if (tree && tree.AST !== null) return { SQL: sql, Tree: tree, Refusal: null, Reason: null };
        return { SQL: sql, Tree: null, Refusal: 'Unparseable', Reason: StrictFragmentValidator.describeParseFailure(sql, parsing) };
    }

    /**
     * Returns an actionable refusal message naming the start line/column of the first unterminated
     * literal, quoted identifier, or comment in `sql`, or `null` when every token terminates.
     * Lexed with the dialect's own lexical rules (not the parsing dialect's, which may lack them).
     */
    private static unterminatedTokenReason(sql: string, dialect: SQLParserDialect): string | null {
        const bad = LexSQL(sql, dialect).find(token => token.Unterminated === true);
        if (!bad) return null;
        const { line, column } = lineAndColumnAt(sql, bad.Start);
        return `Unparseable: unterminated string literal, quoted identifier, or comment at line ${line}, column ${column}`;
    }

    /**
     * Re-runs the direct parser solely to extract Peggy's stop line/column and unexpected token for
     * diagnostics when strict parsing failed.
     */
    private static describeParseFailure(sql: string, dialect: SQLParserDialect): string {
        try {
            NodeSqlAstifyChecked(sql, dialect.ParserDialect);
        } catch (err) {
            const syntaxErr = err && typeof err === 'object' ? (err as ParserSyntaxError) : null;
            const start = syntaxErr?.location?.start;
            if (typeof start?.line === 'number' && typeof start?.column === 'number') {
                const foundMatch = typeof syntaxErr?.message === 'string' ? /but (.+?) found\.?$/.exec(syntaxErr.message) : null;
                const detail = foundMatch ? ` (unexpected ${foundMatch[1]})` : '';
                return `Unparseable: the SQL could not be parsed at line ${start.line}, column ${start.column}${detail}`;
            }
        }
        return REFUSAL_REASONS.Unparseable;
    }

    /**
     * A `SQLParser` reading of `sql`, with its fallbacks. When that fails, one more reading of the
     * text with the grammar's gaps rewritten ({@link RewriteGrammarGaps}: on SQL Server `STRING_AGG …
     * WITHIN GROUP`, `INTERSECT`, `EXCEPT`, `TRY_CAST`, `COUNT_BIG`, `LIKE … ESCAPE`, `TOP … WITH TIES`,
     * a leading `;`; on SQL Server and PostgreSQL `RANGE` frames and `OFFSET … ROWS` / `FETCH …`
     * clauses), which reads the same relations.
     */
    private static fallbackTree(sql: string, dialect: SQLParserDialect): SQLParser {
        const parser = new SQLParser(sql, dialect);
        if (parser.AST !== null) return parser;
        const rewritten = RewriteGrammarGaps(sql, dialect);
        return rewritten === sql ? parser : new SQLParser(rewritten, dialect);
    }

    /** The direct reading of `sql`, with no fallback; null when it does not parse. */
    private static directTree(sql: string, dialect: SQLParserDialect): ParsedTree | null {
        const ast = SQLParser.ParseSQL(sql, dialect);
        if (ast === null) return null;
        return {
            AST: ast,
            IdentifierAliases: null,
            Dialect: dialect,
            SQL: sql,
            StatementKind: TopLevelStatementKind(ast),
            HasWriteStatement: TopLevelHasWriteStatement(ast),
        };
    }

    /**
     * The result for one parse; `skipWrapper` leaves the fragment wrapper's FROM item out of the
     * reads, and `allowSetOperation` accepts a set operation of read-only SELECTs as a read.
     */
    private static resultOf(
        parse: StrictParse,
        options: StrictParseOptions | undefined,
        skipWrapper: boolean,
        allowSetOperation: boolean,
    ): StrictValidationResult {
        if (parse.Tree === null) return StrictFragmentValidator.unparsed(parse.SQL, parse.Refusal, parse.Reason);
        const tree = parse.Tree;
        const facts = {
            StatementKind: tree.StatementKind,
            HasWriteStatement: tree.HasWriteStatement,
            ContainsNestedWrite: TreeContainsWriteNode(tree.AST),
            IsSingleTypedStatement: IsSingleTypedStatement(tree.AST),
        };
        const isRead = StrictFragmentValidator.isReadStatement(facts.StatementKind, tree.AST, allowSetOperation);
        const refusal = StrictFragmentValidator.refusalOf(facts.HasWriteStatement, isRead, facts.ContainsNestedWrite);
        const collectReads = refusal === null && options?.CollectReads === true;
        return {
            IsValid: refusal === null,
            Refusal: refusal,
            Reason: refusal === null ? null : REFUSAL_REASONS[refusal],
            ParsedSQL: parse.SQL,
            Parsed: true,
            ...facts,
            Reads: collectReads ? CollectReads(tree, skipWrapper ? WrapperFromItem(tree.AST) : undefined) : null,
            ColumnReferences: options?.CollectColumnReferences === true ? WhereColumnReferences(tree.AST) : null,
        };
    }

    /**
     * Whether a parsed statement reads: a plain SELECT, or, when `allowSetOperation`, a set
     * operation none of whose branches is a SELECT … INTO.
     */
    private static isReadStatement(kind: SQLStatementKind, ast: unknown, allowSetOperation: boolean): boolean {
        if (kind === 'select') return true;
        return allowSetOperation && kind === 'set-op' && !SetOperationSelectsInto(ast);
    }

    /** The first refusal a parsed text earns, in the order {@link StrictRefusal} lists them. */
    private static refusalOf(hasWrite: boolean, isRead: boolean, nestedWrite: boolean): StrictRefusal | null {
        if (hasWrite) return 'WriteStatement';
        if (!isRead) return 'NotPlainSelect';
        if (nestedWrite) return 'NestedWrite';
        return null;
    }

    /** The result for text that did not parse. */
    private static unparsed(sql: string, refusal: 'NoGrammar' | 'Unparseable', reason?: string): StrictValidationResult {
        return {
            IsValid: false,
            Refusal: refusal,
            Reason: reason ?? REFUSAL_REASONS[refusal],
            ParsedSQL: sql,
            Parsed: false,
            StatementKind: 'other',
            HasWriteStatement: false,
            ContainsNestedWrite: false,
            IsSingleTypedStatement: false,
            Reads: null,
            ColumnReferences: null,
        };
    }
}

/** 1-based line and column of character `offset` in `text`. */
function lineAndColumnAt(text: string, offset: number): { line: number; column: number } {
    let line = 1;
    let column = 1;
    const limit = Math.min(offset, text.length);
    for (let i = 0; i < limit; i++) {
        if (text[i] === '\n') {
            line++;
            column = 1;
        } else {
            column++;
        }
    }
    return { line, column };
}
