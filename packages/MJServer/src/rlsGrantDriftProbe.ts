import { LogError, UserInfo } from '@memberjunction/core';
import { RecordAccessEngine, type RecordAccessDriftReport } from '@memberjunction/core-entities-server';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import { RegisterRecordAccessGrantDriftReader } from './eventLoopStallMonitor.js';

const RECORD_ACCESS_GRANTS_ENTITY_NAME = 'MJ: Record Access Grants';
const DEFAULT_DRIFT_PROBE_TIMEOUT_MS = 15_000; // 15s ceiling prevents background startup probe from holding DB connections

/** Returns `true` only when actual missing, orphaned, or stale grant drift was observed (never for query errors alone). */
export function HasObservedGrantDrift(report: RecordAccessDriftReport | null | undefined): boolean {
    if (!report) {
        return false;
    }
    return (
        report.TotalMissing > 0 ||
        report.TotalOrphaned > 0 ||
        report.TotalStale > 0 ||
        report.Sources.some((source) => source.HasDrift)
    );
}

function readLastGrantDriftStatus(): boolean {
    return HasObservedGrantDrift(RecordAccessEngine.Instance.LastDriftReport);
}

RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);

export interface StartupGrantDriftProbeOptions {
    /** Maximum duration to wait for `CheckGrants` before logging a timeout warning and returning `null`. */
    TimeoutMs?: number;
}

/**
 * Runs a read-only startup drift probe (`RecordAccessEngine.CheckGrants`) against Core ACL sources
 * and registered Tier-2 projectors so manual SQL drift or missed migrations surface immediately
 * in MJAPI logs and `/healthcheck` (`grantDriftDetected: true`) without blocking startup or mutating state.
 */
export async function ProbeRecordAccessGrantDriftAtStartup(
    provider: GenericDatabaseProvider,
    systemUser?: UserInfo | null,
    options?: StartupGrantDriftProbeOptions
): Promise<RecordAccessDriftReport | null> {
    RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);
    if (!provider.EntityByName(RECORD_ACCESS_GRANTS_ENTITY_NAME)) {
        return null;
    }
    const actor = systemUser ?? UserCache.Instance.GetSystemUser();
    if (!actor) {
        return null;
    }
    const timeoutMs = options?.TimeoutMs ?? DEFAULT_DRIFT_PROBE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const checkPromise = RecordAccessEngine.Instance.CheckGrants(actor, undefined, provider);
        const report = await Promise.race([
            checkPromise,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`Timed out after ${timeoutMs}ms`));
                }, timeoutMs);
                timer.unref?.();
            }),
        ]);
        if (HasObservedGrantDrift(report)) {
            LogError(
                `[MJServer] RecordAccess grant drift detected at startup ` +
                    `(missing=${report.TotalMissing}, orphaned=${report.TotalOrphaned}, stale=${report.TotalStale}). ` +
                    `Run \`mj rls reconcile --rebuild-grants\` to repair projected grants.`
            );
        }
        if (report.Errors.length > 0) {
            LogError(
                `[MJServer] RecordAccess grant drift probe encountered ${report.Errors.length} query error(s): ${report.Errors.join('; ')}`
            );
        }
        return report;
    } catch (err) {
        LogError(
            `[MJServer] Failed to run startup RecordAccess grant drift probe: ${err instanceof Error ? err.message : String(err)}`
        );
        return null;
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}
