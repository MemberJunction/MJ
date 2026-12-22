import { describe, expect, it } from 'vitest';
import {
    CalculateTieredTokenCost,
    MODEL_COST_COMPARISON_CAVEAT_SUMMARY,
    MODEL_COST_COMPARISON_CAVEATS,
    SelectModelCostTier,
    type ModelCostTier,
} from '../generic/modelCostTiers';

const PER_1M_TOKENS = 1_000_000;

const haiku55Tiers: ReadonlyArray<ModelCostTier> = [
    {
        MinInputTokens: 0,
        MaxInputTokens: 100_000,
        BillingMode: 'whole-request',
        ProcessingType: 'Realtime',
        InputPricePerUnit: 0.1,
        OutputPricePerUnit: 0.5,
        CacheReadPricePerUnit: 0.01,
        CacheWritePricePerUnit: 0.125,
        Currency: 'USD',
        UnitDivisor: PER_1M_TOKENS,
    },
    {
        MinInputTokens: 100_001,
        MaxInputTokens: null,
        BillingMode: 'whole-request',
        ProcessingType: 'Realtime',
        InputPricePerUnit: 0.5,
        OutputPricePerUnit: 2.5,
        CacheReadPricePerUnit: 0.05,
        CacheWritePricePerUnit: 0.625,
        Currency: 'USD',
        UnitDivisor: PER_1M_TOKENS,
    },
];

