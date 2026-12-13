import { UUIDMap } from '@memberjunction/global';

/** What one completed dispatcher pass saw of one graph. */
export type IdleGraphObservation = {
    /**
     * A digest of every row the pass read for the graph. Two passes that load the same digest saw a
     * graph nobody touched in between — including this dispatcher, whose own writes change the rows
     * it reads next.
     */
    Fingerprint: string;
    /**
     * False when only a full pass can judge the graph's next moment, so it must be read every poll:
     * waiting steps whose time can come, a settlement being retried, or a pass that ran out of
     * capacity before it could claim everything eligible.
     */
    CanRest: boolean;
    /** Epoch ms of the earliest moment the graph needs a pass on its own (a scheduled retry), or null. */
    NextDueAt: number | null;
};

type IdleGraphEntry = {
    Fingerprint: string;
    /** Consecutive passes that loaded {@link IdleGraphEntry.Fingerprint} unchanged. */
    Streak: number;
    /** Epoch ms before which the dispatcher skips this graph. 0 when it is not resting. */
    RestUntil: number;
};

/**
 * Decides which active task graphs a dispatcher poll may skip re-reading.
 *
 * A graph stays "active" for as long as it has non-terminal work — which, for a step waiting on a
 * person or running for an hour on another instance, is a long time in which every 5-second poll
 * re-read the whole graph and found it unchanged. In production that read was most of the
 * database's load. Here, once two passes load an identical graph, the graph rests for twice the poll
 * interval, then four times, doubling up to a cap; any change resets it.
 *
 * Resting trades latency for load only where nothing in this process can say "look again": the
 * dispatcher wakes a graph at once on a kick (submit, retry, resume, a waiting step's signal), on a
 * step of it finishing here, and on a local save of its tasks or of any agent request (a person's
 * answer). A change made by another process is seen within the cap.
 */
export class IdleGraphBackoff {
    private readonly graphs = new UUIDMap<IdleGraphEntry>();

    /**
     * @param pollIntervalMs the dispatcher's poll interval — the first rest is twice this.
     * @param maxBackoffMs the longest rest. A value no greater than the poll interval turns resting off.
     */
    constructor(private readonly pollIntervalMs: number, private readonly maxBackoffMs: number) {
        if (!Number.isFinite(pollIntervalMs) || pollIntervalMs < 0) {
            throw new Error(`IdleGraphBackoff: the poll interval must be a finite number of ms >= 0, got ${String(pollIntervalMs)}`);
        }
        if (!Number.isFinite(maxBackoffMs) || maxBackoffMs < 0) {
            throw new Error(`IdleGraphBackoff: the max backoff must be a finite number of ms >= 0, got ${String(maxBackoffMs)}`);
        }
    }

    /** Off when the cap does not exceed the poll interval, and with a zero poll interval (no doubling base). */
    private get enabled(): boolean {
        return this.pollIntervalMs > 0 && this.maxBackoffMs > this.pollIntervalMs;
    }

    /** Whether a poll at `now` should skip the graph. */
    public IsResting(graphID: string, now: number): boolean {
        const entry = this.graphs.Get(graphID);
        return entry !== undefined && now < entry.RestUntil;
    }

    /** When the graph's current rest ends (0 when it is not resting), or null for an unknown graph. */
    public RestUntil(graphID: string): number | null {
        return this.graphs.Get(graphID)?.RestUntil ?? null;
    }

    /** Records a completed pass over the graph and starts, extends or ends its rest. */
    public Observe(graphID: string, observation: IdleGraphObservation, now: number): void {
        const previous = this.graphs.Get(graphID);
        const unchanged = previous !== undefined && previous.Fingerprint === observation.Fingerprint;
        if (!this.enabled || !observation.CanRest || !unchanged) {
            this.graphs.Set(graphID, { Fingerprint: observation.Fingerprint, Streak: 0, RestUntil: 0 });
            return;
        }
        const streak = previous.Streak + 1;
        const rest = Math.min(this.pollIntervalMs * 2 ** streak, this.maxBackoffMs);
        const restUntil = observation.NextDueAt === null ? now + rest : Math.min(now + rest, observation.NextDueAt);
        this.graphs.Set(graphID, { Fingerprint: observation.Fingerprint, Streak: streak, RestUntil: restUntil });
    }

    /**
     * Ends the graph's rest and its streak, so the next poll reads it. The fingerprint is dropped too:
     * a pass already in flight may have loaded the graph before the change that caused this wake, and
     * its observation must not count as "unchanged" and put the graph straight back to rest.
     */
    public Wake(graphID: string): void {
        if (this.graphs.Get(graphID)) this.graphs.Set(graphID, { Fingerprint: '', Streak: 0, RestUntil: 0 });
    }

    /** {@link Wake} for every graph. */
    public WakeAll(): void {
        for (const graphID of [...this.graphs.Keys()]) this.Wake(graphID);
    }

    /** Drops a graph that is no longer active (settled, emptied, or gone from the active set). */
    public Forget(graphID: string): void {
        this.graphs.Delete(graphID);
    }

    /** IDs of every graph being tracked — for pruning those that left the active set. */
    public TrackedGraphIDs(): string[] {
        return [...this.graphs.Keys()];
    }
}
