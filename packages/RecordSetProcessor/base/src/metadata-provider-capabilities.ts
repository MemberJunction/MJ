/**
 * @fileoverview Capability checks on a metadata provider that `IMetadataProvider` does not declare, and the isolated
 * unit of work shared by transactional metadata consumers and the Record Set Processor's write-back.
 * @module @memberjunction/record-set-processor-base
 */
import {
    DatabaseProviderBase,
    RunInEntityTransaction,
    type CompositeKey,
    type IEntityDataProvider,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';

/** A metadata provider that also exposes the entity-transaction members of `IEntityDataProvider`. */
export type TransactionalMetadataProvider = IMetadataProvider & Pick<IEntityDataProvider, 'SupportsEntityTransactions' | 'BeginEntityTransaction'>;

/** Capability checks on a metadata provider, and the isolated unit of work built on them. */
export class MetadataProviderCapabilities {
    /** Whether the provider exposes the entity-transaction members (a database provider does). */
    public static IsTransactionalProvider(p: IMetadataProvider): p is TransactionalMetadataProvider {
        return 'BeginEntityTransaction' in p && typeof p.BeginEntityTransaction === 'function';
    }

    /**
     * Runs one unit of work (a record's write-back, a version-registry lock) on its own provider instance
     * (`CreateIndependentInstance`, released afterwards), so no other statement on the shared provider lands in its
     * transaction. When the caller is in a transaction on `provider` (another scope's transaction does not count), the
     * unit joins it as a savepoint and the caller owns atomicity; a provider that is not a `DatabaseProviderBase` (a
     * client provider) runs the unit on itself.
     * @param provider - the caller's provider
     * @param work - the unit, given the provider every read, save and the transaction must use
     */
    public static async RunIsolated<T>(provider: IMetadataProvider, work: (unitProvider: IMetadataProvider) => Promise<T>): Promise<T> {
        // The transaction members live on DatabaseProviderBase; any other provider (a client provider) runs the unit on itself.
        if (!(provider instanceof DatabaseProviderBase) || (provider.CapturePostCommitToken()?.Epoch ?? null) !== null) {
            return work(provider);
        }
        const unit = await provider.CreateIndependentInstance();
        try {
            return await work(unit);
        } finally {
            await unit.ReleaseIndependentInstance();
        }
    }

    /**
     * Runs one change to a record as an isolated unit ({@link RunIsolated}) in a transaction that holds the lock on the
     * record's row, so what `work` reads of the record stays true until its save commits. An error from `work` rolls the
     * transaction back. A provider that is not a `DatabaseProviderBase` runs `work` on itself, without a lock.
     * @param provider - the caller's provider
     * @param entityName - the record's entity
     * @param key - the record's primary key
     * @param user - the user the lock statement runs as
     * @param work - the change, given the provider every read and save must use
     */
    public static async RunWithRowLock<T>(
        provider: IMetadataProvider,
        entityName: string,
        key: CompositeKey,
        user: UserInfo | undefined,
        work: (unitProvider: IMetadataProvider) => Promise<T>,
    ): Promise<T> {
        return MetadataProviderCapabilities.RunIsolated(provider, (unit) => {
            const transactional = MetadataProviderCapabilities.IsTransactionalProvider(unit) ? unit : null;
            return RunInEntityTransaction(transactional, async () => {
                await MetadataProviderCapabilities.lockRow(unit, entityName, key, user);
                return work(unit);
            });
        });
    }

    /** Locks the record's row until the surrounding transaction ends. */
    private static async lockRow(provider: IMetadataProvider, entityName: string, key: CompositeKey, user: UserInfo | undefined): Promise<void> {
        if (!(provider instanceof DatabaseProviderBase)) {
            return;
        }
        const entity = provider.EntityByName(entityName);
        if (!entity) {
            throw new Error(`Entity '${entityName}' not found in metadata`);
        }
        const table = provider.QuoteSchemaAndView(entity.SchemaName, entity.BaseTable);
        const columns = key.KeyValuePairs.map((pair) => provider.QuoteIdentifier(pair.FieldName));
        const where = `WHERE ${columns.map((column, i) => `${column} = ${provider.BuildParameterPlaceholder(i)}`).join(' AND ')}`;
        const sql = provider.PlatformKey === 'postgresql'
            ? `SELECT ${columns.join(', ')} FROM ${table} ${where} FOR UPDATE`
            : `SELECT ${columns.join(', ')} FROM ${table} WITH (UPDLOCK, ROWLOCK) ${where}`;
        await provider.ExecuteSQL(sql, key.KeyValuePairs.map((pair) => pair.Value), { description: `Lock ${entityName} row` }, user);
    }
}
