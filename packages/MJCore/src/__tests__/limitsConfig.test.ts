import { expect, it } from 'vitest';
import { LimitsConfigResolver } from '../generic/limitsConfig.js';

it('defaults to 100 items per read batch', () => {
    expect(LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems).toBe(100);
});
