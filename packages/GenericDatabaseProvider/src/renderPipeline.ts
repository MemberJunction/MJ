import { DatabasePlatform, UserInfo, QueryDependencySpec, LogStatus , MarkClientSafeRefusal } from '@memberjunction/core';
import { MJQueryParameterEntity } from '@memberjunction/core-entities';
import { GetDialect } from '@memberjunction/sql-dialect';
import { SQLParser, IsReadOnlyQuery, FindForbiddenFunctionCalls } from '@memberjunction/sql-parser';
import { QueryCompositionEngine, CompositionResult, CompositionCTEInfo } from './queryCompositionEngine.js';
import { QueryPagingEngine, PagingWrappedSQL, RowCapOutcome } from './queryPagingEngine.js';
import { QueryParameterProcessor, type QueryTemplateInput } from '@memberjunction/query-processor';

// ════════════════════════════════════════════════════════════════════
// Types
// ════════════════════════════════════════════════════════════════════

/**
 * Diagnostic metadata for a single composition operation.
 */
export interface CompositionDiagnostic {
    /** Name of the dependency query resolved */
    DepName: string;
    /** Category path of the dependency */
    CategoryPath: string;
    /** Generated CTE name in the output */
    CTEName: string;
    /** Whether ORDER BY was stripped from this dep */
    OrderByStripped: boolean;
    /** Number of inner CTEs hoisted from this dep */
    InnerCTEsHoisted: number;
}

/**
 * Pipeline trace capturing the SQL state after each pass.
 * Used for error diagnosis — when SQL Server rejects the output, the
 * caller can see what each pass produced to identify which pass
 * mangled the SQL.
 */
export interface RenderTrace {
    /** SQL after composition ({{ }}/{% %} tokens still present) */
    AfterComposition: string;
    /** Composition metadata: which deps resolved, which CTEs generated */
    CompositionDiagnostics: CompositionDiagnostic[];
    /** SQL after Nunjucks template evaluation (fully resolved, executable) */
    AfterTemplates: string;
    /** SQL after paging (final) — only set if paging was applied */
    AfterPaging: string | null;
}

/**
 * Context passed to {@link RenderPipeline.Run} controlling each pipeline stage.
 */
export interface RenderContext {
    /** Target database platform */
    Platform: DatabasePlatform;
    /** User context for permission checks on referenced queries */
    ContextUser?: UserInfo;
    /** Parameter values from the caller */
    Parameters?: Record<string, string>;
    /** Formal parameter definitions (for validation). Null = skip validation. */
    ParameterDefinitions?: MJQueryParameterEntity[];
    /** Whether the outer query uses Nunjucks templates */
    UsesTemplate?: boolean;
    /** Inline dependency specs for transient query testing */
    Dependencies?: QueryDependencySpec[];
    /** Original (pre-composition) SQL — used for template input metadata */
    OriginalSQL?: string;
    /** Full query metadata object (saved query path). When provided, passed
     *  directly to processQueryTemplate for parameter validation. When omitted,
     *  a synthetic QueryTemplateInput is built from OriginalSQL + ParameterDefinitions. */
    QueryInfo?: QueryTemplateInput;
    /** Paging parameters (omit to skip paging). Mutually exclusive with {@link MaxRows}. */
    Paging?: { StartRow: number; MaxRows: number };
    /** MaxRows safety limit. Mutually exclusive with {@link Paging}. */
    MaxRows?: number;
    /**
     * Require the rendered SQL to be a single read query: one statement that starts with `SELECT`
     * or `WITH`, reads in every CTE, and does not `SELECT … INTO` a table. Set it wherever the
     * caller, not a saved query, supplies the SQL (ad-hoc SQL, transient test queries). Anything
     * else is refused with an error that says why. Saved queries are admin-authored and are not
     * held to it.
     */
    RequireReadStatement?: boolean;
}

/**
 * Result returned by {@link RenderPipeline.Run}.
 */
export interface RenderResult {
    /** The final SQL ready for execution */
    FinalSQL: string;
    /** Parameters that were applied during template processing */
    AppliedParameters: Record<string, string>;
    /** Whether composition tokens were found and resolved */
    HasCompositions: boolean;
    /** Metadata about each CTE generated during composition */
    CTEs: CompositionCTEInfo[];
    /** Pipeline trace for error diagnosis */
    Trace: RenderTrace;
    /** Paging result (if paging was applied) */
    PagingResult: PagingWrappedSQL | null;
    /**
     * Whether the {@link RenderContext.MaxRows} cap holds for {@link FinalSQL}, and how it was
     * applied; `null` when no MaxRows cap was requested.
     */
    RowCap: RowCapOutcome | null;
}

