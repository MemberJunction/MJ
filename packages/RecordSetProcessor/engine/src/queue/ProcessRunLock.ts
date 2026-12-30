/**
 * @fileoverview Shared row-lock + provider-scoped mutex coordination for `MJ: Process Runs`
 * and atomic conditional SQL helpers for `MJ: Process Run Items`.
 *
 * Ensures control operations (`Pause`/`Cancel`/`Resume`), generic run resume/completion,
 * and queue lease/settlement/finalization serialize on the exact same lock both on real
 * SQL Server / PostgreSQL databases AND on in-memory test providers.
 *
 * @module @memberjunction/record-set-processor
 */

import {
    DatabaseProviderBase,
    type IMetadataProvider,
    RunInEntityTransaction,
    type UserInfo,
} from '@memberjunction/core';
import { MetadataProviderCapabilities } from '@memberjunction/record-set-processor-base';

/** Async FIFO mutex keyed by scope string. */
export class KeyedAsyncLock {
    private readonly tails = new Map<string, Promise<void>>();

    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const normalized = key.trim().toLowerCase();
        const prev = this.tails.get(normalized) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        const nextTail = prev.then(() => gate);
        this.tails.set(normalized, nextTail);

        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(normalized) === nextTail) {
                this.tails.delete(normalized);
            }
        }
    }
}

const providerLocks = new WeakMap<object, KeyedAsyncLock>();
const fallbackLock = new KeyedAsyncLock();

/** Returns a lock scoped to a specific provider instance so independent dispatchers/ops coordinate safely. */
export function GetProviderScopedLock(provider: IMetadataProvider | null | undefined): KeyedAsyncLock {
    if (provider && typeof provider === 'object') {
        let lock = providerLocks.get(provider);
        if (!lock) {
            lock = new KeyedAsyncLock();
            providerLocks.set(provider, lock);
        }
        return lock;
    }
    return fallbackLock;
}

