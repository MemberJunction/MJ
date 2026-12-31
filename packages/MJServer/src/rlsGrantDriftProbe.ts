import { LogError, LogWarning, UserInfo } from '@memberjunction/core';
import { RecordAccessEngine, type RecordAccessDriftReport } from '@memberjunction/core-entities-server';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import {
    RegisterRecordAccessGrantDriftReader,
    RegisterRecordAccessGrantDriftStateReader,
    type HealthcheckGrantDriftState,
} from './eventLoopStallMonitor.js';

const RECORD_ACCESS_GRANTS_ENTITY_NAME = 'MJ: Record Access Grants';
const DEFAULT_DRIFT_PROBE_TIMEOUT_MS = 15_000; // 15s ceiling prevents background startup probe from holding DB connections

let latestProbeAttemptId = 0;
let startupProbeFailed = false;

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

/** Maps a drift report (and startup probe failure flag) to the `/healthcheck` grant drift state. */
export function GetGrantDriftStateFromReport(
    report: RecordAccessDriftReport | null | undefined,
    probeFailed: boolean = false
): HealthcheckGrantDriftState {
    if (probeFailed) {
        return { DriftDetected: false, ProbeStatus: 'not_checked' };
    }
    if (!report) {
        return { DriftDetected: false, ProbeStatus: null };
    }
    if (HasObservedGrantDrift(report)) {
        return { DriftDetected: true, ProbeStatus: 'drift_detected' };
    }
    if (report.ProbeStatus === 'not_checked' || report.Errors.length > 0 || !report.Healthy) {
        return { DriftDetected: false, ProbeStatus: 'not_checked' };
    }
    return { DriftDetected: false, ProbeStatus: 'clean' };
}

function readLastGrantDriftState(): HealthcheckGrantDriftState {
    return GetGrantDriftStateFromReport(RecordAccessEngine.Instance.LastDriftReport, startupProbeFailed);
}

function readLastGrantDriftStatus(): boolean {
    return readLastGrantDriftState().DriftDetected;
}

/** Resets in-memory startup probe failure tracking between unit tests. */
export function ResetStartupGrantDriftProbeStateForTesting(): void {
    latestProbeAttemptId = 0;
    startupProbeFailed = false;
}

RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);
RegisterRecordAccessGrantDriftStateReader(readLastGrantDriftState);

export interface StartupGrantDriftProbeOptions {
    /** Maximum duration to wait for `CheckGrants` before logging a timeout warning and returning `null`. */
    TimeoutMs?: number;
}

/**
 * Runs a read-only startup drift probe (`RecordAccessEngine.CheckGrants`) against Core ACL sources
 * and registered Tier-2 projectors, using direct queries when the login can read the grant and
 * closure tables and falling back to the count-only DB drift helper otherwise, so manual SQL
 * drift, missing helpers, or query failures surface clearly in MJAPI logs and `/healthcheck`
 * without blocking startup or mutating state.
 */
export async function ProbeRecordAccessGrantDriftAtStartup(
    provider: GenericDatabaseProvider,
    systemUser?: UserInfo | null,
    options?: StartupGrantDriftProbeOptions
): Promise<RecordAccessDriftReport | null> {
    RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);
    RegisterRecordAccessGrantDriftStateReader(readLastGrantDriftState);
    if (!provider.EntityByName(RECORD_ACCESS_GRANTS_ENTITY_NAME)) {
        return null;
    }
    const actor = systemUser ?? UserCache.Instance.GetSystemUser();
    if (!actor) {
        return null;
    }
    const attemptId = ++latestProbeAttemptId;
    startupProbeFailed = false;
    const timeoutMs = options?.TimeoutMs ?? DEFAULT_DRIFT_PROBE_TIMEOUT_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        const checkPromise = RecordAccessEngine.Instance.CheckGrants(
            actor,
            { PreferPrivilegedDriftHelper: true },
            provider
        );
        // Clear failure flag if a timed-out probe later resolves, and swallow late rejections.
        checkPromise.then(
            () => {
                if (attemptId === latestProbeAttemptId) {
                    startupProbeFailed = false;
                }
            },
            () => undefined
        );
        const report = await Promise.race([
            checkPromise,
            new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`Timed out after ${timeoutMs}ms`));
                }, timeoutMs);
                timer.unref?.();
            }),
        ]);
        if (attemptId === latestProbeAttemptId) {
            startupProbeFailed = false;
        }
        if (HasObservedGrantDrift(report)) {
            LogError(
                `[MJServer] RecordAccess grant drift detected at startup ` +
                    `(missing=${report.TotalMissing}, orphaned=${report.TotalOrphaned}, stale=${report.TotalStale}). ` +
                    `Run \`mj rls reconcile --rebuild-grants\` to repair projected grants, ` +
                    `or \`mj rls reconcile\` to refresh triggers and the drift-check helper.`
            );
        }
        if (report.ProbeStatus === 'not_checked' && report.Sources.length === 0 && report.Errors.length === 1) {
            LogWarning(`[MJServer] ${report.Errors[0]}`);
        } else if (report.Errors.length > 0) {
            const detail =
                report.Errors.length === 1
                    ? report.Errors[0]
                    : `${report.Errors[0]} (+${report.Errors.length - 1} more; run \`mj rls reconcile\` to install/refresh the drift-check helper or \`mj rls reconcile --check-grants\` with an exempt login)`;
            LogError(
                `[MJServer] RecordAccess grant drift probe encountered ${report.Errors.length} query error(s): ${detail}`
            );
        }
        return report;
    } catch (err) {
        if (attemptId === latestProbeAttemptId) {
            startupProbeFailed = true;
        }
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