// ════════════════════════════════════════════════════════════════════
// Pipeline
// ════════════════════════════════════════════════════════════════════

/**
 * RenderPipeline wraps the existing composition → template → paging calls
 * into a single entry point with enforced ordering and diagnostic tracing.
 *
 * **Pipeline order** (this is a data dependency, not a convention):
 * 1. **Composition** resolves `{{query:"..."}}` tokens into CTEs. Must run
 *    BEFORE Nunjucks because pass-through parameters rename `{{ innerParam }}`
 *    to `{{ outerParam }}` — Nunjucks needs those tokens intact.
 * 2. **Nunjucks** evaluates `{{ param | filter }}` and `{% if/for %}` blocks.
 *    Must run AFTER composition and BEFORE paging.
 * 3. **Paging** detects ORDER BY and injects OFFSET/FETCH or LIMIT/OFFSET.
 *    Must run AFTER Nunjucks because it needs to detect whether
 *    `{% if SortField %} ORDER BY ... {% endif %}` resolved to an actual
 *    ORDER BY or not — that depends on runtime parameter values.
 *
 * The `Trace` field on the result captures the SQL state after each pass,
 * enabling diagnosis when SQL Server rejects the output.
 */
export class RenderPipeline {

    /**
     * Runs the full rendering pipeline: composition → Nunjucks → paging.
     *
     * @param sql - Raw SQL with potential composition tokens and template expressions
     * @param ctx - Pipeline context (platform, user, parameters, paging, etc.)
     * @returns Final SQL, applied parameters, composition metadata, and diagnostic trace
     */
    static Run(sql: string, ctx: RenderContext): RenderResult {
        const hasMaxRows = ctx.MaxRows != null && ctx.MaxRows > 0;
        const hasPaging = ctx.Paging != null && QueryPagingEngine.ShouldPage(ctx.Paging.StartRow, ctx.Paging.MaxRows);
        if (hasMaxRows && hasPaging) {
            throw new Error(
                'RenderPipeline.Run: ctx.MaxRows and ctx.Paging are mutually exclusive. ' +
                'Use Paging for pagination (StartRow + MaxRows) or MaxRows alone for a safety cap. ' +
                `Got MaxRows=${ctx.MaxRows} and Paging=${JSON.stringify(ctx.Paging)}.`
            );
        }

        let currentSQL = sql;
        let appliedParameters: Record<string, string> = {};

        // ── Step 1: Composition ──────────────────────────────────────
        const compositionResult = RenderPipeline.runComposition(currentSQL, ctx);
        currentSQL = compositionResult.ResolvedSQL;
        const afterComposition = currentSQL;
        const compositionDiagnostics = buildCompositionDiagnostics(compositionResult);

        // ── Step 1.5: Strip SQL comments ─────────────────────────────
        // Comments serve no runtime purpose in executed SQL and can contain
        // {{ }} patterns (e.g. documentation examples) that would crash
        // Nunjucks. Strip them after composition (which correctly ignores
        // comment-embedded tokens) and before Nunjucks processes the SQL.
        // Comments are still visible in Trace.AfterComposition for debugging.
        currentSQL = SQLParser.StripComments(currentSQL, GetDialect(ctx.Platform));

        // ── Step 2: Nunjucks template evaluation ─────────────────────
        const templateResult = RenderPipeline.runTemplates(currentSQL, sql, ctx, compositionResult);
        currentSQL = templateResult.processedSQL;
        appliedParameters = templateResult.appliedParameters;
        const afterTemplates = currentSQL;

        // ── Step 2.5: Safety validation (mutation + injection guard) ──
        // The fully-resolved query is the point where composition and parameter
        // substitution — the only injection vectors — are complete, and where
        // StatementKind reflects the user's actual statement (paging wrapping
        // below always produces a SELECT). Saved queries otherwise skip the
        // dangerous-keyword validation that ad-hoc queries get at execution.
        RenderPipeline.assertSafeToExecute(afterTemplates, ctx.Platform, ctx.RequireReadStatement ?? false);

        // ── Step 3: MaxRows safety limit (if specified) ──────────────
        let rowCap: RowCapOutcome | null = null;
        if (hasMaxRows) {
            const capResult = QueryPagingEngine.ApplyMaxRows(currentSQL, ctx.MaxRows!, ctx.Platform);
            currentSQL = capResult.SQL;
            rowCap = capResult.Outcome;
            if (!rowCap.Applied) {
                LogStatus(`RenderPipeline: MaxRows ${ctx.MaxRows} was not applied — ${rowCap.Reason}. The query runs uncapped.`);
            }
        }

        // ── Step 4: Paging (if requested) ────────────────────────────
        let pagingResult: PagingWrappedSQL | null = null;
        let afterPaging: string | null = null;

        if (hasPaging) {
            pagingResult = QueryPagingEngine.WrapWithPaging(
                currentSQL, ctx.Paging!.StartRow, ctx.Paging!.MaxRows, ctx.Platform
            );
            currentSQL = pagingResult.DataSQL;
            afterPaging = currentSQL;
        }

        return {
            FinalSQL: currentSQL,
            AppliedParameters: appliedParameters,
            HasCompositions: compositionResult.HasCompositions,
            CTEs: compositionResult.CTEs,
            Trace: {
                AfterComposition: afterComposition,
                CompositionDiagnostics: compositionDiagnostics,
                AfterTemplates: afterTemplates,
                AfterPaging: afterPaging,
            },
            PagingResult: pagingResult,
            RowCap: rowCap,
        };
    }

