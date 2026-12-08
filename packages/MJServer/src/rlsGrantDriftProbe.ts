import { LogError, UserInfo } from '@memberjunction/core';
import { RecordAccessEngine, type RecordAccessDriftReport } from '@memberjunction/core-entities-server';
import { GenericDatabaseProvider, UserCache } from '@memberjunction/generic-database-provider';
import { RegisterRecordAccessGrantDriftReader } from './eventLoopStallMonitor.js';

const RECORD_ACCESS_GRANTS_ENTITY_NAME = 'MJ: Record Access Grants';

function readLastGrantDriftStatus(): boolean {
    const report = RecordAccessEngine.Instance.LastDriftReport;
    return Boolean(report && !report.Healthy);
}

RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);

/**
 * Runs a read-only startup drift probe (`RecordAccessEngine.CheckGrants`) against Core ACL sources
 * and registered Tier-2 projectors so manual SQL drift or missed migrations surface immediately
 * in MJAPI logs and `/healthcheck` (`grantDriftDetected: true`) without mutating database state.
 */
export async function ProbeRecordAccessGrantDriftAtStartup(
    provider: GenericDatabaseProvider,
    systemUser?: UserInfo | null
): Promise<RecordAccessDriftReport | null> {
    RegisterRecordAccessGrantDriftReader(readLastGrantDriftStatus);
    if (!provider.EntityByName(RECORD_ACCESS_GRANTS_ENTITY_NAME)) {
        return null;
    }
    const actor = systemUser ?? UserCache.Instance.GetSystemUser();
    if (!actor) {
        return null;
    }
    try {
        const report = await RecordAccessEngine.Instance.CheckGrants(actor, undefined, provider);
        if (!report.Healthy) {
            LogError(
                `[MJServer] RecordAccess grant drift detected at startup ` +
                    `(missing=${report.TotalMissing}, orphaned=${report.TotalOrphaned}, stale=${report.TotalStale}). ` +
                    `Run \`mj rls reconcile --rebuild-grants\` to repair projected grants.`
            );
        }
        return report;
    } catch (err) {
        LogError(
            `[MJServer] Failed to run startup RecordAccess grant drift probe: ${err instanceof Error ? err.message : String(err)}`
        );
        return null;
    }
}
