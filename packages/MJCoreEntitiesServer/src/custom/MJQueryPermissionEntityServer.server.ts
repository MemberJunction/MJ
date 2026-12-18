import {
    BaseEntity,
    DatabaseProviderBase,
    EntityDeleteOptions,
    EntitySaveOptions,
    LogError,
} from '@memberjunction/core';
import { MJQueryPermissionEntity } from '@memberjunction/core-entities';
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

interface StoredQueryPermissionRow {
    QueryID: string | null;
    RoleID: string | null;
}

/**
 * Server-side subclass for `MJ: Query Permissions`.
 *
 * Enforces Definer-mode governance and approval fingerprint integrity whenever role permissions
 * are created, updated, or deleted on a query:
 * - Refuses non-approver (`Queries: Approve`) modifications to role permissions on any query
 *   with `SecurityMode = 'Definer'` so a caller cannot grant their own role access to a Definer
 *   query without approval authority.
 * - Records a missing pre-edit approval fingerprint on an `Approved` parent before persisting the
 *   permission change, and re-stamps the parent's `DefinitionFingerprint` afterwards (which for
 *   `Definer` queries includes the sorted `RoleID` list, marking any prior approval stale until
 *   re-approved).
 */
@RegisterClass(BaseEntity, 'MJ: Query Permissions')
export class MJQueryPermissionEntityServer extends MJQueryPermissionEntity {
    public override async Save(options?: EntitySaveOptions): Promise<boolean> {
        let previousQueryID: string | null = null;
        if (!options?.ReplayOnly) {
            const { recording, storedQueryID } = await this.guardAndRecordParentBeforeSaveAsync();
            previousQueryID = storedQueryID;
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
            if (previousQueryID && !UUIDsEqual(previousQueryID, this.QueryID)) {
                await this.restampParentFingerprintAsync(previousQueryID);
            }
            await this.restampParentFingerprintAsync(this.QueryID);
        }
        return true;
    }

    public override async Delete(options?: EntityDeleteOptions): Promise<boolean> {
        const guardsParent = !options?.ReplayOnly && !IsMetadataPushInProgress();
        const affectedQueryID = guardsParent ? await this.resolveQueryIDForDeleteAsync() : null;
        if (guardsParent) {
            const recording = affectedQueryID
                ? await RecordParentFingerprintsBeforeChildEditAsync([affectedQueryID], this.ProviderToUse, this.ContextCurrentUser)
                : { Needed: true, Done: false, Reason: 'the parent query of this permission row could not be read' };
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

    private async guardAndRecordParentBeforeSaveAsync(): Promise<{
        recording: ParentFingerprintRecording;
        storedQueryID: string | null;
    }> {
        if (IsMetadataPushInProgress()) {
            return { recording: PARENT_RECORDING_NOT_NEEDED, storedQueryID: null };
        }
        if (!this.IsSaved) {
            return {
                recording: await RecordParentFingerprintsBeforeChildEditAsync([this.QueryID], this.ProviderToUse, this.ContextCurrentUser),
                storedQueryID: null,
            };
        }
        const stored = await this.readStoredRowAsync();
        if (!stored) {
            return {
                recording: { Needed: true, Done: false, Reason: `the stored query permission row ${this.ID} could not be read` },
                storedQueryID: null,
            };
        }
        if (UUIDsEqual(this.QueryID, stored.QueryID) && UUIDsEqual(this.RoleID, stored.RoleID)) {
            return { recording: PARENT_RECORDING_NOT_NEEDED, storedQueryID: stored.QueryID };
        }
        return {
            recording: await RecordParentFingerprintsBeforeChildEditAsync([stored.QueryID, this.QueryID], this.ProviderToUse, this.ContextCurrentUser),
            storedQueryID: stored.QueryID,
        };
    }

    private async readStoredRowAsync(): Promise<StoredQueryPermissionRow | null> {
        const user = StoredRowReadUser(this.ContextCurrentUser);
        if (!user || !this.ID) return null;
        const fields = ['QueryID', 'RoleID'];
        try {
            const read = await this.RunViewProviderToUse.RunView<StoredQueryPermissionRow>(
                {
                    EntityName: 'MJ: Query Permissions',
                    ExtraFilter: `ID='${EscapeSQLString(this.ID)}'`,
                    Fields: fields,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                user,
            );
            if (!read.Success || !read.Results?.length) return null;
            const row = read.Results[0];
            AssertStoredColumnsPresent(row, fields, `stored query permission row ${this.ID}`);
            return row;
        } catch (e) {
            LogError(`[MJQueryPermissionEntityServer] Failed to read stored permission row ${this.ID}:`, e);
            return null;
        }
    }

    private async resolveQueryIDForDeleteAsync(): Promise<string | null> {
        const stored = await this.readStoredRowAsync();
        return stored?.QueryID ?? null;
    }

    private async restampParentFingerprintAsync(queryID: string | null | undefined): Promise<void> {
        if (!queryID || MJQueryEntityServer.IsSaveInProgress(queryID)) return;
        const provider = this.ProviderToUse;
        if (!(provider instanceof DatabaseProviderBase)) return;
        const user = StoredRowReadUser(this.ContextCurrentUser);
        if (!user) return;
        try {
            const parent = await provider.GetEntityObject<MJQueryEntityServer>('MJ: Queries', user);
            if (await parent.Load(queryID) && parent.SecurityMode === 'Definer') {
                await parent.RestampDefinitionFingerprintAsync();
            }
        } catch (e) {
            LogError(`[MJQueryPermissionEntityServer] Failed to restamp parent query ${queryID}:`, e);
        }
    }
}
