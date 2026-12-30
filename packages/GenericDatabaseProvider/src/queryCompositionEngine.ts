import { UUIDsEqual } from "@memberjunction/global";
import { GetDialect, type SQLDialect } from "@memberjunction/sql-dialect";
import { SQLParser, AnalyzePagingShape, AnalyzeTopLevelOrderBy, IsKeyword, LexSQL, SignificantTokens, SplitLeadingCTEs } from "@memberjunction/sql-parser";
import { DatabasePlatform, UserInfo, QueryDependencySpec , MarkClientSafeRefusal } from '@memberjunction/core';
import { MJQueryEntityExtended, QueryEngine } from "@memberjunction/core-entities";
import { SymbolTable } from "./symbolTable.js";

/**
 * Minimal contract for queries flowing through the composition engine.
 * `MJQueryEntityExtended` satisfies this structurally; synthetic inline
 * dependency queries satisfy it via a plain-object literal with stubs.
 */
export interface IComposableQuery {
    ID: string;
    Name: string;
    SQL: string | null;
    UsesTemplate: boolean | null;
    Reusable: boolean | null;
    Status: string | null;
    IsApproved: boolean;
    UserCanRun(user: UserInfo, _visited?: Set<string>): { canRun: boolean; deniedEntities: string[] };
    GetPlatformSQL(platform: DatabasePlatform): string;
}

/**
 * Maximum depth for recursive query composition resolution.
 * Prevents runaway recursion from deeply nested compositions.
 */
const MAX_COMPOSITION_DEPTH = 10;

// Composition token regex constants have been replaced by MJLexer-based parsing.
// The MJLexer provides structured tokenization with full parsing of category paths,
// query names, and parameter lists — eliminating the need for separate regex patterns.

/**
 * Metadata about a single CTE generated during composition resolution.
 */
export interface CompositionCTEInfo {
    /** ID of the referenced query */
    QueryID: string;
    /** Name of the referenced query */
    QueryName: string;
    /** Category path as written in the reference */
    CategoryPath: string;
    /** Generated CTE alias name */
    CTEName: string;
    /** Original SQL of the referenced query before parameter resolution */
    OriginalSQL: string;
    /** SQL after parameter values have been substituted */
    ResolvedSQL: string;
    /** Parameter values applied (key → resolved value) */
    Parameters: Record<string, string>;
}

/**
 * Result returned by the composition engine after resolving all {{query:"..."}} tokens.
 */
export interface CompositionResult {
    /** The fully resolved SQL with CTEs prepended */
    ResolvedSQL: string;
    /** Metadata about each CTE generated */
    CTEs: CompositionCTEInfo[];
    /** Directed dependency graph: queryId → [dependsOnQueryIds] */
    DependencyGraph: Map<string, string[]>;
    /** Whether any composition tokens were found and resolved */
    HasCompositions: boolean;
    /** True if any resolved dependency query has UsesTemplate = true (depth-first, transitive) */
    AnyDependencyUsesTemplates: boolean;
}

/**
 * Parsed representation of a single {{query:"..."}} token found in SQL.
 */
interface ParsedCompositionToken {
    /** The full original token text including {{ and }} */
    FullToken: string;
    /** Category path segments (everything before the query name) */
    CategorySegments: string[];
    /** The query name (last path segment) */
    QueryName: string;
    /** Full path as written (CategorySegments joined with /) */
    FullPath: string;
    /** Parsed parameter mappings */
    Parameters: ParsedParameter[];
}

/**
 * A single parameter from a composition reference.
 */
interface ParsedParameter {
    /** Parameter name */
    Name: string;
    /** If quoted literal: the static value. Otherwise null. */
    StaticValue: string | null;
    /** If bare name: the pass-through parameter name from the outer query. Otherwise null. */
    PassThroughName: string | null;
}

/**
 * Result of looking up a query reference — either from inline dependencies or from metadata.
 * The `IsInline` flag tells callers whether to skip governance validation.
 */
interface QueryLookupResult {
    /** The resolved query (real MJQueryEntityExtended or synthetic for inline deps) */
    Query: IComposableQuery;
    /** True if this query was resolved from inline dependencies (skip validation) */
    IsInline: boolean;
    /** For inline deps, the nested dependencies for recursive resolution */
    NestedDependencies?: QueryDependencySpec[];
}

/**
 * Internal tracking for a CTE being built, including deduplication key.
 */
interface CTEEntry {
    /** Deduplication key: queryID + sorted param values */
    DeduplicationKey: string;
    /** Generated CTE name */
    CTEName: string;
    /** The CTE SQL body (without the WITH/AS wrapper) */
    SQL: string;
    /** Metadata */
    Info: CompositionCTEInfo;
}

/**
 * QueryCompositionEngine resolves {{query:"CategoryPath/QueryName(params)"}} tokens
 * in query SQL into Common Table Expressions (CTEs). It handles:
 *
 * - Recursive resolution of nested compositions
 * - Cycle detection via an in-progress set
 * - Parameter modes: static literals and pass-through from outer query
 * - Deduplication of identical query+params references
 * - Platform-aware SQL resolution via QueryInfo.GetPlatformSQL()
 *
 * This engine runs BEFORE Nunjucks template processing, so regular {{param}}
 * tokens are preserved for later substitution.
 */
