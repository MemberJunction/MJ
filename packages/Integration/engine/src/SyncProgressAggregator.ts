import type { MapProgressSummary, SyncProgress, SyncProgressSnapshot } from './types.js';

interface PhaseCounters {
    processed: number;
    created: number;
    updated: number;
    deleted: number;
    skipped: number;
    errored: number;
}

interface MapProgressState {
    entityMapID: string;
    entityName: string;
    pull: PhaseCounters;
    push: PhaseCounters;
    completed: boolean;
}

/** Seed describing an entity map that already completed prior to a process restart. */
export interface PriorMapSeed {
    entityMapID: string;
    entityName?: string;
    processed: number;
    created: number;
    updated: number;
    deleted: number;
    skipped: number;
    errored: number;
}

/** Aggregate totals returned by {@link SyncProgressAggregator.GetPriorTotals}. */
export interface AggregatedProgressTotals {
    processed: number;
    created: number;
    updated: number;
    deleted: number;
    skipped: number;
    errored: number;
}

function emptyCounters(): PhaseCounters {
    return { processed: 0, created: 0, updated: 0, deleted: 0, skipped: 0, errored: 0 };
}

/**
 * Per-map, phase-aware live progress accumulator for a single sync run.
 *
 * Tracks monotonic counters independently for each entity map and direction phase
 * (Pull vs. Push), then derives the run-level {@link SyncProgressSnapshot} by summing
 * across maps and counting only maps explicitly marked completed.
 */
export class SyncProgressAggregator {
    private readonly maps = new Map<string, MapProgressState>();
    private readonly priorTotals: AggregatedProgressTotals = emptyCounters();
    private totalMaps: number;

    constructor(totalMaps: number, priorCompletedMaps: PriorMapSeed[] = []) {
        this.totalMaps = Math.max(totalMaps, priorCompletedMaps.length);
        for (const seed of priorCompletedMaps) {
            const key = seed.entityMapID.toLowerCase();
            this.maps.set(key, {
                entityMapID: seed.entityMapID,
                entityName: seed.entityName ?? '',
                pull: {
                    processed: seed.processed,
                    created: seed.created,
                    updated: seed.updated,
                    deleted: seed.deleted,
                    skipped: seed.skipped,
                    errored: seed.errored,
                },
                push: emptyCounters(),
                completed: true,
            });
            this.priorTotals.processed += seed.processed;
            this.priorTotals.created += seed.created;
            this.priorTotals.updated += seed.updated;
            this.priorTotals.deleted += seed.deleted;
            this.priorTotals.skipped += seed.skipped;
            this.priorTotals.errored += seed.errored;
        }
    }

    /** Updates the known total number of entity maps for the run. */
    public SetTotalMaps(totalMaps: number): void {
        if (totalMaps > this.totalMaps) {
            this.totalMaps = totalMaps;
        }
    }

    /** Returns the sum of counters seeded from maps completed before a resume. */
    public GetPriorTotals(): AggregatedProgressTotals {
        return { ...this.priorTotals };
    }

