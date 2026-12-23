import { describe, it, expect, vi, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestSuiteEntity, MJTestSuiteRunEntity, MJTestSuiteTestEntity, MJTestTypeEntity } from '@memberjunction/core-entities';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import { TestEngine } from '../engine/TestEngine';
import { CreateTrialBudgetLedger, TrialScheduler } from '../engine/TrialScheduler';
import type {
  DriverExecutionContext,
  DriverExecutionResult,
  ResolvedTestVariables,
  TestRunResult,
} from '../types';

function makeResult(index: number, passed: boolean, cost: number, durationMs: number): TestRunResult {
  return {
    testRunId: `run-${index}`,
    testId: 'test-1',
    testName: 'Repeated Eval',
    status: passed ? 'Passed' : 'Failed',
    score: passed ? 1 : 0,
    passedChecks: passed ? 1 : 0,
    failedChecks: passed ? 0 : 1,
    totalChecks: 1,
    oracleResults: [],
    targetType: 'Mock',
    targetLogId: `target-${index}`,
    durationMs,
    totalCost: cost,
    startedAt: new Date(),
    completedAt: new Date(),
  };
}

describe('TrialScheduler', () => {
  it('enforces bounded maxConcurrency, derives deterministic seeds, and computes pass@k / pass^k / latency stats', async () => {
    const scheduler = new TrialScheduler();
    let active = 0;
    let maxActiveObserved = 0;
    const seenSeeds: Array<{ index: number; seed?: number }> = [];

    const run1 = await scheduler.Run(
      {
        KTrials: 6,
        MaxConcurrency: 2,
        PassAtKValues: [1, 2, 3],
        Seed: 1337,
        ParentTrialGroupId: 'grp-deterministic',
      },
      async (ctx) => {
        active++;
        maxActiveObserved = Math.max(maxActiveObserved, active);
        seenSeeds.push({ index: ctx.Index, seed: ctx.Seed });
        await new Promise((r) => setTimeout(r, 15));
        active--;
        return makeResult(ctx.Index, ctx.Index % 2 === 0, 0.02, ctx.Index * 50);
      }
    );

    expect(maxActiveObserved).toBeLessThanOrEqual(2);
    expect(maxActiveObserved).toBe(2);
    expect(run1.PeakConcurrency).toBe(2);
    expect(run1.CompletedCount).toBe(6);
    expect(run1.SkippedCount).toBe(0);
    expect(run1.BudgetExceeded).toBe(false);
    expect(run1.Aborted).toBe(false);
    expect(run1.Results.map((r) => r.trial?.index)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(run1.Results.every((r) => r.trial?.parentTrialGroupId === 'grp-deterministic')).toBe(true);
    // 3 of 6 passed: pass@1 = 0.5, pass@2 = 1 - C(3,2)/C(6,2) = 0.8
    expect(run1.Summary.PassAtK[1]).toBeCloseTo(0.5, 12);
    expect(run1.Summary.PassAtK[2]).toBeCloseTo(0.8, 12);
    expect(run1.Summary.PassHatK[2]).toBeCloseTo(0.2, 12);
    expect(run1.Summary.MedianLatencyMs).toBe(175);
    expect(run1.Summary.P95LatencyMs).toBeCloseTo(287.5, 12);
    expect(run1.Summary.TotalCostUSD).toBeCloseTo(0.12, 12);

    // Determinism check: running again with the same seed yields identical per-trial seeds
    const seeds2: Array<{ index: number; seed?: number }> = [];
    await scheduler.Run(
      { KTrials: 6, MaxConcurrency: 1, Seed: 1337, ParentTrialGroupId: 'grp-deterministic' },
      async (ctx) => {
        seeds2.push({ index: ctx.Index, seed: ctx.Seed });
        return makeResult(ctx.Index, true, 0.01, 10);
      }
    );
    const sortByIndex = (arr: Array<{ index: number; seed?: number }>) => [...arr].sort((a, b) => a.index - b.index);
    expect(sortByIndex(seeds2)).toEqual(sortByIndex(seenSeeds));
  });

  it('guards budgetCapUSD before spawning new concurrent trials so budgets never run away', async () => {
    const scheduler = new TrialScheduler();
    let spawned = 0;

    const outcome = await scheduler.Run(
      {
        KTrials: 10,
        MaxConcurrency: 4,
        BudgetCapUSD: 0.15,
        EstimatedCostPerTrialUSD: 0.05,
        ParentTrialGroupId: 'grp-budget',
      },
      async (ctx) => {
        spawned++;
        await new Promise((r) => setTimeout(r, 10));
        return makeResult(ctx.Index, true, 0.05, 25);
      }
    );

    expect(spawned).toBe(3);
    expect(outcome.CompletedCount).toBe(3);
    expect(outcome.SkippedCount).toBe(7);
    expect(outcome.BudgetExceeded).toBe(true);
    expect(outcome.Summary.TotalCostUSD).toBeCloseTo(0.15, 12);
  });

  it('propagates AbortSignal cleanly and halts unspawned trials', async () => {
    const scheduler = new TrialScheduler();
    const controller = new AbortController();

    const outcome = await scheduler.Run(
      {
        KTrials: 8,
        MaxConcurrency: 1,
        AbortSignal: controller.signal,
        SequentialDelayMs: 5,
      },
      async (ctx) => {
        if (ctx.Index === 2) {
          controller.abort('user cancelled');
        }
        return makeResult(ctx.Index, true, 0.01, 10);
      }
    );

    expect(outcome.Aborted).toBe(true);
    expect(outcome.CompletedCount).toBe(2);
    expect(outcome.SkippedCount).toBe(6);
  });

  it('never double-counts child trial costs when ParallelParent summaries are present', async () => {
    const scheduler = new TrialScheduler();
    const outcome = await scheduler.Run(
      {
        KTrials: 3,
        MaxConcurrency: 3,
        ParentTrialGroupId: 'grp-parent',
        ExistingParentSummaryRuns: [
          { TestRunId: 'parent-row', CostUSD: 0.30, ParentTrialGroupId: 'grp-parent', IsParallelParent: true },
        ],
      },
      async (ctx) => makeResult(ctx.Index, true, 0.10, 20)
    );

    expect(outcome.ParentCostProjection.DeduplicatedParentCount).toBe(1);
    expect(outcome.ParentCostProjection.TotalCostUSD).toBeCloseTo(0.30, 12);
    expect(outcome.Summary.TotalCostUSD).toBeCloseTo(0.30, 12);
  });

  it('converts thrown trials into explicit Error results included in pass@k and counts (PR-1)', async () => {
    const scheduler = new TrialScheduler();
    const outcome = await scheduler.Run(
      {
        KTrials: 5,
        MaxConcurrency: 2,
        PassAtKValues: [1, 5],
        TestId: 'test-partial',
        TestName: 'Partial Failure',
      },
      async (ctx) => {
        if (ctx.Index >= 2) {
          throw new Error(`boom on trial ${ctx.Index}`);
        }
        return makeResult(ctx.Index, true, 0.01, 10);
      }
    );

    expect(outcome.CompletedCount).toBe(5);
    expect(outcome.ErrorCount).toBe(4);
    expect(outcome.SkippedCount).toBe(0);
    expect(outcome.Results.filter((r) => r.status === 'Passed')).toHaveLength(1);
    const errors = outcome.Results.filter((r) => r.status === 'Error');
    expect(errors).toHaveLength(4);
    expect(errors.every((r) => r.errorMessage?.includes('boom on trial'))).toBe(true);
    expect(errors.every((r) => r.trial?.parentTrialGroupId === outcome.ParentTrialGroupId)).toBe(true);
    expect(outcome.Summary.TotalTrials).toBe(5);
    expect(outcome.Summary.PassRate).toBeCloseTo(0.2, 12);
    expect(outcome.Summary.PassAtK[1]).toBeCloseTo(0.2, 12);
    expect(outcome.Summary.PassAtK[5]).toBe(1); // n=5, c=1, k=5 => guaranteed 1 draw passes
    expect(outcome.Summary.PassHatK[5]).toBe(0);
  });

  it('probes sequentially when budgetCapUSD is set without an explicit estimate (PR-2)', async () => {
    const scheduler = new TrialScheduler();
    let spawned = 0;

    const outcome = await scheduler.Run(
      {
        KTrials: 10,
        MaxConcurrency: 10,
        BudgetCapUSD: 0.05,
        // No EstimatedCostPerTrialUSD provided!
      },
      async (ctx) => {
        spawned++;
        await new Promise((r) => setTimeout(r, 15));
        return makeResult(ctx.Index, true, 0.05, 15);
      }
    );

    expect(spawned).toBe(1);
    expect(outcome.CompletedCount).toBe(1);
    expect(outcome.SkippedCount).toBe(9);
    expect(outcome.BudgetExceeded).toBe(true);
    expect(outcome.Truncated).toBe(true);
    expect(outcome.TruncationReason).toBe('budget');
    expect(outcome.Summary.TotalCostUSD).toBeCloseTo(0.05, 12);
    const skipped = outcome.Results.filter((r) => r.status === 'Skipped');
    expect(skipped).toHaveLength(9);
    expect(skipped.every((r) => r.errorMessage?.toLowerCase().includes('budget'))).toBe(true);
    // k > n (only 1 trial executed) must omit k=3,5
    expect(outcome.Summary.PassAtK).toEqual({ 1: 1 });
  });

  it('sets BudgetExceeded whenever final spend exceeds the cap (PR-2)', async () => {
    const scheduler = new TrialScheduler();
    const outcome = await scheduler.Run(
      {
        KTrials: 2,
        MaxConcurrency: 2, // Launch both before trial 1 settles so observed cost cannot preempt trial 2
        BudgetCapUSD: 0.05,
        EstimatedCostPerTrialUSD: 0.01,
      },
      async (ctx) => {
        await new Promise((r) => setTimeout(r, 10));
        return makeResult(ctx.Index, true, 0.04, 10);
      }
    );

    expect(outcome.CompletedCount).toBe(2);
    expect(outcome.Summary.TotalCostUSD).toBeCloseTo(0.08, 12);
    expect(outcome.BudgetExceeded).toBe(true);
  });

  it('emits Skipped results for zero-budget and pre-aborted runs (PR-3)', async () => {
    const scheduler = new TrialScheduler();

    const zeroBudget = await scheduler.Run({ KTrials: 3, BudgetCapUSD: 0 }, async (ctx) =>
      makeResult(ctx.Index, true, 0.01, 10)
    );
    expect(zeroBudget.CompletedCount).toBe(0);
    expect(zeroBudget.SkippedCount).toBe(3);
    expect(zeroBudget.BudgetExceeded).toBe(true);
    expect(zeroBudget.Truncated).toBe(true);
    expect(zeroBudget.TruncationReason).toBe('budget');
    expect(zeroBudget.Results.every((r) => r.status === 'Skipped' && r.errorMessage?.includes('budget'))).toBe(true);

    const controller = new AbortController();
    controller.abort('already cancelled');
    const preAborted = await scheduler.Run({ KTrials: 3, AbortSignal: controller.signal }, async (ctx) =>
      makeResult(ctx.Index, true, 0.01, 10)
    );
    expect(preAborted.CompletedCount).toBe(0);
    expect(preAborted.SkippedCount).toBe(3);
    expect(preAborted.Aborted).toBe(true);
    expect(preAborted.Truncated).toBe(true);
    expect(preAborted.TruncationReason).toBe('abort');
    expect(preAborted.Results.every((r) => r.status === 'Skipped' && r.errorMessage?.includes('aborted'))).toBe(true);
  });

  it('generates unique UUID parentTrialGroupId per Run() independent of Seed (PR-4)', async () => {
    const scheduler = new TrialScheduler();
    const a = await scheduler.Run({ KTrials: 2, Seed: 42 }, async (ctx) => makeResult(ctx.Index, true, 0.01, 10));
    const b = await scheduler.Run({ KTrials: 2, Seed: 42 }, async (ctx) => makeResult(ctx.Index, true, 0.01, 10));

    expect(a.ParentTrialGroupId).not.toBe(b.ParentTrialGroupId);
    expect(a.ParentTrialGroupId).toMatch(/^trial-group-[0-9a-f-]{36}$/i);
    expect(b.ParentTrialGroupId).toMatch(/^trial-group-[0-9a-f-]{36}$/i);
  });

  it('shares a BudgetLedger across sequential Run() calls (PR-2)', async () => {
    const scheduler = new TrialScheduler();
    const ledger = CreateTrialBudgetLedger();
    const first = await scheduler.Run(
      { KTrials: 2, BudgetCapUSD: 0.09, EstimatedCostPerTrialUSD: 0.03, BudgetLedger: ledger },
      async (ctx) => makeResult(ctx.Index, true, 0.03, 10)
    );
    const second = await scheduler.Run(
      { KTrials: 3, BudgetCapUSD: 0.09, EstimatedCostPerTrialUSD: 0.03, BudgetLedger: ledger },
      async (ctx) => makeResult(ctx.Index, true, 0.03, 10)
    );
    expect(first.CompletedCount).toBe(2);
    expect(second.CompletedCount).toBe(1);
    expect(second.SkippedCount).toBe(2);
    expect(second.BudgetExceeded).toBe(true);
    expect(ledger.SpentUSD).toBeCloseTo(0.09, 12);
  });

  it('enforces ParentBudgetCapUSD as a suite ceiling when a test sets a larger per-test cap (PR-1)', async () => {
    const scheduler = new TrialScheduler();
    const suiteLedger = CreateTrialBudgetLedger();
    suiteLedger.SpentUSD = 1;
    let spawned = 0;

    const outcome = await scheduler.Run(
      {
        KTrials: 5,
        MaxConcurrency: 2,
        BudgetCapUSD: 100, // per-test cap larger than remaining suite budget (0)
        ParentBudgetCapUSD: 1,
        ParentBudgetLedger: suiteLedger,
      },
      async (ctx) => {
        spawned++;
        return makeResult(ctx.Index, true, 1, 10);
      }
    );

    expect(spawned).toBe(0);
    expect(outcome.CompletedCount).toBe(0);
    expect(outcome.SkippedCount).toBe(5);
    expect(outcome.BudgetExceeded).toBe(true);
    expect(outcome.Truncated).toBe(true);
    expect(outcome.TruncationReason).toBe('budget');
    expect(suiteLedger.SpentUSD).toBeCloseTo(1, 12);
  });

  it('enforces a tighter per-test cap while charging the shared suite ledger once (PR-1)', async () => {
    const scheduler = new TrialScheduler();
    const suiteLedger = CreateTrialBudgetLedger();
    const outcome = await scheduler.Run(
      {
        KTrials: 5,
        MaxConcurrency: 2,
        BudgetCapUSD: 0.04,
        EstimatedCostPerTrialUSD: 0.02,
        ParentBudgetCapUSD: 10,
        ParentBudgetLedger: suiteLedger,
      },
      async (ctx) => makeResult(ctx.Index, true, 0.02, 10)
    );

    expect(outcome.CompletedCount).toBe(2);
    expect(outcome.SkippedCount).toBe(3);
    expect(outcome.BudgetExceeded).toBe(true);
    expect(outcome.Truncated).toBe(true);
    expect(suiteLedger.SpentUSD).toBeCloseTo(0.04, 12);
  });

  it('overrides underestimated explicit estimates with MaxObservedCostUSD (PR-2)', async () => {
    const scheduler = new TrialScheduler();
    const ledger = CreateTrialBudgetLedger();
    let spawned = 0;

    const outcome = await scheduler.Run(
      {
        KTrials: 6,
        MaxConcurrency: 4,
        BudgetCapUSD: 1,
        EstimatedCostPerTrialUSD: 0.001,
        BudgetLedger: ledger,
      },
      async (ctx) => {
        spawned++;
        await new Promise((r) => setTimeout(r, 15));
        return makeResult(ctx.Index, true, 0.5, 15);
      }
    );

    expect(ledger.MaxObservedCostUSD).toBeCloseTo(0.5, 12);
    // Initial concurrent batch of 4 runs before any cost settles; trials 5 and 6 see MaxObservedCostUSD=0.5 and stop.
    expect(spawned).toBe(4);
    expect(outcome.SkippedCount).toBe(2);
    expect(outcome.BudgetExceeded).toBe(true);
    expect(outcome.Truncated).toBe(true);
  });

  it('serializes the first unestimated cost probe across concurrent runs sharing one ledger (PR-2)', async () => {
    const scheduler = new TrialScheduler();
    const sharedLedger = CreateTrialBudgetLedger();
    let active = 0;
    let maxActive = 0;
    let spawned = 0;

    const run = () =>
      scheduler.Run(
        {
          KTrials: 1,
          MaxConcurrency: 1,
          BudgetCapUSD: 1,
          BudgetLedger: sharedLedger,
        },
        async (ctx) => {
          spawned++;
          active++;
          maxActive = Math.max(maxActive, active);
          await new Promise((r) => setTimeout(r, 20));
          active--;
          return makeResult(ctx.Index, true, 0.6, 20);
        }
      );

    const [a, b] = await Promise.all([run(), run()]);
    expect(maxActive).toBe(1);
    expect(spawned).toBe(1);
    expect(a.CompletedCount + b.CompletedCount).toBe(1);
    expect(a.SkippedCount + b.SkippedCount).toBe(1);
    expect(sharedLedger.SpentUSD).toBeCloseTo(0.6, 12);
  });

  it('excludes driver-returned Skipped trials from pass@k while preserving their cost (PR-8)', async () => {
    const scheduler = new TrialScheduler();
    const outcome = await scheduler.Run(
      { KTrials: 3, MaxConcurrency: 1, PassAtKValues: [1] },
      async (ctx) => {
        if (ctx.Index === 1) return makeResult(1, true, 0.02, 10);
        if (ctx.Index === 2) return makeResult(2, false, 0.03, 10);
        return {
          ...makeResult(3, false, 0.01, 5),
          status: 'Skipped',
          score: 0,
        };
      }
    );

    expect(outcome.Summary.TotalTrials).toBe(2);
    expect(outcome.Summary.PassRate).toBeCloseTo(0.5, 12);
    expect(outcome.Summary.PassAtK[1]).toBeCloseTo(0.5, 12);
    expect(outcome.Summary.TotalCostUSD).toBeCloseTo(0.06, 12);
    expect(outcome.ParentCostProjection.TotalCostUSD).toBeCloseTo(0.06, 12);
  });
});

@RegisterClass(BaseTestDriver, 'StubRepeatedTrialDriver')
export class StubRepeatedTrialDriver extends BaseTestDriver {
  public override supportsCancellation(): boolean {
    return true;
  }

  public async Execute(context: DriverExecutionContext): Promise<DriverExecutionResult> {
    return {
      targetType: 'StubTrial',
      targetLogId: context.testRun.ID,
      status: 'Passed',
      score: 0.9,
      totalCost: 0.02,
      passedChecks: 2,
      failedChecks: 0,
      totalChecks: 2,
      oracleResults: [
        { oracleType: 'decision-judge', passed: true, score: 0.92, message: 'ok' },
        { oracleType: 'llm-judge', passed: false, score: 0.45, message: 'disagree' },
      ],
    };
  }
}

interface EnginePrivates {
  createSuiteRun: (...args: unknown[]) => Promise<MJTestSuiteRunEntity>;
  createTestRun: (...args: unknown[]) => Promise<MJTestRunEntity>;
  updateTestRun: (...args: unknown[]) => Promise<void>;
  _variableResolver: { resolveVariables: (...args: unknown[]) => ResolvedTestVariables };
  _driverCache: Map<string, unknown>;
}

describe('TestEngine.RunTest repeated trial integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists trial coordinates, oracleDisagreement, and exposes pass@k summary (PR-5)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const testEntity = {
      ID: 'test-repeat-1',
      Name: 'Repeated Parallel Test',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 4,
      MaxExecutionTimeMS: null,
    } as unknown as MJTestEntity;
    const testType = {
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity;

    const createdRuns: Array<{ ConfigurationObject: MJTestRunEntity['ConfigurationObject'] }> = [];
    vi.spyOn(engine, 'GetTestByID').mockReturnValue(testEntity);
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue(testType);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({
      values: {},
      sources: {},
    });
    vi.spyOn(priv, 'createTestRun').mockImplementation(async (...args: unknown[]) => {
      const trialMeta = args[7] as NonNullable<MJTestRunEntity['ConfigurationObject']>['trial'];
      const run = {
        ID: `tr-${createdRuns.length + 1}`,
        StartedAt: new Date(),
        CompletedAt: new Date(),
        Status: 'Running',
        ConfigurationObject: trialMeta ? { schemaVersion: 1, trial: trialMeta } : null,
        Save: async () => true,
      };
      createdRuns.push(run);
      return run as unknown as MJTestRunEntity;
    });

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    const results = (await engine.RunTest(
      testEntity.ID,
      { maxConcurrency: 2, seed: 99, passAtKValues: [1, 2], parentTrialGroupId: 'grp-engine-test' },
      user
    )) as TestRunResult[];

    expect(Array.isArray(results)).toBe(true);
    expect(results).toHaveLength(4);
    expect(results.map((r) => r.trial?.index)).toEqual([1, 2, 3, 4]);
    expect(results.every((r) => r.trial?.parentTrialGroupId === 'grp-engine-test')).toBe(true);
    expect(results.every((r) => typeof r.trial?.seed === 'number')).toBe(true);
    expect(results.every((r) => r.oracleDisagreement?.hasDisagreement === true)).toBe(true);
    expect(results.every((r) => r.oracleDisagreement?.flaggedForCalibration === true)).toBe(true);
    expect(createdRuns.every((r) => r.ConfigurationObject?.oracleDisagreement?.hasDisagreement === true)).toBe(true);
    expect(Object.keys(results[0].trialSummary?.PassAtK ?? {})).toEqual(['1', '2']);

    const resultsCustomK = (await engine.RunTest(
      testEntity.ID,
      { maxConcurrency: 2, passAtKValues: [1, 4] },
      user
    )) as TestRunResult[];
    expect(Object.keys(resultsCustomK[0].trialSummary?.PassAtK ?? {})).toEqual(['1', '4']);
  });

  it('finalizes TestRun as Error if a post-create step throws (PR-1)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const testEntity = {
      ID: 'test-finalize-1',
      Name: 'Post-Create Throw',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 2,
      MaxExecutionTimeMS: null,
    } as unknown as MJTestEntity;
    const testType = {
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity;

    const runs: Array<{ Status: string; ErrorMessage?: string }> = [];
    vi.spyOn(engine, 'GetTestByID').mockReturnValue(testEntity);
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue(testType);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({ values: {}, sources: {} });
    vi.spyOn(priv, 'createTestRun').mockImplementation(async () => {
      const run = {
        ID: `tr-fin-${runs.length + 1}`,
        StartedAt: new Date(),
        CompletedAt: null as Date | null,
        Status: 'Running',
        ErrorMessage: undefined as string | undefined,
        Save: async () => true,
      };
      runs.push(run);
      return run as unknown as MJTestRunEntity;
    });
    let updateCalls = 0;
    vi.spyOn(priv, 'updateTestRun').mockImplementation(async () => {
      updateCalls++;
      if (updateCalls === 2) {
        throw new Error('DB update failed');
      }
    });

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    const results = (await engine.RunTest(testEntity.ID, { maxConcurrency: 1 }, user)) as TestRunResult[];

    expect(results).toHaveLength(2);
    expect(results[0].status).toBe('Passed');
    expect(results[1].status).toBe('Error');
    expect(results[1].errorMessage).toContain('DB update failed');
    expect(runs[1].Status).toBe('Error');
    expect(runs[1].ErrorMessage).toContain('DB update failed');
  });

  it('reads stored test/suite trial config, avoids group-ID collisions, and marks truncated suites non-Completed (PR-3/4/8)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const suite = {
      ID: 'suite-pr',
      Name: 'Trial Config Suite',
      Variables: null,
      Configuration: null,
      ConfigurationObject: {
        schemaVersion: 1,
        execution: { defaultTrials: 3, maxConcurrency: 2, budgetCapUSD: 0.05 },
      },
    } as unknown as MJTestSuiteEntity;

    const testA = {
      ID: 'test-a',
      Name: 'Test A',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: null,
      EstimatedCostUSD: 0.02,
      ConfigurationObject: {
        trials: { count: 3, maxConcurrency: 2, passAtKValues: [1, 2] },
      },
    } as unknown as MJTestEntity;

    const testB = {
      ID: 'test-b',
      Name: 'Test B',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: null,
      EstimatedCostUSD: 0.02,
      ConfigurationObject: null,
    } as unknown as MJTestEntity;

    vi.spyOn(engine, 'GetTestSuiteByID').mockReturnValue(suite);
    vi.spyOn(engine, 'GetTestsForSuite').mockReturnValue([testA, testB]);
    vi.spyOn(engine, 'GetTestByID').mockImplementation((id) => (id === 'test-a' ? testA : testB));
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue({
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity);
    vi.spyOn(engine, 'TestSuiteTests', 'get').mockReturnValue([
      { SuiteID: 'suite-pr', TestID: 'test-a', Sequence: 1, Status: 'Active' },
      { SuiteID: 'suite-pr', TestID: 'test-b', Sequence: 2, Status: 'Active' },
    ] as unknown as MJTestSuiteTestEntity[]);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({ values: {}, sources: {} });
    let runSeq = 0;
    vi.spyOn(priv, 'createSuiteRun').mockImplementation(async () => ({
      ID: 'sr-1',
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      Save: async () => true,
    } as unknown as MJTestSuiteRunEntity));
    vi.spyOn(priv, 'createTestRun').mockImplementation(async (...args: unknown[]) => {
      runSeq++;
      const trialMeta = args[7] as NonNullable<MJTestRunEntity['ConfigurationObject']>['trial'];
      return {
        ID: `tr-s-${runSeq}`,
        StartedAt: new Date(),
        CompletedAt: new Date(),
        Status: 'Running',
        ConfigurationObject: trialMeta ? { schemaVersion: 1, trial: trialMeta } : null,
        Save: async () => true,
      } as unknown as MJTestRunEntity;
    });

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    const suiteResult = await engine.RunSuite('suite-pr', { parentTrialGroupId: 'caller-grp' }, user);

    // Budget cap 0.05 across 2 tests x 3 trials @ $0.02 each allows only 2 executed trials total!
    expect(suiteResult.passedTests).toBe(2);
    expect(suiteResult.skippedTests).toBe(4);
    expect(suiteResult.truncated).toBe(true);
    expect(suiteResult.truncationReason).toBe('budget');
    expect(suiteResult.status).toBe('Failed');
    expect(suiteResult.trialSummaries?.['test-a']?.PassAtK).toEqual({ 1: 1, 2: 1 });

    // Caller-supplied parentTrialGroupId is scoped per test so Test A and Test B never collide!
    const grpA = suiteResult.testResults.find((r) => r.testId === 'test-a')?.trial?.parentTrialGroupId;
    const grpB = suiteResult.testResults.find((r) => r.testId === 'test-b')?.trial?.parentTrialGroupId;
    expect(grpA).toBeDefined();
    expect(grpB).toBeDefined();
    expect(grpA).not.toBe(grpB);
    expect(grpA).not.toBe('caller-grp');

    // Pre-aborted suite returns Cancelled with explicit Skipped results
    const abortCtrl = new AbortController();
    abortCtrl.abort('stop');
    const abortedSuite = await engine.RunSuite('suite-pr', { abortSignal: abortCtrl.signal }, user);
    expect(abortedSuite.status).toBe('Cancelled');
    expect(abortedSuite.truncated).toBe(true);
    expect(abortedSuite.truncationReason).toBe('abort');
    expect(abortedSuite.skippedTests).toBe(2);
    expect(abortedSuite.testResults.every((r) => r.status === 'Skipped')).toBe(true);
  });

  it('bounds a test with a larger trials.budgetCapUSD by the suite budgetCapUSD (PR-1)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const suite = {
      ID: 'suite-cap-ceiling',
      Name: 'Suite Ceiling Test',
      Variables: null,
      Configuration: null,
      ConfigurationObject: {
        schemaVersion: 1,
        execution: { budgetCapUSD: 0.02 },
      },
    } as unknown as MJTestSuiteEntity;

    const testFirst = {
      ID: 'test-first',
      Name: 'Spends Suite Cap',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 1,
      EstimatedCostUSD: 0.02,
      ConfigurationObject: null,
    } as unknown as MJTestEntity;

    const testOver = {
      ID: 'test-over',
      Name: 'Higher Per-Test Cap',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: null,
      EstimatedCostUSD: 0.02,
      ConfigurationObject: {
        trials: { count: 5, maxConcurrency: 2, budgetCapUSD: 100 },
      },
    } as unknown as MJTestEntity;

    vi.spyOn(engine, 'GetTestSuiteByID').mockReturnValue(suite);
    vi.spyOn(engine, 'GetTestsForSuite').mockReturnValue([testFirst, testOver]);
    vi.spyOn(engine, 'GetTestByID').mockImplementation((id) => (id === 'test-first' ? testFirst : testOver));
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue({
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity);
    vi.spyOn(engine, 'TestSuiteTests', 'get').mockReturnValue([
      { SuiteID: 'suite-cap-ceiling', TestID: 'test-first', Sequence: 1, Status: 'Active' },
      { SuiteID: 'suite-cap-ceiling', TestID: 'test-over', Sequence: 2, Status: 'Active' },
    ] as unknown as MJTestSuiteTestEntity[]);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({ values: {}, sources: {} });
    let runSeq = 0;
    vi.spyOn(priv, 'createSuiteRun').mockImplementation(async () => ({
      ID: 'sr-cap',
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      Save: async () => true,
    } as unknown as MJTestSuiteRunEntity));
    vi.spyOn(priv, 'createTestRun').mockImplementation(async (...args: unknown[]) => {
      runSeq++;
      const trialMeta = args[7] as NonNullable<MJTestRunEntity['ConfigurationObject']>['trial'];
      return {
        ID: `tr-cap-${runSeq}`,
        StartedAt: new Date(),
        CompletedAt: new Date(),
        Status: 'Running',
        ConfigurationObject: trialMeta ? { schemaVersion: 1, trial: trialMeta } : null,
        Save: async () => true,
      } as unknown as MJTestRunEntity;
    });

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    const suiteResult = await engine.RunSuite('suite-cap-ceiling', {}, user);

    expect(suiteResult.passedTests).toBe(1);
    expect(suiteResult.skippedTests).toBe(5);
    expect(suiteResult.totalCost).toBeCloseTo(0.02, 12);
    expect(suiteResult.truncated).toBe(true);
    expect(suiteResult.truncationReason).toBe('budget');
    expect(suiteResult.status).toBe('Failed');
  });

  it('survives throwing ConfigurationObject getters on suites and tests (PR-3)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const badSuite = {
      ID: 'suite-bad-json',
      Name: 'Malformed Suite',
      Variables: null,
      Configuration: '{not valid json',
      get ConfigurationObject(): never {
        throw new SyntaxError('Expected property name');
      },
    } as unknown as MJTestSuiteEntity;

    const badTest = {
      ID: 'test-bad-json',
      Name: 'Malformed Test',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 1,
      Configuration: '{also bad',
      get ConfigurationObject(): never {
        throw new SyntaxError('Unexpected token');
      },
    } as unknown as MJTestEntity;

    vi.spyOn(engine, 'GetTestSuiteByID').mockReturnValue(badSuite);
    vi.spyOn(engine, 'GetTestsForSuite').mockReturnValue([badTest]);
    vi.spyOn(engine, 'GetTestByID').mockReturnValue(badTest);
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue({
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity);
    vi.spyOn(engine, 'TestSuiteTests', 'get').mockReturnValue([
      { SuiteID: 'suite-bad-json', TestID: 'test-bad-json', Sequence: 1, Status: 'Active' },
    ] as unknown as MJTestSuiteTestEntity[]);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({ values: {}, sources: {} });
    vi.spyOn(priv, 'createSuiteRun').mockImplementation(async () => ({
      ID: 'sr-bad',
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      Save: async () => true,
    } as unknown as MJTestSuiteRunEntity));
    vi.spyOn(priv, 'createTestRun').mockImplementation(async () => ({
      ID: 'tr-bad-1',
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      ConfigurationObject: null,
      Save: async () => true,
    } as unknown as MJTestRunEntity));

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    const suiteResult = await engine.RunSuite('suite-bad-json', {}, user);

    expect(suiteResult.status).toBe('Completed');
    expect(suiteResult.passedTests).toBe(1);
  });

  it('uses Math.max(estimate, MaxObservedCostUSD) for single-test suite reservations (PR-2)', async () => {
    const engine = TestEngine.Instance;
    const priv = engine as unknown as EnginePrivates;
    priv._driverCache.clear();

    const suite = {
      ID: 'suite-single-est',
      Name: 'Single Test Underestimate Suite',
      Variables: null,
      Configuration: null,
      ConfigurationObject: {
        schemaVersion: 1,
        execution: { budgetCapUSD: 0.03 },
      },
    } as unknown as MJTestSuiteEntity;

    const test1 = {
      ID: 'test-s1',
      Name: 'Single 1',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 1,
      EstimatedCostUSD: 0.001,
      ConfigurationObject: null,
    } as unknown as MJTestEntity;

    const test2 = {
      ID: 'test-s2',
      Name: 'Single 2',
      TypeID: 'tt-repeat',
      Variables: null,
      RepeatCount: 1,
      EstimatedCostUSD: 0.001,
      ConfigurationObject: null,
    } as unknown as MJTestEntity;

    vi.spyOn(engine, 'GetTestSuiteByID').mockReturnValue(suite);
    vi.spyOn(engine, 'GetTestsForSuite').mockReturnValue([test1, test2]);
    vi.spyOn(engine, 'GetTestByID').mockImplementation((id) => (id === 'test-s1' ? test1 : test2));
    vi.spyOn(engine, 'GetTestTypeByID').mockReturnValue({
      ID: 'tt-repeat',
      Name: 'Stub Trial Type',
      DriverClass: 'StubRepeatedTrialDriver',
      VariablesSchema: null,
    } as unknown as MJTestTypeEntity);
    vi.spyOn(engine, 'TestSuiteTests', 'get').mockReturnValue([
      { SuiteID: 'suite-single-est', TestID: 'test-s1', Sequence: 1, Status: 'Active' },
      { SuiteID: 'suite-single-est', TestID: 'test-s2', Sequence: 2, Status: 'Active' },
    ] as unknown as MJTestSuiteTestEntity[]);
    vi.spyOn(priv._variableResolver, 'resolveVariables').mockReturnValue({ values: {}, sources: {} });
    vi.spyOn(priv, 'createSuiteRun').mockImplementation(async () => ({
      ID: 'sr-se',
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      Save: async () => true,
    } as unknown as MJTestSuiteRunEntity));
    let runSeq = 0;
    vi.spyOn(priv, 'createTestRun').mockImplementation(async () => ({
      ID: `tr-se-${++runSeq}`,
      StartedAt: new Date(),
      CompletedAt: new Date(),
      Status: 'Running',
      ConfigurationObject: null,
      Save: async () => true,
    } as unknown as MJTestRunEntity));

    const user = { ID: 'u-1', Name: 'Tester', Email: 't@example.com' } as unknown as UserInfo;
    // StubRepeatedTrialDriver costs $0.02 per run; after test 1, MaxObservedCostUSD=0.02 > 0.001,
    // so test 2 reserves 0.02 (0.02 + 0.02 > 0.03) and is skipped.
    const suiteResult = await engine.RunSuite('suite-single-est', {}, user);
    expect(suiteResult.passedTests).toBe(1);
    expect(suiteResult.skippedTests).toBe(1);
    expect(suiteResult.truncated).toBe(true);
    expect(suiteResult.truncationReason).toBe('budget');
  });
});
