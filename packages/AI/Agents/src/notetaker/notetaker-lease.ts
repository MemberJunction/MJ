import { randomUUID } from 'node:crypto';
import { EntitySaveOptions } from '@memberjunction/core';
import { MJNotetakerSessionEntity } from '@memberjunction/core-entities';
import { NotetakerPolicyError } from './notetaker-types';

/** Per-invocation lease stored inside `ConfigurationJSON._lease` so MJCore three-way concurrency checks reject racing writers (`ADV-5`). */
export interface NotetakerExecutionLease {
    token: string;
    phase: 'Transcribing' | 'Enhancing' | 'Purging';
    claimedAt: string;
    heartbeatAt: string;
}

/** A purge deletes rows of one session and takes seconds; 15 minutes, as for `Enhancing`, means its process stopped. */
const STALE_PURGING_RECLAIM_MS = 15 * 60 * 1000;

/** Reads the active `_lease` object from `ConfigurationJSON`, or `null` if absent/invalid. */
export function ReadNotetakerLease(configJson: string | null | undefined): NotetakerExecutionLease | null {
    if (!configJson || !configJson.trim()) return null;
    try {
        const parsed = JSON.parse(configJson) as Record<string, unknown>;
        const lease = parsed['_lease'];
        if (
            lease &&
            typeof lease === 'object' &&
            typeof (lease as Record<string, unknown>)['token'] === 'string' &&
            ((lease as Record<string, unknown>)['phase'] === 'Transcribing' ||
                (lease as Record<string, unknown>)['phase'] === 'Enhancing' ||
                (lease as Record<string, unknown>)['phase'] === 'Purging') &&
            typeof (lease as Record<string, unknown>)['heartbeatAt'] === 'string'
        ) {
            return lease as NotetakerExecutionLease;
        }
    } catch {
        // Non-object or malformed configuration JSON — treat as no lease
    }
    return null;
}

/** Returns a new `ConfigurationJSON` string with `_lease` set to the given unique per-caller lease. */
export function WriteNotetakerLease(configJson: string | null | undefined, lease: NotetakerExecutionLease): string {
    let base: Record<string, unknown> = {};
    if (configJson && configJson.trim()) {
        try {
            const parsed = JSON.parse(configJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                base = { ...(parsed as Record<string, unknown>) };
            }
        } catch {
            base = {};
        }
    }
    base['_lease'] = lease;
    return JSON.stringify(base);
}

/** Returns a `ConfigurationJSON` string with `_lease` removed (or `null` if no other keys remain). */
export function ClearNotetakerLease(configJson: string | null | undefined): string | null {
    if (!configJson || !configJson.trim()) return null;
    try {
        const parsed = JSON.parse(configJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const copy = { ...(parsed as Record<string, unknown>) };
            delete copy['_lease'];
            return Object.keys(copy).length > 0 ? JSON.stringify(copy) : null;
        }
    } catch {
        return configJson;
    }
    return null;
}

/** Returns true if a lease (or fallback `__mj_UpdatedAt`) is older than `staleMs`. */
export function IsNotetakerLeaseStale(
    lease: NotetakerExecutionLease | null,
    fallbackUpdatedAt: Date | null | undefined,
    now: Date,
    staleMs: number
): boolean {
    const refMs = lease
        ? Date.parse(lease.heartbeatAt)
        : fallbackUpdatedAt instanceof Date
          ? fallbackUpdatedAt.getTime()
          : NaN;
    if (!Number.isFinite(refMs)) return false;
    return now.getTime() - refMs >= staleMs;
}

/** Returns true while another process holds a purge lease that is not stale. */
export function IsNotetakerPurgeActive(configJson: string | null | undefined, now: Date): boolean {
    const lease = ReadNotetakerLease(configJson);
    return lease?.phase === 'Purging' && !IsNotetakerLeaseStale(lease, null, now, STALE_PURGING_RECLAIM_MS);
}

/** Takes a purge lease on an expired `Failed` session without changing its status. Returns false when the save is refused. */
export async function ClaimNotetakerPurgeLease(session: MJNotetakerSessionEntity, now: Date): Promise<boolean> {
    const observedConfigJson = session.ConfigurationJSON ?? null;
    const nowIso = now.toISOString();
    session.ConfigurationJSON = WriteNotetakerLease(observedConfigJson, {
        token: randomUUID(),
        phase: 'Purging',
        claimedAt: nowIso,
        heartbeatAt: nowIso,
    });
    return session.Save(BuildLeaseReleaseSaveOptions(session.Status, observedConfigJson));
}

