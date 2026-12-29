import {
    EMPTY_RLS_SESSION_STAMP,
    GetInternalRLSSessionStampSkipMode,
    IsLikelySQLWriteStatement,
    RLSSessionContext,
    ValidateRLSSessionStampLengths,
    type RLSSessionStamp,
    type RLSStampAttachment,
    type RLSStampScope,
    type RLSStampSQLParameter,
    type RLSStampSQLParts,
    type RLSStatementClassification,
    type RLSTransactionLocalClient,
    type UserInfo,
} from '@memberjunction/core';

/**
 * Minimal provider contract consumed by the generic RLS stamping template methods.
 * Concrete database providers implement ONLY the SQL-dialect hooks (`RLSStampAttachment`,
 * `MaxRLSSessionValueLength`, `ClassifyStatementForRLSStamp`, `BuildRLSSessionStampSQL`);
 * all identity resolution, skip narrowing, length validation, transaction wrapping, and
 * rollback/discard failure handling live in this generic layer.
 */
export interface IRLSStampableProvider {
    readonly EnableRLSSessionStamping: boolean;
    /**
     * When `EnableRLSSessionStamping` is `false` and loaded metadata contains at least one
     * entity with CodeGen-managed user-audit columns (`__mj_CreatedByUserID` / `__mj_UpdatedByUserID`),
     * arms lightweight write-path `mj.user_id` session stamping on mutations and write transactions
     * while leaving read paths at zero overhead.
     */
    readonly ShouldStampUserAuditOnWrites?: boolean;
    readonly RLSStampAttachment: RLSStampAttachment;
    readonly MaxRLSSessionValueLength: number | null;
    ClassifyStatementForRLSStamp(sql: string): RLSStatementClassification;
    BuildRLSSessionStampSQL(stamp: RLSSessionStamp, scope: RLSStampScope): RLSStampSQLParts;
    /**
     * Builds the lightweight single-key `mj.user_id` stamp SQL for write-path user-audit
     * stamping when full RLS session stamping is off.
     */
    BuildUserAuditSessionStampSQL?(userId: string | null, scope: RLSStampScope): RLSStampSQLParts;
    ResolveRLSSessionStamp(
        contextUser: UserInfo | null | undefined,
        callerLabel?: string
    ): RLSSessionStamp;
    /**
     * Resolves the normalized `mj.user_id` for lightweight write-path user-audit stamping
     * without triggering RLS-specific unstamped-statement telemetry or warnings.
     */
    ResolveUserAuditUserID?(contextUser: UserInfo | null | undefined): string | null;
}

/**
 * Output of {@link PrepareSameBatchRLSStampForProvider} for providers whose
 * `RLSStampAttachment === 'same-batch'` (such as SQL Server).
 */
export interface SameBatchRLSStampResult {
    readonly SQL: string;
    readonly Parameters: ReadonlyArray<RLSStampSQLParameter>;
    readonly Stamped: boolean;
}

/**
 * Parameters for {@link ExecuteWithTransactionLocalRLSStampForProvider}, used by providers
 * whose `RLSStampAttachment === 'transaction-local'` (such as PostgreSQL) across standalone
 * queries, `connectionSource` pools, `ExecuteSQLBatch`, ambient transactions, and `DescribeStatement`.
 */
export interface TransactionLocalRLSExecutionParams<
    T,
    TClient extends RLSTransactionLocalClient = RLSTransactionLocalClient
> {
    /** Raw SQL statement(s) to be executed (screened for non-wrappable DDL before wrapping). */
    readonly Statements: ReadonlyArray<string>;
    /** Explicit user context, if provided by the caller. */
    readonly ContextUser?: UserInfo | null;
    /** Execution options (carries description, isMutation, stampUserAudit, and any internal Symbol skip mode). */
    readonly Options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean };
    /** True when executing on an already-open caller ambient transaction. */
    readonly InAmbientTransaction: boolean;
    /** When true, opens `BEGIN READ ONLY` and finishes with `ROLLBACK` instead of `COMMIT`. */
    readonly ReadOnly?: boolean;
    /** Explicit override for whether success finishes with `COMMIT` (default: `!ReadOnly`). */
    readonly CommitOnSuccess?: boolean;
    /** Optional per-statement `SET LOCAL statement_timeout` in milliseconds. */
    readonly TimeoutMs?: number;
    /** Optional hook invoked inside the open transaction right after stamping and before `RunWork` (e.g. `SET LOCAL jit = off`). */
    readonly BeforeWorkInTransaction?: (client: TClient) => Promise<void>;
    /** Acquires the database client (ambient transaction client or freshly checked-out pool client). */
    readonly AcquireClient: () => Promise<TClient>;
    /** Releases the acquired client; `destroyOnError` is `true` when rollback failed and the connection must be discarded. */
    readonly ReleaseClient?: (client: TClient, destroyOnError: boolean) => Promise<void> | void;
    /** Executes the statement(s) against the acquired (and stamped) client. */
    readonly RunWork: (client: TClient) => Promise<T>;
}

