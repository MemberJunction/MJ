import { ComputeRLSSessionStampKey, Metadata, TransactionGroupBase, TransactionItem, TransactionResult, LogError, type RLSSessionStamp } from '@memberjunction/core';
import { DoomedTransactionError } from '@memberjunction/generic-database-provider';
import pg from 'pg';
import { PostgreSQLDataProvider } from './PostgreSQLDataProvider.js';
import { PGQueryParameterProcessor } from './queryParameterProcessor.js';
import { ApplyPostgreSQLSessionStamp, ApplyPostgreSQLUserAuditStamp } from './rlsSessionStamping.js';

/**
 * PostgreSQL implementation of the TransactionGroupBase.
 *
 * When created via {@link PostgreSQLDataProvider.CreateTransactionGroup}, participates directly in
 * the owning provider's transaction lifecycle (`BeginTransaction` / `CommitTransaction` /
 * `RollbackTransaction`), supporting nested savepoints, `TransactionAffinity`, `RunAfterCommit`,
 * and per-request provider isolation.
 */
export class PostgreSQLTransactionGroup extends TransactionGroupBase {
    private readonly _provider?: PostgreSQLDataProvider;
    private _activeClient: pg.PoolClient | null = null;
    private _activeProvider: PostgreSQLDataProvider | null = null;
    private _managedByProvider = false;
    private _groupTxOpen = false;

    public constructor(provider?: PostgreSQLDataProvider) {
        super();
        this._provider = provider;
    }

    private resolveProvider(items: TransactionItem[]): PostgreSQLDataProvider {
        if (this._provider) {
            return this._provider;
        }
        const entityProvider = items[0]?.BaseEntity?.ProviderToUse as PostgreSQLDataProvider | undefined;
        if (
            entityProvider &&
            typeof entityProvider.BeginTransaction === 'function' &&
            typeof entityProvider.ProcessEntityRows === 'function'
        ) {
            return entityProvider;
        }
        return Metadata.Provider as PostgreSQLDataProvider; // global-provider-ok: legacy 0-arg fallback when no owning provider was supplied
    }

    private hasProviderTransactionLifecycle(provider: PostgreSQLDataProvider | null | undefined): provider is PostgreSQLDataProvider {
        return Boolean(
            provider &&
            typeof provider.BeginTransaction === 'function' &&
            typeof provider.CommitTransaction === 'function' &&
            typeof provider.RollbackTransaction === 'function'
        );
    }

    protected override BeginGroupTransaction(): Promise<void> {
        const items = this.PendingTransactions;
        if (items.length === 0) {
            return Promise.resolve();
        }
        const pgProvider = this.resolveProvider(items);
        this._activeProvider = pgProvider;
        if (this.hasProviderTransactionLifecycle(pgProvider)) {
            this._managedByProvider = true;
            // Synchronous call in prefix so TransactionAffinity.Claim() binds Submit()'s async scope
            return pgProvider.BeginTransaction().then(() => {
                const client = pgProvider.ActiveTransactionClient;
                if (!client) {
                    throw new Error('PostgreSQLTransactionGroup: provider.BeginTransaction() completed without an active transaction client');
                }
                this._activeClient = client;
                this._groupTxOpen = true;
            });
        }

        // Legacy standalone fallback (e.g. unit tests constructing PostgreSQLTransactionGroup() with a stub provider)
        this._managedByProvider = false;
        const pool: pg.Pool = items[0].ExtraData.dataSource;
        return pool.connect().then(async (client) => {
            try {
                await client.query('BEGIN');
                this._activeClient = client;
                this._groupTxOpen = true;
            } catch (e) {
                try {
                    client.release();
                } catch {
                    // swallow release failure while surfacing BEGIN failure
                }
                throw e;
            }
        });
    }

