/**
 * Offline sync engine (P3.2) — drains the {@link ./offline-queue!list offline
 * mutation queue} back to MJAPI once connectivity returns.
 *
 * {@link ReplayQueue} walks the queue oldest-first and, for each entry, re-drives
 * a `BaseEntity` save deterministically: it loads the entity via
 * `Metadata.GetEntityObject` + `InnerLoad(CompositeKey.FromID(pk))` (mirroring the
 * write path in `services/record-edit.ts`), applies the captured scalar fields, and
 * calls `Save()`.
 *
 * The two failure modes are handled differently, keyed on the real behavior of
 * `BaseEntity.Save()`:
 * - **Business failure** — `Save()` returns `false` (validation, permissions, FK).
 *   These cannot be auto-resolved by retrying, so the entry is dropped (removed)
 *   with a logged error and counted as `failed`.
 * - **Network / transport failure** — `Save()` (or the load) *throws*. That is the
 *   "still offline" signal, so replay stops immediately, leaving this and all later
 *   entries queued for the next attempt. The entry's `lastError` is stamped.
 *
 * The pass is idempotent and safe to call repeatedly: an in-flight guard collapses
 * concurrent invocations onto the same promise.
 */
import { Metadata, CompositeKey, type BaseEntity } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { GetGeneration, Has, list, remove, RecordError, type OfflineMutation } from '@/data/offline-queue';

/** The tally returned by a replay pass. */
export type ReplayResult = {
    /** Number of mutations successfully written to the server this pass. */
    synced: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
    /** Number of mutations dropped due to unrecoverable business failures this pass. */
    failed: number;  // case-violation-ok-legacy-back-compat: the old name is also read off a value typed `any`, where a rename would compile and silently return undefined
};

type InFlightReplay = {
    promise: Promise<ReplayResult>;
    expectedUserId: string | undefined;
    queueGen: number;
    syncGen: number;
    liveUserId: string | undefined;
};

/** Monotonic generation incremented when an in-flight replay pass is cancelled or superseded. */
let syncGeneration = 0;

/** The active replay pass, shared only by callers in the same session and generation. */
let inFlight: InFlightReplay | null = null;

/** Cancel any in-flight replay pass so pending iterations stop before loading or saving. */
export function CancelReplay(): void {
    syncGeneration += 1;
    inFlight = null;
}

function sameUserId(a: string | undefined, b: string | undefined): boolean {
    if (a === undefined && b === undefined) return true;
    if (a === undefined || b === undefined) return false;
    return UUIDsEqual(a, b);
}

function isGenerationValid(queueGen: number, syncGen: number): boolean {
    return GetGeneration() === queueGen && syncGeneration === syncGen;
}

type ActiveUserResolution =
    | { aborted: true }
    | { aborted: false; activeUserId: string | undefined };

/**
 * Resolve the active user ID from the live provider and caller expectation.
 * Signals abort when the provider session disappears or switches users mid-pass.
 */
function resolveActiveUserId(
    expectedUserId: string | undefined,
    initialLiveUserId: string | undefined,
    hadProviderAtStart: boolean,
): ActiveUserResolution {
    const liveProvider = Metadata.Provider;  // global-provider-ok: single-provider mobile client
    const liveUserId = liveProvider?.CurrentUser?.ID;

    if (hadProviderAtStart && !liveProvider) {
        return { aborted: true };
    }
    if (liveProvider) {
        if (initialLiveUserId && (!liveUserId || !UUIDsEqual(initialLiveUserId, liveUserId))) {
            return { aborted: true };
        }
        if (expectedUserId && (!liveUserId || !UUIDsEqual(expectedUserId, liveUserId))) {
            return { aborted: true };
        }
        return { aborted: false, activeUserId: liveUserId };
    }
    return { aborted: false, activeUserId: expectedUserId };
}

