import { ServerOperationScopeManager } from '@memberjunction/core';

/**
 * Runs a trusted server-side Predictive Studio read inside an unbounded-read scope so
 * training, feature assembly, scoring, and monitoring can read datasets larger than the
 * external client `ReadLimits.MaxViewRows` cap (10,000 rows) on behalf of an ordinary user.
 * Masked automatically by `RunInClientCrudBoundary` and safe under partial unit-test mocks.
 */
export function RunPredictiveUnboundedRead<T>(fn: () => Promise<T>): Promise<T> {
  const mgr = ServerOperationScopeManager?.Instance;
  return typeof mgr?.RunWithUnboundedRead === 'function' ? mgr.RunWithUnboundedRead(fn) : fn();
}
