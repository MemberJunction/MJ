/**
 * D55 / Findings 62 and 70: before a direct edit of a query's dialect (`MJ: Query SQLs`),
 * parameter (`MJ: Query Parameters`), or permission (`MJ: Query Permissions`) rows is written, the
 * parent query's approved definition must be on record. A parent that is `Approved` with no
 * fingerprint has its stored, pre-edit definition recorded first (marked as recorded after the
 * approval), so the edit leaves it `Stale`.
 *
 * Every branch that cannot tell, or cannot record, says so: {@link ParentFingerprintRecording}
 * reports `Needed` with `Done` false, and the child save or delete refuses. Nothing here returns
 * "nothing to do" because a read failed.
 */
import { LogError, ProviderType, ServerOperationScopeManager } from '@memberjunction/core';
import type { IEntityDataProvider, IMetadataProvider, IRunViewProvider, UserInfo } from '@memberjunction/core';
import {
    CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
    IsApprovedFingerprintMissing,
    QUERY_DEFINER_CHILD_WRITE_REFUSAL,
    UserCanApproveQueries,
} from '@memberjunction/core-entities';
import { EscapeSQLString, UUIDSet } from '@memberjunction/global';
import { MJQueryEntityServer } from './MJQueryEntityServer.server';
import { AssertStoredColumnsPresent, StoredRowReadUser } from './approvalStamp';
import { IsMetadataPushInProgress } from './seededMetadataPush';

/** What recording the parent fingerprints before a child edit came to. */
export interface ParentFingerprintRecording {
    /** True when a parent query was Approved with no fingerprint on record, or that could not be told. */
    readonly Needed: boolean;
    /** True when every needed fingerprint is now on record. */
    readonly Done: boolean;
    /** Why a needed recording was not done. */
    readonly Reason?: string;
    /** When set, the child edit was directly refused (e.g. non-approver editing a Definer query's child rows). */
    readonly DirectRefusal?: string;
}

/**
 * Recording was not needed: no parent is Approved without a fingerprint, the save is delegated to the
 * server, or a metadata push is writing seeded content (D55: the run gate records it).
 */
export const PARENT_RECORDING_NOT_NEEDED: ParentFingerprintRecording = { Needed: false, Done: false };
const NOT_NEEDED = PARENT_RECORDING_NOT_NEEDED;

/** Whether a child save or delete must be refused because of `recording`. */
export function MustRefuseChildEdit(recording: ParentFingerprintRecording): boolean {
    return recording.Needed && !recording.Done;
}

/** The refusal a child save or delete gets when its parent's approved definition could not be recorded first. */
export function QueryChildEditRefusal(recording: ParentFingerprintRecording): Error {
    if (recording.DirectRefusal) {
        return new Error(recording.DirectRefusal);
    }
    return new Error(
        `This change to a query's dialect, parameter, or permission rows was refused and nothing was written: the parent query is ` +
        `Approved with no fingerprint on record, and its approved definition could not be recorded before the change ` +
        `(${recording.Reason ?? 'unknown reason'}). Writing it anyway would make the edited query look approved.`,
    );
}

/** The provider shape recording needs: view reads and entity objects. */
type RecordingProvider = IMetadataProvider & IRunViewProvider;

function isRecordingProvider(provider: IEntityDataProvider | null | undefined): provider is IEntityDataProvider & RecordingProvider {
    if (!provider) return false;
    return typeof Reflect.get(provider, 'RunView') === 'function' && typeof Reflect.get(provider, 'GetEntityObject') === 'function';
}

function messageOf(e: unknown): string {
    return e instanceof Error ? e.message : String(e);
}

/**
 * Records the stored fingerprint of every parent query in `queryIDs` that is Approved with none on
 * record, before a child row edit is written. A parent whose own save is running in this process is
 * skipped: that save stamps last.
 *
 * Refuses (`Needed` and not `Done`) when the provider cannot read and write, when there is no user to
 * read as, when a parent's stored approval cannot be read in full, or when its fingerprint is still
 * missing after the recording ran. A network provider is not refused: the server the save reaches
 * runs this same check. Inside a metadata push nothing is recorded or refused: pushed content is
 * seeded, not an edit.
 *
 * @param queryIDs - The parent query IDs the edit affects (old and new, for a row moved between queries).
 * @param provider - The child row's provider (inside its transaction, if any).
 * @param fallbackUser - Read as this user only when no system user is loaded.
 */
