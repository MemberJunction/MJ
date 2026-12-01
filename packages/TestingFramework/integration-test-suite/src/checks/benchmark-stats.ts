/**
 * Small statistics helpers for IT128's micro-benchmarks.
 *
 * A sub-millisecond timing taken once is decided by whatever else the process did in that window: a single
 * minor GC pause (5 ms on a host with a large live heap) turns a 0.2 ms batch into 5 ms and a speedup ratio
 * of ~100x into ~4x. Benchmarks that gate on such a ratio time several batches and report the median, which
 * a lone pause cannot move.
 */

/**
 * The median of `samples` (the mean of the two middle values for an even count). Throws on an empty list,
 * because a benchmark that recorded no samples has nothing to report and must not report 0.
 */
export function MedianOf(samples: readonly number[]): number {
    if (samples.length === 0) {
        throw new Error('MedianOf: no samples');
    }
    const sorted = [...samples].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}
