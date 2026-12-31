import { MarkClientSafeRefusal } from '@memberjunction/core';
import type { EntityInfo } from '@memberjunction/core';
import type { SQLDialect } from '@memberjunction/sql-dialect';
import {
    FindForbiddenFunctionCalls,
    FindForbiddenRLSObjectReferences,
    IsReadOnlyQuery,
    LexSQL,
    SignificantTokens,
    UNREADABLE_WITH_CLAUSE_REASON,
} from '@memberjunction/sql-parser';
import { ClientClauseScreen } from '../clientClauseScreen.js';

/**
 * The refusal {@link SafetyGate} throws: the SQL is not a single read query, or it calls a
 * forbidden function. A caller that renders SQL for another purpose (a save describing the query)
 * tells this refusal from any other render failure by its type ({@link IsQuerySafetyError}).
 */
export class QuerySafetyError extends Error {
    /**
     * Whether the SQL was refused because its structure could not be read (a WITH clause the
     * dialect's lexer cannot split), rather than because a write or a forbidden call was found.
     */
    public readonly Unreadable: boolean;

    constructor(message: string, unreadable = false) {
        super(message);
        this.name = 'QuerySafetyError';
        this.Unreadable = unreadable;
        MarkClientSafeRefusal(this);
    }
}

/**
 * Whether `error` is a {@link QuerySafetyError}. Matched by name as well as by class, so a refusal
 * thrown from a second loaded copy of this module is still recognised.
 */
export function IsQuerySafetyError(error: unknown): error is QuerySafetyError {
    return error instanceof QuerySafetyError || (error instanceof Error && error.name === 'QuerySafetyError');
}

/**
 * The safety stage every rendered statement passes before it can run, on every path (saved
 * queries, composed queries, ad hoc SQL, TestQuerySQL, specs, data contexts).
 *
 * It works from tokens, never from a complete parse, so a read query the structural parser cannot
 * fully read (T-SQL `JOIN … JOIN … ON … ON`, `(NOLOCK)`) still runs, and no parse failure can let a
 * write through:
 * - one statement (no stacked statements), starting with `SELECT` or `WITH`;
 * - every CTE a read, and the statement after the WITH clause a `SELECT`;
 * - no top-level `SELECT … INTO` (it creates a table);
 * - no call to a function the dialect lists in `CallerSQLForbiddenFunctions` (`OPENROWSET`,
 *   `pg_read_file`, `dblink`, …): they read what a check of the referenced tables cannot see.
 *
 * node-sql-parser plays no part. SQL with no statement at all (empty, only comments or semicolons)
 * runs nothing and passes, unless the caller asks for a statement (`refuseEmpty`, for SQL a caller
 * supplied).
 */
export class SafetyGate {
    /**
     * @param refuseEmpty - Whether SQL with no statement is refused too.
     * @throws QuerySafetyError saying why `sql` may not run.
     */
    static AssertSafeToExecute(
        sql: string,
        dialect: SQLDialect,
        refuseEmpty: boolean,
        options?: {
            readonly ProtectedBaseTables?: ReadonlySet<string>;
            readonly Entities?: readonly EntityInfo[];
            readonly AllowedRelations?: ReadonlySet<string>;
            /**
             * When `true` (used strictly for server-authored `Approved` saved queries and
             * `System`-user internal SQL), keeps `IsReadOnlyQuery`, `FindForbiddenFunctionCalls`,
             * and `FindForbiddenRLSObjectReferences` active while bypassing the entity-base-view-only
             * allow-list so reporting views (`vwAIUsageFacts`), `FOR JSON PATH` queries
             * (`GetConversationComplete`), and non-RLS locking queries remain functional under RLS.
             */
            readonly SkipRelationAllowList?: boolean;
        }
    ): void {
        if (!refuseEmpty && SafetyGate.IsEmpty(sql, dialect)) return;
        const check = IsReadOnlyQuery(sql, dialect);
        if (!check.IsReadOnly) {
            throw new QuerySafetyError(`RenderPipeline: only a single read query may be run here, and this SQL is not one: ${check.Reason}.`,
                check.Reason === UNREADABLE_WITH_CLAUSE_REASON);
        }
        const forbidden = FindForbiddenFunctionCalls(sql, dialect);
        if (forbidden.length > 0) {
            throw new QuerySafetyError(
                `RenderPipeline: a query may not call ${forbidden.join(', ')}. These functions run SQL ` +
                'given as a string, or read files or other databases, so what they read cannot be checked.',
            );
        }
        const forbiddenRLSObjects = FindForbiddenRLSObjectReferences(sql, dialect, options?.ProtectedBaseTables);
        if (forbiddenRLSObjects.length > 0) {
            throw new QuerySafetyError(
                `RenderPipeline: caller SQL may not reference ${forbiddenRLSObjects.join(', ')}. ` +
                'Unfiltered RLS wrapper views (*_Unfiltered) and RLS-protected base tables cannot be queried directly; query the entity base view instead.',
            );
        }
        // B2 allow-list parser screen: whenever RLS enforcement is active for any entity
        // (`ProtectedBaseTables.size > 0`), fail closed if entity metadata is missing, and parse
        // with the real SQL parser requiring every relation to be an entity BaseView, in-scope CTE,
        // safe argument-only TVF, or explicit allow-list entry — refusing anything unparsed or unknown.
        if (!options?.SkipRelationAllowList && options?.ProtectedBaseTables && options.ProtectedBaseTables.size > 0) {
            if (!options.Entities || options.Entities.length === 0) {
                throw new QuerySafetyError(
                    'RenderPipeline: entity metadata is required to allow-list caller SQL relations while RLS enforcement is active.',
                );
            }
            try {
                ClientClauseScreen.AssertStatementRelationsAllowListed(sql, options.Entities, dialect, {
                    ProtectedBaseTables: options.ProtectedBaseTables,
                    AllowedRelations: options.AllowedRelations,
                    Label: 'RenderPipeline',
                });
            } catch (err) {
                throw new QuerySafetyError(err instanceof Error ? err.message : String(err));
            }
        }
    }

    /** Whether `sql` holds no statement: nothing but whitespace, comments and semicolons. */
    static IsEmpty(sql: string, dialect: SQLDialect): boolean {
        return SignificantTokens(LexSQL(sql, dialect)).every(t => t.Kind === 'semicolon');
    }
}