export async function RecordParentFingerprintsBeforeChildEditAsync(
    queryIDs: ReadonlyArray<string | null | undefined>,
    provider: IEntityDataProvider | null | undefined,
    fallbackUser?: UserInfo,
): Promise<ParentFingerprintRecording> {
    if (IsMetadataPushInProgress()) {
        return NOT_NEEDED;
    }
    const pending = pendingQueryIDs(queryIDs);
    if (pending.length === 0) {
        return NOT_NEEDED;
    }
    // Not a refusal path, and not "could not tell": over a Network provider this process does not
    // write the row. The save goes to the server, whose own server class runs this same check (and
    // refuses there) before anything is written.
    const providerType = provider ? Reflect.get(provider, 'ProviderType') : undefined;
    if (providerType === ProviderType.Network) {
        return NOT_NEEDED;
    }
    if (!isRecordingProvider(provider)) {
        return refuse('the provider cannot read the parent query and write its fingerprint');
    }
    const user = StoredRowReadUser(fallbackUser);
    if (!user) {
        return refuse('there is no user to read the parent query as');
    }
    let needed = false;
    for (const queryID of pending) {
        try {
            const state = await readParentApprovalStateAsync(provider, queryID, user);
            if (!state) {
                continue;
            }
            if (
                state.IsDefiner &&
                (!fallbackUser || !UserCanApproveQueries(fallbackUser, provider))
            ) {
                return { Needed: true, Done: false, DirectRefusal: QUERY_DEFINER_CHILD_WRITE_REFUSAL };
            }
            if (!state.NeedsRecording) {
                continue;
            }
            needed = true;
            await recordParentAsync(provider, queryID, user);
        } catch (e) {
            return refuse(messageOf(e));
        }
    }
    return { Needed: needed, Done: needed };
}

function refuse(reason: string): ParentFingerprintRecording {
    LogError(`[QueryParentFingerprint] Refusing a query child edit: ${reason}`);
    return { Needed: true, Done: false, Reason: reason };
}

/** The distinct, non-blank IDs whose parent save is not already running in this process. */
function pendingQueryIDs(queryIDs: ReadonlyArray<string | null | undefined>): string[] {
    const seen = new UUIDSet();
    const pending: string[] = [];
    for (const raw of queryIDs) {
        const id = raw?.trim();
        if (!id || seen.Has(id) || MJQueryEntityServer.IsSaveInProgress(id)) continue;
        seen.Add(id);
        pending.push(id);
    }
    return pending;
}

/**
 * Reads the stored parent query's approval and security mode in a single query.
 * Throws when the required approval columns cannot be read in full.
 */
async function readParentApprovalStateAsync(
    provider: RecordingProvider,
    queryID: string,
    user: UserInfo,
): Promise<{ NeedsRecording: boolean; IsDefiner: boolean } | null> {
    const requiredFields = ['Status', 'ApprovedFingerprint'];
    const read = await provider.RunView<{ Status: string | null; ApprovedFingerprint: string | null; SecurityMode?: string | null }>(
        {
            EntityName: 'MJ: Queries',
            ExtraFilter: `ID='${EscapeSQLString(queryID)}'`,
            Fields: [...requiredFields, 'SecurityMode'],
            ResultType: 'simple',
            BypassCache: true,
        },
        user,
    );
    if (!read.Success) {
        throw new Error(`the stored approval of query ${queryID} could not be read: ${read.ErrorMessage || 'unknown error'}`);
    }
    if (!read.Results?.length) {
        return null;
    }
    const row = read.Results[0];
    AssertStoredColumnsPresent(row, requiredFields, `approval of query ${queryID}`);
    const isDefiner = typeof row.SecurityMode === 'string' && row.SecurityMode.trim().toLowerCase() === 'definer';
    return {
        NeedsRecording: row.Status === 'Approved' && IsApprovedFingerprintMissing(row.ApprovedFingerprint),
        IsDefiner: isDefiner,
    };
}

/**
 * Records the parent's stored fingerprint inside the recording operation, then reads the stored row
 * again: the recording is done only when the fingerprint is on record (or the query stopped being
 * Approved). Throws otherwise, whatever the write reported.
 */
async function recordParentAsync(provider: RecordingProvider, queryID: string, user: UserInfo): Promise<void> {
    let detail = '';
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
            source: 'ServerEngine',
            allowedEntities: ['MJ: Queries'],
            userId: user.ID,
        },
        async () => {
            const query = await provider.GetEntityObject<MJQueryEntityServer>('MJ: Queries', user);
            if (!(query instanceof MJQueryEntityServer) || !await query.Load(queryID)) {
                throw new Error(`query ${queryID} could not be loaded to record its fingerprint`);
            }
            const written = await query.RecordMissingApprovedFingerprintAsync();
            if (!written && query.LatestResult && !query.LatestResult.Success) {
                detail = `: ${query.LatestResult.CompleteMessage}`;
            }
        },
    );
    if ((await readParentApprovalStateAsync(provider, queryID, user))?.NeedsRecording) {
        throw new Error(`the fingerprint of query ${queryID} is still not on record after recording it${detail}`);
    }
}
