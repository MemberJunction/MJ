import { describe, expect, it } from 'vitest';
import {
    ClassifyAbsoluteTimingStatus,
    ClassifyAggregateSlownessFactorStatus,
    ComputeMedian,
    MeasurePairedSpeedup,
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

describe('PB18 absolute wall-clock timing gate policy (Finding 1357)', () => {
    const baseTimingInput = {
        CurrentMs: 4624,
        BaselineMs: 2368.67,
        DeltaPct: 95.2,
        FailMultiplier: 1.75,
        WarnPct: 35,
        MinFailDeltaMs: 100,
        MinWarnDeltaMs: 25,
    };

    describe('ClassifyAbsoluteTimingStatus', () => {
        it('emits WARN on shared CI runners when MJ_PERF_STRICT_TIMING is unset', () => {
            expect(
                ClassifyAbsoluteTimingStatus({
                    ...baseTimingInput,
                    IsCIProfile: true,
                    StrictTiming: false,
                }),
            ).toBe('WARN');
        });

        it('enforces hard FAIL on local/dedicated runs when above fail multiplier', () => {
            expect(
                ClassifyAbsoluteTimingStatus({
                    ...baseTimingInput,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('FAIL');
        });

        it('enforces hard FAIL on CI when MJ_PERF_STRICT_TIMING=1', () => {
            expect(
                ClassifyAbsoluteTimingStatus({
                    ...baseTimingInput,
                    IsCIProfile: true,
                    StrictTiming: true,
                }),
            ).toBe('FAIL');
        });

        it('escalates warn-band regressions to FAIL only when StrictTiming is enabled', () => {
            const warnBand = {
                ...baseTimingInput,
                CurrentMs: 3400,
                DeltaPct: 43.5,
            };
            expect(ClassifyAbsoluteTimingStatus({ ...warnBand, IsCIProfile: false, StrictTiming: false })).toBe('WARN');
            expect(ClassifyAbsoluteTimingStatus({ ...warnBand, IsCIProfile: true, StrictTiming: false })).toBe('WARN');
            expect(ClassifyAbsoluteTimingStatus({ ...warnBand, IsCIProfile: true, StrictTiming: true })).toBe('FAIL');
        });

        it('returns IMPROVED when <= -10% faster and PASS when within bounds', () => {
            expect(
                ClassifyAbsoluteTimingStatus({
                    ...baseTimingInput,
                    CurrentMs: 2000,
                    DeltaPct: -15.6,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('IMPROVED');
            expect(
                ClassifyAbsoluteTimingStatus({
                    ...baseTimingInput,
                    CurrentMs: 2450,
                    DeltaPct: 3.4,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('PASS');
        });
    });

    describe('ClassifyAggregateSlownessFactorStatus', () => {
        const baseFactorInput = {
            Factor: 1.95,
            WarnMultiplier: 1.35,
            FailMultiplier: 1.75,
        };

        it('emits WARN on shared CI runners when MJ_PERF_STRICT_TIMING is unset', () => {
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    IsCIProfile: true,
                    StrictTiming: false,
                }),
            ).toBe('WARN');
        });

        it('enforces hard FAIL on local/dedicated runs and when MJ_PERF_STRICT_TIMING=1', () => {
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('FAIL');
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    IsCIProfile: true,
                    StrictTiming: true,
                }),
            ).toBe('FAIL');
        });

        it('handles warn, improved, and pass bands consistently', () => {
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    Factor: 1.5,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('WARN');
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    Factor: 1.5,
                    IsCIProfile: true,
                    StrictTiming: true,
                }),
            ).toBe('FAIL');
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    Factor: 0.85,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('IMPROVED');
            expect(
                ClassifyAggregateSlownessFactorStatus({
                    ...baseFactorInput,
                    Factor: 1.05,
                    IsCIProfile: false,
                    StrictTiming: false,
                }),
            ).toBe('PASS');
        });
    });
});