export class QueryCompositionEngine {
    /**
     * Checks whether SQL contains any {{query:"..."}} composition tokens.
     * Use this as a fast guard before calling ResolveComposition().
     * Only tokens that are SQL count: not those inside a comment, a string literal or a
     * bracket-quoted identifier.
     */
    public HasCompositionTokens(sql: string, platform: DatabasePlatform = 'sqlserver'): boolean {
        if (!sql) return false;
        const tokens = SQLParser.Tokenize(this.maskNonSQL(sql, platform));
        return tokens.some(t => t.type === 'MJ_COMPOSITION_REF');
    }

    /**
     * `sql` with every comment, string literal and bracket-quoted identifier blanked out to
     * spaces of the same length, so a composition token found in the result is real SQL and sits
     * at the same position in the original.
     */
    private maskNonSQL(sql: string, platform: DatabasePlatform): string {
        return LexSQL(sql, this.getDialect(platform))
            .map(t => t.Kind === 'comment' || t.Kind === 'string' || (t.Kind === 'identifier' && t.Text.startsWith('['))
                ? ' '.repeat(t.Text.length)
                : t.Text)
            .join('');
    }

    /** Replaces the first occurrence of `token` that is real SQL, leaving comments and literals as written. */
    private replaceToken(sql: string, token: string, replacement: string, platform: DatabasePlatform): string {
        const at = this.maskNonSQL(sql, platform).indexOf(token);
        if (at === -1) return sql;
        return sql.substring(0, at) + replacement + sql.substring(at + token.length);
    }

    /**
     * Parses all {{query:"..."}} tokens from SQL without resolving them.
     * Useful for dependency extraction during the save pipeline.
     * Only tokens that are SQL count: not those inside a comment, a string literal or a
     * bracket-quoted identifier.
     *
     * Uses MJLexer for structured tokenization instead of regex, providing
     * full parsing of category paths, query names, and parameter lists.
     *
     * @param sql - The SQL text to parse
     * @returns Array of parsed token metadata
     */
    public ParseCompositionTokens(sql: string, platform: DatabasePlatform = 'sqlserver'): ParsedCompositionToken[] {
        if (!sql) return [];

        const refs = SQLParser.ExtractCompositionRefs(this.maskNonSQL(sql, platform));

        return refs.map(ref => {
            const categorySegments = ref.categoryPath
                ? ref.categoryPath.split('/').map((s: string) => s.trim()).filter((s: string) => s.length > 0)
                : [];
            const fullPath = [...categorySegments, ref.queryName].join('/');

            return {
                FullToken: ref.raw,
                CategorySegments: categorySegments,
                QueryName: ref.queryName,
                FullPath: fullPath,
                Parameters: ref.parameters.map(p => ({
                    Name: p.key,
                    StaticValue: p.isPassThrough ? null : p.value,
                    PassThroughName: p.isPassThrough ? p.value : null,
                })),
            };
        });
    }

    /**
     * Resolves all {{query:"..."}} composition tokens in the given SQL into CTEs.
     *
     * @param sql - The SQL containing composition tokens
     * @param platform - Target database platform for SQL resolution
     * @param contextUser - User context for permission checks on referenced queries
     * @param outerParams - Parameter values from the outer/parent query (for pass-through resolution)
     * @param inlineDependencies - Optional inline dependency specs for transient query testing.
     *        When provided, these are checked first before falling back to Metadata.Provider.Queries.
     *        Inline dependencies skip governance validation (Reusable, IsApproved, UserCanRun).
     * @returns CompositionResult with fully resolved SQL and provenance metadata
     * @throws Error if a referenced query is not found, not composable, or creates a cycle
     */
    public ResolveComposition(
        sql: string,
        platform: DatabasePlatform,
        contextUser: UserInfo,
        outerParams?: Record<string, string>,
        inlineDependencies?: QueryDependencySpec[]
    ): CompositionResult {
        const cteEntries: CTEEntry[] = [];
        const dependencyGraph = new Map<string, string[]>();
        const inProgressSet = new Set<string>();
        // Mutable flag passed by reference through recursion — short-circuits once true
        const templateFlag = { value: false };

        const resolvedSQL = this.resolveTokensRecursive(
            sql,
            platform,
            contextUser,
            outerParams || {},
            cteEntries,
            dependencyGraph,
            inProgressSet,
            templateFlag,
            0,
            inlineDependencies
        );

        const hasCompositions = cteEntries.length > 0;
        let finalSQL = resolvedSQL;

        if (hasCompositions) {
            finalSQL = this.assembleCTEs(cteEntries, resolvedSQL, platform);
        }

        // Comment-embedded {{ }} tokens (e.g. -- Example: {{query:"..."}}) are
        // handled by the pipeline: RenderPipeline strips SQL comments before
        // Nunjucks runs, so they never reach the template evaluator.

        return {
            ResolvedSQL: finalSQL,
            CTEs: cteEntries.map(e => e.Info),
            DependencyGraph: dependencyGraph,
            HasCompositions: hasCompositions,
            AnyDependencyUsesTemplates: templateFlag.value
        };
    }

