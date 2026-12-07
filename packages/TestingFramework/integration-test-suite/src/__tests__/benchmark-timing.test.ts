import { describe, expect, it, vi } from 'vitest';
import {
    ComputeMedian,
    EvaluateCalibratedOverheadGate,
    MeasureCalibrationBracket,
    MeasurePairedSpeedup,
    MeasureRunnerCpuMs,
    MeasureRunnerDbMs,
    RunNeutralCpuBatch,
    SummarizeCalibrationBrackets,
    ValidatePostRunCalibrationDrift,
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
        CpuWeight: 0.5,
        DbWeight: 0.5,
        MinScaleFactor: 0.5,
        MaxScaleFactor: 1.45,
    };

    it('RunNeutralCpuBatch executes deterministic pure-JS work cleanly', () => {
        const a = RunNeutralCpuBatch();
        const b = RunNeutralCpuBatch();
        expect(a).toBeGreaterThan(0);
        expect(a).toBe(b);
    });

    it('MeasureRunnerCpuMs defaults to DEFAULT_CALIBRATION_WARMUP_TRIALS (1 warmup) rather than DB warmup count', () => {
        let now = 0;
        let cpuCalls = 0;
        const median = MeasureRunnerCpuMs({
            CpuTrials: 3,
            Clock: () => now,
            RunCpuBatch: () => {
                cpuCalls++;
                now += 12;
                return cpuCalls;
            },
        });
        expect(cpuCalls).toBe(4); // 1 warmup + 3 measured trials
        expect(median).toBe(12);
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

    it('logs loudly when DB ping is unavailable, and throws when RequireDbCalibration is true', async () => {
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        try {
            let now = 0;
            const cpuOnlyBracket = await MeasureCalibrationBracket('cpu-only', {
                WarmupTrials: 0,
                CpuTrials: 3,
                Clock: () => now,
                RunCpuBatch: () => {
                    now += 12;
                    return 1;
                },
            });
            expect(cpuOnlyBracket).toEqual({ Label: 'cpu-only', CpuMedianMs: 12, DbMedianMs: null });

            const summary = SummarizeCalibrationBrackets([cpuOnlyBracket], profile);
            expect(summary.CpuRatio).toBe(1.2);
            expect(summary.DbRatio).toBeNull();
            expect(summary.DbFallbackUsed).toBe(true);
            expect(summary.ScaleFactor).toBe(1.2);
            expect(warnSpy).toHaveBeenCalledWith(expect.stringMatching(/DB calibration pings unavailable/i));

            expect(() =>
                SummarizeCalibrationBrackets([cpuOnlyBracket], { ...profile, RequireDbCalibration: true }),
            ).toThrow(/DB calibration pings are unavailable/i);
        } finally {
            warnSpy.mockRestore();
        }
    });

    it('caps ScaleFactor at MaxScaleFactor (1.45) so an overloaded runner still catches real regressions', async () => {
        let now = 0;
        const slowBracket = await MeasureCalibrationBracket('pre-PB7', {
            WarmupTrials: 0,
            CpuTrials: 3,
            DbTrials: 3,
            DbPingsPerTrial: 10,
            Clock: () => now,
            RunCpuBatch: () => {
                now += 28; // 2.8x vs 10ms ref
                return 1;
            },
            PingDb: async () => {
                now += 6; // 60ms per trial = 3.0x vs 20ms ref
            },
        });

        const summary = SummarizeCalibrationBrackets([slowBracket], profile);
        expect(summary.RawWeightedScale).toBe(2.9);
        expect(summary.ScaleFactor).toBe(1.45); // Capped below 1.75x

        // Worst observed healthy CI contention (~1.39x slower -> capped within 1.45x): 2.09x raw clears FAIL bar (emits WARN, not FAIL)
        const contendedHealthyEval = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 2.09,
            ScaleFactor: summary.ScaleFactor,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
            MaxScaleFactor: 1.45,
        });
        expect(contendedHealthyEval.CalibratedFactor).toBe(1.44);
        expect(contendedHealthyEval.Status).toBe('WARN');

        // Clean baseline-paced workload scaled on slower hardware (< 1.25x calibrated) is strict PASS
        const cleanSlowHostEval = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 1.45 * 1.15,
            ScaleFactor: summary.ScaleFactor,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
            MaxScaleFactor: 1.45,
        });
        expect(cleanSlowHostEval.CalibratedFactor).toBe(1.15);
        expect(cleanSlowHostEval.Status).toBe('PASS');

        // Real 2x regression on current 1.50x CI baseline (raw 3.00x): even at max 1.45x scale, 3.00/1.45 = 2.07x FAILS!
        const slowHostRegression = EvaluateCalibratedOverheadGate({
            RawMs: 2368.67 * 1.5 * 2,
            ScaleFactor: summary.ScaleFactor,
            BaselineMs: 2368.67,
            WarnMultiplier: 1.25,
            FailMultiplier: 1.75,
            MaxScaleFactor: 1.45,
        });
        expect(slowHostRegression.CalibratedFactor).toBe(2.07);
        expect(slowHostRegression.Status).toBe('FAIL');
    });

    it('fails loudly through the full MeasureCalibrationBracket -> Summarize -> Gate flow when 2x slowdown is injected into measured work', async () => {
        // Harness measuring pre-run reference, then measured work, with realistic simulated clock
        const runCalibratedHarness = async (options: {
            agentSlowdown: number;
            postReferenceSlowdown: number;
        }) => {
            let now = 0;
            let activeSlowdown = 1;
            const clock = () => now;
            const cpuBatch = () => {
                now += 10 * activeSlowdown;
                return 1;
            };
            const dbPing = async () => {
                now += 2 * activeSlowdown; // 10 pings * 2ms = 20ms reference
            };

            const pre = await MeasureCalibrationBracket('pre-PB7', {
                WarmupTrials: 0,
                CpuTrials: 3,
                DbTrials: 3,
                DbPingsPerTrial: 10,
                Clock: clock,
                RunCpuBatch: cpuBatch,
                PingDb: dbPing,
            });
            const calibration = SummarizeCalibrationBrackets([pre], profile);

            // Execute measured agent work
            const workStart = clock();
            now += 2368.67 * options.agentSlowdown;
            const rawMs = clock() - workStart;

            // Post-run phase (settle + post-PB9 reference) with optional lingering leak slowdown
            activeSlowdown = options.postReferenceSlowdown;
            const post = await MeasureCalibrationBracket('post-PB9', {
                WarmupTrials: 0,
                CpuTrials: 3,
                DbTrials: 3,
                DbPingsPerTrial: 10,
                Clock: clock,
                RunCpuBatch: cpuBatch,
                PingDb: dbPing,
            });

            const drift = ValidatePostRunCalibrationDrift(pre, post, {
                MaxDriftRatio: 1.5,
                MinCpuDeltaMs: 5,
                MinDbDeltaMs: 20,
            });
            const gate = EvaluateCalibratedOverheadGate({
                RawMs: rawMs,
                ScaleFactor: calibration.ScaleFactor,
                BaselineMs: 2368.67,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.75,
                MaxScaleFactor: 1.45,
            });
            return { calibration, drift, gate };
        };

        // 1. Clean measured work passes both gate and drift
        const healthy = await runCalibratedHarness({ agentSlowdown: 1.0, postReferenceSlowdown: 1.0 });
        expect(healthy.calibration.ScaleFactor).toBe(1.0);
        expect(healthy.drift.Passed).toBe(true);
        expect(healthy.gate.Status).toBe('PASS');

        // 2. Real 2x slowdown in measured work only -> FAILS overhead gate through real bracket flow
        const agentRegression = await runCalibratedHarness({ agentSlowdown: 2.0, postReferenceSlowdown: 1.0 });
        expect(agentRegression.calibration.ScaleFactor).toBe(1.0);
        expect(agentRegression.gate.CalibratedFactor).toBe(2.0);
        expect(agentRegression.gate.Status).toBe('FAIL');

        // 3. Finding 1297 adversarial case: regression slows measured work 2.2x AND leaks into post-run reference (2.5x)!
        // Scale comes strictly from pre-PB7 (1.0x), AND post-run drift check catches the lingering leak too -> BOTH FAIL!
        const leakRegression = await runCalibratedHarness({ agentSlowdown: 2.2, postReferenceSlowdown: 2.5 });
        expect(leakRegression.calibration.ScaleFactor).toBe(1.0);
        expect(leakRegression.gate.Status).toBe('FAIL');
        expect(leakRegression.drift.Passed).toBe(false);
        expect(leakRegression.drift.CpuDriftRatio).toBe(2.5);
        expect(leakRegression.drift.DbDriftRatio).toBe(2.5);
    });
});