function resolveUserAuditId(
    provider: IRLSStampableProvider,
    contextUser: UserInfo | null | undefined
): string | null {
    if (provider.ResolveUserAuditUserID) {
        return provider.ResolveUserAuditUserID(contextUser);
    }
    return RLSSessionContext.Instance.ResolveStampForExecution(contextUser, {
        allowAmbientFallback: true,
    }).UserID;
}

/**
 * Determines whether lightweight single-key `mj.user_id` session stamping should run for a SQL
 * execution when native RLS enforcement is `'off'`.
 *
 * - Returns `false` when full RLS stamping is active (full RLS already stamps `mj.user_id`) or when
 *   no loaded entity actively tracks user-audit columns (`ShouldStampUserAuditOnWrites === false`).
 * - Honors explicit per-statement `options.stampUserAudit`:
 *   - `false`: entity `Save`/`Delete` targeting an entity without user-audit columns — zero overhead.
 *   - `true`: entity `Save`/`Delete` targeting an audited entity — always stamps.
 * - When `options.stampUserAudit` is omitted (e.g. raw `ExecuteSQL`), stamps whenever
 *   `options.isMutation === true`, `inTransaction === true`, OR `IsLikelySQLWriteStatement(sql)` is
 *   `true` (so raw `UPDATE`/`INSERT`/`DELETE`/`MERGE`/`EXEC`/`CALL` calls with `contextUser`
 *   still receive `mj.user_id` even without an explicit `isMutation: true` flag, while pure
 *   `SELECT` reads pay zero overhead).
 */
export function ShouldApplyLightweightUserAuditStamp(
    provider: Pick<IRLSStampableProvider, 'EnableRLSSessionStamping' | 'ShouldStampUserAuditOnWrites'>,
    statements: string | readonly string[],
    options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
    inTransaction?: boolean
): boolean {
    if (provider.EnableRLSSessionStamping || !provider.ShouldStampUserAuditOnWrites) {
        return false;
    }
    if (options?.stampUserAudit === false) {
        return false;
    }
    if (options?.stampUserAudit === true) {
        return true;
    }
    if (options?.isMutation === true || inTransaction === true) {
        return true;
    }
    const list = typeof statements === 'string' ? [statements] : statements;
    return list.some((s) => IsLikelySQLWriteStatement(s));
}

function prepareLightweightUserAuditSameBatchStamp(
    provider: IRLSStampableProvider,
    sql: string,
    contextUser: UserInfo | null | undefined,
    options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
    inTransaction?: boolean
): SameBatchRLSStampResult {
    const skipMode = GetInternalRLSSessionStampSkipMode(options);
    const classification = provider.ClassifyStatementForRLSStamp(sql);
    if (
        classification === 'tx-control' ||
        classification === 'non-wrappable-ddl' ||
        skipMode === 'tx-control' ||
        skipMode === 'ddl-or-non-tx'
    ) {
        return { SQL: sql, Parameters: [], Stamped: false };
    }
    if (!provider.BuildUserAuditSessionStampSQL) {
        return { SQL: sql, Parameters: [], Stamped: false };
    }

    const userId = skipMode === 'clear-only' ? null : resolveUserAuditId(provider, contextUser);
    const scope: RLSStampScope = inTransaction ? 'transaction-local' : 'statement';
    const parts = provider.BuildUserAuditSessionStampSQL(userId, scope);
    if (!parts.PrefixSQL || parts.PrefixSQL.trim().length === 0) {
        return { SQL: sql, Parameters: [], Stamped: false };
    }
    // On SQL Server, SESSION_CONTEXT is session-scoped (not transaction-local). On standalone
    // statements (`scope === 'statement'`), the provider returns a TRY...CATCH + post-statement
    // SuffixSQL that clears mj.user_id back to NULL on both success and error. Inside an open
    // transaction (`inTransaction === true`), transaction teardown clears mj.user_id before the
    // connection returns to the pool.
    const suffix = userId !== null && !inTransaction && parts.SuffixSQL ? parts.SuffixSQL : '';
    return {
        SQL: `${parts.PrefixSQL}${sql}${suffix}`,
        Parameters: parts.Parameters ?? [],
        Stamped: true,
    };
}