/**
 * Atomically claims a `NotetakerSession` under a unique per-caller GUID token in `ConfigurationJSON._lease`
 * using `ConcurrencyCheck: 'enforce'`. Because each caller writes a distinct GUID, MJCore's three-way
 * `DetectFieldConcurrencyConflicts` (`stored !== baseline && stored !== new`) rejects every racing loser
 * even when both callers write the same `Status` value (e.g. retry from `Failed`, stale reclaim, or `Enhancing`).
 */
export async function ClaimNotetakerSessionLease(params: {
    Session: MJNotetakerSessionEntity;
    ObservedStatus: MJNotetakerSessionEntity['Status'];
    TargetStatus: 'Transcribing' | 'Enhancing';
    Now: Date;
    SetEndedAt?: boolean;
}): Promise<{ ClaimToken: string; ClaimedAtIso: string; ClaimedConfigJson: string }> {
    const { Session, ObservedStatus, TargetStatus, Now, SetEndedAt } = params;
    const baselineConfigJson = Session.ConfigurationJSON ?? null;
    if (IsNotetakerPurgeActive(baselineConfigJson, Now)) {
        throw new NotetakerPolicyError('INVALID_STATE', `The recording of NotetakerSession '${Session.ID}' is being purged.`);
    }
    const claimToken = randomUUID();
    const claimedAtIso = Now.toISOString();
    const claimedConfigJson = WriteNotetakerLease(baselineConfigJson, {
        token: claimToken,
        phase: TargetStatus,
        claimedAt: claimedAtIso,
        heartbeatAt: claimedAtIso,
    });
    const opts = new EntitySaveOptions();
    opts.ConcurrencyCheck = 'enforce';
    opts.ConcurrencyBaseline = { Status: ObservedStatus, ConfigurationJSON: baselineConfigJson };
    Session.Status = TargetStatus;
    if (SetEndedAt) {
        Session.EndedAt = Session.EndedAt ?? Now;
    }
    Session.ConfigurationJSON = claimedConfigJson;
    if (!(await Session.Save(opts))) {
        throw new NotetakerPolicyError(
            'INVALID_STATE',
            `Could not claim NotetakerSession '${Session.ID}' for ${TargetStatus.toLowerCase()}: ${
                Session.LatestResult?.CompleteMessage || Session.LatestResult?.Message || 'Concurrent status transition or save failure'
            }`
        );
    }
    return { ClaimToken: claimToken, ClaimedAtIso: claimedAtIso, ClaimedConfigJson: claimedConfigJson };
}

/** Renews an active lease's `heartbeatAt` conditionally on our own `ClaimedConfigJson` (`ADV-23`). */
export async function RenewNotetakerSessionLease(params: {
    Session: MJNotetakerSessionEntity;
    Phase: 'Transcribing' | 'Enhancing';
    ClaimToken: string;
    ClaimedAtIso: string;
    CurrentClaimedConfigJson: string;
    Now: Date;
}): Promise<string> {
    const { Session, Phase, ClaimToken, ClaimedAtIso, CurrentClaimedConfigJson, Now } = params;
    const nextConfig = WriteNotetakerLease(CurrentClaimedConfigJson, {
        token: ClaimToken,
        phase: Phase,
        claimedAt: ClaimedAtIso,
        heartbeatAt: Now.toISOString(),
    });
    const opts = new EntitySaveOptions();
    opts.ConcurrencyCheck = 'enforce';
    opts.ConcurrencyBaseline = { Status: Phase, ConfigurationJSON: CurrentClaimedConfigJson };
    Session.ConfigurationJSON = nextConfig;
    return (await Session.Save(opts)) ? nextConfig : CurrentClaimedConfigJson;
}

/** Creates an enforced `EntitySaveOptions` conditioned on both expected `Status` and our active `ConfigurationJSON` lease. */
export function BuildLeaseReleaseSaveOptions(
    expectedStatus: MJNotetakerSessionEntity['Status'],
    claimedConfigJson: string | null
): EntitySaveOptions {
    const opts = new EntitySaveOptions();
    opts.ConcurrencyCheck = 'enforce';
    opts.ConcurrencyBaseline = { Status: expectedStatus, ConfigurationJSON: claimedConfigJson };
    return opts;
}
