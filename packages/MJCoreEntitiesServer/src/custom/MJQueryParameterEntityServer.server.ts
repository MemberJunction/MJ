import {
    BaseEntity,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
} from '@memberjunction/core';
import { MJQueryParameterEntity } from '@memberjunction/core-entities';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { MJQueryEntityServer } from './MJQueryEntityServer.server';
import { ApprovalRefusalResult, AssertStoredColumnsPresent, StoredRowReadUser } from './approvalStamp';
import {
    MustRefuseChildEdit,
    QueryChildEditRefusal,
    PARENT_RECORDING_NOT_NEEDED,
    RecordParentFingerprintsBeforeChildEditAsync,
    type ParentFingerprintRecording,
} from './queryParentFingerprint';
import { IsMetadataPushInProgress } from './seededMetadataPush';

interface StoredQueryParameterDefinition {
    QueryID: string | null;
    Name: string | null;
    Type: MJQueryParameterEntity['Type'] | null;
    IsRequired: boolean | null;
    ValidationFilters: string | null;
    IsServerSet: boolean | null;
}

/**
 * Server-side subclass for `MJ: Query Parameters`.
 *
 * Finding 62 (D55): before a direct save or delete changes a parameter contract field of an
 * `Approved` parent query with no fingerprint on record, records the parent query's pre-write
 * stored definition fingerprint first so the edited query evaluates `Stale`.
 *
 * After a direct save or delete completes, re-stamps the parent query's `DefinitionFingerprint`
 * when the parent is not mid-save in this process.
 */