describe('AI model cost tiers and comparison caveats (#5947)', () => {
    describe('MODEL_COST_COMPARISON_CAVEATS', () => {
        it('documents long-context, batch/regional, and tokenizer caveats clearly', () => {
            const ids = MODEL_COST_COMPARISON_CAVEATS.map((c) => c.Id);
            expect(ids).toEqual([
                'long-context-tier',
                'batch-and-regional-tier',
                'tokenizer-generation',
            ]);
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('base-tier rates');
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('long-context');
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('batch');
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('regional');
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('Claude 4.7+');
            expect(MODEL_COST_COMPARISON_CAVEAT_SUMMARY).toContain('~30%');
        });
    });

    describe('SelectModelCostTier', () => {
        it('selects the base tier at or below 100K total input tokens and the 5x tier above 100K (Claude Haiku 5.5)', () => {
            const atBoundary = SelectModelCostTier(haiku55Tiers, {
                UncachedInputTokens: 80_000,
                CacheReadTokens: 20_000,
                OutputTokens: 1_000,
            });
            expect(atBoundary?.InputPricePerUnit).toBe(0.1);

            const aboveBoundary = SelectModelCostTier(haiku55Tiers, {
                UncachedInputTokens: 80_000,
                CacheReadTokens: 20_001,
                OutputTokens: 1_000,
            });
            expect(aboveBoundary?.InputPricePerUnit).toBe(0.5);
        });

        it('matches ProcessingType and prefers exact Region (case-insensitive) over global fallback', () => {
            const tiers: ModelCostTier[] = [
                {
                    ProcessingType: 'Realtime',
                    Region: null,
                    InputPricePerUnit: 0.68,
                    OutputPricePerUnit: 2.09,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
                {
                    ProcessingType: 'Batch',
                    Region: null,
                    InputPricePerUnit: 0.34,
                    OutputPricePerUnit: 1.045,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
                {
                    ProcessingType: 'Realtime',
                    Region: 'eu',
                    InputPricePerUnit: 0.748,
                    OutputPricePerUnit: 2.299,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
            ];

            expect(
                SelectModelCostTier(tiers, {
                    UncachedInputTokens: 10_000,
                    OutputTokens: 2_000,
                    ProcessingType: 'Batch',
                })?.InputPricePerUnit
            ).toBe(0.34);

            expect(
                SelectModelCostTier(tiers, {
                    UncachedInputTokens: 10_000,
                    OutputTokens: 2_000,
                    ProcessingType: 'Realtime',
                    Region: 'EU',
                })?.InputPricePerUnit
            ).toBe(0.748);

            expect(
                SelectModelCostTier(tiers, {
                    UncachedInputTokens: 10_000,
                    OutputTokens: 2_000,
                    ProcessingType: 'Realtime',
                    Region: 'ap-southeast-1',
                })?.InputPricePerUnit
            ).toBe(0.68);

            expect(
                SelectModelCostTier(tiers, {
                    UncachedInputTokens: 10_000,
                    OutputTokens: 2_000,
                    ProcessingType: 'Batch',
                    Region: 'eu',
                })?.InputPricePerUnit
            ).toBe(0.34);
        });

        it('returns null when no tier matches the processing type or input range', () => {
            expect(
                SelectModelCostTier(haiku55Tiers, {
                    UncachedInputTokens: 1_000,
                    OutputTokens: 100,
                    ProcessingType: 'Batch',
                })
            ).toBeNull();
        });
    });

    describe('CalculateTieredTokenCost', () => {
        it('bills the entire request at the higher rate in whole-request mode (Haiku 5.5 >100K)', () => {
            const result = CalculateTieredTokenCost(haiku55Tiers, {
                UncachedInputTokens: 100_000,
                CacheReadTokens: 100_000,
                CacheWriteTokens: 0,
                OutputTokens: 10_000,
                ProcessingType: 'Realtime',
            });

            expect(result).not.toBeNull();
            expect(result?.BillingMode).toBe('whole-request');
            expect(result?.TotalInputTokens).toBe(200_000);
            expect(result?.Currency).toBe('USD');
            // 100K uncached @ $0.50/1M + 100K cache read @ $0.05/1M + 10K output @ $2.50/1M
            expect(result?.Cost).toBeCloseTo(0.05 + 0.005 + 0.025, 10);
        });

        it('bills input tokens progressively across brackets in marginal mode', () => {
            const marginalTiers: ModelCostTier[] = [
                {
                    MinInputTokens: 0,
                    MaxInputTokens: 100_000,
                    BillingMode: 'marginal',
                    ProcessingType: 'Realtime',
                    InputPricePerUnit: 1.0,
                    OutputPricePerUnit: 2.0,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
                {
                    MinInputTokens: 100_001,
                    MaxInputTokens: null,
                    BillingMode: 'marginal',
                    ProcessingType: 'Realtime',
                    InputPricePerUnit: 2.0,
                    OutputPricePerUnit: 4.0,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
            ];

            const result = CalculateTieredTokenCost(marginalTiers, {
                UncachedInputTokens: 150_000,
                OutputTokens: 10_000,
            });

            expect(result).not.toBeNull();
            expect(result?.BillingMode).toBe('marginal');
            // First 100K @ $1/1M ($0.10) + next 50K @ $2/1M ($0.10) + 10K output @ $4/1M ($0.04)
            expect(result?.Cost).toBeCloseTo(0.24, 10);
        });

        it('falls back cache read/write rates to InputPricePerUnit when omitted', () => {
            const noCacheRates: ModelCostTier[] = [
                {
                    ProcessingType: 'Realtime',
                    InputPricePerUnit: 2.0,
                    OutputPricePerUnit: 10.0,
                    Currency: 'USD',
                    UnitDivisor: PER_1M_TOKENS,
                },
            ];

            const result = CalculateTieredTokenCost(noCacheRates, {
                UncachedInputTokens: 50_000,
                CacheReadTokens: 30_000,
                CacheWriteTokens: 20_000,
                OutputTokens: 10_000,
            });

            // All 100K input @ $2/1M ($0.20) + 10K output @ $10/1M ($0.10)
            expect(result?.Cost).toBeCloseTo(0.3, 10);
        });

        it('returns null when UnitDivisor is invalid rather than returning zero or Infinity', () => {
            const invalid: ModelCostTier[] = [
                {
                    ProcessingType: 'Realtime',
                    InputPricePerUnit: 1.0,
                    OutputPricePerUnit: 1.0,
                    Currency: 'USD',
                    UnitDivisor: 0,
                },
            ];

            expect(
                CalculateTieredTokenCost(invalid, { UncachedInputTokens: 1_000, OutputTokens: 100 })
            ).toBeNull();
        });
    });
});