    /**
     * Defense-in-depth guard on the fully-resolved query: throws when the
     * rendered SQL contains a write statement anywhere — a DML mutation
     * (INSERT / UPDATE / DELETE / MERGE / REPLACE), DDL (DROP / CREATE / ALTER /
     * TRUNCATE / RENAME), or EXEC / CALL / GRANT / REVOKE / USE.
     *
     * {@link SQLParser.HasWriteStatement} inspects EVERY top-level statement, so
     * it catches both a single rendered mutation and a stacked-statement
     * injection payload (e.g. `SELECT 1; DROP TABLE x`) that the first-statement
     * `StatementKind` alone would miss. It is AST-precise: matching is on the
     * statement type, so it cannot false-positive on legitimate read queries —
     * the `REPLACE()` string function, parenthesized SELECTs, trailing
     * semicolons, or benign `SET` / `DECLARE` prefixes all pass.
     *
     * A second, token-based check rejects stacked statements (an internal
     * statement-separating `;`). Unlike the AST check it fires even when the
     * trailing payload makes the SQL unparseable — e.g. `SELECT 1; EXEC
     * xp_cmdshell '…'` or `SELECT 1; WAITFOR DELAY '…'` — which is the
     * stacked-injection class the AST scan misses (the whole string fails to
     * parse, so there is no AST to classify). A rendered read query must be a
     * single statement.
     *
     * When `requireReadStatement` is set (SQL a caller supplied rather than a
     * saved query), the statement must first pass {@link IsReadOnlyQuery}: one
     * statement, starting with SELECT or WITH, reading in every CTE, and not
     * writing its rows into a table. That check works from tokens, so it also
     * refuses a `SET` or `DECLARE` the AST check lets through, and it still
     * accepts read queries the parser cannot read. Such SQL also may not call
     * the functions the dialect lists in `CallerSQLForbiddenFunctions`
     * (`query_to_xml`, `pg_read_file`, `OPENROWSET`, …): they read what a check
     * of the tables the SQL references cannot see.
     *
     * The broader dangerous-keyword scan
     * ({@link SQLExpressionValidator.validateFullQuery}) deliberately stays on
     * the ad-hoc execution path (untrusted free-text input); it is unsuitable as
     * a blanket gate here because it rejects legitimate read constructs (the
     * `REPLACE()` string function, parenthesized SELECTs, etc.).
     */
    private static assertSafeToExecute(sql: string, platform: DatabasePlatform, requireReadStatement: boolean): void {
        const dialect = GetDialect(platform);
        if (requireReadStatement) {
            const check = IsReadOnlyQuery(sql, dialect);
            if (!check.IsReadOnly) {
                throw MarkClientSafeRefusal(new Error(`RenderPipeline: only a single read query may be run here, and this SQL is not one: ${check.Reason}.`));
            }
            const forbidden = FindForbiddenFunctionCalls(sql, dialect);
            if (forbidden.length > 0) {
                throw MarkClientSafeRefusal(new Error(
                    `RenderPipeline: SQL supplied here may not call ${forbidden.join(', ')}. These functions run SQL ` +
                    'given as a string, or read files or other databases, so what they read cannot be checked.',
                ));
            }
        }
        const parsed = new SQLParser(sql, dialect);
        if (parsed.HasWriteStatement) {
            throw MarkClientSafeRefusal(new Error(
                'RenderPipeline: rendered SQL contains a write statement ' +
                '(mutation / DDL) — only a read query may be rendered for execution.',
            ));
        }
        if (SQLParser.HasStackedStatements(sql, dialect)) {
            throw MarkClientSafeRefusal(new Error(
                'RenderPipeline: rendered SQL contains multiple statements ' +
                '(a stacked-statement injection) — only a single read query may be rendered.',
            ));
        }
    }