/** Extract a human-readable message from an unknown thrown value. */
function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/**
 * Load the target entity for a mutation. Creates a fresh entity object; for an
 * update it also `InnerLoad`s the existing row by primary key.
 *
 * @param md    The metadata provider to source the entity object from.
 * @param entry The mutation describing the entity + key.
 * @returns The loaded/new entity, or `null` when an update's row cannot be found.
 * @throws Propagates transport/network errors from the load (the "offline" signal).
 */
async function loadTarget(md: Metadata, entry: OfflineMutation): Promise<BaseEntity | null> {
    const record = await md.GetEntityObject<BaseEntity>(entry.entityName);
    if (entry.op === 'create') {
        record.NewRecord();
        return record;
    }
    if (!entry.primaryKey) return null;
    // Arbitrary entity: resolve the key column from metadata instead of assuming `ID`.
    const loaded = await record.InnerLoad(CompositeKey.FromURLSegment(md.EntityByName(entry.entityName), entry.primaryKey));
    return loaded ? record : null;
}

/** Apply the queued scalar field values onto the entity via `Set`. */
function applyChangedFields(record: BaseEntity, entry: OfflineMutation): void {
    for (const [field, value] of Object.entries(entry.changedFields)) {
        record.Set(field, value);
    }
}

/**
 * The outcome of replaying a single entry: `'synced'` (saved, remove it),
 * `'dropped'` (unrecoverable business failure, remove it), `'offline'` (a throw
 * occurred — stop the whole pass and leave everything queued), or `'aborted'`
 * (the session or queue generation changed — stop without mutating state).
 */
type EntryOutcome = 'synced' | 'dropped' | 'offline' | 'aborted';

type ReplayContext = {
    expectedUserId: string | undefined;
    initialLiveUserId: string | undefined;
    hadProviderAtStart: boolean;
    queueGen: number;
    syncGen: number;
};

/** Returns true when `entry` is still queued and eligible to execute under the current session. */
function canExecuteEntry(entry: OfflineMutation, ctx: ReplayContext): boolean {
    if (!isGenerationValid(ctx.queueGen, ctx.syncGen)) return false;
    if (!Has(entry.id)) return false;
    const resolved = resolveActiveUserId(ctx.expectedUserId, ctx.initialLiveUserId, ctx.hadProviderAtStart);
    if (resolved.aborted) return false;
    if (entry.UserID) {
        if (!resolved.activeUserId || !UUIDsEqual(entry.UserID, resolved.activeUserId)) {
            return false;
        }
    }
    return true;
}

/**
 * Replay one queued mutation. Never throws — a transport throw is caught and
 * reported as `'offline'` so the caller can stop cleanly.
 *
 * @param entry The mutation to replay.
 * @param ctx   Session and generation state captured at the start of the pass.
 * @returns The {@link EntryOutcome} for this entry.
 */
async function replayEntry(entry: OfflineMutation, ctx: ReplayContext): Promise<EntryOutcome> {
    if (!canExecuteEntry(entry, ctx)) {
        return 'aborted';
    }
    try {
        const record = await loadTarget(new Metadata(), entry);  // global-provider-ok: single-provider mobile client (one MJAPI connection via useMJ()); no per-provider threading
        if (!canExecuteEntry(entry, ctx)) {
            return 'aborted';
        }
        if (!record) {
            // The row is gone (deleted since queuing) — nothing to replay against.
            console.error(`[offline-sync] dropping ${entry.entityName} ${entry.primaryKey}: record not found`);
            remove(entry.id);
            return 'dropped';
        }
        applyChangedFields(record, entry);
        if (!canExecuteEntry(entry, ctx)) {
            return 'aborted';
        }

        const saved = await record.Save();
        if (!isGenerationValid(ctx.queueGen, ctx.syncGen)) {
            return 'aborted';
        }
        if (saved) {
            remove(entry.id);
            return 'synced';
        }
        // Save returned false → a business failure retrying cannot fix. Drop it.
        console.error(
            `[offline-sync] dropping ${entry.entityName} ${entry.primaryKey}: ` +
                `${record.LatestResult?.CompleteMessage ?? 'save failed'}`,
        );
        remove(entry.id);
        return 'dropped';
    } catch (error) {
        if (!isGenerationValid(ctx.queueGen, ctx.syncGen)) {
            return 'aborted';
        }
        // A throw means transport/network failure — we are still offline. Keep it queued.
        RecordError(entry.id, errorMessage(error));
        return 'offline';
    }
}

