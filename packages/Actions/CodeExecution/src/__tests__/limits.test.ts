import { describe, it, expect } from 'vitest';
import { CODE_EXECUTION_LIMITS, ResolveExecutionLimits } from '../limits';

describe('ResolveExecutionLimits', () => {
  it('leaves unspecified limits undefined with no adjustments', () => {
    const resolved = ResolveExecutionLimits({});
    expect(resolved.TimeoutSeconds).toBeUndefined();
    expect(resolved.MemoryLimitMB).toBeUndefined();
    expect(resolved.Adjustments).toEqual([]);
  });

  it('passes in-range values through unchanged', () => {
    const resolved = ResolveExecutionLimits({ timeoutSeconds: 45, memoryLimitMB: 256 });
    expect(resolved.TimeoutSeconds).toBe(45);
    expect(resolved.MemoryLimitMB).toBe(256);
    expect(resolved.Adjustments).toEqual([]);
  });

  it('clamps values above the ceiling to maximums', () => {
    const resolved = ResolveExecutionLimits({ timeoutSeconds: 86400, memoryLimitMB: 8192 });
    expect(resolved.TimeoutSeconds).toBe(CODE_EXECUTION_LIMITS.Timeout.MaxSeconds);
    expect(resolved.MemoryLimitMB).toBe(CODE_EXECUTION_LIMITS.Memory.MaxMB);
    expect(resolved.Adjustments).toEqual([
      { Parameter: 'timeoutSeconds', Requested: 86400, Applied: 120, Reason: 'above-maximum' },
      { Parameter: 'memoryLimitMB', Requested: 8192, Applied: 512, Reason: 'above-maximum' },
    ]);
  });

  it('clamps Infinity to maximums', () => {
    const resolved = ResolveExecutionLimits({ timeoutSeconds: Infinity, memoryLimitMB: Infinity });
    expect(resolved.TimeoutSeconds).toBe(CODE_EXECUTION_LIMITS.Timeout.MaxSeconds);
    expect(resolved.MemoryLimitMB).toBe(CODE_EXECUTION_LIMITS.Memory.MaxMB);
    expect(resolved.Adjustments).toHaveLength(2);
    expect(resolved.Adjustments.every(a => a.Reason === 'above-maximum')).toBe(true);
  });

  it('clamps positive values below the floor to minimums', () => {
    const resolved = ResolveExecutionLimits({ timeoutSeconds: 0.25, memoryLimitMB: 4 });
    expect(resolved.TimeoutSeconds).toBe(CODE_EXECUTION_LIMITS.Timeout.MinSeconds);
    expect(resolved.MemoryLimitMB).toBe(CODE_EXECUTION_LIMITS.Memory.MinMB);
    expect(resolved.Adjustments).toEqual([
      { Parameter: 'timeoutSeconds', Requested: 0.25, Applied: 1, Reason: 'below-minimum' },
      { Parameter: 'memoryLimitMB', Requested: 4, Applied: 8, Reason: 'below-minimum' },
    ]);
  });

  it('replaces invalid values (NaN, <= 0, non-numbers) with defaults', () => {
    const resolved = ResolveExecutionLimits({ timeoutSeconds: NaN, memoryLimitMB: -10 });
    expect(resolved.TimeoutSeconds).toBe(CODE_EXECUTION_LIMITS.Timeout.DefaultSeconds);
    expect(resolved.MemoryLimitMB).toBe(CODE_EXECUTION_LIMITS.Memory.DefaultMB);
    expect(resolved.Adjustments).toEqual([
      { Parameter: 'timeoutSeconds', Requested: NaN, Applied: 30, Reason: 'invalid' },
      { Parameter: 'memoryLimitMB', Requested: -10, Applied: 128, Reason: 'invalid' },
    ]);

    const zeroAndStr = ResolveExecutionLimits({ timeoutSeconds: 0, memoryLimitMB: '999' });
    expect(zeroAndStr.TimeoutSeconds).toBe(CODE_EXECUTION_LIMITS.Timeout.DefaultSeconds);
    expect(zeroAndStr.MemoryLimitMB).toBe(CODE_EXECUTION_LIMITS.Memory.DefaultMB);
    expect(zeroAndStr.Adjustments.every(a => a.Reason === 'invalid')).toBe(true);
  });

  it('floors fractional memory limits to whole megabytes', () => {
    const resolved = ResolveExecutionLimits({ memoryLimitMB: 64.9 });
    expect(resolved.MemoryLimitMB).toBe(64);
    expect(resolved.Adjustments).toEqual([]);
  });
});
