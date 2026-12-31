/**
 * @fileoverview Server-side entity subclass for `MJ: Record Digest Types` enforcing
 * atomic optimistic-concurrency Revision CAS inside every direct Save and TransactionGroup Submit.
 * @module @memberjunction/record-digests-engine
 */

import {
    BaseEntity,
    DatabaseProviderBase,
    type EntitySaveOptions,
    type IMetadataProvider,
    RunInEntityTransaction,
} from '@memberjunction/core';
import { RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJRecordDigestTypeEntity, MJRecordDigestTypeSourceEntity } from '@memberjunction/core-entities';

class ServerRevisionLockMap {
    private readonly tails = new Map<string, Promise<void>>();

    public async Run<T>(key: string, fn: () => Promise<T>): Promise<T> {
        const k = key.trim().toLowerCase();
        const prev = this.tails.get(k) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((r) => {
            release = r;
        });
        const next = prev.then(() => gate);
        this.tails.set(k, next);
        await prev;
        try {
            return await fn();
        } finally {
            release();
            if (this.tails.get(k) === next) {
                this.tails.delete(k);
            }
        }
    }
}

const serverDigestTypeLock = new ServerRevisionLockMap();

/**
 * Prevents independent Studio clients from overwriting committed policy revisions or
 * regressing `Revision` backwards during concurrent `TransactionGroup` submissions.
 *
 * When enrolled in a `TransactionGroup`, registers BOTH a pre-transaction per-type lock AND an
 * in-transaction `BeforeSubmitHook` that locks the `RecordDigestType` row (`FOR UPDATE` /
 * `WITH (UPDLOCK, ROWLOCK)`) inside the open database transaction immediately before statements
 * execute — guaranteeing that two independent clients proposing the same next revision serialize
 * atomically and at most one commits.
 */
@RegisterClass(BaseEntity, 'MJ: Record Digest Types')
export class MJRecordDigestTypeServerEntity extends MJRecordDigestTypeEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const revField = this.GetFieldByName('Revision');
        // H12: Enforce strict monotonic Revision CAS for EVERY saved policy transaction — NOT gated
        // solely on revField.Dirty! If Client A already committed Revision 3 before Client B's
        // TransactionGroup (proposing Revision 3 from baseline 2) arrives at the server, MJ loads
        // Revision 3 and sees incoming 3 === stored 3 (Dirty === false). Requiring proposed Revision
        // to equal liveRevision + 1 inside the transaction lock catches same-value stale writes too!
        const isPolicyCasSave =
            this.IsSaved &&
            (this.TransactionGroup != null || (Boolean(revField?.Dirty) && revField?.OldValue != null));
        if (isPolicyCasSave) {
            const nextRevision = Number(this.Revision);
            const expectedRevision =
                revField?.Dirty && revField.OldValue != null ? Number(revField.OldValue) : nextRevision - 1;
            if (!Number.isFinite(nextRevision) || nextRevision < 1 || nextRevision !== expectedRevision + 1) {
                this.LatestResult?.Errors.push(
                    `Record Digest Type policy conflict: invalid revision transition ${expectedRevision} -> ${nextRevision}`,
                );
                return false;
            }
            const provider = this.ProviderToUse;
            const digestTypeId = this.ID;
            const contextUser = this.ContextCurrentUser;

            const assertRevisionInsideTx = async (): Promise<void> => {
                if (provider instanceof DatabaseProviderBase) {
                    const entityInfo = provider.EntityByName('MJ: Record Digest Types');
                    if (entityInfo) {
                        const table = provider.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable);
                        const q = (c: string) => provider.QuoteIdentifier(c);
                        const p = (i: number) => provider.BuildParameterPlaceholder(i);
                        const lockSql =
                            provider.PlatformKey === 'postgresql'
                                ? `SELECT ${q('Revision')} FROM ${table} WHERE ${q('ID')} = ${p(0)} FOR UPDATE`
                                : `SELECT ${q('Revision')} FROM ${table} WITH (UPDLOCK, ROWLOCK) WHERE ${q('ID')} = ${p(0)}`;
                        const rows = await provider.ExecuteSQL<{ Revision: number }>(
                            lockSql,
                            [digestTypeId],
                            { description: 'Lock RecordDigestType for atomic Revision CAS' },
                            contextUser,
                        );
                        const liveRevision = rows?.[0]?.Revision;
                        if (
                            liveRevision == null ||
                            Number(liveRevision) !== expectedRevision ||
                            nextRevision !== Number(liveRevision) + 1
                        ) {
                            throw new Error(
                                `Record Digest Type policy conflict: expected revision ${expectedRevision}, but committed revision is ${String(liveRevision)}`,
                            );
                        }
                    }
                } else if (
                    provider &&
                    'GetEntityObject' in provider &&
                    typeof (provider as unknown as IMetadataProvider).GetEntityObject === 'function'
                ) {
                    const md = provider as unknown as IMetadataProvider;
                    const fresh = await md.GetEntityObject<MJRecordDigestTypeEntity>(
                        'MJ: Record Digest Types',
                        contextUser,
                    );
                    if (
                        (await fresh.Load(digestTypeId)) &&
                        (Number(fresh.Revision) !== expectedRevision || nextRevision !== Number(fresh.Revision) + 1)
                    ) {
                        throw new Error(
                            `Record Digest Type policy conflict: expected revision ${expectedRevision}, but committed revision is ${fresh.Revision}`,
                        );
                    }
                }
            };

            if (this.TransactionGroup) {
                const tg = this.TransactionGroup;
                tg.RegisterPreTransactionLock(`record-digest-type:${digestTypeId.toLowerCase()}`, (fn) =>
                    serverDigestTypeLock.Run(`record-digest-type:${digestTypeId.toLowerCase()}`, fn),
                );
                tg.RegisterBeforeSubmitHook(async () => {
                    try {
                        await assertRevisionInsideTx();
                    } catch (err) {
                        const msg = err instanceof Error ? err.message : String(err);
                        this.LatestResult?.Errors.push(msg);
                        throw err;
                    }
                });
            } else {
                return serverDigestTypeLock.Run(`record-digest-type:${digestTypeId.toLowerCase()}`, async () => {
                    try {
                        await assertRevisionInsideTx();
                    } catch (err) {
                        this.LatestResult?.Errors.push(err instanceof Error ? err.message : String(err));
                        return false;
                    }
                    return super.Save(options);
                });
            }
        }
        return super.Save(options);
    }
}

