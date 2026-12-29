import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
    AdjustBaselineRatioForRunnerSpeed,
    AGENT_FRAMEWORK_CALIBRATION_SPEC,
    BuildCalibrationPayload,
    ClassifyCalibratedRatioStatus,
    ClassifyInformationalTimingStatus,
    ClassifyPerMetricTimingStatus,
    ComputeCalibratedRatio,
    ComputeMedian,
    MeasureDatestampsOnlySaves,
    MeasurePairedSpeedup,
    MeasureSuiteCalibration,
    PRIMITIVES_CALIBRATION_SPEC,
    RunCpuCalibrationLoop,
    SelectBaselineProfile,
    SettleCalibratedMetric,
    ScaleLimitForRunnerSpeed,
    SettleTiming,
    type CalibratedMetricBaseline,
    type CalibratedTimingSample,
} from '../checks/benchmark-timing';

interface StoredBaselineProfile {
    Runner?: string;
    SourceRuns?: string[];
    AggregatePrimitivesAndWave4Ms: number;
    AggregateAgentFrameworkOverheadMs: number;
    PrimitivesCalibrationMs: number;
    AgentFrameworkCalibrationMs: number;
    CalibratedPrimitivesRatio: number;
    CalibratedAgentFrameworkRatio: number;
    Primitives: {
        TemplateRenderSimpleMs: number;
        DatestampsOnly10SavesMs: number;
        NarrowSearchRunView10CallsMs: number;
    };
    DeterministicAgentRuns: Array<{
        AgentName: string;
        FrameworkOverheadMs: number;
        CalibratedFrameworkRatio: number;
    }>;
}

interface StoredBaselineDoc {
    Baseline: StoredBaselineProfile;
    CIBaseline: StoredBaselineProfile;
    BaselinePostgres?: StoredBaselineProfile;
    CIBaselinePostgres?: StoredBaselineProfile;
    Gates: {
        RunnerIndependentShare: Record<string, Record<string, number>>;
        MaxTimingRegressionPercentWarn: number;
        MaxTimingRegressionMultiplierFail: number;
        MinAbsoluteTimingDeltaMsWarn: number;
        MinAbsoluteTimingDeltaMsFailLocal: number;
        MinAbsoluteTimingDeltaMsFailCI: number;
        MaxAggregatePrimitivesMultiplierWarn: number;
        MaxAggregatePrimitivesMultiplierFail: number;
        MaxAggregateAgentFrameworkMultiplierWarn: number;
        MaxAggregateAgentFrameworkMultiplierFail: number;
    };
}

function loadCommittedWave4Baseline(): StoredBaselineDoc {
    const currentDir = path.dirname(fileURLToPath(import.meta.url));
    const baselinePath = path.resolve(currentDir, '../../benchmark-logs/wave4-baseline.json');
    return JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as StoredBaselineDoc;
}

