import {
    EMPTY_RLS_SESSION_STAMP,
    GetInternalRLSSessionStampSkipMode,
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
    readonly RLSStampAttachment: RLSStampAttachment;
    readonly MaxRLSSessionValueLength: number | null;
    ClassifyStatementForRLSStamp(sql: string): RLSStatementClassification;
    BuildRLSSessionStampSQL(stamp: RLSSessionStamp, scope: RLSStampScope): RLSStampSQLParts;
    ResolveRLSSessionStamp(
        contextUser: UserInfo | null | undefined,
        callerLabel?: string
    ): RLSSessionStamp;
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
    /** Execution options (carries description and any internal Symbol skip mode). */
    readonly Options?: object & { description?: string };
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

/**
 * Generic same-batch RLS stamping template (SQL Server).
 *
 * Enforces all generic invariants:
 * - Zero overhead when `EnableRLSSessionStamping === false`.
 * - Skip modes can only narrow: skips prefixing ONLY when `skipMode === 'tx-control'` on a
 *   `tx-control` statement or `skipMode === 'ddl-or-non-tx'` on a `non-wrappable-ddl` statement.
 *   Any other skipped statement (e.g. `'clear-only'` or a non-DDL query) STILL wipes all 8 keys
 *   via `EMPTY_RLS_SESSION_STAMP`.
 * - Unskipped `non-wrappable-ddl` fails closed (throws).
 * - Enforces `MaxRLSSessionValueLength` once in the generic layer with user-identifying errors.
 */
export function PrepareSameBatchRLSStampForProvider(
    provider: IRLSStampableProvider,
    sql: string,
    contextUser: UserInfo | null | undefined,
    options?: object & { description?: string }
): SameBatchRLSStampResult {
    if (!provider.EnableRLSSessionStamping) {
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
        // Narrow-only rule: non-DDL / clear-only skips MUST still overwrite all 8 session keys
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
    const shouldStamp = provider.EnableRLSSessionStamping && skipMode === null;

    if (shouldStamp && params.Statements.some((s) => provider.ClassifyStatementForRLSStamp(s) === 'non-wrappable-ddl')) {
        throw new Error(
            'Cannot wrap a non-transactional DDL statement (e.g. VACUUM, CREATE/DROP INDEX CONCURRENTLY, ' +
            'CREATE/DROP DATABASE, ALTER SYSTEM, DISCARD) in a native RLS stamping transaction. ' +
            'Route maintenance callers through MarkInternalRLSSessionStampSkip(..., "ddl-or-non-tx").'
        );
    }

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
        }
        return params.RunWork(client);
    }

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

    // 3. Non-ambient transactional path (either stamping ON, ReadOnly, or both).
    const stamp = shouldStamp
        ? provider.ResolveRLSSessionStamp(params.ContextUser, params.Options?.description)
        : null;
    if (stamp && provider.MaxRLSSessionValueLength !== null) {
        ValidateRLSSessionStampLengths(stamp, provider.MaxRLSSessionValueLength);
    }
    const parts = stamp ? provider.BuildRLSSessionStampSQL(stamp, 'transaction-local') : null;
    if (stamp && !parts?.FoldedBeginAndStampSQL && (!parts?.StandaloneSQL || parts.StandaloneSQL.trim().length === 0)) {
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