    /**
     * Resolves only the composition step — for callers that need composition
     * without the full pipeline (e.g., save-time token analysis).
     *
     * Wraps {@link QueryCompositionEngine.ResolveComposition} to maintain the
     * existing public API while the internal implementation may change.
     */
    static ResolveCompositionOnly(
        sql: string,
        platform: DatabasePlatform,
        contextUser: UserInfo,
        outerParams?: Record<string, string>,
        inlineDependencies?: QueryDependencySpec[]
    ): CompositionResult {
        return new QueryCompositionEngine().ResolveComposition(
            sql, platform, contextUser, outerParams, inlineDependencies
        );
    }

    /**
     * Checks whether SQL contains composition tokens.
     * Convenience wrapper for callers that need a fast guard.
     */
    static HasCompositionTokens(sql: string): boolean {
        return new QueryCompositionEngine().HasCompositionTokens(sql);
    }

    // ════════════════════════════════════════════════════════════════
    // Internal pass implementations
    // ═════════════════════════════════════════════════════���══════════

    private static runComposition(sql: string, ctx: RenderContext): CompositionResult {
        const engine = new QueryCompositionEngine();

        if (!engine.HasCompositionTokens(sql) || !ctx.ContextUser) {
            return {
                ResolvedSQL: sql,
                CTEs: [],
                DependencyGraph: new Map<string, string[]>(),
                HasCompositions: false,
                AnyDependencyUsesTemplates: false,
            };
        }

        return engine.ResolveComposition(
            sql, ctx.Platform, ctx.ContextUser, ctx.Parameters, ctx.Dependencies
        );
    }

    private static runTemplates(
        composedSQL: string,
        originalSQL: string,
        ctx: RenderContext,
        compositionResult: CompositionResult
    ): { processedSQL: string; appliedParameters: Record<string, string> } {
        const needsTemplateProcessing = ctx.UsesTemplate || compositionResult.AnyDependencyUsesTemplates;

        if (!needsTemplateProcessing) {
            return { processedSQL: composedSQL, appliedParameters: {} };
        }

        // Build the template input. When a QueryInfo object is provided (saved
        // query path), pass it directly so processQueryTemplate gets the real
        // Parameters array for validation. Otherwise build a synthetic input.
        const templateInput = ctx.QueryInfo ?? {
            SQL: ctx.OriginalSQL ?? originalSQL,
            UsesTemplate: ctx.UsesTemplate ?? false,
            Parameters: ctx.ParameterDefinitions ?? [],
        };

        const skipUnknownParamCheck = compositionResult.AnyDependencyUsesTemplates || !ctx.ParameterDefinitions;
        const result = QueryParameterProcessor.processQueryTemplate(
            templateInput,
            ctx.Parameters,
            composedSQL,
            skipUnknownParamCheck
        );

        if (!result.success) {
            if (result.error?.startsWith('Parameter validation failed: ')) {
                throw MarkClientSafeRefusal(new Error(result.error));
            }
            throw new Error(result.error);
        }

        return {
            processedSQL: result.processedSQL,
            appliedParameters: (result.appliedParameters || {}) as Record<string, string>,
        };
    }

}

// ════════════════════════════════════════════════════════════════════
// Helpers
// ════════════════════════════════════════════════════════════════════

function buildCompositionDiagnostics(result: CompositionResult): CompositionDiagnostic[] {
    return result.CTEs.map(cte => ({
        DepName: cte.QueryName,
        CategoryPath: cte.CategoryPath,
        CTEName: cte.CTEName,
        // We can't easily tell if ORDER BY was stripped without comparing
        // original vs resolved SQL, so this is a best-effort flag based on
        // whether the original had ORDER BY and the resolved doesn't.
        OrderByStripped: /ORDER\s+BY\b/i.test(cte.OriginalSQL) && !/ORDER\s+BY\b/i.test(cte.ResolvedSQL),
        InnerCTEsHoisted: 0, // TODO: track in composition engine
    }));
}
