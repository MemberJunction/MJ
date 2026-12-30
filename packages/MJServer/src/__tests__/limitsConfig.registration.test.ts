import { afterEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
    process.env.DB_DATABASE = process.env.DB_DATABASE || 'test_db';
    process.env.DB_USERNAME = process.env.DB_USERNAME || 'test_user';
    process.env.DB_PASSWORD = process.env.DB_PASSWORD || 'test_pass';
});

import { LimitsConfigResolver } from '@memberjunction/core';
import { LimitsConfigSchema } from '../config.js';

describe('LimitsConfigSchema and deployment limits registration', () => {
    afterEach(() => {
        LimitsConfigResolver.Instance.RegisterMjConfigLimits(null);
    });

    it('parses resourceGuards and budgets overrides and registers them with LimitsConfigResolver', () => {
        const parsed = LimitsConfigSchema.parse({
            resourceGuards: { maxViewRows: 2500, maxBatchItems: 25 },
            budgets: { perUserPerDay: { maxCostUsd: 5 } },
        });
        LimitsConfigResolver.Instance.RegisterMjConfigLimits(parsed);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows).toBe(2500);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(25);

        LimitsConfigResolver.Instance.RegisterMjConfigLimits(null);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxViewRows).toBe(10_000);
        expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(100);
    });
});