/**
 * Generic same-batch RLS stamping template (SQL Server).
 *
 * Enforces all generic invariants:
 * - Zero overhead on reads when `EnableRLSSessionStamping === false`.
 * - Lightweight single-key `mj.user_id` stamping on writes when `EnableRLSSessionStamping === false`
 *   and `ShouldStampUserAuditOnWrites === true` (with explicit `NULL` clearing so pooled connections
 *   never leak prior user identity).
 * - Skip modes can only narrow when full RLS stamping is enabled: skips prefixing ONLY when
 *   `skipMode === 'tx-control'` on a `tx-control` statement or `skipMode === 'ddl-or-non-tx'` on a
 *   `non-wrappable-ddl` statement. Any other skipped statement STILL wipes all keys via
 *   `EMPTY_RLS_SESSION_STAMP`.
 * - Unskipped `non-wrappable-ddl` fails closed (throws) when full RLS stamping is enabled.
 * - Enforces `MaxRLSSessionValueLength` once in the generic layer with user-identifying errors.
 */
export function PrepareSameBatchRLSStampForProvider(
    provider: IRLSStampableProvider,
    sql: string,
    contextUser: UserInfo | null | undefined,
    options?: object & { description?: string; isMutation?: boolean; stampUserAudit?: boolean },
    inTransaction?: boolean
): SameBatchRLSStampResult {
    if (!provider.EnableRLSSessionStamping) {
        if (ShouldApplyLightweightUserAuditStamp(provider, sql, options, inTransaction)) {
            return prepareLightweightUserAuditSameBatchStamp(provider, sql, contextUser, options, inTransaction);
        }
        return { SQL: sql, Parameters: [], Stamped: false };
    }

    const skipMode = GetInternalRLSSessionStampSkipMode(options);
    const classification = provider.ClassifyStatementForRLSStamp(sql);

    if (skipMode !== null) {
        if (skipMode === 'tx-control' && classification === 'tx-control') {
            return { SQL: sql, Parameters: [], Stamped: false };
        }
        if (skipMode === 'ddl-or-non-tx' && classification === 'non-wrappable-ddl') {
            return { SQL: sql, Parameters: [], Stamped: false };
        }
        // Narrow-only rule: non-DDL / clear-only skips MUST still overwrite all 11 session keys
        // with fail-closed empty values so a pooled connection never inherits the prior borrower.
        const clearParts = provider.BuildRLSSessionStampSQL(EMPTY_RLS_SESSION_STAMP, 'statement');
        if (!clearParts.PrefixSQL || clearParts.PrefixSQL.trim().length === 0) {
            throw new Error(
                'Native RLS session stamping is enabled, but provider BuildRLSSessionStampSQL() returned empty PrefixSQL for clear-only stamp. Refusing to execute unstamped SQL.'
            );
        }
        return {
            SQL: `${clearParts.PrefixSQL}${sql}`,
            Parameters: clearParts.Parameters ?? [],
            Stamped: true,
        };
    }

    if (classification === 'non-wrappable-ddl') {
        throw new Error(
            'Cannot apply native RLS session stamping to a batch-first DDL or SHOWPLAN statement. ' +
            'Mark maintenance/DDL calls with internal MarkInternalRLSSessionStampSkip(..., "ddl-or-non-tx") ' +
            'rather than executing unstamped under a shared service pool.'
        );
    }

    const stamp = provider.ResolveRLSSessionStamp(contextUser, options?.description);
    if (provider.MaxRLSSessionValueLength !== null) {
        ValidateRLSSessionStampLengths(stamp, provider.MaxRLSSessionValueLength);
    }

    const parts = provider.BuildRLSSessionStampSQL(stamp, 'statement');
    if (!parts.PrefixSQL || parts.PrefixSQL.trim().length === 0) {
        throw new Error(
            'Native RLS session stamping is enabled, but provider BuildRLSSessionStampSQL() returned empty PrefixSQL. Refusing to execute unstamped SQL.'
        );
    }
    return {
        SQL: `${parts.PrefixSQL}${sql}`,
        Parameters: parts.Parameters ?? [],
        Stamped: true,
    };
}

