/**
 * D55: the server's recorder for the fingerprint of an approved item that has none.
 *
 * `CanonFingerprintRecording` (in `@memberjunction/core-entities`) calls this the first time the
 * server evaluates a query, component, user view or dashboard that is Approved with no fingerprint on
 * record. It loads the record as the system user and asks the entity's server class to record the
 * fingerprint inside {@link CANON_RECORD_APPROVED_FINGERPRINT_OPERATION}; the server class recomputes
 * the fingerprint from the stored definition and leaves the approver and the approval time alone.
 *
 * Finding 76: the recording runs on a provider instance no other unit of work shares. Its write is
 * transactional (the locked concurrency check of Finding 74), and the recording is started without
 * being awaited, so on a shared instance its transaction would join, or be rolled back with, whatever
 * unit of work is open there. Each recording therefore gets its own
 * `CreateIndependentInstance()` of the evaluation's provider (the server's provider when the
 * evaluation's cannot make one): same database and pool, its own transaction stack. It is released
 * when the recording settles. With no provider that can make one, nothing is recorded: it never falls
 * back to a shared instance.
 */
import { BaseEntity, CompositeKey, LogError, Metadata, ServerOperationScopeManager, type IMetadataProvider } from '@memberjunction/core';
import {
    BaseCanonFingerprintRecorder,
    CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
    type CanonFingerprintRecordRequest,
} from '@memberjunction/core-entities';
import { UserCache } from '@memberjunction/generic-database-provider';
import { NormalizeUUID, RegisterClass } from '@memberjunction/global';
import { MJComponentEntityServer } from '../MJComponentEntityServer.server';
import { MJDashboardEntityServer } from '../MJDashboardEntityServer.server';
import { MJQueryEntityServer } from '../MJQueryEntityServer.server';
import { MJUserViewEntityServer } from '../MJUserViewEntityServer.server';

/** A provider that can make an independent instance (shared pool and metadata, its own transaction stack). */
interface IndependentInstanceSource {
    CreateIndependentInstance(): Promise<IMetadataProvider>;
}

/** An independent instance, released when the recording settles. */
interface ReleasableInstance {
    ReleaseIndependentInstance(): Promise<void>;
}

function canCreateIndependentInstance(provider: IMetadataProvider | null | undefined): provider is IMetadataProvider & IndependentInstanceSource {
    return !!provider && 'CreateIndependentInstance' in provider && typeof provider.CreateIndependentInstance === 'function';
}

function isReleasableInstance(provider: IMetadataProvider): provider is IMetadataProvider & ReleasableInstance {
    return 'ReleaseIndependentInstance' in provider && typeof provider.ReleaseIndependentInstance === 'function';
}

/** The four fingerprinted kinds D55 covers. */
const FINGERPRINTED_ENTITIES: ReadonlySet<string> = new Set(['mj: queries', 'mj: components', 'mj: user views', 'mj: dashboards']);

@RegisterClass(BaseCanonFingerprintRecorder, 'Server')
export class CanonFingerprintRecorderServer extends BaseCanonFingerprintRecorder {
    private static readonly MAX_CONCURRENT_WRITES = 4; // Cap parallel background D55 fingerprint writes on cold start so a graph load of many unrecorded rows never exhausts the DB connection pool
    private static activeWrites = 0;
    /** Background recordings waiting for a slot, first in, first out. `Resolve(true)` hands over a slot; `Resolve(false)` starts it outside the cap. */
    private static readonly writeWaiters: Array<{ Key: string; Resolve: (holdsSlot: boolean) => void }> = [];

    /** The same key `CanonFingerprintRecording` uses for the item (`NormalizeUUID`), so the two cannot drift. */
    private static keyOf(entityName: string, recordId: string): string {
        return `${entityName.trim().toLowerCase()}|${NormalizeUUID(recordId.trim())}`;
    }

    /**
     * Waits for a write slot. A foreground recording (a caller waits for it, Finding 78) never waits
     * and takes no slot; the cap applies to background recordings only.
     * @returns whether the caller holds a slot it must release
     */
    private static async acquireWriteSlot(key: string, foreground: boolean): Promise<boolean> {
        if (foreground) {
            return false;
        }
        if (CanonFingerprintRecorderServer.activeWrites < CanonFingerprintRecorderServer.MAX_CONCURRENT_WRITES) {
            CanonFingerprintRecorderServer.activeWrites++;
            return true;
        }
        return new Promise<boolean>((resolve) => {
            CanonFingerprintRecorderServer.writeWaiters.push({ Key: key, Resolve: resolve });
        });
    }

    private static releaseWriteSlot(holdsSlot: boolean): void {
        if (!holdsSlot) {
            return;
        }
        const next = CanonFingerprintRecorderServer.writeWaiters.shift();
        if (next) {
            next.Resolve(true);
        } else {
            CanonFingerprintRecorderServer.activeWrites = Math.max(0, CanonFingerprintRecorderServer.activeWrites - 1);
        }
    }

    /** A caller now waits for a queued background recording of this item: start it now, outside the cap (Finding 78). */
    public override Prioritize(entityName: string, recordId: string): void {
        const key = CanonFingerprintRecorderServer.keyOf(entityName, recordId);
        const index = CanonFingerprintRecorderServer.writeWaiters.findIndex((w) => w.Key === key);
        if (index >= 0) {
            const [waiter] = CanonFingerprintRecorderServer.writeWaiters.splice(index, 1);
            waiter.Resolve(false);
        }
    }

    public override async RecordMissingFingerprint(request: CanonFingerprintRecordRequest): Promise<boolean> {
        if (!FINGERPRINTED_ENTITIES.has(request.EntityName.trim().toLowerCase())) {
            return false;
        }
        const systemUser = UserCache.Instance.GetSystemUser();
        // The evaluation's provider first (same database as the item), then the server's; only ever an
        // independent instance of it, never the instance itself (Finding 76).
        const source = [request.Provider, Metadata.Provider].find(canCreateIndependentInstance); // global-provider-ok: only its CreateIndependentInstance() is used, which borrows the pool and metadata, never its transaction state
        if (!systemUser || !source) {
            LogError(`Canon: cannot record the fingerprint of ${request.EntityName} ${request.RecordID}: ${!systemUser ? 'no system user' : 'no provider can make an independent instance, and recording never writes on a shared one'}.`);
            return false;
        }
        const holdsSlot = await CanonFingerprintRecorderServer.acquireWriteSlot(
            CanonFingerprintRecorderServer.keyOf(request.EntityName, request.RecordID),
            request.Foreground === true,
        );
        let provider: IMetadataProvider | null = null;
        try {
            try {
                provider = await source.CreateIndependentInstance();
            } catch (e) {
                LogError(`Canon: cannot record the fingerprint of ${request.EntityName} ${request.RecordID}: no independent provider instance (${e instanceof Error ? e.message : String(e)}).`);
                return false;
            }
            const isolated = provider;
            return await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: CANON_RECORD_APPROVED_FINGERPRINT_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [request.EntityName],
                    userId: systemUser.ID,
                },
                async () => {
                    const record = await isolated.GetEntityObject<BaseEntity>(request.EntityName, CompositeKey.FromID(request.RecordID), systemUser); // first-pk-ok: the four fingerprinted kinds (queries, components, user views, dashboards) have the single key ID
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
            if (provider && isReleasableInstance(provider)) {
                await provider.ReleaseIndependentInstance().catch((e: Error) => LogError(`Canon: releasing the recording's provider instance failed: ${e.message}`));
            }
            CanonFingerprintRecorderServer.releaseWriteSlot(holdsSlot);
        }
    }
}
