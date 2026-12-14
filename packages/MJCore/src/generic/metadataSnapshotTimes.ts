import type { MetadataInfo } from './interfaces';

type StoredStamp = MetadataInfo & { UpdatedAtEpochMs?: number };

/**
 * SQL drivers return Date objects. Previous servers converted them to local
 * text and compared only whole seconds. If a shared snapshot alternates between
 * that precision and milliseconds, each peer can refresh on the other's write.
 *
 * Only mark dates from a native driver result. Text timestamps, custom statuses
 * and client snapshots already used their full precision. No wire field changes.
 */
export class MetadataSnapshotTimes {
    private static readonly nativeDates = new WeakSet<Date>();

    public static MarkNative(date: Date): void {
        this.nativeDates.add(date);
    }

    public static Serialize(stamps: MetadataInfo[] | null): string {
        return JSON.stringify(stamps?.map(stamp => {
            const date = stamp.UpdatedAt;
            if (!this.nativeDates.has(date)) return stamp;
            const ms = date.getTime();
            if (!Number.isFinite(ms) || ms % 1000 === 0) return stamp;
            return { ...stamp, UpdatedAt: new Date(Math.floor(ms / 1000) * 1000), UpdatedAtEpochMs: ms };
        }) ?? stamps);
    }

    public static Parse(raw: string): MetadataInfo[] | null {
        const stamps: StoredStamp[] | null = JSON.parse(raw);
        if (!Array.isArray(stamps)) return stamps;
        for (const stamp of stamps) {
            const ms = stamp?.UpdatedAtEpochMs;
            if (ms == null) continue;
            delete stamp.UpdatedAtEpochMs;
            // An older writer may have updated only UpdatedAt. Never combine
            // the fractional part with a stamp from another second.
            if (!Number.isSafeInteger(ms) || !stamp.UpdatedAt ||
                new Date(stamp.UpdatedAt).getTime() !== Math.floor(ms / 1000) * 1000) continue;
            stamp.UpdatedAt = new Date(ms);
            this.MarkNative(stamp.UpdatedAt);
        }
        return stamps;
    }
}
