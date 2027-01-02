import {
    BaseEntity,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, IsValidUUID, UUIDsEqual } from '@memberjunction/global';
import { IsServerSystemUser } from './ArtifactSecurityHookHelpers';

/** Result returned by {@link VerifyCallerCanReadFile}. */
export interface FileReadVerificationResult {
    readonly Allowed: boolean;
    readonly Reason?: string;
}

/**
 * Verifies via a live caller-scoped `RunView` on `MJ: Files` that `contextUser` can currently
 * read `fileId`.
 *
 * Security invariant (`F-02`): entities whose `FileID` (or `RecordingFileID`) feeds the
 * `UI: Accessible Files` RLS filter MUST NEVER allow a non-system caller to bind an arbitrary
 * `MJ: Files.ID` without first proving the caller can already read that file under their own
 * permissions and RLS. System callers bypass this check. Fails closed on missing user/provider,
 * invalid UUID, query failure, or zero visible rows.
 */
export async function VerifyCallerCanReadFile(
    provider: IMetadataProvider | null | undefined,
    fileId: string | null | undefined,
    contextUser: UserInfo | null | undefined
): Promise<FileReadVerificationResult> {
    if (IsServerSystemUser(contextUser)) {
        return { Allowed: true };
    }
    if (!contextUser?.ID) {
        return {
            Allowed: false,
            Reason: 'Authenticated user context is required to reference a file.',
        };
    }
    if (!provider) {
        return {
            Allowed: false,
            Reason: 'Metadata provider is required to verify read access to the referenced file.',
        };
    }
    const trimmedId = typeof fileId === 'string' ? fileId.trim() : '';
    if (!trimmedId || !IsValidUUID(trimmedId)) {
        return {
            Allowed: false,
            Reason: 'A valid FileID UUID is required.',
        };
    }

    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID?: string }>(
            {
                EntityName: 'MJ: Files',
                ExtraFilter: `ID='${EscapeSQLString(trimmedId)}'`,
                Fields: ['ID'],
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            LogError(
                `VerifyCallerCanReadFile: failed verifying MJ: Files read access for user ${contextUser.ID} on file ${trimmedId}: ${
                    res.ErrorMessage ?? 'RunView returned Success=false'
                }`
            );
            return {
                Allowed: false,
                Reason: 'Unable to verify read access to the referenced file.',
            };
        }
        const readable = res.Results.some(
            (row) => typeof row?.ID === 'string' && UUIDsEqual(row.ID, trimmedId)
        );
        if (!readable) {
            return {
                Allowed: false,
                Reason: 'Permission denied: caller does not have read access to the referenced file.',
            };
        }
        return { Allowed: true };
    } catch (error) {
        LogError(
            `VerifyCallerCanReadFile: error verifying MJ: Files read access for user ${contextUser.ID} on file ${trimmedId}: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return {
            Allowed: false,
            Reason: 'Unable to verify read access to the referenced file.',
        };
    }
}

/**
 * Returns `true` when `fieldName` on `entity` is being set on a new record or modified on an
 * existing record (failing closed when field-change metadata is unavailable).
 */
export function HasFileIdFieldChanged(
    entity: BaseEntity,
    fieldName: string,
    isNewSave: boolean,
    rawFileId: string
): boolean {
    if (isNewSave) {
        return true;
    }
    const field = typeof entity.GetFieldByName === 'function' ? entity.GetFieldByName(fieldName) : null;
    if (!field || field.OldValue === undefined) {
        return true;
    }
    const oldVal = field.OldValue;
    const oldStr = typeof oldVal === 'string' && oldVal.trim().length > 0 ? oldVal.trim() : null;
    if (oldStr === null) {
        return true;
    }
    return !(IsValidUUID(oldStr) && IsValidUUID(rawFileId) && UUIDsEqual(oldStr, rawFileId));
}
