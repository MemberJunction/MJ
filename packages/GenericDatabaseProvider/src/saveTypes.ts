/**
 * Save-grammar types — consumed by the dialect-driven save pipeline in
 * `GenericDatabaseProvider.GenerateSaveSQL` and implemented by provider
 * subclasses (`SQLServerDataProvider`, `PostgreSQLDataProvider`).
 *
 * See `plans/sp-save-builder-generic-layer-refactor.md` (rev 4) for the
 * architecture rationale. Short version: save-call composition is
 * provider-specific behavior, so the abstract hooks + types live on the
 * generic-database-provider layer (where `EntityFieldInfo` is in scope)
 * rather than on `SQLDialect`.
 */

import type { EntitySaveReturnMode } from '@memberjunction/core';

/**
 * Result of a provider's `CoerceSaveFieldValue` per-field value transform.
 *
 * - `{ kind: 'use', value }` — bind the (possibly transformed) value.
 * - `{ kind: 'skip' }` — omit the field from the save call entirely, so the
 *   SP body's default fires. Used when a `uniqueidentifier` PK-on-create
 *   carries a function-literal value like `"newid()"` and we want the DB
 *   default to supply the UUID instead of trying to insert the literal
 *   string.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type SaveCoercedValue =
    | { kind: 'use'; value: unknown }
    | { kind: 'skip' };

/**
 * Dialect-specific binding shape produced by `RenderSaveCallBinding`.
 * Treated as opaque by `GenerateSaveSQL` — the same provider's
 * `WrapSaveCallForResult` / `WrapSaveCallWithRecordChange` pattern-match
 * the variant they produced.
 *
 * Adding a new dialect (e.g. MySQL) adds a new variant here — touches this
 * file once, no provider-side changes elsewhere.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export type SaveCallBinding =
    /**
     * SQL Server: parameter values inlined as DECLARE/SET statements
     * (so SQL Server's per-save variable naming for batched saves works),
     * with an EXEC line that consumes the variables.
     */
    | {
          kind: 'mssql-declare-exec';
          /** `DECLARE @x_<suffix> type, @y_<suffix> type` — empty if no params. Suffix: GenericDatabaseProvider.allocateSaveCallSuffix. */
          preambleSQL: string;
          /** `SET @x_<suffix> = N'value'\nSET @y_<suffix> = 1` — empty if no params. SQL Server's executed form sets `@x$ = @p$0` (see its saveParameters.ts). */
          setSQL: string;
          /** Comma-joined `@CodeName=@x_<suffix>, ...` for the EXEC line. */
          callArgsSQL: string;
          /** Back-compat inline single-line `@CodeName=N'value', ...` form. */
          simpleParamsSQL: string;
          /** The per-save variable suffix (`_<hash>`), so wrappers can reference `@<CodeName><suffix>` variables. */
          suffix: string;
      }
    /**
     * PostgreSQL positional-arg shape: typed `$N` placeholders bound via
     * `values` at execution time.
     */
    | {
          kind: 'pg-positional';
          /** `p_name => $1, p_other => $2` for the call site. */
          callArgsSQL: string;
          /** Parameter values bound in `$N` order. */
          values: unknown[];
      }
    /**
     * PostgreSQL JSON-arg shape for wide entities — single `$1::jsonb` arg
     * with field values JSON-encoded. Used when the typed-arg shape would
     * exceed `ProcedureParamLimit`.
     */
    | {
          kind: 'pg-json-arg';
          /** Always `p_data => $1::jsonb`. */
          callArgsSQL: string;
          /** Single-element `[jsonString]`. */
          values: [string];
      };

/**
 * Final SQL + optional parameter array produced by `WrapSaveCallForResult`
 * and `WrapSaveCallWithRecordChange`. Returned by `GenericDatabaseProvider`
 * via `SaveSQLResult`.
 *
 * For SQL Server, `parameters` carries the statement's typed inputs (the
 * `SET @x = @p$n` references) and `literalSQL` the same statement with the
 * values written in; a transaction-group save carries only the literal form.
 * For PostgreSQL, `parameters` carries the positional or JSON-arg values that
 * bind to the `$N` placeholders.
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface SaveSQLFragment {
    sql: string;
    parameters?: unknown[];
    /** `sql` with its parameter values written in as literals (see `SaveSQLResult.literalSQL`). */
    literalSQL?: string;
}

/**
 * Resolved return-shape context computed by `GenericDatabaseProvider.ResolveSaveReturnContext`
 * and passed to dialect-specific save-wrapping hooks (`WrapSaveCallForResult`,
 * `ProjectSaveCallToDatestamps`, and `WrapSaveCallWithRecordChange`).
 *
 * Centralizes the `SaveReturnMode` decision logic and quoted column-list construction in
 * `GenericDatabaseProvider` so dialect subclasses only supply dialect-specific SQL grammar.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SaveReturnContext {
    /** The return mode compiled into the entity's generated SP/function (`EntityInfo.SaveReturnMode`). */
    spReturnMode: EntitySaveReturnMode;
    /** The effective return mode requested for this save call (`options?.SaveReturnMode ?? spReturnMode`). */
    effectiveReturnMode: EntitySaveReturnMode;
    /** True when the compiled SP/function already returns only PK + datestamps for this save kind (create vs update). */
    spReturnsDatestampsOnly: boolean;
    /**
     * True when runtime options requested datestamps-only on an entity whose compiled
     * SP/function returns the full row for this save kind.
     */
    needsDatestampProjection: boolean;
    /** Comma-separated, dialect-quoted column list for `EntityInfo.DatestampReturnFields` (built via `QuoteIdentifier`). */
    datestampSelectColumnsSQL: string;
    /**
     * Column list to select directly from the routine call when the dialect selects from the routine
     * (`datestampSelectColumnsSQL` when `needsDatestampProjection` is true, otherwise `'*'`).
     */
    routineSelectColumnsSQL: string;
    /**
     * Column list to select from an intermediate result capture table or CTE
     * (`datestampSelectColumnsSQL` when `effectiveReturnMode === 'datestamps_only'`, otherwise `'*'`).
     */
    finalSelectColumnsSQL: string;
}

// Re-export `RecordChangePayload` from `@memberjunction/core` for convenience.
// The canonical definition lives there alongside `BaseEntity` and
// `BuildRecordChangePayload` — we don't duplicate it.
export type { RecordChangePayload } from '@memberjunction/core';
