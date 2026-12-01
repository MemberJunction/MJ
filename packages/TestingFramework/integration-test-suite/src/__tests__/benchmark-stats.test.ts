/**
 * PB15's PKMap-vs-linear ratio is the median of several batches, so one GC pause inside one batch no longer
 * decides it. Measured on this host: the only slow batch in 300 (5.18 ms against a 0.09 ms median) overlapped
 * a 5.04 ms GC.
 */
import { describe, it, expect } from 'vitest';
import { MedianOf } from '../checks/benchmark-stats';

describe('MedianOf', () => {
    it('returns the middle value of an odd count, whatever the order', () => {
        expect(MedianOf([3, 1, 2])).toBe(2);
    });

    it('averages the two middle values of an even count', () => {
        expect(MedianOf([4, 1, 3, 2])).toBe(2.5);
    });

    it('is not moved by one GC-sized outlier among sub-millisecond batches', () => {
        // IT128 on 2026-12-01: one PKMap batch measured 8.02 ms (GC inside it) against 28 ms linear, so the
        // single-sample ratio was 3.5x and failed PB18's 5x floor.
        const batches = [0.09, 0.1, 0.08, 8.02, 0.11, 0.09, 0.1];
        const linear = [28, 29, 28.5, 28.2, 28.9, 28.4, 28.7];
        expect(28 / 8.02).toBeLessThan(5);
        expect(MedianOf(batches)).toBe(0.1);
        expect(MedianOf(linear) / MedianOf(batches)).toBeGreaterThan(5);
    });

    it('refuses an empty list instead of reporting zero', () => {
        expect(() => MedianOf([])).toThrow('no samples');
    });
});
