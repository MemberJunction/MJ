import { UserIDKey } from './userCacheIndex.js';

/**
 * Orders the database reads that `UserCache` applies, per user, so a read that started earlier
 * never overwrites what a read that started later already applied.
 *
 * Each read takes a number from {@link BeginRead} right before it is issued. Before it applies a
 * user (an add, a replace, or a removal) it {@link Claim}s that user with its number; the claim
 * succeeds only when no newer read has applied that user yet. A removal claims too, so the entry
 * it leaves behind is a tombstone: an older lookup that finishes later cannot put the user back.
 *
 * A full reload sets a watermark with {@link NoteFullSwap}: every user it swapped in counts as
 * applied at its number, so per-user entries at or below it are dropped and the map holds only the
 * users changed since the last full reload.
 */
export class UserReadOrder {
    /** The last number handed out; only ever increases. */
    private _lastSeq: number = 0;
    /** The read number of the last full reload swapped in; every user without an entry has it. */
    private _watermark: number = 0;
    /** The read number that last applied each user changed since the last full reload, by normalized ID. */
    private readonly _applied = new Map<string, number>();

    /** The next read number. Call right before the database read starts. */
    public BeginRead(): number {
        return ++this._lastSeq;
    }

    /**
     * Whether a read numbered `readSeq` may apply `userID`: true (and recorded) when it started after
     * the read that last applied that user; false, recording nothing, when a newer read got there first.
     */
    public Claim(userID: string, readSeq: number): boolean {
        const key = UserIDKey(userID);
        if (!key) {
            return false;
        }
        const recorded = this._applied.get(key) ?? this._watermark;
        if (readSeq <= recorded) {
            return false;
        }
        this._applied.set(key, readSeq);
        return true;
    }

    /**
     * A full reload whose read started at `readSeq` is about to become the live array. Ignored when
     * `readSeq` is not above the current watermark (an older full read must not lower it).
     */
    public NoteFullSwap(readSeq: number): void {
        if (readSeq <= this._watermark) {
            return;
        }
        this._watermark = readSeq;
        for (const [id, seq] of this._applied) {
            if (seq <= readSeq) {
                this._applied.delete(id);
            }
        }
    }

    /**
     * Normalized IDs of users claimed by a read whose sequence number is greater than `readSeq`.
     */
    public IDsClaimedAfter(readSeq: number): string[] {
        const ids: string[] = [];
        for (const [id, seq] of this._applied) {
            if (seq > readSeq) {
                ids.push(id);
            }
        }
        return ids;
    }

    /** How many users carry an entry above the watermark. For tests and diagnostics. */
    public get TrackedUserCount(): number {
        return this._applied.size;
    }
}