@RegisterClass(BaseEntity, 'MJ: Query Parameters')
export class MJQueryParameterEntityServer extends MJQueryParameterEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        if (!options?.ReplayOnly) {
            const recording = await this.recordParentPreEditFingerprintIfNeededAsync();
            if (MustRefuseChildEdit(recording)) {
                this.RegisterResultHistoryEntry(ApprovalRefusalResult(this, QueryChildEditRefusal(recording)));
                return false;
            }
        }
        const saveResult = await super.Save(options);
        if (!saveResult) {
            return false;
        }
        if (!options?.ReplayOnly) {
            await this.restampParentFingerprintAsync(this.QueryID);
        }
        return true;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const recordsParent = !options?.ReplayOnly && !IsMetadataPushInProgress();
        const affectedQueryID = recordsParent ? await this.resolveQueryIDForDeleteAsync() : null;
        if (recordsParent) {
            const recording = affectedQueryID
                ? await RecordParentFingerprintsBeforeChildEditAsync([affectedQueryID], this.ProviderToUse, this.ContextCurrentUser)
                : { Needed: true, Done: false, Reason: 'the parent query of this row could not be read' };
            if (MustRefuseChildEdit(recording)) {
                this.RegisterResultHistoryEntry(ApprovalRefusalResult(this, QueryChildEditRefusal(recording), 'delete'));
                return false;
            }
        }
        if (!await super.Delete(options)) {
            return false;
        }
        if (!options?.ReplayOnly) {
            await this.restampParentFingerprintAsync(affectedQueryID ?? this.QueryID);
        }
        return true;
    }

    /**
     * Records the parent query's approved definition before this edit is written, when the parent
     * is Approved with no fingerprint on record. A saved row whose stored copy cannot be read is
     * refused: which parent it belonged to, and whether it changed, cannot be told.
     */
    private async recordParentPreEditFingerprintIfNeededAsync(): Promise<ParentFingerprintRecording> {
        // A metadata push writes seeded content, not an edit (D55): nothing to record or refuse.
        if (IsMetadataPushInProgress()) {
            return PARENT_RECORDING_NOT_NEEDED;
        }
        if (!this.IsSaved) {
            return RecordParentFingerprintsBeforeChildEditAsync([this.QueryID], this.ProviderToUse, this.ContextCurrentUser);
        }
        // Finding 74: the stored row is always read, so which parent this row belonged to never comes
        // from the object alone. A parent whose own save is running in THIS call chain (its extraction
        // writing this row) is skipped inside RecordParentFingerprintsBeforeChildEditAsync, for the
        // stored QueryID and the new one separately.
        const stored = await this.readStoredDefinitionAsync();
        if (!stored) {
            return { Needed: true, Done: false, Reason: `the stored query parameter row ${this.ID} could not be read` };
        }
        if (!this.changesDefinition(stored)) {
            return PARENT_RECORDING_NOT_NEEDED;
        }
        return RecordParentFingerprintsBeforeChildEditAsync([stored.QueryID, this.QueryID], this.ProviderToUse, this.ContextCurrentUser);
    }

    /** Whether this save changes the parent's definition: a field the query fingerprint hashes, or the parent. */
    private changesDefinition(stored: StoredQueryParameterDefinition): boolean {
        return (
            !UUIDsEqual(this.QueryID, stored.QueryID) ||
            (this.Name ?? '') !== (stored.Name ?? '') ||
            this.Type !== stored.Type ||
            Boolean(this.IsRequired) !== Boolean(stored.IsRequired) ||
            (this.ValidationFilters ?? '') !== (stored.ValidationFilters ?? '') ||
            Boolean(this.IsServerSet) !== Boolean(stored.IsServerSet)
        );
    }

    /**
     * The query whose definition a delete changes: the stored row's, not a value set on this object.
     * `null` when it cannot be read, which refuses the delete. Always read (Finding 74): a `QueryID`
     * set on the object never decides it, not even while that query's save runs.
     */
    private async resolveQueryIDForDeleteAsync(): Promise<string | null> {
        const stored = await this.readStoredDefinitionAsync();
        return stored?.QueryID ?? null;
    }

    /**
     * This row as stored, read as the system user so field security never narrows it; `null` (and
     * logged) when it cannot be read in full.
     */
    private async readStoredDefinitionAsync(): Promise<StoredQueryParameterDefinition | null> {
        if (!this.ID || !this.RunViewProviderToUse) {
            LogError(`[MJQueryParameterEntityServer] The stored row ${this.ID} cannot be read: no ID or no provider`);
            return null;
        }
        const fields = ['QueryID', 'Name', 'Type', 'IsRequired', 'ValidationFilters', 'IsServerSet'];
        const filter = this.PrimaryKey?.ToWhereClause() || `ID='${EscapeSQLString(this.ID)}'`;
        try {
            const res = await this.RunViewProviderToUse.RunView<StoredQueryParameterDefinition>(
                {
                    EntityName: 'MJ: Query Parameters',
                    ExtraFilter: filter,
                    Fields: fields,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                StoredRowReadUser(this.ContextCurrentUser),
            );
            if (!res.Success || !res.Results?.length) {
                LogError(`[MJQueryParameterEntityServer] The stored row ${this.ID} could not be read: ${res.ErrorMessage || 'record not found'}`);
                return null;
            }
            AssertStoredColumnsPresent(res.Results[0], fields, `query parameter row ${this.ID}`);
            return res.Results[0];
        } catch (e) {
            LogError(`[MJQueryParameterEntityServer] The stored row ${this.ID} could not be read:`, e);
            return null;
        }
    }

    private async restampParentFingerprintAsync(queryID: string | null | undefined): Promise<void> {
        if (!queryID || MJQueryEntityServer.IsSaveInProgress(queryID)) {
            return;
        }
        const provider = this.ProviderToUse;
        if (!(provider instanceof DatabaseProviderBase)) {
            return;
        }
        try {
            const query = await provider.GetEntityObject<MJQueryEntityServer>('MJ: Queries', this.ContextCurrentUser);
            if (query instanceof MJQueryEntityServer && await query.Load(queryID)) {
                await query.RestampDefinitionFingerprintAsync();
            }
        } catch (e) {
            LogError(`[MJQueryParameterEntityServer] The fingerprint of query ${queryID} could not be re-stamped after QueryParameter ${this.ID} changed:`, e);
        }
    }
}