    /**
     * Recursively resolves composition tokens in SQL, building up CTE entries.
     */
    private resolveTokensRecursive(
        sql: string,
        platform: DatabasePlatform,
        contextUser: UserInfo,
        outerParams: Record<string, string>,
        cteEntries: CTEEntry[],
        dependencyGraph: Map<string, string[]>,
        inProgressSet: Set<string>,
        templateFlag: { value: boolean },
        depth: number,
        inlineDependencies?: QueryDependencySpec[]
    ): string {
        if (depth > MAX_COMPOSITION_DEPTH) {
            throw MarkClientSafeRefusal(new Error(
                `Query composition depth exceeds maximum of ${MAX_COMPOSITION_DEPTH}. ` +
                `This likely indicates an overly deep nesting chain.`
            ));
        }

        const tokens = this.ParseCompositionTokens(sql, platform);
        if (tokens.length === 0) return sql;

        let resolvedSQL = sql;

        for (const token of tokens) {
            const lookupResult = this.lookupQueryWithInline(token, inlineDependencies);
            const referencedQuery = lookupResult.Query;

            // Only validate governance (Reusable, IsApproved, permissions) for metadata-backed queries.
            // Inline dependencies are inherently authorized by the caller.
            if (!lookupResult.IsInline) {
                this.validateQueryComposable(referencedQuery, token, contextUser);
            }

            // Depth-first transitive UsesTemplate check — short-circuit once true
            if (!templateFlag.value && referencedQuery.UsesTemplate) {
                templateFlag.value = true;
            }

            // Cycle detection
            if (inProgressSet.has(referencedQuery.ID)) {
                const cyclePath = [...inProgressSet, referencedQuery.ID].join(' → ');
                throw MarkClientSafeRefusal(new Error(
                    `Circular query dependency detected: ${cyclePath}. ` +
                    `Query "${referencedQuery.Name}" is already being resolved.`
                ));
            }

            // Resolve parameter values
            const resolvedParams = this.resolveParameters(token.Parameters, outerParams);

            // Build deduplication key
            const dedupeKey = this.buildDeduplicationKey(referencedQuery.ID, resolvedParams);

            // Check if we already have this exact CTE
            const existingCTE = cteEntries.find(e => e.DeduplicationKey === dedupeKey);
            if (existingCTE) {
                resolvedSQL = this.replaceToken(resolvedSQL, token.FullToken, existingCTE.CTEName, platform);
                continue;
            }

            // Get platform-specific SQL for the referenced query.
            // Strip SQL comments immediately — they serve no runtime purpose and
            // can contain {{ }} patterns that confuse substituteStaticParams,
            // Nunjucks, or ORDER BY detection. The pipeline also strips comments
            // from the outer query before Nunjucks, but dep SQL enters here
            // before it reaches the pipeline's comment-stripping step.
            const refSQL = this.stripSQLComments(referencedQuery.GetPlatformSQL(platform));

            // Substitute static parameter values directly into the referenced query's SQL
            const paramSubstitutedSQL = this.substituteStaticParams(refSQL, resolvedParams);

            // Track in-progress for cycle detection
            inProgressSet.add(referencedQuery.ID);

            // For inline deps, pass their nested dependencies into the recursive call.
            // For metadata deps, pass the parent's inline deps so sibling references work.
            const nestedInlineDeps = lookupResult.IsInline
                ? lookupResult.NestedDependencies
                : inlineDependencies;

            // Recursively resolve any nested composition tokens in the referenced query
            const nestedResolvedSQL = this.resolveTokensRecursive(
                paramSubstitutedSQL,
                platform,
                contextUser,
                resolvedParams,
                cteEntries,
                dependencyGraph,
                inProgressSet,
                templateFlag,
                depth + 1,
                nestedInlineDeps
            );

            inProgressSet.delete(referencedQuery.ID);

            // Track dependency
            const parentDeps = dependencyGraph.get('__current__') || [];
            if (!parentDeps.some(id => UUIDsEqual(id, referencedQuery.ID))) {
                parentDeps.push(referencedQuery.ID);
                dependencyGraph.set('__current__', parentDeps);
            }

            // Generate CTE name (platform-aware: brackets for SQL Server, double quotes for PG)
            const cteName = this.generateCTEName(referencedQuery, resolvedParams, platform);

            const cteEntry: CTEEntry = {
                DeduplicationKey: dedupeKey,
                CTEName: cteName,
                SQL: nestedResolvedSQL,
                Info: {
                    QueryID: referencedQuery.ID,
                    QueryName: referencedQuery.Name,
                    CategoryPath: token.FullPath,
                    CTEName: cteName,
                    OriginalSQL: refSQL,
                    ResolvedSQL: nestedResolvedSQL,
                    Parameters: resolvedParams
                }
            };

            cteEntries.push(cteEntry);
            resolvedSQL = this.replaceToken(resolvedSQL, token.FullToken, cteName, platform);
        }

        return resolvedSQL;
    }

    // parseTokenContent and splitParams removed — composition token parsing
    // is now handled by MJLexer via SQLParser.ExtractCompositionRefs()

    /**
     * Looks up a query by category path + name, checking inline dependencies first,
     * then falling back to the metadata provider.
     *
     * For inline dependencies, creates a synthetic QueryInfo with the SQL and flags set
     * appropriately. Inline queries skip governance validation (Reusable, IsApproved, etc.)
     * since they are inherently authorized by the caller.
     */
    private lookupQueryWithInline(
        token: ParsedCompositionToken,
        inlineDependencies?: QueryDependencySpec[]
    ): QueryLookupResult {
        // Check inline dependencies first
        if (inlineDependencies && inlineDependencies.length > 0) {
            const inlineMatch = this.findInlineDependency(token, inlineDependencies);
            if (inlineMatch) {
                const syntheticQuery = this.buildSyntheticQuery(inlineMatch);
                return {
                    Query: syntheticQuery,
                    IsInline: true,
                    NestedDependencies: inlineMatch.Dependencies,
                };
            }
        }

        // Fall back to metadata provider
        return {
            Query: this.lookupQueryFromMetadata(token),
            IsInline: false,
        };
    }