/** Drain the queue oldest-first, stopping on the first offline signal or session change. */
async function drainQueue(ctx: ReplayContext): Promise<ReplayResult> {
    let synced = 0;
    let failed = 0;

    for (const entry of list()) {
        if (!isGenerationValid(ctx.queueGen, ctx.syncGen)) {
            break;
        }
        if (!Has(entry.id)) {
            continue;
        }
        const resolved = resolveActiveUserId(ctx.expectedUserId, ctx.initialLiveUserId, ctx.hadProviderAtStart);
        if (resolved.aborted) {
            break;
        }
        if (entry.UserID) {
            if (!resolved.activeUserId) {
                break;
            }
            if (!UUIDsEqual(entry.UserID, resolved.activeUserId)) {
                console.warn(
                    `[offline-sync] dropping cross-user mutation ${entry.id} (${entry.entityName}): queued by a different user`,
                );
                remove(entry.id);
                failed += 1;
                continue;
            }
        }
        const outcome = await replayEntry(entry, ctx);
        if (outcome === 'synced') synced += 1;
        else if (outcome === 'dropped') failed += 1;
        else break; // 'offline' or 'aborted' — stop draining immediately.
    }
    return { synced, failed };
}

/**
 * Replay every pending mutation against MJAPI. Successful saves are removed from
 * the queue; unrecoverable business failures and mismatched-user entries are dropped
 * and counted; the first network throw stops the pass, leaving the rest queued.
 *
 * Concurrent calls within the same user session and queue generation share one
 * in-flight pass; calls after a queue clear or session change start a fresh pass.
 *
 * @param expectedUserId Optional authenticated user ID used to verify mutation ownership.
 * @returns A {@link ReplayResult} tallying what synced and what was dropped.
 */
export async function ReplayQueue(expectedUserId?: string): Promise<ReplayResult> {
    const currentQueueGen = GetGeneration();
    const currentLiveProvider = Metadata.Provider;  // global-provider-ok: single-provider mobile client
    const currentLiveUserId = currentLiveProvider?.CurrentUser?.ID;

    if (
        inFlight &&
        inFlight.queueGen === currentQueueGen &&
        inFlight.syncGen === syncGeneration &&
        sameUserId(inFlight.expectedUserId, expectedUserId) &&
        sameUserId(inFlight.liveUserId, currentLiveUserId)
    ) {
        return inFlight.promise;
    }

    if (inFlight) {
        syncGeneration += 1;
    }

    const ctx: ReplayContext = {
        expectedUserId,
        initialLiveUserId: currentLiveUserId,
        hadProviderAtStart: Boolean(currentLiveProvider),
        queueGen: currentQueueGen,
        syncGen: syncGeneration,
    };

    const run: InFlightReplay = {
        promise: null as unknown as Promise<ReplayResult>,
        expectedUserId,
        queueGen: ctx.queueGen,
        syncGen: ctx.syncGen,
        liveUserId: currentLiveUserId,
    };
    run.promise = drainQueue(ctx).finally(() => {
        if (inFlight === run) {
            inFlight = null;
        }
    });
    inFlight = run;
    return run.promise;
}

/**
 * Manually trigger a replay pass. Thin, intention-revealing alias over
 * {@link ReplayQueue} for UI "Sync now" affordances.
 *
 * @param expectedUserId Optional authenticated user ID used to verify mutation ownership.
 * @returns The {@link ReplayResult} of the pass.
 */
export async function SyncNow(expectedUserId?: string): Promise<ReplayResult> {
    return ReplayQueue(expectedUserId);
}