/**
 * Resolves the stamp SQL parts to apply inside a transaction-local execution (either full RLS
 * stamping or lightweight write-path `mj.user_id` stamping when RLS is off).
 */
function resolveTransactionLocalStampParts(
    provider: IRLSStampableProvider,
    shouldStampRLS: boolean,
    shouldStampUserAudit: boolean,
    skipMode: ReturnType<typeof GetInternalRLSSessionStampSkipMode>,
    contextUser: UserInfo | null | undefined,
    description?: string
): RLSStampSQLParts | null {
    if (shouldStampRLS) {
        const stamp = provider.ResolveRLSSessionStamp(contextUser, description);
        if (provider.MaxRLSSessionValueLength !== null) {
            ValidateRLSSessionStampLengths(stamp, provider.MaxRLSSessionValueLength);
        }
        return provider.BuildRLSSessionStampSQL(stamp, 'transaction-local');
    }
    if (shouldStampUserAudit && provider.BuildUserAuditSessionStampSQL) {
        const userId = skipMode === 'clear-only' ? null : resolveUserAuditId(provider, contextUser);
        return provider.BuildUserAuditSessionStampSQL(userId, 'transaction-local');
    }
    return null;
}

/**
 * Generic transaction-local RLS stamping template (PostgreSQL).
 *
 * Owns the complete decision tree in ONE place:
 * - Screens statements for non-wrappable DDL (`VACUUM`, `CREATE INDEX CONCURRENTLY`, etc.).
 * - Ambient transaction path: stamps on the active transaction client without opening a nested `BEGIN`.
 * - Non-ambient path: acquires a client, opens a transaction (using folded 1-RTT `BEGIN + timeout + stamp`
 *   when `client.escapeLiteral` is available, or sequential `BEGIN` + `timeout` + parameterized stamp),
 *   runs `BeforeWorkInTransaction` and `RunWork`, commits (or rolls back for `ReadOnly`), and
 *   **always rolls back (or discards the client via `destroyOnError = true` if rollback fails)**
 *   on ANY failure — including a mid-message failure inside the folded `BEGIN; set_config` statement.
 */
export async function ExecuteWithTransactionLocalRLSStampForProvider<
    T,
    TClient extends RLSTransactionLocalClient = RLSTransactionLocalClient