    /**
     * Finds a matching inline dependency spec for the given token.
     */
    private findInlineDependency(
        token: ParsedCompositionToken,
        inlineDependencies: QueryDependencySpec[]
    ): QueryDependencySpec | undefined {
        const queryName = token.QueryName.toLowerCase();

        // Try category path + name match first
        if (token.CategorySegments.length > 0) {
            const expectedPath = `/${token.CategorySegments.join('/')}/`;
            const match = inlineDependencies.find(d =>
                d.Name.toLowerCase() === queryName &&
                d.CategoryPath.toLowerCase() === expectedPath.toLowerCase()
            );
            if (match) return match;
        }

        // Fall back to name-only match
        return inlineDependencies.find(d => d.Name.toLowerCase() === queryName);
    }

    /**
     * Builds a synthetic IComposableQuery from an inline dependency spec.
     * Returns a plain object (not a BaseEntity) since we cannot construct
     * MJQueryEntityExtended directly. Inline queries skip governance
     * validation, so only the fields needed for composition resolution
     * (ID, Name, SQL, UsesTemplate, GetPlatformSQL) are meaningful.
     */
    private buildSyntheticQuery(dep: QueryDependencySpec): IComposableQuery {
        const sql = dep.SQL;
        return {
            // Use a deterministic synthetic ID based on name+path to support cycle detection and deduplication
            ID: `__inline__${dep.CategoryPath}${dep.Name}`.toLowerCase(),
            Name: dep.Name,
            SQL: sql,
            UsesTemplate: dep.UsesTemplate ?? false,
            Reusable: true,
            Status: 'Approved',
            get IsApproved(): boolean { return true; },
            UserCanRun(): { canRun: boolean; deniedEntities: string[] } { return { canRun: true, deniedEntities: [] }; },
            GetPlatformSQL(): string { return sql; },
        };
    }

    /**
     * Looks up a query by category path + name from QueryEngine.
     */
    private lookupQueryFromMetadata(token: ParsedCompositionToken): MJQueryEntityExtended {
        const allQueries = QueryEngine.Instance.Queries;
        const queryName = token.QueryName.toLowerCase();

        // If category segments provided, build expected category path.
        // MJQueryEntityExtended.CategoryPath uses slash-separated segments
        // without leading/trailing slashes (e.g. "Sales/Reports").
        if (token.CategorySegments.length > 0) {
            const expectedPath = token.CategorySegments.join('/');
            const match = allQueries.find(q =>
                q.Name.toLowerCase() === queryName &&
                q.CategoryPath.toLowerCase() === expectedPath.toLowerCase()
            );

            if (match) return match;
        }

        // Fall back to name-only match
        const matches = allQueries.filter(q => q.Name.toLowerCase() === queryName);

        if (matches.length === 0) {
            throw MarkClientSafeRefusal(new Error(
                `Referenced query not found: "${token.FullPath}". ` +
                `Ensure the query exists and the category path is correct.`
            ));
        }

        if (matches.length > 1) {
            throw MarkClientSafeRefusal(new Error(
                `Ambiguous query reference: "${token.FullPath}" matches ${matches.length} queries. ` +
                `Use the full category path to disambiguate.`
            ));
        }

        return matches[0];
    }

    /**
     * Validates that a referenced query is eligible for composition.
     */
    private validateQueryComposable(
        query: IComposableQuery,
        token: ParsedCompositionToken,
        contextUser: UserInfo
    ): void {
        if (!query.Reusable) {
            throw MarkClientSafeRefusal(new Error(
                `Query "${token.FullPath}" (${query.Name}) is not marked as Reusable. ` +
                `Set Reusable=true on the query to allow composition.`
            ));
        }

        if (!query.IsApproved) {
            throw MarkClientSafeRefusal(new Error(
                `Query "${token.FullPath}" (${query.Name}) is not Approved (status: ${query.Status}). ` +
                `Only Approved queries can be composed.`
            ));
        }

        const runResult = query.UserCanRun(contextUser);
        if (!runResult.canRun) {
            const deniedMsg = runResult.deniedEntities.length > 0
                ? ` Denied entities: ${runResult.deniedEntities.join(', ')}.`
                : '';
            throw MarkClientSafeRefusal(new Error(
                `User does not have permission to run referenced query "${token.FullPath}" (${query.Name}).${deniedMsg}`
            ));
        }
    }

    /**
     * Resolves parameter values for a composition reference.
     * Static values are used directly; pass-through values are looked up from outer params.
     */
    private resolveParameters(
        params: ParsedParameter[],
        outerParams: Record<string, string>
    ): Record<string, string> {
        const resolved: Record<string, string> = {};

        for (const param of params) {
            if (param.StaticValue !== null) {
                resolved[param.Name] = param.StaticValue;
            } else if (param.PassThroughName !== null) {
                // Pass-through: the value comes from the outer query's parameters
                // At composition time, we create a Nunjucks placeholder so that
                // the downstream Nunjucks processor can substitute the actual value
                resolved[param.Name] = `{{${param.PassThroughName}}}`;
            }
        }

        return resolved;
    }

