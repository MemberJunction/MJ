import { describe, expect, it } from 'vitest';
import { LimitsConfigResolver, NormalizeLimitsInput, ValidateLimitsConfig } from '../generic/limitsConfig.js';

describe('LimitsConfigResolver & Read resource guards', () => {
    it('defaults to 100 items per read batch', () => {
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(100);
    });

    it('normalizes deployment ceilings and rejects nonpositive overrides', () => {
        const resolver = new LimitsConfigResolver();
        resolver.RegisterMjConfigLimits({
            resourceGuards: {
                maxViewRows: 11,
                maxQueryRows: 12,
                maxResultBytes: 13,
                maxBatchItems: 14,
                maxBatchBytes: 15,
                maxVectorBatchSize: 16,
            },
        });
        const resolved = resolver.Resolve({ RunOverride: NormalizeLimitsInput({ ResourceGuards: { MaxViewRows: 0 } }) });
        expect(resolved.Limits.ResourceGuards).toMatchObject({
            MaxViewRows: 11,
            MaxQueryRows: 12,
            MaxResultBytes: 13,
            MaxBatchItems: 14,
            MaxBatchBytes: 15,
            MaxVectorBatchSize: 16,
        });
        expect(resolved.Provenance['ResourceGuards.MaxViewRows'].SourceTier).toBe('MjConfig');
        expect(ValidateLimitsConfig(resolved.Limits).Valid).toBe(true);
    });
});
