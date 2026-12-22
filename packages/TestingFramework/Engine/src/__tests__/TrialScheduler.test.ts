import { describe, it, expect, vi, afterEach } from 'vitest';
import { RegisterClass } from '@memberjunction/global';
import type { UserInfo } from '@memberjunction/core';
import type { MJTestEntity, MJTestRunEntity, MJTestTypeEntity } from '@memberjunction/core-entities';
import { BaseTestDriver } from '../drivers/BaseTestDriver';
import { TestEngine } from '../engine/TestEngine';
import { TrialScheduler } from '../engine/TrialScheduler';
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
  createTestRun: (...args: unknown[]) => Promise<MJTestRunEntity>;
  updateTestRun: (...args: unknown[]) => Promise<void>;
  _variableResolver: { resolveVariables: (...args: unknown[]) => ResolvedTestVariables };
  _driverCache: Map<string, unknown>;
}

describe('TestEngine.RunTest repeated trial integration', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('persists trial coordinates and oracleDisagreement onto ConfigurationObject across parallel trials', async () => {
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
      { maxConcurrency: 2, seed: 99, parentTrialGroupId: 'grp-engine-test' },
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
  });
});