    /** Applies one per-map progress tick monotonically to the map's phase counters. */
    public Apply(progress: SyncProgress): void {
        if (progress.TotalEntityMaps > this.totalMaps) {
            this.totalMaps = progress.TotalEntityMaps;
        }
        const rawID = progress.EntityMapID ?? `idx:${progress.EntityMapIndex}`;
        const key = rawID.toLowerCase();
        let state = this.maps.get(key);
        if (!state) {
            state = {
                entityMapID: rawID,
                entityName: progress.EntityName ?? '',
                pull: emptyCounters(),
                push: emptyCounters(),
                completed: false,
            };
            this.maps.set(key, state);
        }

        if (progress.EntityName) {
            state.entityName = progress.EntityName;
        }

        // When a final MapCompleted tick arrives with combined (non-phase-scoped) totals for a
        // map that already accumulated both Pull and Push buckets, ensure the combined totals
        // never decrease while avoiding double-counting across buckets.
        if (progress.MapCompleted && !progress.Phase) {
            const currentProcessed = state.pull.processed + state.push.processed;
            const currentCreated = state.pull.created + state.push.created;
            const currentUpdated = state.pull.updated + state.push.updated;
            const currentDeleted = state.pull.deleted + state.push.deleted;
            const currentSkipped = state.pull.skipped + state.push.skipped;
            const currentErrored = state.pull.errored + state.push.errored;

            if (progress.RecordsProcessedInCurrentMap > currentProcessed) {
                state.pull.processed += progress.RecordsProcessedInCurrentMap - currentProcessed;
            }
            if (progress.RecordsCreatedInCurrentMap != null && progress.RecordsCreatedInCurrentMap > currentCreated) {
                state.pull.created += progress.RecordsCreatedInCurrentMap - currentCreated;
            }
            if (progress.RecordsUpdatedInCurrentMap != null && progress.RecordsUpdatedInCurrentMap > currentUpdated) {
                state.pull.updated += progress.RecordsUpdatedInCurrentMap - currentUpdated;
            }
            if (progress.RecordsDeletedInCurrentMap != null && progress.RecordsDeletedInCurrentMap > currentDeleted) {
                state.pull.deleted += progress.RecordsDeletedInCurrentMap - currentDeleted;
            }
            if (progress.RecordsSkippedInCurrentMap != null && progress.RecordsSkippedInCurrentMap > currentSkipped) {
                state.pull.skipped += progress.RecordsSkippedInCurrentMap - currentSkipped;
            }
            if (progress.RecordsErroredInCurrentMap != null && progress.RecordsErroredInCurrentMap > currentErrored) {
                state.pull.errored += progress.RecordsErroredInCurrentMap - currentErrored;
            }
            state.completed = true;
            return;
        }

        const bucket = progress.Phase === 'Push' ? state.push : state.pull;
        bucket.processed = Math.max(bucket.processed, progress.RecordsProcessedInCurrentMap);
        if (progress.RecordsCreatedInCurrentMap != null) {
            bucket.created = Math.max(bucket.created, progress.RecordsCreatedInCurrentMap);
        }
        if (progress.RecordsUpdatedInCurrentMap != null) {
            bucket.updated = Math.max(bucket.updated, progress.RecordsUpdatedInCurrentMap);
        }
        if (progress.RecordsDeletedInCurrentMap != null) {
            bucket.deleted = Math.max(bucket.deleted, progress.RecordsDeletedInCurrentMap);
        }
        if (progress.RecordsSkippedInCurrentMap != null) {
            bucket.skipped = Math.max(bucket.skipped, progress.RecordsSkippedInCurrentMap);
        }
        if (progress.RecordsErroredInCurrentMap != null) {
            bucket.errored = Math.max(bucket.errored, progress.RecordsErroredInCurrentMap);
        }
        if (progress.MapCompleted) {
            state.completed = true;
        }
    }

    /** Writes the exact derived run totals, active entity label, and bounded map list into snapshot. */
    public WriteInto(snapshot: SyncProgressSnapshot, maxSerializedMaps = 200): void {
        let processed = 0;
        let created = 0;
        let updated = 0;
        let deleted = 0;
        let skipped = 0;
        let errored = 0;
        let completed = 0;
        const activeNames: string[] = [];
        const summaries: MapProgressSummary[] = [];

        for (const m of this.maps.values()) {
            const p = m.pull.processed + m.push.processed;
            const c = m.pull.created + m.push.created;
            const u = m.pull.updated + m.push.updated;
            const d = m.pull.deleted + m.push.deleted;
            const s = m.pull.skipped + m.push.skipped;
            const e = m.pull.errored + m.push.errored;

            processed += p;
            created += c;
            updated += u;
            deleted += d;
            skipped += s;
            errored += e;
            if (m.completed) {
                completed++;
            } else if (m.entityName) {
                activeNames.push(m.entityName);
            }

            if (summaries.length < maxSerializedMaps) {
                summaries.push({
                    EntityMapID: m.entityMapID,
                    EntityName: m.entityName,
                    Processed: p,
                    Created: c,
                    Updated: u,
                    Deleted: d,
                    Skipped: s,
                    Errored: e,
                    Completed: m.completed,
                });
            }
        }

        snapshot.EntityMapsTotal = this.totalMaps;
        snapshot.EntityMapsCompleted = Math.min(completed, this.totalMaps);
        snapshot.RecordsProcessed = processed;
        snapshot.RecordsCreated = created;
        snapshot.RecordsUpdated = updated;
        snapshot.RecordsDeleted = deleted;
        snapshot.RecordsSkipped = skipped;
        snapshot.RecordsErrored = errored;
        snapshot.CurrentEntity = activeNames.length <= 2
            ? activeNames.join(', ')
            : `${activeNames.slice(0, 2).join(', ')} (+${activeNames.length - 2} more)`;
        snapshot.Maps = summaries;
    }
}