    protected override async CommitGroupTransaction(): Promise<void> {
        if (!this._groupTxOpen) {
            return;
        }
        this._groupTxOpen = false;
        const client = this._activeClient;
        const provider = this._activeProvider;
        this._activeClient = null;
        this._activeProvider = null;
        if (this._managedByProvider && provider) {
            await provider.CommitTransaction();
        } else if (client) {
            let result: pg.QueryResult | undefined;
            try {
                result = await client.query('COMMIT');
            } catch (commitError) {
                const rollbackError = await this.safeRollback(client);
                try {
                    this.releaseStandaloneClient(client, rollbackError);
                } catch {
                    // preserve the primary commit error
                }
                throw commitError;
            }
            client.release();
            if (result?.command === 'ROLLBACK') {
                throw new DoomedTransactionError(
                    'PostgreSQL rolled the transaction back instead of committing it: an earlier statement in it failed, so none of its writes persisted',
                );
            }
        }
    }

    protected override async RollbackGroupTransaction(): Promise<void> {
        if (!this._groupTxOpen) {
            return;
        }
        this._groupTxOpen = false;
        const client = this._activeClient;
        const provider = this._activeProvider;
        this._activeClient = null;
        this._activeProvider = null;
        if (this._managedByProvider && provider) {
            try {
                await provider.RollbackTransaction();
            } catch (rollbackError) {
                LogError(`Failed to rollback: ${rollbackError}`);
            }
        } else if (client) {
            const rollbackError = await this.safeRollback(client);
            this.releaseStandaloneClient(client, rollbackError);
        }
    }

    protected async HandleSubmit(): Promise<TransactionResult[]> {
        const returnResults: TransactionResult[] = [];
        const items = this.PendingTransactions;

        if (items.length === 0) {
            return returnResults;
        }

        const openedLocally = !this._groupTxOpen;
        if (openedLocally) {
            await this.BeginGroupTransaction();
        }

        const pgProvider = this._activeProvider ?? this.resolveProvider(items);
        const client = this._activeClient!;

        try {
            if (this.Variables.length > 0) {
                await this.executeWithVariables(items, client, pgProvider, returnResults);
            } else if (this.BatchedSubmit) {
                await this.executeBatched(items, client, pgProvider, returnResults);
            } else {
                await this.executeWithoutVariables(items, client, pgProvider, returnResults);
            }

            if (openedLocally) {
                await this.CommitGroupTransaction();
            }
        } catch (error) {
            await this.RollbackGroupTransaction();
            if (error instanceof Error) {
                throw error;
            }
            throw new Error(`Transaction failed: ${String(error)}. All changes have been rolled back.`);
        }

        return returnResults;
    }

    /**
     * Executes transaction items sequentially when there are variable dependencies between them.
     */
    private async executeWithVariables(
        items: TransactionItem[],
        client: pg.PoolClient,
        pgProvider: PostgreSQLDataProvider,
        returnResults: TransactionResult[]
    ): Promise<void> {
        for (const item of items) {
            let result: Record<string, unknown>[] | undefined;
            let bSuccess = false;
            try {
                const numValueSet = this.SetEntityValuesFromVariables(item.BaseEntity);
                if (numValueSet > 0 && item.OperationType !== 'Delete') {
                    // Values changed — regenerate the SQL instruction
                    const bCreate = item.OperationType === 'Create';
                    const newSqlResult = await pgProvider.GetSaveSQL(item.BaseEntity, bCreate, item.BaseEntity.ContextCurrentUser, client);
                    item.Instruction = newSqlResult.fullSQL;
                    if (newSqlResult.parameters) {
                        item.ExtraData.parameters = newSqlResult.parameters;
                    }
                }

                result = await this.executeItem(client, item, pgProvider);
                if (result && result.length > 0) {
                    this.SetVariableValuesFromEntity(item.BaseEntity, result[0]);
                }
                bSuccess = (result != null && result.length > 0);
            } catch (e) {
                returnResults.push(new TransactionResult(item, e, false));
                const errorMessage = e instanceof Error ? e.message : String(e);
                throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
            }
            returnResults.push(new TransactionResult(item, result && result.length > 0 ? result[0] : result, bSuccess));
        }
    }

    /**
     * Executes transaction items sequentially (no variable dependencies).
     */
    private async executeWithoutVariables(
        items: TransactionItem[],
        client: pg.PoolClient,
        pgProvider: PostgreSQLDataProvider,
        returnResults: TransactionResult[]
    ): Promise<void> {
        for (const item of items) {
            let result: Record<string, unknown>[] | undefined;
            let bSuccess = false;
            try {
                result = await this.executeItem(client, item, pgProvider);
                bSuccess = (result != null && result.length > 0);
            } catch (e) {
                returnResults.push(new TransactionResult(item, e, false));
                const errorMessage = e instanceof Error ? e.message : String(e);
                throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
            }
            returnResults.push(new TransactionResult(item, result && result.length > 0 ? result[0] : result, bSuccess));
        }
    }