    /**
     * Substitutes resolved parameter values into a query's SQL.
     * - Static values: replaces {{paramName}} with 'value'
     * - Pass-through values: renames {{paramName}} to {{outerParamName}} so
     *   the downstream Nunjucks processor can resolve it from the outer query's parameters.
     */
    /**
     * Substitutes resolved parameter values into a query's SQL using the SQLParser's
     * MJLexer-based template manipulation methods.
     *
     * - Pass-through values: renames the inner variable to the outer variable name,
     *   preserving any Nunjucks filter chain (e.g., `{{ lookbackDays | sqlNumber }}` → `{{ numDays | sqlNumber }}`)
     * - Static values: replaces the entire template expression (including filters) with a literal value
     */
    private substituteStaticParams(sql: string, params: Record<string, string>): string {
        let result = sql;

        for (const [name, value] of Object.entries(params)) {
            if (value.startsWith('{{') && value.endsWith('}}')) {
                // Pass-through: rename the inner variable, preserving filter chain
                const outerVarName = value.slice(2, -2).trim();
                result = SQLParser.RenameTemplateVariable(result, name, outerVarName);
            } else {
                // Static value: replace entire template expression with a SQL literal, and reads of
                // the variable in template tags with the same value as a template literal
                const isNumeric = /^-?\d+(\.\d+)?$/.test(value);
                const literal = isNumeric ? value : `'${value.replace(/'/g, "''")}'`;
                const tagLiteral = isNumeric ? value : JSON.stringify(value);
                result = SQLParser.SubstituteTemplateVariable(result, name, literal, tagLiteral);
            }
        }

        return result;
    }

    /**
     * Builds a deduplication key for a CTE based on query ID and sorted parameter values.
     */
    private buildDeduplicationKey(queryID: string, params: Record<string, string>): string {
        const sortedParams = Object.entries(params)
            .sort(([a], [b]) => a.localeCompare(b))
            .map(([k, v]) => `${k}=${v}`)
            .join('&');

        return `${queryID}|${sortedParams}`;
    }

    /**
     * Generates a SQL-safe CTE name from the query name + short hash for uniqueness.
     */
    private generateCTEName(query: IComposableQuery, params: Record<string, string>, platform: DatabasePlatform): string {
        // Sanitize query name: remove non-alphanumeric chars, replace spaces with underscores
        const sanitized = query.Name
            .replace(/[^a-zA-Z0-9_ ]/g, '')
            .replace(/\s+/g, '_')
            .substring(0, 50);

        // Create a short hash suffix from query ID + params for uniqueness
        const hashInput = query.ID + JSON.stringify(params);
        const hash = this.simpleHash(hashInput);

        const identifier = `__cte_${sanitized}_${hash}`;
        return this.getDialect(platform).QuoteIdentifier(identifier);
    }

    /**
     * Resolves a DatabasePlatform string to the corresponding SQLDialect instance.
     */
    private getDialect(platform: DatabasePlatform): SQLDialect {
        return GetDialect(platform);
    }

    /**
     * Simple string hash for generating short, deterministic suffixes.
     */
    private simpleHash(input: string): string {
        let hash = 0;
        for (let i = 0; i < input.length; i++) {
            const char = input.charCodeAt(i);
            hash = ((hash << 5) - hash) + char;
            hash = hash & hash; // Convert to 32bit integer
        }
        return Math.abs(hash).toString(36).substring(0, 6);
    }

    /**
     * Assembles CTE entries into a WITH clause prepended to the main SQL.
     *
     * Handles the case where a dependency query's SQL itself contains a WITH clause
     * (inner CTEs). SQL does not allow nested WITH clauses, so inner CTEs are "hoisted"
     * out as sibling CTE definitions preceding the dependency's own CTE.
     *
     * Cross-dep CTE name collisions: when two different dependencies each declare
     * an inner CTE with the same name (e.g. both declare `PoolNameBridge`), the
     * naive concatenation produces a duplicate CTE error from SQL Server. We
     * track allocated names across the entire WITH and rename colliding inner
     * CTEs (and rewrite intra-dep references to the renamed CTE) so the assembled
     * SQL is valid. See Skip-Brain Bug C in
     * `__tests__/skip-failure-regressions.test.ts` and `SKIP-QUERY-RENDERING-BUGS.md`.
     */
    private assembleCTEs(cteEntries: CTEEntry[], mainSQL: string, platform: DatabasePlatform): string {
        if (cteEntries.length === 0) return mainSQL;

        const dialect = this.getDialect(platform);
        const outer = SplitLeadingCTEs(mainSQL, dialect);

        // SymbolTable guarantees CTE name uniqueness at registration time.
        const symTable = new SymbolTable(dialect);

        // Seed the symbol table with every name the assembled WITH clause already holds, the
        // dependency CTEs and the outer query's own, so a dependency's inner CTE that shares one
        // of them is renamed instead of declared twice.
        for (const entry of cteEntries) {
            symTable.Seed(this.canonicalCTEName(entry.CTEName));
        }
        for (const definition of outer?.Definitions ?? []) {
            symTable.Seed(this.canonicalCTEName(definition.Name));
        }

        let recursive = outer?.Recursive ?? false;
        const cteDefinitions: string[] = [];
        const queryHints: string[] = [];
        for (const entry of cteEntries) {
            const { Body: statement, Hints } = this.splitQueryHints(this.withoutStatementSemicolons(entry.SQL, dialect), dialect);
            queryHints.push(...Hints);
            const strippedSQL = this.stripTrailingOrderBy(statement, dialect);
            const commentStrippedSQL = this.stripSQLComments(strippedSQL).trimStart();

            if (/^WITH\s/i.test(commentStrippedSQL)) {
                const { innerCTEDefinitions, mainSelect, isRecursive } = this.hoistInnerCTEs(commentStrippedSQL, dialect);
                recursive = recursive || isRecursive;

                // Use SymbolTable for deconfliction instead of raw Set
                const { definitions, rewrittenMainSelect } =
                    this.deconflictInnerCTEsViaSymbolTable(innerCTEDefinitions, mainSelect, symTable);

                cteDefinitions.push(...definitions);
                cteDefinitions.push(`${entry.CTEName} AS (\n${rewrittenMainSelect}\n)`);
            } else {
                cteDefinitions.push(`${entry.CTEName} AS (\n${strippedSQL}\n)`);
            }
        }

        if (!dialect.AllowsOrderByInCTE) {
            this.validateCTEBodies(cteDefinitions, cteEntries, dialect);
        }

        // One WITH clause: the composed CTEs first, then the outer query's own. When any CTE in it
        // refers to itself, the clause opens with the dialect's recursive form (`WITH RECURSIVE`
        // on PostgreSQL; plain `WITH` on SQL Server, which has no keyword).
        const withKeyword = recursive ? dialect.RecursiveCTESyntax() : 'WITH';
        const composed = outer
            ? `${withKeyword} ${[...cteDefinitions, ...outer.Definitions.map(d => d.Text)].join(',\n')}\n${outer.Main}`
            : `${withKeyword} ${cteDefinitions.join(',\n')}\n${mainSQL}`;
        return this.appendQueryHints(composed, queryHints, dialect);
    }