>(
    provider: IRLSStampableProvider,
    params: TransactionLocalRLSExecutionParams<T, TClient>
): Promise<T> {
    const skipMode = GetInternalRLSSessionStampSkipMode(params.Options);
    const shouldStampRLS = provider.EnableRLSSessionStamping && skipMode === null;
    const hasNonWrappableDDL = params.Statements.some((s) => provider.ClassifyStatementForRLSStamp(s) === 'non-wrappable-ddl');

    if (shouldStampRLS && hasNonWrappableDDL) {
        throw new Error(
            'Cannot wrap a non-transactional DDL statement (e.g. VACUUM, CREATE/DROP INDEX CONCURRENTLY, ' +
            'CREATE/DROP DATABASE, ALTER SYSTEM, DISCARD) in a native RLS stamping transaction. ' +
            'Route maintenance callers through MarkInternalRLSSessionStampSkip(..., "ddl-or-non-tx").'
        );
    }

    const shouldStampUserAudit =
        !params.ReadOnly &&
        !hasNonWrappableDDL &&
        (skipMode === null || skipMode === 'clear-only') &&
        ShouldApplyLightweightUserAuditStamp(provider, params.Statements, params.Options, params.InAmbientTransaction);

    // 1. Caller already owns an open ambient transaction: stamp on that client (no nested BEGIN/COMMIT).
    if (params.InAmbientTransaction) {
        const client = await params.AcquireClient();
        if (provider.EnableRLSSessionStamping) {
            if (skipMode === null) {
                const stamp = provider.ResolveRLSSessionStamp(params.ContextUser, params.Options?.description);
                if (provider.MaxRLSSessionValueLength !== null) {
                    ValidateRLSSessionStampLengths(stamp, provider.MaxRLSSessionValueLength);
                }
                const parts = provider.BuildRLSSessionStampSQL(stamp, 'transaction-local');
                if (!parts.StandaloneSQL || parts.StandaloneSQL.trim().length === 0) {
                    throw new Error(
                        'Native RLS session stamping is enabled, but provider BuildRLSSessionStampSQL() returned empty StandaloneSQL in ambient transaction. Refusing to execute unstamped SQL.'
                    );
                }
                await client.query(parts.StandaloneSQL, [...(parts.StandaloneParams ?? [])]);
            } else if (skipMode === 'clear-only') {
                const clearParts = provider.BuildRLSSessionStampSQL(EMPTY_RLS_SESSION_STAMP, 'transaction-local');
                if (!clearParts.StandaloneSQL || clearParts.StandaloneSQL.trim().length === 0) {
                    throw new Error(
                        'Native RLS session stamping is enabled, but provider BuildRLSSessionStampSQL() returned empty StandaloneSQL for clear-only stamp. Refusing to execute unstamped SQL.'
                    );
                }
                await client.query(clearParts.StandaloneSQL, [...(clearParts.StandaloneParams ?? [])]);
            }
        } else if (shouldStampUserAudit && provider.BuildUserAuditSessionStampSQL) {
            const userId = skipMode === 'clear-only' ? null : resolveUserAuditId(provider, params.ContextUser);
            const auditParts = provider.BuildUserAuditSessionStampSQL(userId, 'transaction-local');
            if (auditParts.StandaloneSQL && auditParts.StandaloneSQL.trim().length > 0) {
                await client.query(auditParts.StandaloneSQL, [...(auditParts.StandaloneParams ?? [])]);
            }
        }
        return params.RunWork(client);
    }

    const shouldStamp = shouldStampRLS || shouldStampUserAudit;

    // 2. Non-ambient path with stamping OFF (or skipped) and no ReadOnly transaction wrapper required.
    if (!shouldStamp && !params.ReadOnly) {
        const client = await params.AcquireClient();
        try {
            if (params.BeforeWorkInTransaction) {
                await params.BeforeWorkInTransaction(client);
            }
            return await params.RunWork(client);
        } finally {
            if (params.ReleaseClient) {
                await params.ReleaseClient(client, false);
            }
        }
    }

    // 3. Non-ambient transactional path (either full RLS stamping, lightweight user-audit write stamping, ReadOnly, or combined).
    const parts = resolveTransactionLocalStampParts(
        provider,
        shouldStampRLS,
        shouldStampUserAudit,
        skipMode,
        params.ContextUser,
        params.Options?.description
    );
    if (shouldStampRLS && !parts?.FoldedBeginAndStampSQL && (!parts?.StandaloneSQL || parts.StandaloneSQL.trim().length === 0)) {
        throw new Error(
            'Native RLS session stamping is enabled, but provider BuildRLSSessionStampSQL() returned neither FoldedBeginAndStampSQL nor StandaloneSQL. Refusing to execute unstamped SQL.'
        );
    }

    const client = await params.AcquireClient();
    let txOpen = false;
    let destroyClient = false;
    try {
        if (parts?.FoldedBeginAndStampSQL && typeof client.escapeLiteral === 'function') {
            // Mark txOpen BEFORE awaiting the folded message: BEGIN; SET LOCAL ...; SELECT set_config(...)
            // executes as a single simple-protocol message, so a failure after BEGIN leaves an open,
            // aborted transaction on the connection that MUST be rolled back (or discarded) in catch.
            const foldedSQL = parts.FoldedBeginAndStampSQL(client.escapeLiteral.bind(client), {
                ReadOnly: params.ReadOnly,
                TimeoutMs: params.TimeoutMs,
            });
            txOpen = true;
            await client.query(foldedSQL);
        } else {
            await client.query(params.ReadOnly ? 'BEGIN READ ONLY' : 'BEGIN');
            txOpen = true;
            if (params.TimeoutMs !== undefined && Number.isFinite(params.TimeoutMs)) {
                await client.query(`SET LOCAL statement_timeout = ${Math.floor(params.TimeoutMs)}`);
            }
            if (parts?.StandaloneSQL) {
                await client.query(parts.StandaloneSQL, [...(parts.StandaloneParams ?? [])]);
            }
        }

        if (params.BeforeWorkInTransaction) {
            await params.BeforeWorkInTransaction(client);
        }

        const result = await params.RunWork(client);
        const shouldCommit = params.CommitOnSuccess ?? !params.ReadOnly;
        await client.query(shouldCommit ? 'COMMIT' : 'ROLLBACK');
        txOpen = false;
        return result;
    } catch (err) {
        if (txOpen) {
            await client.query('ROLLBACK').catch(() => {
                destroyClient = true;
            });
        }
        throw err;
    } finally {
        if (params.ReleaseClient) {
            await params.ReleaseClient(client, destroyClient);
        }
    }
}