    /**
     * ── Opt-in batched submit: ONE round trip for the whole group ───────────────────────────
     *
     * The sequential path costs one round trip per item; a 100-item group pays 100 wire hops
     * whose wall time is dominated by per-statement overhead, not SQL. Here the items travel
     * together as ONE multi-statement text (PostgreSQL's simple query protocol returns one
     * result per statement, in order), inside the same transaction, with per-item results
     * mapped back via sentinel SELECTs — a statement that returns no rows produces a result
     * with no rows, so sentinels keep the mapping exact rather than positional-by-luck.
     *
     * The extended protocol cannot carry $N parameters in multi-statement text, so parameter
     * values are inlined as SQL literals through the driver's own `escapeLiteral`. Only values
     * with an unambiguous literal form are inlined (string, finite number, boolean,
     * null/undefined, Date); if ANY item carries a value outside that set, the whole group
     * falls back to the sequential path — correctness first, batching second.
     */
    private async executeBatched(
        items: TransactionItem[],
        client: pg.PoolClient,
        pgProvider: PostgreSQLDataProvider,
        returnResults: TransactionResult[]
    ): Promise<void> {
        const SENTINEL = '__mj_batch_item';
        const escapeFn = (client as unknown as { escapeLiteral?: (v: string) => string }).escapeLiteral?.bind(client);
        if (!escapeFn) {
            // No driver-provided literal escaper on this client — never hand-roll one; run sequentially.
            await this.executeWithoutVariables(items, client, pgProvider, returnResults);
            return;
        }
        const literalFor = (value: unknown): string | undefined => {
            if (value === null || value === undefined) return 'NULL';
            switch (typeof value) {
                case 'number': return Number.isFinite(value) ? String(value) : undefined;
                case 'boolean': return value ? 'TRUE' : 'FALSE';
                case 'string': return escapeFn(value);
                default:
                    if (value instanceof Date) return escapeFn(value.toISOString());
                    // bytea parameter (a binary field): inline as PostgreSQL's hex bytea format.
                    if (value instanceof Uint8Array) {
                        return `${escapeFn('\\x' + Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('hex'))}::bytea`;
                    }
                    return undefined;
            }
        };

        const parts: string[] = [];
        for (let index = 0; index < items.length; index++) {
            const item = items[index];
            const rawParams = item.ExtraData?.parameters ?? item.Vars;
            const params = PGQueryParameterProcessor.ProcessParameters(rawParams) ?? [];
            let bail = false;
            let inlined = item.Instruction;
            if (params.length > 0) {
                inlined = inlined.replace(/\$(\d+)\b/g, (match, digits) => {
                    const position = Number(digits) - 1;
                    // An ABSENT parameter index is not a null value — it means the instruction
                    // references more placeholders than the generator supplied, i.e. the two
                    // disagree. Unreachable today (GenerateSaveSQL emits statement and parameters
                    // together), but batching is precisely the path where that disagreement would
                    // be SILENT: inlining it as NULL would write a null column instead of failing.
                    // Bail the whole group to the sequential path, where the driver raises it.
                    if (position < 0 || position >= params.length) {
                        bail = true;
                        return match;
                    }
                    const lit = literalFor(params[position]);
                    if (lit === undefined) {
                        bail = true;
                        return match;
                    }
                    return lit;
                });
            }
            if (bail) {
                await this.executeWithoutVariables(items, client, pgProvider, returnResults);
                return;
            }
            parts.push(`SELECT ${index} AS ${SENTINEL};`);
            parts.push(inlined.endsWith(';') ? inlined : `${inlined};`);
        }

        // When native RLS session stamping (or lightweight write-path user-audit stamping) is enabled,
        // verify every item in the batch resolves to the same identity; if items span multiple
        // identities, fall back to sequential execution so each item stamps its own exact identity.
        let batchStamp: RLSSessionStamp | undefined;
        let batchUserAuditUserID: string | null | undefined;
        const doesItemNeedUserAuditStamp = (item: TransactionItem): boolean =>
            item.BaseEntity?.EntityInfo?.HasUserAuditFields === true ||
            (item.OperationType === 'Delete' && item.BaseEntity?.EntityInfo?.CascadeDeletes === true);
        const hasAnyAuditedItem = items.some(doesItemNeedUserAuditStamp);
        if (pgProvider.EnableRLSSessionStamping) {
            let firstKey: string | null = null;
            for (const item of items) {
                const stamp = pgProvider.ResolveRLSSessionStamp(
                    item.BaseEntity?.ContextCurrentUser,
                    `TransactionGroup:${item.OperationType}:${item.BaseEntity?.EntityInfo?.Name ?? ''}`
                );
                const key = ComputeRLSSessionStampKey(stamp);
                if (firstKey === null) {
                    firstKey = key;
                    batchStamp = stamp;
                } else if (key !== firstKey) {
                    await this.executeWithoutVariables(items, client, pgProvider, returnResults);
                    return;
                }
            }
        } else if (pgProvider.ShouldStampUserAuditOnWrites && hasAnyAuditedItem) {
            let firstUserKey: string | null = null;
            for (const item of items) {
                if (!doesItemNeedUserAuditStamp(item)) {
                    continue;
                }
                const userId = pgProvider.ResolveUserAuditUserID(item.BaseEntity?.ContextCurrentUser);
                const key = userId ?? '__NULL__';
                if (firstUserKey === null) {
                    firstUserKey = key;
                    batchUserAuditUserID = userId;
                } else if (key !== firstUserKey) {
                    await this.executeWithoutVariables(items, client, pgProvider, returnResults);
                    return;
                }
            }
        }

        let rawResults: pg.QueryResult[];
        try {
            if (pgProvider.EnableRLSSessionStamping && batchStamp) {
                await ApplyPostgreSQLSessionStamp(client, batchStamp, true);
            } else if (!pgProvider.EnableRLSSessionStamping && pgProvider.ShouldStampUserAuditOnWrites && hasAnyAuditedItem) {
                await ApplyPostgreSQLUserAuditStamp(client, batchUserAuditUserID ?? null, true);
            }
            const combined = await client.query(parts.join('\n'));
            rawResults = Array.isArray(combined) ? combined : [combined];
        } catch (e) {
            // One text to the server, so a failure fails all of it — the same outcome the
            // sequential path produces, which also rolls back on the first error. Per-item
            // attribution for the failing row is the caller's degradation path.
            for (const item of items) {
                returnResults.push(new TransactionResult(item, e, false));
            }
            const errorMessage = e instanceof Error ? e.message : String(e);
            throw new Error(`Transaction rolled back due to operation failure: ${errorMessage}`);
        }

        const perItem: (Record<string, unknown>[] | undefined)[] = new Array(items.length).fill(undefined);
        let current = -1;
        for (const rs of rawResults) {
            const rows = (rs?.rows ?? []) as Record<string, unknown>[];
            const first = rows[0];
            if (first !== undefined && Object.prototype.hasOwnProperty.call(first, SENTINEL)) {
                const idx = Number(first[SENTINEL]);
                if (Number.isFinite(idx)) {
                    current = idx;
                }
                continue;
            }
            // OWNERSHIP RULE: an item owns the first NON-EMPTY result after its sentinel. The
            // pg driver reports a command that returned nothing as a result with zero rows, so
            // skipping empties keeps a statement's own "no rows" from being mistaken for its
            // result set while still refusing to adopt the NEXT item's rows (the sentinel walk
            // has already moved `current` by then). The SQL Server sibling takes the first
            // recordset unconditionally — documented there for the same reason. Neither is
            // reachable with generated CRUD procedures; both are stated so the two
            // implementations cannot drift apart unnoticed.
            if (current >= 0 && current < items.length && perItem[current] === undefined && rows.length > 0) {
                perItem[current] = rows;
            }
        }
        for (let i = 0; i < items.length; i++) {
            const rows = perItem[i] ? await this.postProcessRows(perItem[i]!, items[i], pgProvider) : perItem[i];
            const ok = rows != null && rows.length > 0;
            returnResults.push(new TransactionResult(items[i], ok ? rows![0] : rows, ok));
        }
    }