describe('benchmark-timing (PB15 / PB17 / PB18 median speedup)', () => {
    it('ComputeMedian handles odd and even lengths without mutating the input and rejects non-finite values', () => {
        const input = [9, 1, 5];
        expect(ComputeMedian(input)).toBe(5);
        expect(input).toEqual([9, 1, 5]);
        expect(ComputeMedian([10, 2, 4, 8])).toBe(6);
        expect(() => ComputeMedian([])).toThrow(/at least one value/i);
        expect(() => ComputeMedian([10, Number.NaN, 12])).toThrow(/finite/i);
        expect(() => ComputeMedian([10, Number.POSITIVE_INFINITY])).toThrow(/finite/i);
    });

    it('computes paired median speedup resilient to 2 outlier stalls out of 7 trials', () => {
        const fastSpans = [0.4, 0.4, 15.0, 0.4, 0.4, 18.0, 0.4];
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

describe('PB13 datestamps_only ten-save timing', () => {
    it.each([
        { durations: [27.21, 61.21, 28.62], median: 28.62, status: 'PASS' },
        { durations: [50.03, 27.21, 61.21], median: 50.03, status: 'FAIL' },
    ])('keeps all batches and gates repeated delays for $durations', async ({ durations, median, status }) => {
        let now = 0;
        const indices: number[] = [];
        const timing = await MeasureDatestampsOnlySaves(async (index) => {
            indices.push(index);
            now += durations[Math.floor(index / 10)] / 10;
        }, () => now);
        expect(indices).toEqual(Array.from({ length: 30 }, (_, i) => i));
        expect(timing).toEqual({ SamplesMs: durations, MedianMs: median });
        const { CIBaselinePostgres: profile, Gates: gates } = loadCommittedWave4Baseline();
        const calibration = [profile!.PrimitivesCalibrationMs];
        expect(ClassifyCalibratedRatioStatus({
            CurrentRatio: ComputeCalibratedRatio(timing.MedianMs, calibration),
            BaselineRatio: ComputeCalibratedRatio(profile!.Primitives.DatestampsOnly10SavesMs, calibration),
            WarnMultiplier: gates.MaxAggregatePrimitivesMultiplierWarn,
            FailMultiplier: gates.MaxAggregatePrimitivesMultiplierFail,
            StrictTiming: false,
        })).toBe(status);
    });

    it('propagates a save failure immediately even after two good batches', async () => {
        let calls = 0;
        await expect(MeasureDatestampsOnlySaves(async () => {
            if (++calls === 21) throw new Error('save failed');
        }, () => calls)).rejects.toThrow('save failed');
        expect(calls).toBe(21);
    });

    it.each([0, -1, Number.NaN, Infinity])('rejects even one invalid sample (%s)', async (invalid) => {
        let now = 0;
        await expect(MeasureDatestampsOnlySaves(async (index) => {
            now += index === 10 ? invalid - 9 : 1;
        }, () => now)).rejects.toThrow('invalid elapsed time for batch 2');
    });
});

describe('PB18 same-run paired calibration gate (Findings 1409, 1412–1415)', () => {
    it('builds a deterministic ~15 KB calibration payload and executes CPU loop deterministically', () => {
        const payload = BuildCalibrationPayload();
        const bytes = Buffer.byteLength(JSON.stringify(payload), 'utf8');
        expect(payload.Records.length).toBe(60);
        expect(bytes).toBeGreaterThan(12_000);
        expect(bytes).toBeLessThan(20_000);
        expect(RunCpuCalibrationLoop(2, payload)).toBe(RunCpuCalibrationLoop(2, payload));
        expect(PRIMITIVES_CALIBRATION_SPEC.CpuIterations).toBeGreaterThan(0);
        expect(AGENT_FRAMEWORK_CALIBRATION_SPEC.DbWriteIterations).toBeGreaterThan(0);
    });

    it('selects dialect-specific baseline profiles without cross-dialect fallback (sqlserver vs postgresql)', () => {
        const mockProfiles = {
            Baseline: { id: 'sql-local' },
            CIBaseline: { id: 'sql-ci' },
            BaselinePostgres: { id: 'pg-local' },
            CIBaselinePostgres: { id: 'pg-ci' },
        };
        expect(SelectBaselineProfile(mockProfiles, 'sqlserver', false)).toEqual({
            ProfileKey: 'Baseline',
            Profile: { id: 'sql-local' },
        });
        expect(SelectBaselineProfile(mockProfiles, 'sqlserver', true)).toEqual({
            ProfileKey: 'CIBaseline',
            Profile: { id: 'sql-ci' },
        });
        expect(SelectBaselineProfile(mockProfiles, 'postgresql', false)).toEqual({
            ProfileKey: 'BaselinePostgres',
            Profile: { id: 'pg-local' },
        });
        expect(SelectBaselineProfile(mockProfiles, 'postgresql', true)).toEqual({
            ProfileKey: 'CIBaselinePostgres',
            Profile: { id: 'pg-ci' },
        });

        // Fail closed: missing PostgreSQL profile must return undefined (never fall back to SQL Server!)
        const sqlOnlyProfiles = { Baseline: { id: 'sql-local' }, CIBaseline: { id: 'sql-ci' } };
        expect(SelectBaselineProfile(sqlOnlyProfiles, 'postgresql', true)).toEqual({
            ProfileKey: 'CIBaselinePostgres',
            Profile: undefined,
        });
        expect(SelectBaselineProfile(sqlOnlyProfiles, 'postgresql', false)).toEqual({
            ProfileKey: 'BaselinePostgres',
            Profile: undefined,
        });
    });

    it('validates internal consistency of committed wave4-baseline.json and proves 2x slowdown in PB8 alone OR one primitive alone hard-FAILS on real stored proportions (1412, 1419)', () => {
        const doc = loadCommittedWave4Baseline();
        const { Gates: gates } = doc;

        expect(doc.BaselinePostgres).toBeDefined();
        expect(doc.CIBaselinePostgres).toBeDefined();
        const profilesToCheck: Array<[string, StoredBaselineProfile]> = [
            ['Local Baseline (SQL Server)', doc.Baseline],
            ['CI Baseline (SQL Server)', doc.CIBaseline],
            ['Local Baseline (PostgreSQL)', doc.BaselinePostgres!],
            ['CI Baseline (PostgreSQL)', doc.CIBaselinePostgres!],
        ];

        expect(doc.CIBaseline.SourceRuns?.length).toBeGreaterThanOrEqual(5);
        expect(doc.CIBaselinePostgres?.SourceRuns?.length).toBeGreaterThanOrEqual(5);

        for (const [label, profile] of profilesToCheck) {
            expect(profile.PrimitivesCalibrationMs, `${label}: PrimitivesCalibrationMs`).toBeGreaterThan(0);
            expect(profile.AgentFrameworkCalibrationMs, `${label}: AgentFrameworkCalibrationMs`).toBeGreaterThan(0);

            const expectedPrimRatio = Number(
                (profile.AggregatePrimitivesAndWave4Ms / profile.PrimitivesCalibrationMs).toFixed(2),
            );
            const expectedAgentRatio = Number(
                (profile.AggregateAgentFrameworkOverheadMs / profile.AgentFrameworkCalibrationMs).toFixed(2),
            );
            expect(Math.abs(profile.CalibratedPrimitivesRatio - expectedPrimRatio), `${label}: prim ratio`).toBeLessThanOrEqual(0.02);
            expect(Math.abs(profile.CalibratedAgentFrameworkRatio - expectedAgentRatio), `${label}: agent ratio`).toBeLessThanOrEqual(0.02);

            const pb7 = profile.DeterministicAgentRuns.find((r) => r.AgentName === 'Sage');
            const pb8 = profile.DeterministicAgentRuns.find((r) => r.AgentName === 'Query Builder');
            const pb9 = profile.DeterministicAgentRuns.find((r) => r.AgentName === 'Research Agent');
            expect(pb7 && pb8 && pb9, `${label}: PB7/PB8/PB9 runs present`).toBeTruthy();

            for (const run of [pb7!, pb8!, pb9!]) {
                const expectedRunRatio = Number((run.FrameworkOverheadMs / profile.AgentFrameworkCalibrationMs).toFixed(2));
                expect(Math.abs(run.CalibratedFrameworkRatio - expectedRunRatio), `${label}: ${run.AgentName} ratio`).toBeLessThanOrEqual(0.02);
            }

            const majorPrimitives: Array<[string, number]> = [
                ['PB4 TemplateEngine', profile.Primitives.TemplateRenderSimpleMs],
                ['PB13 datestamps_only 10x Saves', profile.Primitives.DatestampsOnly10SavesMs],
                ['PB16 Narrow Search RunView', profile.Primitives.NarrowSearchRunView10CallsMs],
            ];

            // 1. Uniform 2x slower runner: ALL 8 calibrated gates PASS (ratio stays 1.0x)
            const calSamples2x = [
                profile.AgentFrameworkCalibrationMs * 2,
                profile.AgentFrameworkCalibrationMs * 2,
                profile.AgentFrameworkCalibrationMs * 2,
                profile.AgentFrameworkCalibrationMs * 2,
            ];
            const primCalSamples2x = [
                profile.PrimitivesCalibrationMs * 2,
                profile.PrimitivesCalibrationMs * 2,
                profile.PrimitivesCalibrationMs * 2,
            ];
            expect(
                ClassifyCalibratedRatioStatus({
                    CurrentRatio: ComputeCalibratedRatio(profile.AggregatePrimitivesAndWave4Ms * 2, primCalSamples2x),
                    BaselineRatio: profile.CalibratedPrimitivesRatio,
                    WarnMultiplier: gates.MaxAggregatePrimitivesMultiplierWarn,
                    FailMultiplier: gates.MaxAggregatePrimitivesMultiplierFail,
                    StrictTiming: false,
                }),
                `${label}: uniform 2x runner Primitives`,
            ).toBe('PASS');
            for (const [primName, basePrimMs] of majorPrimitives) {
                const baseRatio = Number((basePrimMs / profile.PrimitivesCalibrationMs).toFixed(2));
                expect(
                    ClassifyCalibratedRatioStatus({
                        CurrentRatio: ComputeCalibratedRatio(basePrimMs * 2, primCalSamples2x),
                        BaselineRatio: baseRatio,
                        WarnMultiplier: gates.MaxAggregatePrimitivesMultiplierWarn,
                        FailMultiplier: gates.MaxAggregatePrimitivesMultiplierFail,
                        StrictTiming: false,
                    }),
                    `${label}: uniform 2x runner ${primName}`,
                ).toBe('PASS');
            }
            expect(
                ClassifyCalibratedRatioStatus({
                    CurrentRatio: ComputeCalibratedRatio(profile.AggregateAgentFrameworkOverheadMs * 2, calSamples2x),
                    BaselineRatio: profile.CalibratedAgentFrameworkRatio,
                    WarnMultiplier: gates.MaxAggregateAgentFrameworkMultiplierWarn,
                    FailMultiplier: gates.MaxAggregateAgentFrameworkMultiplierFail,
                    StrictTiming: false,
                }),
                `${label}: uniform 2x runner Aggregate Agent`,
            ).toBe('PASS');
            for (const run of [pb7!, pb8!, pb9!]) {
                expect(
                    ClassifyCalibratedRatioStatus({
                        CurrentRatio: ComputeCalibratedRatio(run.FrameworkOverheadMs * 2, calSamples2x),
                        BaselineRatio: run.CalibratedFrameworkRatio,
                        WarnMultiplier: gates.MaxAggregateAgentFrameworkMultiplierWarn,
                        FailMultiplier: gates.MaxAggregateAgentFrameworkMultiplierFail,
                        StrictTiming: false,
                    }),
                    `${label}: uniform 2x runner ${run.AgentName}`,
                ).toBe('PASS');
            }

            // 2. Synthetic 2x slowdown injected into PB8 ALONE (while calibration stays 1x)
            //    -> PB8 calibrated ratio moves 2.0x > 1.75x = HARD FAIL!
            const calSamples1x = [
                profile.AgentFrameworkCalibrationMs,
                profile.AgentFrameworkCalibrationMs,
                profile.AgentFrameworkCalibrationMs,
                profile.AgentFrameworkCalibrationMs,
            ];
            const primCalSamples1x = [
                profile.PrimitivesCalibrationMs,
                profile.PrimitivesCalibrationMs,
                profile.PrimitivesCalibrationMs,
            ];
            const pb8RegressedRatio = ComputeCalibratedRatio(pb8!.FrameworkOverheadMs * 2, calSamples1x);
            expect(
                ClassifyCalibratedRatioStatus({
                    CurrentRatio: pb8RegressedRatio,
                    BaselineRatio: pb8!.CalibratedFrameworkRatio,
                    WarnMultiplier: gates.MaxAggregateAgentFrameworkMultiplierWarn,
                    FailMultiplier: gates.MaxAggregateAgentFrameworkMultiplierFail,
                    StrictTiming: false,
                }),
                `${label}: synthetic 2x PB8 slowdown must hard FAIL`,
            ).toBe('FAIL');

            // 3. Synthetic 2x slowdown injected into PB7 alone or PB9 alone -> also HARD FAIL!
            expect(
                ClassifyCalibratedRatioStatus({
                    CurrentRatio: ComputeCalibratedRatio(pb7!.FrameworkOverheadMs * 2, calSamples1x),
                    BaselineRatio: pb7!.CalibratedFrameworkRatio,
                    WarnMultiplier: gates.MaxAggregateAgentFrameworkMultiplierWarn,
                    FailMultiplier: gates.MaxAggregateAgentFrameworkMultiplierFail,
                    StrictTiming: false,
                }),
                `${label}: synthetic 2x PB7 slowdown must hard FAIL`,
            ).toBe('FAIL');
            expect(
                ClassifyCalibratedRatioStatus({
                    CurrentRatio: ComputeCalibratedRatio(pb9!.FrameworkOverheadMs * 2, calSamples1x),
                    BaselineRatio: pb9!.CalibratedFrameworkRatio,
                    WarnMultiplier: gates.MaxAggregateAgentFrameworkMultiplierWarn,
                    FailMultiplier: gates.MaxAggregateAgentFrameworkMultiplierFail,
                    StrictTiming: false,
                }),
                `${label}: synthetic 2x PB9 slowdown must hard FAIL`,
            ).toBe('FAIL');

            // 4. Synthetic 2x slowdown injected into ONE primitive ALONE (PB4, PB13, or PB16)
            //    while calibration stays 1x -> per-primitive calibrated ratio moves 2.0x > 1.6x = HARD FAIL!
            for (const [primName, basePrimMs] of majorPrimitives) {
                const baseRatio = Number((basePrimMs / profile.PrimitivesCalibrationMs).toFixed(2));
                expect(
                    ClassifyCalibratedRatioStatus({
                        CurrentRatio: ComputeCalibratedRatio(basePrimMs * 2, primCalSamples1x),
                        BaselineRatio: baseRatio,
                        WarnMultiplier: gates.MaxAggregatePrimitivesMultiplierWarn,
                        FailMultiplier: gates.MaxAggregatePrimitivesMultiplierFail,
                        StrictTiming: false,
                    }),
                    `${label}: synthetic 2x slowdown in ${primName} alone must hard FAIL`,
                ).toBe('FAIL');
            }
        }
    });

    it('cancels uniform runner speed end-to-end across MeasureSuiteCalibration + ComputeCalibratedRatio', async () => {
        const simulateRun = async (runnerScale: number): Promise<{ aggRatio: number; pb8Ratio: number }> => {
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
            const pb7Ms = 697.51 * runnerScale;
            const pb8Ms = 987.02 * runnerScale;
            const pb9Ms = 684.14 * runnerScale;
            return {
                aggRatio: ComputeCalibratedRatio(pb7Ms + pb8Ms + pb9Ms, samples),
                pb8Ratio: ComputeCalibratedRatio(pb8Ms, samples),
            };
        };

        const fast = await simulateRun(1.0);
        const slow = await simulateRun(1.41);
        const twoX = await simulateRun(2.0);

        expect(slow.aggRatio).toBeCloseTo(fast.aggRatio, 2);
        expect(twoX.aggRatio).toBeCloseTo(fast.aggRatio, 2);
        expect(slow.pb8Ratio).toBeCloseTo(fast.pb8Ratio, 2);
        expect(twoX.pb8Ratio).toBeCloseTo(fast.pb8Ratio, 2);
    });

    it('median of 4 calibration samples rejects one transient outlier so a single GC stall cannot mask a 2x PB8 regression', () => {
        const normalSamples = [380, 382, 379, 381];
        const oneOutlierSamples = [380, 2500, 379, 381];
        const baselinePB8Ratio = ComputeCalibratedRatio(987.02, normalSamples);
        const regressedPB8WithOutlier = ComputeCalibratedRatio(987.02 * 2, oneOutlierSamples);

        expect(
            ClassifyCalibratedRatioStatus({
                CurrentRatio: regressedPB8WithOutlier,
                BaselineRatio: baselinePB8Ratio,
                WarnMultiplier: 1.25,
                FailMultiplier: 1.75,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
    });

    it('preserves local per-metric hard FAIL while emitting WARN on shared CI (1413)', () => {
        // 2x regression in a small primitive like PB1 on local run (> 2.0x and > 15ms delta) -> HARD FAIL locally
        const localRegressed = {
            CurrentMs: 40,
            BaselineMs: 10,
            DeltaPct: 300,
            FailMultiplier: 2.0,
            WarnPct: 25,
            MinFailDeltaMs: 15,
            MinWarnDeltaMs: 5,
        };
        expect(ClassifyPerMetricTimingStatus({ ...localRegressed, IsCIProfile: false, StrictTiming: false })).toBe('FAIL');
        expect(ClassifyPerMetricTimingStatus({ ...localRegressed, IsCIProfile: true, StrictTiming: false })).toBe('WARN');
        expect(ClassifyPerMetricTimingStatus({ ...localRegressed, IsCIProfile: true, StrictTiming: true })).toBe('FAIL');
    });

    it('fails closed on NaN, Infinity, <= 0, empty calibration samples, and missing PB7–PB9 suites (1414)', () => {
        // Missing / 0 / NaN suiteMs must yield NaN (never 0 -> IMPROVED)
        expect(Number.isNaN(ComputeCalibratedRatio(undefined, [380, 380]))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(0, [380, 380]))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(-10, [380, 380]))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(Number.NaN, [380, 380]))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(1000, []))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(1000, [380, Number.NaN]))).toBe(true);
        expect(Number.isNaN(ComputeCalibratedRatio(1000, [380, 0]))).toBe(true);

        // ClassifyCalibratedRatioStatus must return FAIL on any NaN / <= 0 / Infinity input (never PASS or IMPROVED!)
        const badCases = [
            { CurrentRatio: Number.NaN, BaselineRatio: 6.23 },
            { CurrentRatio: 6.23, BaselineRatio: Number.NaN },
            { CurrentRatio: 0, BaselineRatio: 6.23 },
            { CurrentRatio: 6.23, BaselineRatio: 0 },
            { CurrentRatio: -1, BaselineRatio: 6.23 },
            { CurrentRatio: Number.POSITIVE_INFINITY, BaselineRatio: 6.23 },
            { CurrentRatio: 6.23, BaselineRatio: Number.POSITIVE_INFINITY },
        ];
        for (const c of badCases) {
            expect(
                ClassifyCalibratedRatioStatus({
                    ...c,
                    WarnMultiplier: 1.25,
                    FailMultiplier: 1.75,
                    StrictTiming: false,
                }),
                `bad case: ${JSON.stringify(c)}`,
            ).toBe('FAIL');
        }

        // Per-metric and informational classifiers also fail closed on NaN/negative current timings
        expect(
            ClassifyPerMetricTimingStatus({
                CurrentMs: Number.NaN,
                BaselineMs: 10,
                DeltaPct: Number.NaN,
                FailMultiplier: 2.0,
                WarnPct: 25,
                MinFailDeltaMs: 15,
                MinWarnDeltaMs: 5,
                IsCIProfile: true,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
        expect(
            ClassifyInformationalTimingStatus({
                CurrentMs: Number.NaN,
                BaselineMs: 100,
                DeltaPct: Number.NaN,
                WarnPct: 25,
                MinWarnDeltaMs: 5,
                StrictTiming: false,
            }),
        ).toBe('FAIL');
    });
});

describe('PB18 runner-speed adjustment and re-measurement', () => {
    const doc = loadCommittedWave4Baseline();
    const ci = doc.CIBaseline;
    const gates = doc.Gates;
    const shares = gates.RunnerIndependentShare.CIBaseline;
    const pb13: CalibratedMetricBaseline = {
        Ratio: Number((ci.Primitives.DatestampsOnly10SavesMs / ci.PrimitivesCalibrationMs).toFixed(2)),
        CalibrationMs: ci.PrimitivesCalibrationMs,
        RunnerIndependentShare: shares.PB13,
    };
    const sage: CalibratedMetricBaseline = {
        Ratio: ci.DeterministicAgentRuns.find((r) => r.AgentName === 'Sage')!.CalibratedFrameworkRatio,
        CalibrationMs: ci.AgentFrameworkCalibrationMs,
        RunnerIndependentShare: shares.PB7,
    };

    /** Settles `first`, then hands out `repeats` in order; reports how many repeats were taken. */
    const settle = async (
        baseline: CalibratedMetricBaseline,
        failMultiplier: number,
        first: CalibratedTimingSample,
        repeats: CalibratedTimingSample[] = [],
    ) => {
        let taken = 0;
        const settled = await SettleCalibratedMetric({
            First: first,
            Baseline: baseline,
            WarnMultiplier: 1.25,
            FailMultiplier: failMultiplier,
            ClearMultiplier: baseline === sage ? 1 : 1.25,
            StrictTiming: false,
            Remeasure: async () => {
                const next = repeats[taken++];
                if (!next) throw new Error('unexpected re-measurement');
                return next;
            },
        });
        const status = ClassifyCalibratedRatioStatus({
            ...settled,
            WarnMultiplier: 1.25,
            FailMultiplier: failMultiplier,
            StrictTiming: false,
        });
        return { settled, status, taken };
    };

    it('expects a higher ratio on a faster runner only for the fixed share, and fails closed on bad input', () => {
        const base = { Ratio: 8, CalibrationMs: 60, RunnerIndependentShare: 0 };
        expect(AdjustBaselineRatioForRunnerSpeed(base, 30)).toBe(8);
        expect(AdjustBaselineRatioForRunnerSpeed({ ...base, RunnerIndependentShare: 1 }, 30)).toBe(16);
        expect(AdjustBaselineRatioForRunnerSpeed({ ...base, RunnerIndependentShare: 0.5 }, 30)).toBe(12);
        expect(AdjustBaselineRatioForRunnerSpeed({ ...base, RunnerIndependentShare: 0.5 }, 60)).toBe(8);
        for (const bad of [
            { ...base, Ratio: Number.NaN },
            { ...base, CalibrationMs: 0 },
            { ...base, RunnerIndependentShare: 1.1 },
            { ...base, RunnerIndependentShare: Number.NaN },
        ]) {
            expect(AdjustBaselineRatioForRunnerSpeed(bad, 30)).toBeNaN();
        }
        expect(AdjustBaselineRatioForRunnerSpeed(base, 0)).toBeNaN();
    });

    it('passes PB13 on a fast runner where the same milliseconds used to fail (nightly job 154944303953)', async () => {
        const first = { SuiteMs: 432.07, CalibrationSamplesMs: [37.63, 35.9, 35.23] };
        expect(await settle({ ...pb13, RunnerIndependentShare: 0 }, 1.6, first, [first, first])).toMatchObject({ status: 'FAIL' });
        expect(await settle(pb13, 1.6, first)).toMatchObject({ status: 'PASS', taken: 0, settled: { ClearedByRepeat: false } });
    });

    it.each([
        ['fast', 36],
        ['baseline-speed', 62.63],
    ])('still fails a sustained 1.75x PB13 slowdown on a %s runner', async (_name, calibrationMs) => {
        const slow = { SuiteMs: 445 * 1.75, CalibrationSamplesMs: [calibrationMs] };
        const result = await settle(pb13, 1.6, slow, [slow, slow]);
        expect(result).toMatchObject({ status: 'FAIL', taken: 2 });
        expect(result.settled.SlownessFactors).toHaveLength(3);
        expect(result.settled).toMatchObject({ SuiteMs: slow.SuiteMs, ClearedByRepeat: false });
    });

    it('clears one stalled PB7 run (nightly job 156101606451) after a normal, warm repeat', async () => {
        const stalled = { SuiteMs: 967.03, CalibrationSamplesMs: [69.68, 59.19, 91.12, 54.82] };
        const normal = { SuiteMs: 540 * 0.7, CalibrationSamplesMs: [66, 65, 64] };
        const result = await settle(sage, 1.75, stalled, [normal]);
        // A warm repeat beats the cold baseline, so it reads as improved rather than merely passing.
        expect(result).toMatchObject({ status: 'IMPROVED', taken: 1 });
        expect(result.settled).toMatchObject({ SuiteMs: normal.SuiteMs, ClearedByRepeat: true });
        expect(await settle(sage, 1.75, stalled, [stalled, normal])).toMatchObject({ status: 'IMPROVED', taken: 2 });
    });

    it('does not clear a slowdown that merely drops under the fail limit when repeated with warm caches', async () => {
        const cold = { SuiteMs: ci.AgentFrameworkCalibrationMs * sage.Ratio * 1.9, CalibrationSamplesMs: [ci.AgentFrameworkCalibrationMs] };
        const warm = { ...cold, SuiteMs: cold.SuiteMs * 0.62 };
        const result = await settle(sage, 1.75, cold, [warm, warm]);
        expect(result.status).toBe('FAIL');
        // Under the 1.25x warn limit, so only the stricter agent limit keeps this regression.
        expect(result.settled.SlownessFactors[1]).toBeLessThan(1.25);
    });

    it('does not clear a slowdown because the calibration stalled during the repeat', async () => {
        const slow = { SuiteMs: 540 * 2.2, CalibrationSamplesMs: [66, 65, 64, 67] };
        const stalledCalibration = { SuiteMs: 540 * 2.2, CalibrationSamplesMs: [66, 300, 310] };
        expect(await settle(sage, 1.75, slow, [stalledCalibration, stalledCalibration])).toMatchObject({ status: 'FAIL', taken: 2 });
    });

    it('never retries away an invalid measurement', async () => {
        const good = { SuiteMs: 450, CalibrationSamplesMs: [62] };
        expect(await settle(pb13, 1.6, { SuiteMs: undefined, CalibrationSamplesMs: [62] }, [good])).toMatchObject({ status: 'FAIL', taken: 0 });
        const slow = { ...good, SuiteMs: 1000 };
        expect(await settle(pb13, 1.6, slow, [{ ...good, CalibrationSamplesMs: [Number.NaN] }, good])).toMatchObject({ status: 'FAIL', taken: 1 });
        await expect(settle(pb13, 1.6, slow)).rejects.toThrow('unexpected re-measurement');
    });
});

describe('ScaleLimitForRunnerSpeed', () => {
    const scale = (ReferenceMs: number | null, TypicalReferenceMs = 50) =>
        ScaleLimitForRunnerSpeed({ LimitMs: 300, ReferenceMs, TypicalReferenceMs, MaxLimitMs: 1000 });

    it('raises the limit in proportion to a slow reference', () => {
        expect(scale(75)).toBe(450);
        expect(scale(100)).toBe(600);
    });

    it('keeps the normal limit on a typical or faster runner', () => {
        expect(scale(50)).toBe(300);
        expect(scale(10)).toBe(300);
    });

    it('never goes above the cap, so a slow runner cannot hide a large regression', () => {
        expect(scale(5000)).toBe(1000);
    });

    it.each([['missing', null], ['zero', 0], ['negative', -5], ['not a number', Number.NaN], ['infinite', Number.POSITIVE_INFINITY]])(
        'keeps the normal limit when the reference is %s',
        (_label, referenceMs) => {
            expect(scale(referenceMs)).toBe(300);
        }
    );

    it('keeps the normal limit when no typical reference is known', () => {
        expect(scale(100, 0)).toBe(300);
        expect(scale(100, Number.NaN)).toBe(300);
    });
});

describe('SettleTiming', () => {
    const settle = async (firstMs: number, limitMs: number, repeats: number[] = []) => {
        let taken = 0;
        const settled = await SettleTiming(firstMs, (ms) => ms <= limitMs, async () => {
            if (taken >= repeats.length) throw new Error('unexpected re-measurement');
            return repeats[taken++];
        });
        return { ...settled, taken };
    };

    it('does not repeat a timing within its limit', async () => {
        expect(await settle(100, 100)).toEqual({ WithinLimit: true, SamplesMs: [100], taken: 0 });
    });

    it.each([
        ['one stalled read (TPG3, job 157430889158)', 269.2, 100, [43.1], 1],
        ['one slow compile (TPG6, job 157348149594)', 394, 300, [222], 1],
        ['a slow moment that lasts into the first repeat', 394, 300, [352, 190], 2],
    ])('clears %s', async (_name, firstMs, limitMs, repeats, taken) => {
        expect(await settle(firstMs, limitMs, repeats)).toEqual({ WithinLimit: true, SamplesMs: [firstMs, ...repeats], taken });
    });

    it('still fails the regressions the limits were set for, and stops after two repeats', async () => {
        expect(await settle(1400, 100, [1450, 1380, 40])).toEqual({ WithinLimit: false, SamplesMs: [1400, 1450, 1380], taken: 2 });
        expect(await settle(2000, 300, [2100, 1900])).toMatchObject({ WithinLimit: false, taken: 2 });
    });

    it('fails closed when a timing is missing', async () => {
        expect(await settle(Number.NaN, 100, [40])).toMatchObject({ WithinLimit: false, taken: 0 });
        expect(await settle(400, 300, [0, Number.NaN])).toMatchObject({ WithinLimit: false, taken: 2 });
    });
});