/**
 * Atomic server-side helper for updating Digest Type source policies with conditional Revision CAS.
 */
export async function SaveDigestTypePolicyAtomic(params: {
    digestTypeId: string;
    expectedRevision: number;
    sourceUpdates: ReadonlyArray<{ SourceID: string; Enabled: boolean }>;
    provider: DatabaseProviderBase;
    contextUser: BaseEntity['ContextCurrentUser'];
}): Promise<{ CommittedRevision: number }> {
    const { digestTypeId, expectedRevision, sourceUpdates, provider, contextUser } = params;
    return serverDigestTypeLock.Run(`record-digest-type:${digestTypeId.toLowerCase()}`, async () =>
        RunInEntityTransaction(provider, async () => {
            const entityInfo = provider.EntityByName('MJ: Record Digest Types');
            if (!entityInfo) {
                throw new Error("Entity 'MJ: Record Digest Types' not found in metadata");
            }
            if (contextUser && !entityInfo.GetUserPermisions(contextUser).CanUpdate) {
                throw new Error("Caller lacks update permission on 'MJ: Record Digest Types'");
            }
            const srcEntityInfo = provider.EntityByName('MJ: Record Digest Type Sources');
            if (contextUser && srcEntityInfo && !srcEntityInfo.GetUserPermisions(contextUser).CanUpdate) {
                throw new Error("Caller lacks update permission on 'MJ: Record Digest Type Sources'");
            }
            const table = provider.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable);
            const q = (c: string) => provider.QuoteIdentifier(c);
            const p = (i: number) => provider.BuildParameterPlaceholder(i);
            const nextRevision = expectedRevision + 1;
            const casSql =
                provider.PlatformKey === 'postgresql'
                    ? `UPDATE ${table} SET ${q('Revision')} = ${p(0)} WHERE ${q('ID')} = ${p(1)} AND ${q('Revision')} = ${p(2)} RETURNING ${q('ID')}`
                    : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('Revision')} = ${p(0)} OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(1)} AND ${q('Revision')} = ${p(2)}; SELECT ID FROM @out`;
            const rows = await provider.ExecuteSQL<{ ID: string }>(
                casSql,
                [nextRevision, digestTypeId, expectedRevision],
                { description: 'Atomic RecordDigestType Revision CAS' },
                contextUser,
            );
            if (!Array.isArray(rows) || rows.length !== 1) {
                throw new Error(
                    `Record Digest Type policy conflict: expected revision ${expectedRevision} no longer matches committed revision`,
                );
            }
            for (const upd of sourceUpdates) {
                const src = await provider.GetEntityObject<MJRecordDigestTypeSourceEntity>(
                    'MJ: Record Digest Type Sources',
                    contextUser,
                );
                if (!(await src.Load(upd.SourceID))) {
                    throw new Error(`Source '${upd.SourceID}' not found`);
                }
                if (!UUIDsEqual(src.RecordDigestTypeID, digestTypeId)) {
                    throw new Error(`Source '${upd.SourceID}' does not belong to Digest Type '${digestTypeId}'`);
                }
                src.Enabled = upd.Enabled;
                if (!(await src.Save())) {
                    throw new Error(src.LatestResult?.CompleteMessage || `Failed saving source '${upd.SourceID}'`);
                }
            }
            return { CommittedRevision: nextRevision };
        }),
    );
}