    /**
     * Takes a statement's trailing query-hint clause off ({@link SQLDialect.QueryHintKeyword},
     * `OPTION (…)` on SQL Server), returning the hints in it. A CTE body cannot carry query hints;
     * they belong to the statement the dependency is composed into. A dialect without a hint
     * clause leaves the statement as it is.
     */
    private splitQueryHints(statement: string, dialect: SQLDialect): { Body: string; Hints: string[] } {
        const list = this.findOptionList(statement, dialect);
        if (!list) return { Body: statement, Hints: [] };
        return { Body: statement.substring(0, list.OptionStart).trimEnd(), Hints: list.Hints };
    }

    /**
     * Adds query hints to a statement: into its own hint clause when it has one, otherwise as a
     * new clause (`OPTION (…)` on SQL Server) after its last token, ahead of any trailing
     * semicolon or comment. A hint already present, compared ignoring case and spacing, is not
     * added twice. Hints only come from a dialect with a hint clause, so one is always named.
     */
    private appendQueryHints(sql: string, hints: string[], dialect: SQLDialect): string {
        const keyword = dialect.QueryHintKeyword;
        if (hints.length === 0 || keyword === null) return sql;
        const list = this.findOptionList(sql, dialect);
        const merged = this.distinctHints([...(list?.Hints ?? []), ...hints]).join(', ');
        if (list) {
            return sql.substring(0, list.ListStart) + merged + sql.substring(list.ListEnd);
        }
        const tokens = SignificantTokens(LexSQL(sql, dialect));
        let last = tokens.length - 1;
        while (last > 0 && tokens[last].Kind === 'semicolon') last--;
        const at = tokens[last].End;
        return `${sql.substring(0, at)} ${keyword} (${merged})${sql.substring(at)}`;
    }

    /**
     * Finds a statement's top-level trailing query-hint clause (`OPTION (…)` on SQL Server): where
     * the keyword starts, where the list inside the parentheses starts and ends, and the hints in
     * it split at top-level commas. `null` when the dialect has no hint clause or there is none.
     */
    private findOptionList(sql: string, dialect: SQLDialect): { OptionStart: number; ListStart: number; ListEnd: number; Hints: string[] } | null {
        const keyword = dialect.QueryHintKeyword;
        if (keyword === null) return null;
        const shape = AnalyzePagingShape(sql, dialect);
        const tokens = SignificantTokens(LexSQL(sql, dialect)).filter(t => t.Start >= shape.TailStart);
        if (!IsKeyword(tokens[0], keyword.toUpperCase()) || tokens[1]?.Kind !== 'open') return null;
        const depth = tokens[1].Depth;
        const close = tokens.findIndex((t, i) => i > 1 && t.Kind === 'close' && t.Depth === depth);
        if (close === -1) return null;
        const hints: string[] = [];
        let hintStart = 2;
        for (let i = 2; i <= close; i++) {
            const endsHint = i === close || (tokens[i].Kind === 'comma' && tokens[i].Depth === depth + 1);
            if (!endsHint) continue;
            if (i > hintStart) hints.push(sql.substring(tokens[hintStart].Start, tokens[i - 1].End));
            hintStart = i + 1;
        }
        return { OptionStart: tokens[0].Start, ListStart: tokens[1].End, ListEnd: tokens[close].Start, Hints: hints };
    }

