import { describe, expect, it } from 'vitest';
import { ComputeMedian, MeasurePairedSpeedup } from '../checks/benchmark-timing';

describe('benchmark-timing (PB15 / PB17 / PB18 median speedup)', () => {
    it('ComputeMedian handles odd and even lengths without mutating the input', () => {
        const input = [9, 1, 5];
        expect(ComputeMedian(input)).toBe(5);
        expect(input).toEqual([9, 1, 5]);
        expect(ComputeMedian([10, 2, 4, 8])).toBe(6);
        expect(() => ComputeMedian([])).toThrow(/at least one value/i);
    });

    it('computes paired median speedup resilient to 2 outlier stalls out of 7 trials', () => {
        const fastSpans = [0.4, 0.4, 15.0, 0.4, 0.4, 18.0, 0.4]; // 2 outliers would drop ratio to 2.1x if single-shot
        const baseSpans = [24.0, 24.0, 24.0, 24.0, 24.0, 24.0, 24.0];

        let now = 0;
        let calls = 0;
        let fastTrial = 0;
        let baseTrial = 0;
        const warmupCalls = 4; // 2 warmup trials * 2 fns

        const result = MeasurePairedSpeedup({
            WarmupTrials: 2,
            Trials: 7,
            InnerBatches: 1,
            Clock: () => now,
            RunFast: () => {
                calls++;
                if (calls > warmupCalls) {
                    now += fastSpans[fastTrial++];
                }
            },
            RunBaseline: () => {
                calls++;
                if (calls > warmupCalls) {
                    now += baseSpans[baseTrial++];
                }
            },
        });

        expect(result.FastMedianMs).toBe(0.4);
        expect(result.BaselineMedianMs).toBe(24);
        expect(result.MedianSpeedupRatio).toBe(60);
    });

    it('scales inner batches back to per-batch ms cleanly', () => {
        let now = 0;
        let calls = 0;
        const warmupBatches = 4; // 2 warmup * 2 fns

        const result = MeasurePairedSpeedup({
            WarmupTrials: 2,
            Trials: 5,
            InnerBatches: 4,
            Clock: () => now,
            RunFast: () => {
                calls++;
                if (calls > warmupBatches) {
                    now += 0.25; // 1.0ms / 4 batches = 0.25ms per batch
                }
            },
            RunBaseline: () => {
                calls++;
                if (calls > warmupBatches) {
                    now += 5.0; // 20.0ms / 4 batches = 5.0ms per batch
                }
            },
        });

        expect(result.FastMedianMs).toBe(0.25);
        expect(result.BaselineMedianMs).toBe(5);
        expect(result.MedianSpeedupRatio).toBe(20);
    });
});
