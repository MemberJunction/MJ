/**
 * @fileoverview Server-side entity subclass for `MJ: Record Digest Types` enforcing
 * atomic optimistic-concurrency Revision CAS inside every save / TransactionGroup.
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

/**
 * Prevents independent Studio clients from overwriting committed policy revisions or
 * regressing `Revision` backwards during concurrent `TransactionGroup` submissions.
 */
@RegisterClass(BaseEntity, 'MJ: Record Digest Types')
export class MJRecordDigestTypeServerEntity extends MJRecordDigestTypeEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        const revField = this.GetFieldByName('Revision');
        if (this.IsSaved && revField?.Dirty && revField.OldValue != null) {
            const expectedRevision = Number(revField.OldValue);
            const nextRevision = Number(this.Revision);
            if (!Number.isFinite(nextRevision) || nextRevision !== expectedRevision + 1) {
                this.LatestResult?.Errors.push(
                    `Record Digest Type policy conflict: invalid revision transition ${expectedRevision} -> ${nextRevision}`,
                );
                return false;
            }
            const provider = this.ProviderToUse;
            if (provider instanceof DatabaseProviderBase) {
                const entityInfo = provider.EntityByName('MJ: Record Digest Types');
                if (entityInfo) {
                    const table = provider.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable);
                    const q = (c: string) => provider.QuoteIdentifier(c);
                    const p = (i: number) => provider.BuildParameterPlaceholder(i);
                    const lockSql = provider.PlatformKey === 'postgresql'
                        ? `SELECT ${q('Revision')} FROM ${table} WHERE ${q('ID')} = ${p(0)} FOR UPDATE`
                        : `SELECT ${q('Revision')} FROM ${table} WITH (UPDLOCK, ROWLOCK) WHERE ${q('ID')} = ${p(0)}`;
                    const rows = await provider.ExecuteSQL<{ Revision: number }>(
                        lockSql,
                        [this.ID],
                        { description: 'Lock RecordDigestType for Revision CAS' },
                        this.ContextCurrentUser,
                    );
                    const liveRevision = rows?.[0]?.Revision;
                    if (liveRevision == null || Number(liveRevision) !== expectedRevision) {
                        this.LatestResult?.Errors.push(
                            `Record Digest Type policy conflict: expected revision ${expectedRevision}, but committed revision is ${String(liveRevision)}`,
                        );
                        return false;
                    }
                }
            } else if (provider && 'GetEntityObject' in provider && typeof (provider as unknown as IMetadataProvider).GetEntityObject === 'function') {
                const md = provider as unknown as IMetadataProvider;
                const fresh = await md.GetEntityObject<MJRecordDigestTypeEntity>('MJ: Record Digest Types', this.ContextCurrentUser);
                if ((await fresh.Load(this.ID)) && Number(fresh.Revision) !== expectedRevision) {
                    this.LatestResult?.Errors.push(
                        `Record Digest Type policy conflict: expected revision ${expectedRevision}, but committed revision is ${fresh.Revision}`,
                    );
                    return false;
                }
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
    return RunInEntityTransaction(provider, async () => {
        const entityInfo = provider.EntityByName('MJ: Record Digest Types');
        if (!entityInfo) {
            throw new Error("Entity 'MJ: Record Digest Types' not found in metadata");
        }
        const table = provider.QuoteSchemaAndView(entityInfo.SchemaName, entityInfo.BaseTable);
        const q = (c: string) => provider.QuoteIdentifier(c);
        const p = (i: number) => provider.BuildParameterPlaceholder(i);
        const nextRevision = expectedRevision + 1;
        const casSql = provider.PlatformKey === 'postgresql'
            ? `UPDATE ${table} SET ${q('Revision')} = ${p(0)} WHERE ${q('ID')} = ${p(1)} AND ${q('Revision')} = ${p(2)} RETURNING ${q('ID')}`
            : `DECLARE @out TABLE (ID UNIQUEIDENTIFIER); UPDATE ${table} SET ${q('Revision')} = ${p(0)} OUTPUT INSERTED.${q('ID')} INTO @out WHERE ${q('ID')} = ${p(1)} AND ${q('Revision')} = ${p(2)}; SELECT ID FROM @out`;
        const rows = await provider.ExecuteSQL<{ ID: string }>(
            casSql,
            [nextRevision, digestTypeId, expectedRevision],
            { description: 'Atomic RecordDigestType Revision CAS' },
            contextUser,
        );
        if (!Array.isArray(rows) || rows.length !== 1) {
            throw new Error(`Record Digest Type policy conflict: expected revision ${expectedRevision} no longer matches committed revision`);
        }
        if (contextUser && !entityInfo.GetUserPermisions(contextUser).CanUpdate) {
            throw new Error(`Caller lacks update permission on 'MJ: Record Digest Types'`);
        }
        const srcEntityInfo = provider.EntityByName('MJ: Record Digest Type Sources');
        if (contextUser && srcEntityInfo && !srcEntityInfo.GetUserPermisions(contextUser).CanUpdate) {
            throw new Error(`Caller lacks update permission on 'MJ: Record Digest Type Sources'`);
        }
        for (const upd of sourceUpdates) {
            const src = await provider.GetEntityObject<MJRecordDigestTypeSourceEntity>('MJ: Record Digest Type Sources', contextUser);
            if (!(await src.Load(upd.SourceID))) {
                throw new Error(`Source '${upd.SourceID}' not found`);
            }
            if (!UUIDsEqual(src.RecordDigestTypeID, digestTypeId)) {
                throw new Error(`Source '${upd.SourceID}' does not belong to Digest Type '${digestTypeId}'`);
            }
            src.Enabled = upd.Enabled;
            if (!(await src.Save())) {
                throw new Error(`Failed saving source '${upd.SourceID}'`);
            }
        }
        return { CommittedRevision: nextRevision };
    });
}