    /**
     * Executes a single transaction item against the given client connection.
     */
    private async executeItem(client: pg.PoolClient, item: TransactionItem, pgProvider: PostgreSQLDataProvider): Promise<Record<string, unknown>[]> {
        // The parameters come from GenerateSaveSQL/GenerateDeleteSQL as an array of values
        // for $1, $2, ... placeholders. They may be stored in ExtraData.parameters (set during
        // transaction creation) or in Vars (set by AddTransaction in the base class).
        const rawParams = item.ExtraData?.parameters ?? item.Vars;
        const params = PGQueryParameterProcessor.ProcessParameters(rawParams);
        const description = `TransactionGroup:${item.OperationType}:${item.BaseEntity?.EntityInfo?.Name ?? ''}`;

        if (pgProvider.EnableRLSSessionStamping) {
            const stamp = pgProvider.ResolveRLSSessionStamp(item.BaseEntity?.ContextCurrentUser, description);
            await ApplyPostgreSQLSessionStamp(client, stamp, true);
        } else if (
            pgProvider.ShouldStampUserAuditOnWrites &&
            (item.BaseEntity?.EntityInfo?.HasUserAuditFields === true ||
                (item.OperationType === 'Delete' && item.BaseEntity?.EntityInfo?.CascadeDeletes === true))
        ) {
            const userId = pgProvider.ResolveUserAuditUserID(item.BaseEntity?.ContextCurrentUser);
            await ApplyPostgreSQLUserAuditStamp(client, userId, true);
        }

        const rows =
            typeof pgProvider.ExecuteObservedQuery === 'function'
                ? await pgProvider.ExecuteObservedQuery<Record<string, unknown>>(
                      client,
                      item.Instruction,
                      params,
                      {
                          description,
                          isMutation: true,
                      },
                      item.BaseEntity?.ContextCurrentUser,
                  )
                : (await client.query<Record<string, unknown>>(item.Instruction, params)).rows;
        return this.postProcessRows(rows, item, pgProvider);
    }

