import { describe, expect, it } from 'vitest';
import {
    ComputeMedian,
    EvaluateCalibratedOverheadGate,
    MeasureCalibrationBracket,
    MeasurePairedSpeedup,
    MeasureRunnerCpuMs,
    MeasureRunnerDbMs,
    RunNeutralCpuBatch,
    SummarizeCalibrationBrackets,
    type RunnerCalibrationProfile,
} from '../checks/benchmark-timing';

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

describe('benchmark-timing (PB18 runner calibration & overhead gate)', () => {
    const profile: RunnerCalibrationProfile = {
        ReferenceCpuMs: 10,
        ReferenceDbMs: 20,
        CpuWeight: 0.3,
        DbWeight: 0.7,
    };

    it('RunNeutralCpuBatch executes deterministic pure-JS work cleanly', () => {
        const a = RunNeutralCpuBatch();
        const b = RunNeutralCpuBatch();
        expect(a).toBeGreaterThan(0);
        expect(a).toBe(b);
    });

    it('MeasureRunnerCpuMs and MeasureRunnerDbMs take medians resilient to outlier jitter', async () => {
        const cpuDurations = [10, 10, 48, 10, 10];
        let cpuNow = 0;
        let cpuCalls = 0;
        const cpuMedian = MeasureRunnerCpuMs({
            WarmupTrials: 1,
            CpuTrials: 5,
            Clock: () => cpuNow,
            RunCpuBatch: () => {
                cpuCalls++;
                if (cpuCalls > 1) {
                    cpuNow += cpuDurations[cpuCalls - 2];
                }
                return cpuCalls;
            },
        });
        expect(cpuMedian).toBe(10);

        const dbDurations = [2, 9, 2]; // 3 pings/trial * [2, 9, 2] ms -> trial totals [6, 27, 6]
        let dbNow = 0;
        let dbCalls = 0;
        const dbMedian = await MeasureRunnerDbMs({
            WarmupTrials: 1,
            DbTrials: 3,
            DbPingsPerTrial: 3,
            Clock: () => dbNow,
            PingDb: async () => {
                dbCalls++;
                if (dbCalls > 1) {
                    const trialIdx = Math.floor((dbCalls - 2) / 3);
                    dbNow += dbDurations[trialIdx];
                }
            },
        });
        expect(dbMedian).toBe(6);

        const noDb = await MeasureRunnerDbMs({});
        expect(noDb).toBeNull();
    });

    it('MeasureCalibrationBracket captures paired CPU/DB samples and falls back to CPU-only when PingDb is absent', async () => {
        let now = 0;
        const cpuOnlyBracket = await MeasureCalibrationBracket('cpu-only', {
            WarmupTrials: 0,
            CpuTrials: 3,
            Clock: () => now,
            RunCpuBatch: () => {
                now += 15;
                return 1;
            },
        });
        expect(cpuOnlyBracket).toEqual({ Label: 'cpu-only', CpuMedianMs: 15, DbMedianMs: null });

        const summary = SummarizeCalibrationBrackets([cpuOnlyBracket], profile);
        expect(summary.CpuRatio).toBe(1.5);
        expect(summary.DbRatio).toBe(1.5);
        expect(summary.ScaleFactor).toBe(1.5);
        expect(() => SummarizeCalibrationBrackets([], profile)).toThrow(/at least one bracket/i);
    });

    it('keeps a slow runner (2.5x slower CPU & DB) passing under 1.75x when PB7-PB9 code is healthy', () => {
        const slowSummary = SummarizeCalibrationBrackets(
            [
                { Label: 'post-PB6', CpuMedianMs: 25, DbMedianMs: 50 },
                { Label: 'post-Sage', CpuMedianMs: 25, DbMedianMs: 50 },
                { Label: 'post-Query Builder', CpuMedianMs: 25, DbMedianMs: 50 },
                { Label: 'post-Research Agent', CpuMedianMs: 25, DbMedianMs: 50 },
            ],
            profile,
        );
        expect(slowSummary.ScaleFactor).toBe(2.5);

        // Baseline is 2368.67ms on CIBaseline; a 2.5x slower shared runner takes 5921.68ms.
        const slowHealthyEval = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 2.5,
            ScaleFactor: slowSummary.ScaleFactor,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
        });
        expect(slowHealthyEval.CalibratedFactor).toBe(1);
        expect(slowHealthyEval.Status).toBe('PASS');
    });

    it('fails loudly when a real 2x slowdown is injected into PB7-PB9 across fast, reference, and slow runners', () => {
        // 1. Reference runner (1.0x speed, 2x code slowdown -> 2.0x FAIL)
        const refRegression = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 2,
            ScaleFactor: 1.0,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
        });
        expect(refRegression.CalibratedFactor).toBe(2);
        expect(refRegression.Status).toBe('FAIL');

        // 2. Fast workstation / PG host (0.55x speed, 2x code slowdown -> 892ms vs 811.1ms baseline)
        const fastHostRegression = EvaluateCalibratedOverheadGate({
            RawMs: 811.1 * 0.55 * 2,
            ScaleFactor: 0.55,
            BaselineMs: 811.1,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
        });
        expect(fastHostRegression.CalibratedFactor).toBe(2);
        expect(fastHostRegression.Status).toBe('FAIL');

        // 3. Slow runner (2.5x slower hardware PLUS 2x code slowdown -> 5x raw ms -> 2.0x calibrated FAIL)
        const slowHostRegression = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 2.5 * 2,
            ScaleFactor: 2.5,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
        });
        expect(slowHostRegression.CalibratedFactor).toBe(2);
        expect(slowHostRegression.Status).toBe('FAIL');
    });
});
