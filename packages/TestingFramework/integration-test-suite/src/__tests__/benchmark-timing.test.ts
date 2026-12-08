import { describe, expect, it } from 'vitest';
import {
    AGENT_FRAMEWORK_CALIBRATION_SPEC,
    BuildCalibrationPayload,
    ClassifyCalibratedRatioStatus,
    ClassifyInformationalTimingStatus,
    ComputeCalibratedRatio,
    ComputeMedian,
    MeasurePairedSpeedup,
    MeasureSuiteCalibration,
    PRIMITIVES_CALIBRATION_SPEC,
    RunCpuCalibrationLoop,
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

describe('PB18 same-run paired calibration gate (Finding 1409)', () => {
    it('builds a deterministic ~15 KB calibration payload and executes CPU loop without MJ dependencies', () => {
        const payload = BuildCalibrationPayload();
        const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
        expect(payload.Records.length).toBe(60);
        expect(bytes).toBeGreaterThan(12_000);
        expect(bytes).toBeLessThan(20_000);
        expect(RunCpuCalibrationLoop(2, payload)).toBe(RunCpuCalibrationLoop(2, payload));
        expect(PRIMITIVES_CALIBRATION_SPEC.CpuIterations).toBeGreaterThan(0);
        expect(AGENT_FRAMEWORK_CALIBRATION_SPEC.DbWriteIterations).toBeGreaterThan(0);
    });

    it('PASSES on a uniform 2x slower runner (and across 3,200 ms fast vs 4,500 ms slow CI runs) while calibration scales proportionally', async () => {
        const simulateRun = async (runnerScale: number): Promise<number> => {
            let now = 0;
            const samples: number[] = [];
            for (let checkpoint = 0; checkpoint < 4; checkpoint++) {
                const sample = await MeasureSuiteCalibration({
                    CpuIterations: 2,
                    DbReadIterations: 4,
                    DbWriteIterations: 2,
                    WarmupPasses: checkpoint === 0 ? 1 : 0,
                    Clock: () => {
                        now += 5 * runnerScale;
                        return now;
                    },
                    RunDbRead: async () => {
                        now += 15 * runnerScale;
                    },
                    RunDbWrite: async () => {
                        now += 40 * runnerScale;
                    },
                });
                samples.push(sample.TotalMs);
            }
            // PB7 + PB8 + PB9 scale uniformly with runner speed (e.g. 3,200 ms at 1x, 4,500 ms at 1.41x, 6,400 ms at 2x)
            const suiteMs = (429 + 2339 + 864) * runnerScale;
            return ComputeCalibratedRatio(suiteMs, samples);
        };

        const baselineRatio = await simulateRun(1.0);
        const slowCIRatio = await simulateRun(1.41); // ~5,121 ms slow CI run
        const uniform2xRunnerRatio = await simulateRun(2.0); // ~7,264 ms 2x slower runner

        expect(slowCIRatio).toBeCloseTo(baselineRatio, 2);
        expect(uniform2xRunnerRatio).toBeCloseTo(baselineRatio, 2);

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: slowCIRatio,
                BaselineRatio: baselineRatio,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('PASS');

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: uniform2xRunnerRatio,
                BaselineRatio: baselineRatio,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('PASS');
    });

    it('HARD FAILS when a synthetic 2x slowdown is injected into PB8 while calibration stays 1x', () => {
        // Real CI deterministic agent shares (PB7=429 ms, PB8=2,339 ms, PB9=864 ms => total 3,632 ms)
        const calibrationSamplesMs = [358, 365, 361, 364];
        const baselineSuiteMs = 429 + 2339 + 864;
        const baselineRatio = ComputeCalibratedRatio(baselineSuiteMs, calibrationSamplesMs);

        // Inject synthetic 2x slowdown into PB8 alone (PB8: 2,339 ms -> 4,678 ms) while calibration stays 1x
        const regressedPB8SuiteMs = 429 + 2339 * 2 + 864;
        const regressedRatio = ComputeCalibratedRatio(regressedPB8SuiteMs, calibrationSamplesMs);

        expect(regressedRatio / baselineRatio).toBeGreaterThan(1.6);
        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: regressedRatio,
                BaselineRatio: baselineRatio,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
    });

    it('rejects a single fluke calibration spike via ComputeMedian so an outlier cannot mask a real regression', () => {
        // One checkpoint suffers a 2,500 ms GC pause, while the other 3 checkpoints stay at ~360 ms
        const spikedCalibrationSamplesMs = [358, 2500, 362, 364];
        const baselineRatio = ComputeCalibratedRatio(3632, [358, 365, 361, 364]);
        const regressedPB8SuiteMs = 429 + 2339 * 2 + 864;

        const ratioWithOutlierRejected = ComputeCalibratedRatio(regressedPB8SuiteMs, spikedCalibrationSamplesMs);
        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: ratioWithOutlierRejected,
                BaselineRatio: baselineRatio,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
    });

    it('classifies calibrated ratio IMPROVED / PASS / WARN / FAIL consistently', () => {
        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: 8.5,
                BaselineRatio: 10.0,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('IMPROVED');

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: 11.0,
                BaselineRatio: 10.0,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('PASS');

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: 13.5,
                BaselineRatio: 10.0,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('WARN');

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: 13.5,
                BaselineRatio: 10.0,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: true,
            }),
        ).toBe('FAIL');

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: 16.5,
                BaselineRatio: 10.0,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.6,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
    });

    it('keeps informational absolute-ms rows non-gating unless StrictTiming is explicitly enabled', () => {
        expect(
            ClassifyInformationalTimingStatus({
                CurrentMs: 4624,
                BaselineMs: 2368.67,
                DeltaPct: 95.2,
                WarnPct: 25,
                MinWarnDeltaMs: 5,
                StrictTiming: false,
            }),
        ).toBe('WARN');

        expect(
            ClassifyInformationalTimingStatus({
                CurrentMs: 4624,
                BaselineMs: 2368.67,
                DeltaPct: 95.2,
                WarnPct: 25,
                MinWarnDeltaMs: 5,
                StrictTiming: true,
            }),
        ).toBe('FAIL');

        expect(
            ClassifyInformationalTimingStatus({
                CurrentMs: 2000,
                BaselineMs: 2368.67,
                DeltaPct: -15.6,
                WarnPct: 25,
                MinWarnDeltaMs: 5,
                StrictTiming: false,
            }),
        ).toBe('IMPROVED');

        expect(
            ClassifyInformationalTimingStatus({
                CurrentMs: 2450,
                BaselineMs: 2368.67,
                DeltaPct: 3.4,
                WarnPct: 25,
                MinWarnDeltaMs: 5,
                StrictTiming: false,
            }),
        ).toBe('PASS');
    });
});