    /**
     * Runs a saved record's returned row through the provider's row post-processing, as every
     * other read path does: binary columns become base64, datetimes are adjusted and encrypted
     * fields decrypted. Without it, a record saved in a transaction group would hydrate with a raw
     * Buffer or an encrypted value. Deletes return no entity row and are left alone.
     */
    private async postProcessRows(
        rows: Record<string, unknown>[] | null | undefined,
        item: TransactionItem,
        pgProvider: PostgreSQLDataProvider,
    ): Promise<Record<string, unknown>[]> {
        if (!rows || rows.length === 0 || item.OperationType === 'Delete' || !item.BaseEntity) return rows ?? [];
        return this.providerFor(item, pgProvider).ProcessEntityRows(rows, item.BaseEntity.EntityInfo, item.BaseEntity.ContextCurrentUser);
    }

    /**
     * The provider that owns an item's entity — the connection, metadata and encryption context its
     * rows belong to — falling back to the group's provider when the entity's is not a PostgreSQL one.
     */
    private providerFor(item: TransactionItem, fallback: PostgreSQLDataProvider): PostgreSQLDataProvider {
        const own = item.BaseEntity?.ProviderToUse;
        return own instanceof PostgreSQLDataProvider ? own : fallback;
    }

    /**
     * Releases a standalone PoolClient back to the pool, destroying it when a rollback error occurred.
     */
    private releaseStandaloneClient(client: pg.PoolClient, rollbackError: unknown): void {
        if (rollbackError !== undefined) {
            client.release(rollbackError instanceof Error ? rollbackError : new Error(String(rollbackError)));
        } else {
            client.release();
        }
    }

    /**
     * Attempts a rollback and returns any error encountered instead of throwing.
     */
    private async safeRollback(client: pg.PoolClient): Promise<unknown> {
        try {
            await client.query('ROLLBACK');
            return undefined;
        } catch (rollbackError) {
            LogError(`Failed to rollback: ${rollbackError}`);
            return rollbackError;
        }
    }
}