    /** Hints with repeats removed, comparing case- and spacing-insensitively; first spelling kept. */
    private distinctHints(hints: string[]): string[] {
        const seen = new Set<string>();
        return hints.filter(h => {
            const key = h.replace(/\s+/g, ' ').toUpperCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
    }

    /**
     * A dependency's statement without the semicolons before or after it (`;WITH …`, `… ;`),
     * which a CTE body cannot hold.
     */
    private withoutStatementSemicolons(sql: string, dialect: SQLDialect): string {
        const tokens = SignificantTokens(LexSQL(sql, dialect));
        const first = tokens.findIndex(t => t.Kind !== 'semicolon');
        if (first === -1) return sql;
        let last = tokens.length - 1;
        while (tokens[last].Kind === 'semicolon') last--;
        return sql.substring(tokens[first].Start, tokens[last].End);
    }

    /**
     * Validates that no CTE body still contains an illegal top-level ORDER BY
     * after stripping. Throws a diagnostic error with the dep name, category
     * path, and specific reason — replacing the cryptic SQL Server error
     * "The ORDER BY clause is invalid in views, inline functions...".
     */
    private validateCTEBodies(
        cteDefinitions: string[],
        cteEntries: CTEEntry[],
        dialect: SQLDialect
    ): void {
        for (const def of cteDefinitions) {
            // Extract the CTE body between the first "(" and the last ")"
            const bodyMatch = def.match(/^([^\s]+)\s+AS\s*\(\n?([\s\S]*?)\n?\)$/i);
            if (!bodyMatch) continue;

            const cteName = bodyMatch[1];
            const body = bodyMatch[2];
            const analysis = AnalyzeTopLevelOrderBy(body, dialect);

            if (analysis.Positions.length > 0 && !analysis.IsLegalInCTE) {
                const entry = cteEntries.find(e => e.CTEName === cteName);
                const depName = entry?.Info.QueryName ?? cteName;
                const categoryPath = entry?.Info.CategoryPath ?? '';
                const position = analysis.Positions[analysis.Positions.length - 1];

                throw MarkClientSafeRefusal(new Error(
                    `Composition error: dependency '${depName}'` +
                    (categoryPath ? ` (${categoryPath})` : '') +
                    ` has a trailing ORDER BY at position ${position} that could not be stripped. ` +
                    `SQL Server does not allow ORDER BY in CTEs without TOP, OFFSET, or FOR XML. ` +
                    `Either remove the ORDER BY from the dependency, or add TOP/OFFSET.`
                ));
            }
        }
    }

    /**
     * Strips the surrounding bracket / quote characters from a CTE name so we
     * can compare names case-insensitively across quoting styles. `[Foo]`,
     * `"Foo"`, and bare `Foo` all canonicalize to `Foo`.
     */
    private canonicalCTEName(rawName: string): string {
        return rawName.replace(/^[\["]|[\]"]$/g, '');
    }

    /**
     * Deconflicts inner CTE names using a SymbolTable for name allocation.
     * The SymbolTable guarantees uniqueness at registration time — name
     * collisions become impossible by construction.
     *
     * Reference rewriting uses word-boundary regex over raw SQL. It does
     * NOT skip string literals or comments — inner-CTE names are unlikely
     * to appear as quoted text or column aliases in practice.
     */
    private deconflictInnerCTEsViaSymbolTable(
        innerCTEDefinitions: string[],
        mainSelect: string,
        symTable: SymbolTable
    ): { definitions: string[]; rewrittenMainSelect: string } {
        const renames = new Map<string, string>();
        const finalDefinitionHeaders: { original: string; rewritten: string }[] = [];

        for (const def of innerCTEDefinitions) {
            const headerMatch = def.match(/^(\[[^\]]+\]|"[^"]+"|[A-Za-z_]\w*)(\s+AS\s*\()/i);
            if (!headerMatch) {
                finalDefinitionHeaders.push({ original: def, rewritten: def });
                continue;
            }

            const rawName = headerMatch[1];
            const canonical = this.canonicalCTEName(rawName);

            // SymbolTable.Register handles collision detection + suffix generation
            const actual = symTable.Register(canonical);

            if (actual !== canonical) {
                renames.set(canonical, actual);
                const rewrittenDef = actual + headerMatch[2] + def.substring(headerMatch[0].length);
                finalDefinitionHeaders.push({ original: def, rewritten: rewrittenDef });
            } else {
                finalDefinitionHeaders.push({ original: def, rewritten: def });
            }
        }

        if (renames.size === 0) {
            return { definitions: finalDefinitionHeaders.map(d => d.rewritten), rewrittenMainSelect: mainSelect };
        }

        const rewriteAll = (sql: string): string => {
            let result = sql;
            for (const [oldName, newName] of renames) {
                result = this.renameSQLIdentifier(result, oldName, newName);
            }
            return result;
        };

        const definitions = finalDefinitionHeaders.map(d => rewriteAll(d.rewritten));
        const rewrittenMainSelect = rewriteAll(mainSelect);
        return { definitions, rewrittenMainSelect };
    }

    /**
     * Replaces every reference to `oldName` (bare, [bracketed], or "quoted")
     * with bare `newName`. Case-insensitive. Word-boundary matched so
     * `MyAcronymBridge` is not affected by renaming `AcronymBridge`.
     *
     * Does not attempt to skip string literals or comments — see the note on
     * `deconflictInnerCTEsViaSymbolTable` for the trade-off rationale.
     */
    private renameSQLIdentifier(sql: string, oldName: string, newName: string): string {
        const escaped = oldName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Three forms: [Name], "Name", or bare Name (with word boundaries).
        const pattern = new RegExp(
            `\\[${escaped}\\]|"${escaped}"|\\b${escaped}\\b`,
            'gi'
        );
        // Function replacement, not a string. `newName` comes from
        // `SymbolTable.Register`, which returns the identifier verbatim (or
        // `name__N`) with no sanitisation — and both SQL Server bracketed and
        // PostgreSQL quoted identifiers may legally contain `$`. As a string
        // replacement, `$$`/`$&`/`` $` ``/`$'` in it were expanded rather than
        // inserted, splicing surrounding SQL into an identifier in executed SQL.
        // Escaping the search side above and stopping there is exactly the
        // half-applied defence issue #3171 was about.
        return sql.replace(pattern, () => newName);
    }

    /**
     * Extracts inner CTE definitions from SQL that starts with a WITH clause, and whether the
     * clause is `WITH RECURSIVE`.
     *
     * Splits by position ({@link SplitLeadingCTEs}) so each definition is kept as written; when
     * that cannot read the clause, falls back to {@link SQLParser.ExtractCTEs}.
     *
     * @param sql SQL starting with a WITH clause
     * @param dialect SQL dialect for AST parsing
     */
    private hoistInnerCTEs(sql: string, dialect: SQLDialect): { innerCTEDefinitions: string[]; mainSelect: string; isRecursive: boolean } {
        // Split by position, so each definition is kept exactly as written (no re-emission).
        const split = SplitLeadingCTEs(sql, dialect);
        if (split) {
            return {
                innerCTEDefinitions: split.Definitions.map(d => d.Text),
                mainSelect: split.Main,
                isRecursive: split.Recursive,
            };
        }

        const extraction = SQLParser.ExtractCTEs(sql, dialect);
        if (!extraction) {
            // Should not happen since caller already verified WITH prefix,
            // but handle gracefully by treating the whole SQL as the main select
            return { innerCTEDefinitions: [], mainSelect: sql, isRecursive: false };
        }

        return {
            innerCTEDefinitions: extraction.CTEDefinitions,
            mainSelect: extraction.MainStatement,
            isRecursive: false,
        };
    }

    /**
     * Strips a trailing ORDER BY clause from SQL that will be wrapped in a CTE.
     *
     * SQL Server disallows ORDER BY inside CTEs unless TOP, OFFSET, or FOR XML is present.
     * PostgreSQL allows ORDER BY in CTEs, so no stripping is needed there.
     *
     * Delegates to the shared `AnalyzeTopLevelOrderBy` utility (orderByAnalyzer.ts)
     * which implements a 2-tier strategy:
     *   Tier 1: AST parsing (with Nunjucks preprocessing if needed)
     *   Tier 2: MJLexer scanner with carried lexical state across token boundaries
     *
     * When both tiers fail to strip, falls back to OFFSET 0 ROWS injection as
     * a last resort (semantically neutral but makes ORDER BY legal in CTEs).
     */
    private stripTrailingOrderBy(sql: string, dialect: SQLDialect): string {
        if (!sql) return sql;

        const trimmed = sql.trimEnd();
        if (!/ORDER/i.test(trimmed)) return sql;
        if (dialect.AllowsOrderByInCTE) return sql;

        const analysis = AnalyzeTopLevelOrderBy(trimmed, dialect);

        // No top-level ORDER BY found — nothing to strip
        if (analysis.Positions.length === 0) return sql;

        // ORDER BY is legal in this CTE context (TOP/OFFSET/FOR XML)
        if (analysis.IsLegalInCTE) return sql;

        // Stripping succeeded — use the stripped SQL
        if (analysis.SqlWithoutOrderBy !== trimmed) return analysis.SqlWithoutOrderBy;

        // Last resort: OFFSET 0 ROWS injection
        return this.injectOffset0Rows(trimmed);
    }

    /**
     * Injects OFFSET 0 ROWS after the last top-level ORDER BY clause to make it
     * legal in a CTE without changing the result set.
     */
    private injectOffset0Rows(sql: string): string {
        const trimmed = sql.trimEnd();
        const withoutSemicolon = trimmed.replace(/;\s*$/, '');
        return `${withoutSemicolon} OFFSET 0 ROWS`;
    }

    /**
     * Strips SQL comments from the input string so that composition tokens
     * inside comments are not treated as real references.
     * Handles both single-line (-- ...) and multi-line block comments.
     * Preserves string literals (single-quoted) to avoid stripping inside them.
     */
    private stripSQLComments(sql: string): string {
        let result = '';
        let i = 0;

        while (i < sql.length) {
            // Single-quoted string literal — preserve as-is
            if (sql[i] === "'") {
                result += sql[i++];
                while (i < sql.length) {
                    if (sql[i] === "'" && i + 1 < sql.length && sql[i + 1] === "'") {
                        // Escaped quote inside string
                        result += "''";
                        i += 2;
                    } else if (sql[i] === "'") {
                        result += sql[i++];
                        break;
                    } else {
                        result += sql[i++];
                    }
                }
            }
            // Single-line comment: -- to end of line
            else if (sql[i] === '-' && i + 1 < sql.length && sql[i + 1] === '-') {
                // Skip to end of line
                while (i < sql.length && sql[i] !== '\n') {
                    i++;
                }
            }
            // Block comment: /* ... */
            else if (sql[i] === '/' && i + 1 < sql.length && sql[i + 1] === '*') {
                i += 2; // skip /*
                while (i < sql.length) {
                    if (sql[i] === '*' && i + 1 < sql.length && sql[i + 1] === '/') {
                        i += 2; // skip */
                        break;
                    }
                    i++;
                }
            }
            // Normal character
            else {
                result += sql[i++];
            }
        }

        return result;
    }

}
