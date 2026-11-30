/**
 * D55: the server's recorder for the fingerprint of an approved item that has none.
 *
 * `CanonFingerprintRecording` (in `@memberjunction/core-entities`) calls this the first time the
 * server evaluates a query, component, user view or dashboard that is Approved with no fingerprint on
 * record. It loads the record as the system user and asks the entity's server class to record the
 * fingerprint inside {@link CANON_RECORD_APPROVED_FINGERPRINT_OPERATION}; the server class recomputes
 * the fingerprint from the stored definition and leaves the approver and the approval time alone.
 */
import { BaseEntity, CompositeKey, LogError, Metadata, ServerOperationScopeManager } from '@memberjunction/core';
import {
    BaseCanonFingerprintRecorder,
    CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
    type CanonFingerprintRecordRequest,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { RegisterClass } from '@memberjunction/global';
import { MJComponentEntityServer } from '../MJComponentEntityServer.server';
import { MJDashboardEntityServer } from '../MJDashboardEntityServer.server';
import { MJQueryEntityServer } from '../MJQueryEntityServer.server';
import { MJUserViewEntityServer } from '../MJUserViewEntityServer.server';

/** The four fingerprinted kinds D55 covers. */
const FINGERPRINTED_ENTITIES: ReadonlySet<string> = new Set(['mj: queries', 'mj: components', 'mj: user views', 'mj: dashboards']);

@RegisterClass(BaseCanonFingerprintRecorder, 'Server')
export class CanonFingerprintRecorderServer extends BaseCanonFingerprintRecorder {
    private static readonly MAX_CONCURRENT_WRITES = 4; // Cap parallel D55 fingerprint writes on cold start so a graph load of many unrecorded rows never exhausts the DB connection pool
    private static activeWrites = 0;
    private static readonly writeWaiters: Array<() => void> = [];

    private static async acquireWriteSlot(): Promise<void> {
        if (CanonFingerprintRecorderServer.activeWrites < CanonFingerprintRecorderServer.MAX_CONCURRENT_WRITES) {
            CanonFingerprintRecorderServer.activeWrites++;
            return;
        }
        await new Promise<void>((resolve) => {
            CanonFingerprintRecorderServer.writeWaiters.push(resolve);
        });
    }

    private static releaseWriteSlot(): void {
        const next = CanonFingerprintRecorderServer.writeWaiters.shift();
        if (next) {
            next();
        } else {
            CanonFingerprintRecorderServer.activeWrites = Math.max(0, CanonFingerprintRecorderServer.activeWrites - 1);
        }
    }

    public override async RecordMissingFingerprint(request: CanonFingerprintRecordRequest): Promise<boolean> {
        if (!FINGERPRINTED_ENTITIES.has(request.EntityName.trim().toLowerCase())) {
            return false;
        }
        const systemUser = UserCache.Instance.GetSystemUser();
        const provider = Metadata.Provider ?? request.Provider; // global-provider-ok: D55 fingerprint recording writes on the server's own provider rather than the evaluation's request provider so it never joins or rolls back with a reader's transaction
        if (!systemUser || !provider) {
            LogError(`Canon: cannot record the fingerprint of ${request.EntityName} ${request.RecordID}: no system user or provider.`);
            return false;
        }
        await CanonFingerprintRecorderServer.acquireWriteSlot();
        try {
            return await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [request.EntityName],
                    userId: systemUser.ID,
                },
                async () => {
                    const record = await provider.GetEntityObject<BaseEntity>(request.EntityName, CompositeKey.FromID(request.RecordID), systemUser); // first-pk-ok: the four fingerprinted kinds (queries, components, user views, dashboards) have the single key ID
                    if (!record?.IsSaved) {
                        return false;
                    }
                    if (
                        record instanceof MJQueryEntityServer ||
                        record instanceof MJComponentEntityServer ||
                        record instanceof MJUserViewEntityServer ||
                        record instanceof MJDashboardEntityServer
                    ) {
                        const written = await record.RecordMissingApprovedFingerprintAsync();
                        if (!written && record.LatestResult && !record.LatestResult.Success) {
                            LogError(`Canon: recording the fingerprint of ${request.EntityName} ${request.RecordID} failed: ${record.LatestResult.CompleteMessage}`);
                        }
                        return written;
                    }
                    return false;
                },
            );
        } finally {
            CanonFingerprintRecorderServer.releaseWriteSlot();
        }
    }
}
