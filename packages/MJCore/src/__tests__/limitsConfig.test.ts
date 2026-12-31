import { afterEach, describe, expect, it } from 'vitest';
import { CODE_FALLBACK_LIMITS, LimitsConfigResolver } from '../generic/limitsConfig';

describe('LimitsConfigResolver read policy', () => {
    afterEach(() => {
        LimitsConfigResolver.Instance.ClearMjConfigLimits();
    });

    it('returns default resource guard ceilings', () => {
        expect(LimitsConfigResolver.Instance.ReadPolicy).toEqual(CODE_FALLBACK_LIMITS.ResourceGuards);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows).toBe(10_000);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(100);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxVectorBatchSize).toBe(500);
    });

    it('updates ReadPolicy when RegisterMjConfigLimits is called and resets on clear', () => {
        LimitsConfigResolver.Instance.RegisterMjConfigLimits({
            resourceGuards: { maxViewRows: 250, maxBatchItems: 12 },
        });
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows).toBe(250);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(12);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxQueryRows).toBe(10_000);

        LimitsConfigResolver.Instance.ClearMjConfigLimits();
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows).toBe(10_000);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(100);
    });
});