/** Acquires a row-level database lock on `MJ: Process Runs` inside the active transaction. */
export async function LockProcessRunRow(
    processRunID: string,
    provider: IMetadataProvider,
    user: UserInfo,
): Promise<void> {
    if (!(provider instanceof DatabaseProviderBase)) {
        return;
    }
    const entity = provider.EntityByName('MJ: Process Runs');
    if (!entity) {
        throw new Error("Entity 'MJ: Process Runs' not found in metadata");
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const id = provider.QuoteIdentifier('ID');
    const where = `WHERE ${id} = ${provider.BuildParameterPlaceholder(0)}`;
    const sql = provider.PlatformKey === 'postgresql'
        ? `SELECT ${id} FROM ${table} ${where} FOR UPDATE`
        : `SELECT ${id} FROM ${table} WITH (UPDLOCK, ROWLOCK) ${where}`;
    await provider.ExecuteSQL<{ ID: string }>(sql, [processRunID], { description: 'Lock Process Run' }, user);
}

/**
 * Executes `fn` while holding BOTH:
 * 1. The provider-scoped in-process mutex for `processRunID` (serializes concurrent operations
 *    on the same provider including in-memory providers used in tests), AND
 * 2. A database transaction + row lock (`FOR UPDATE` / `WITH (UPDLOCK, ROWLOCK)`) on
 *    `MJ: Process Runs` when the provider is a `DatabaseProviderBase`.
 */
export async function RunWithProcessRunLock<T>(
    processRunID: string,
    provider: IMetadataProvider | null | undefined,
    user: UserInfo,
    fn: (txProvider: IMetadataProvider | null | undefined) => Promise<T>,
): Promise<T> {
    const lock = GetProviderScopedLock(provider);
    if (!provider) {
        return lock.Run(`process-run:${processRunID}`, () => fn(provider));
    }
    return lock.Run(`process-run:${processRunID}`, () =>
        MetadataProviderCapabilities.RunIsolated(provider, (unit) =>
            RunInEntityTransaction(unit && MetadataProviderCapabilities.IsTransactionalProvider(unit) ? unit : null, async () => {
                if (unit) {
                    await LockProcessRunRow(processRunID, unit, user);
                }
                return fn(unit);
            }),
        ),
    );
}

/**
 * Executes an atomic conditional SQL lease claim on `MJ: Process Run Items` when running against
 * a real SQL Server or PostgreSQL database. Returns `true` if and only if this worker claimed the row.
 */
export async function TryAtomicSqlLeaseClaim(params: {
    provider: DatabaseProviderBase;
    user: UserInfo;
    itemId: string;
    workerId: string;
    leaseToken: string;
    leaseExpiresAt: Date;
    fencedGeneration: number;
    reservedCostUSD: number;
    now: Date;
}): Promise<boolean> {
    const { provider, user } = params;
    const entity = provider.EntityByName('MJ: Process Run Items');
    if (!entity) {
        return false;
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const q = (col: string) => provider.QuoteIdentifier(col);
    const p = (idx: number) => provider.BuildParameterPlaceholder(idx);

    const isPg = provider.PlatformKey === 'postgresql';
    // H24: Reset StartedAt = NULL on lease claim so an unstarted reservation is durably distinguishable
    // from an attempt that actually entered Processor.ProcessRecord()!
    const sql = isPg
        ? `UPDATE ${table}
           SET ${q('Status')} = 'Leased',
               ${q('WorkerID')} = ${p(0)},
               ${q('LeaseToken')} = ${p(1)},
               ${q('LeaseExpiresAt')} = ${p(2)},
               ${q('FencedGeneration')} = ${p(3)},
               ${q('AttemptCount')} = COALESCE(${q('AttemptCount')}, 0) + 1,
               ${q('StartedAt')} = NULL,
               ${q('ReservedCostUSD')} = ${p(4)}
           WHERE ${q('ID')} = ${p(5)}
             AND (${q('Status')} = 'Queued' OR (${q('Status')} = 'Leased' AND ${q('LeaseExpiresAt')} <= ${p(6)}))
           RETURNING ${q('ID')}`
        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table}
           SET ${q('Status')} = 'Leased',
               ${q('WorkerID')} = ${p(0)},
               ${q('LeaseToken')} = ${p(1)},
               ${q('LeaseExpiresAt')} = ${p(2)},
               ${q('FencedGeneration')} = ${p(3)},
               ${q('AttemptCount')} = COALESCE(${q('AttemptCount')}, 0) + 1,
               ${q('StartedAt')} = NULL,
               ${q('ReservedCostUSD')} = ${p(4)}
           OUTPUT INSERTED.${q('ID')} INTO @out
           WHERE ${q('ID')} = ${p(5)}
             AND (${q('Status')} = 'Queued' OR (${q('Status')} = 'Leased' AND ${q('LeaseExpiresAt')} <= ${p(6)})); SELECT ID FROM @out`;

    const rows = await provider.ExecuteSQL<{ ID: string }>(
        sql,
        [
            params.workerId,
            params.leaseToken,
            params.leaseExpiresAt,
            params.fencedGeneration,
            params.reservedCostUSD,
            params.itemId,
            params.now,
        ],
        { description: 'Atomic ProcessRunItem lease claim' },
        user,
    );
    return Array.isArray(rows) && rows.length === 1;
}

/**
 * Executes an atomic conditional SQL settlement on `MJ: Process Run Items` requiring matching
 * `Status = 'Leased'`, `LeaseToken`, and `FencedGeneration`.
 */
export async function TryAtomicSqlMarkItemStarted(params: {
    provider: DatabaseProviderBase;
    user: UserInfo;
    itemId: string;
    leaseToken: string;
    fencedGeneration: number;
    startedAt: Date;
}): Promise<boolean> {
    const { provider, user } = params;
    const entity = provider.EntityByName('MJ: Process Run Items');
    if (!entity) {
        return false;
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const q = (col: string) => provider.QuoteIdentifier(col);
    const p = (idx: number) => provider.BuildParameterPlaceholder(idx);

    const isPg = provider.PlatformKey === 'postgresql';
    const sql = isPg
        ? `UPDATE ${table}
           SET ${q('StartedAt')} = ${p(0)}
           WHERE ${q('ID')} = ${p(1)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(2)}
             AND ${q('FencedGeneration')} = ${p(3)}
             AND ${q('StartedAt')} IS NULL
           RETURNING ${q('ID')}`
        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table}
           SET ${q('StartedAt')} = ${p(0)}
           OUTPUT INSERTED.${q('ID')} INTO @out
           WHERE ${q('ID')} = ${p(1)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(2)}
             AND ${q('FencedGeneration')} = ${p(3)}
             AND ${q('StartedAt')} IS NULL; SELECT ID FROM @out`;

    const rows = await provider.ExecuteSQL<{ ID: string }>(
        sql,
        [params.startedAt, params.itemId, params.leaseToken, params.fencedGeneration],
        { description: 'Atomic ProcessRunItem mark started' },
        user,
    );
    return Array.isArray(rows) && rows.length === 1;
}

export async function TryAtomicSqlLeaseSettle(params: {
    provider: DatabaseProviderBase;
    user: UserInfo;
    itemId: string;
    leaseToken: string;
    fencedGeneration: number;
    nextStatus: string;
    settledCostUSD: number;
    sourceHash: string | null;
    completedAt: Date;
    errorMessage: string | null;
    resultPayloadJSON?: string | null;
}): Promise<boolean> {
    const { provider, user } = params;
    const entity = provider.EntityByName('MJ: Process Run Items');
    if (!entity) {
        return false;
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const q = (col: string) => provider.QuoteIdentifier(col);
    const p = (idx: number) => provider.BuildParameterPlaceholder(idx);

    const isPg = provider.PlatformKey === 'postgresql';
    const sql = isPg
        ? `UPDATE ${table}
           SET ${q('Status')} = ${p(0)},
               ${q('SettledCostUSD')} = ${p(1)},
               ${q('ReservedCostUSD')} = 0,
               ${q('SourceHash')} = ${p(2)},
               ${q('CompletedAt')} = ${p(3)},
               ${q('ErrorMessage')} = ${p(4)},
               ${q('ResultPayloadJSON')} = COALESCE(${p(5)}, ${q('ResultPayloadJSON')})
           WHERE ${q('ID')} = ${p(6)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(7)}
             AND ${q('FencedGeneration')} = ${p(8)}
           RETURNING ${q('ID')}`
        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table}
           SET ${q('Status')} = ${p(0)},
               ${q('SettledCostUSD')} = ${p(1)},
               ${q('ReservedCostUSD')} = 0,
               ${q('SourceHash')} = ${p(2)},
               ${q('CompletedAt')} = ${p(3)},
               ${q('ErrorMessage')} = ${p(4)},
               ${q('ResultPayloadJSON')} = COALESCE(${p(5)}, ${q('ResultPayloadJSON')})
           OUTPUT INSERTED.${q('ID')} INTO @out
           WHERE ${q('ID')} = ${p(6)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(7)}
             AND ${q('FencedGeneration')} = ${p(8)}; SELECT ID FROM @out`;

    const rows = await provider.ExecuteSQL<{ ID: string }>(
        sql,
        [
            params.nextStatus,
            params.settledCostUSD,
            params.sourceHash,
            params.completedAt,
            params.errorMessage,
            params.resultPayloadJSON ?? null,
            params.itemId,
            params.leaseToken,
            params.fencedGeneration,
        ],
        { description: 'Atomic ProcessRunItem lease settlement' },
        user,
    );
    return Array.isArray(rows) && rows.length === 1;
}

/**
 * Renews an active worker lease heartbeat conditionally on `Status = 'Leased'`, `LeaseToken`,
 * and `FencedGeneration`. Returns `true` if ownership is still intact and lease was extended (H2).
 */
export async function TryAtomicSqlLeaseRenew(params: {
    provider: DatabaseProviderBase;
    user: UserInfo;
    itemId: string;
    leaseToken: string;
    fencedGeneration: number;
    newLeaseExpiresAt: Date;
}): Promise<boolean> {
    const { provider, user } = params;
    const entity = provider.EntityByName('MJ: Process Run Items');
    if (!entity) {
        return false;
    }
    const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
    const q = (col: string) => provider.QuoteIdentifier(col);
    const p = (idx: number) => provider.BuildParameterPlaceholder(idx);

    const isPg = provider.PlatformKey === 'postgresql';
    const sql = isPg
        ? `UPDATE ${table}
           SET ${q('LeaseExpiresAt')} = ${p(0)}
           WHERE ${q('ID')} = ${p(1)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(2)}
             AND ${q('FencedGeneration')} = ${p(3)}
           RETURNING ${q('ID')}`
        : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table}
           SET ${q('LeaseExpiresAt')} = ${p(0)}
           OUTPUT INSERTED.${q('ID')} INTO @out
           WHERE ${q('ID')} = ${p(1)}
             AND ${q('Status')} = 'Leased'
             AND ${q('LeaseToken')} = ${p(2)}
             AND ${q('FencedGeneration')} = ${p(3)}; SELECT ID FROM @out`;

    const rows = await provider.ExecuteSQL<{ ID: string }>(
        sql,
        [params.newLeaseExpiresAt, params.itemId, params.leaseToken, params.fencedGeneration],
        { description: 'Atomic ProcessRunItem lease renewal heartbeat' },
        user,
    );
    return Array.isArray(rows) && rows.length === 1;
}
