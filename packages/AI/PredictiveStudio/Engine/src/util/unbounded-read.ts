import { ServerOperationScopeManager } from '@memberjunction/core';

/**
 * Runs a trusted server-side Predictive Studio read inside an unbounded-read scope so
 * training, feature assembly, and scoring can read datasets larger than the external
 * client `ReadLimits.MaxViewRows` cap (10,000 rows) on behalf of an ordinary user.
 * Masked automatically by `RunInClientCrudBoundary`.
 */
export function RunPredictiveUnboundedRead<T>(fn: () => Promise<T>): Promise<T> {
  return ServerOperationScopeManager.Instance.RunWithUnboundedRead(fn);
}
