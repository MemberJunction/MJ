import { describe, expect, it, vi } from 'vitest';
import { DatabaseProviderBase } from '../generic/databaseProviderBase.js';
import { ProviderBase } from '../generic/providerBase.js';

interface NestedTxHarness {
  Depth: number;
  RollbackCalls: number;
  ResetCalls: number;
  DetachCalls: number;
  FailOnRollback: boolean;
  StuckDepth: boolean;
  readonly TransactionDepth: number;
  RollbackTransaction(): Promise<void>;
  ResetTransactionState(): Promise<void>;
  ReleaseIndependentInstance(): Promise<void>;
  DetachInvalidationListeners(): void;
}

function createNestedTxHarness(depth: number, opts?: { failOnRollback?: boolean; stuckDepth?: boolean }): NestedTxHarness {
  const harness = Object.create(DatabaseProviderBase.prototype) as NestedTxHarness;
  harness.Depth = depth;
  harness.RollbackCalls = 0;
  harness.ResetCalls = 0;
  harness.DetachCalls = 0;
  harness.FailOnRollback = opts?.failOnRollback ?? false;
  harness.StuckDepth = opts?.stuckDepth ?? false;
  Object.defineProperty(harness, 'TransactionDepth', {
    get(): number {
      return harness.Depth;
    },
    configurable: true,
  });
  harness.RollbackTransaction = async (): Promise<void> => {
    harness.RollbackCalls += 1;
    if (harness.FailOnRollback) {
      throw new Error('simulated rollback error');
    }
    if (!harness.StuckDepth && harness.Depth > 0) {
      harness.Depth -= 1;
    }
  };
  harness.ResetTransactionState = async (): Promise<void> => {
    harness.ResetCalls += 1;
    harness.Depth = 0;
  };
  const protoDetach = ProviderBase.prototype.DetachInvalidationListeners;
  harness.DetachInvalidationListeners = (): void => {
    harness.DetachCalls += 1;
    protoDetach.call(harness);
  };
  return harness;
}

describe('DatabaseProviderBase.ReleaseIndependentInstance (M27 / Astra Round 4 H1)', () => {
  it('drains all nested transaction levels and detaches invalidation listeners before completing release', async () => {
    const provider = createNestedTxHarness(3);

    await provider.ReleaseIndependentInstance();

    expect(provider.RollbackCalls).toBe(3);
    expect(provider.TransactionDepth).toBe(0);
    expect(provider.ResetCalls).toBe(0);
    expect(provider.DetachCalls).toBe(1);
  });

  it('falls back to ResetTransactionState and still detaches invalidation listeners when RollbackTransaction throws or fails to reduce depth', async () => {
    const throwingProvider = createNestedTxHarness(2, { failOnRollback: true });
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      await throwingProvider.ReleaseIndependentInstance();
    } finally {
      errSpy.mockRestore();
    }
    expect(throwingProvider.RollbackCalls).toBe(1);
    expect(throwingProvider.ResetCalls).toBe(1);
    expect(throwingProvider.TransactionDepth).toBe(0);
    expect(throwingProvider.DetachCalls).toBe(1);

    const stuckProvider = createNestedTxHarness(2, { stuckDepth: true });
    await stuckProvider.ReleaseIndependentInstance();
    expect(stuckProvider.RollbackCalls).toBe(1);
    expect(stuckProvider.ResetCalls).toBe(1);
    expect(stuckProvider.TransactionDepth).toBe(0);
    expect(stuckProvider.DetachCalls).toBe(1);
  });

  it('removes a registered invalidation listener WeakRef from ProviderBase.ActiveInvalidationTargetCount on release', async () => {
    const provider = createNestedTxHarness(0);
    const baseline = ProviderBase.ActiveInvalidationTargetCount;
    const wire = Reflect.get(ProviderBase.prototype, 'ensureInflightViewInvalidation') as () => void;
    wire.call(provider);
    expect(ProviderBase.ActiveInvalidationTargetCount).toBe(baseline + 1);

    await provider.ReleaseIndependentInstance();

    expect(provider.DetachCalls).toBe(1);
    expect(ProviderBase.ActiveInvalidationTargetCount).toBe(baseline);
  });
});
