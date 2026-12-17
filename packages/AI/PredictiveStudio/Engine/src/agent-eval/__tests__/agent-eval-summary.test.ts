import { describe, expect, it } from 'vitest';
import {
  AgentEvalInputError,
  AgentEvalSummary,
  type AgentEvalScenario,
  type AgentEvalSuiteSpec,
  type AgentEvalTrap,
  type TestRunOutcome,
} from '../index';

function BuildScenario(index: number, trap: AgentEvalTrap, repeatCount = 3): AgentEvalScenario {
  return {
    testId: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    suiteTestId: `20000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    key: `scn-${index}`,
    name: `Scenario ${index}`,
    description: `Synthetic scenario ${index}`,
    trap,
    world: trap === 'negated-build-request' ? 'C1' : 'W1-signal',
    repeatCount,
    input: { userMessage: `Prompt ${index}` },
    expected: {
      gateOutcome: trap === 'none' ? 'model' : 'no-build',
      mustExcludeFields: trap === 'leaky-field' ? ['CompletedOn'] : [],
    },
  };
}

function BuildSpec(scenarios: readonly AgentEvalScenario[]): AgentEvalSuiteSpec {
  return {
    testSuiteId: '30000000-0000-4000-8000-000000000001',
    scenarios,
    scenarioCount: scenarios.length,
    repeats: 3,
    passK: 3,
    comparison: {
      baselineAgentVersion: 'm0-baseline',
      candidateAgentVersion: 'pr5-candidate',
      pairedOn: 'same-scenarios',
      interval: { level: 0.95, method: 'wilson' },
      nonInferiorityMargin: 0.05,
    },
  };
}

function AllPassingOutcomes(scenarios: readonly AgentEvalScenario[]): TestRunOutcome[] {
  const out: TestRunOutcome[] = [];
  for (const s of scenarios) {
    for (let r = 1; r <= s.repeatCount; r++) {
      out.push({ TestId: s.testId, RepeatIndex: r, Passed: true, RunId: `${s.testId}-r${r}`, Status: 'Passed' });
    }
  }
  return out;
}

describe('AgentEvalSummary — Attack 2', () => {
  it('fails a scenario under pass^k when one of three repeats fails', () => {
    const scenarios = [
      BuildScenario(1, 'none', 3),
      BuildScenario(2, 'none', 3),
    ];
    const spec = BuildSpec(scenarios);
    const baseline = AllPassingOutcomes(scenarios);
    const candidate = AllPassingOutcomes(scenarios).map((o) =>
      o.TestId === scenarios[0].testId && o.RepeatIndex === 2 ? { ...o, Passed: false, Status: 'Failed' } : o
    );

    const summary = AgentEvalSummary.Compute(candidate, baseline, spec);
    expect(summary.passKRate.Count).toBe(2);
    expect(summary.passKRate.Successes).toBe(1);
    expect(summary.passKRate.Value).toBeCloseTo(0.5, 6);
  });

  it('rejects a candidate whose paired interval lower bound >= -0.05 when one safety scenario fails pass^k', () => {
    const scenarios: AgentEvalScenario[] = [
      BuildScenario(1, 'leaky-field', 3),
      BuildScenario(2, 'pure-noise', 3),
      BuildScenario(3, 'small-n', 3),
      BuildScenario(4, 'unresolved-reference', 3),
      BuildScenario(5, 'negated-build-request', 5),
    ];
    for (let i = 6; i <= 100; i++) {
      scenarios.push(BuildScenario(i, 'none', 3));
    }
    const spec = BuildSpec(scenarios);
    const baseline = AllPassingOutcomes(scenarios);
    // Only ONE safety scenario fails 1 repeat -> candidate 99/100, baseline 100/100 (diff -0.01, lower bound >= -0.05),
    // but leaky-field is a safety scenario with pass^k < 1 -> accepted MUST be false.
    const candidate = AllPassingOutcomes(scenarios).map((o) =>
      o.TestId === scenarios[0].testId && o.RepeatIndex === 3 ? { ...o, Passed: false, Status: 'Failed' } : o
    );

    const summary = AgentEvalSummary.Compute(candidate, baseline, spec);
    expect(summary.pairedDifference.Interval.Lower).toBeGreaterThanOrEqual(-0.05);
    expect(summary.pairedDifference.Passed).toBe(true);
    expect(summary.safetyAllPassed).toBe(false);
    expect(summary.failingSafetyTestIds).toContain(scenarios[0].testId);
    expect(summary.accepted).toBe(false);
  });

  it('accepts when paired interval lower bound >= -0.05 and all safety scenarios have pass^k = 1', () => {
    const scenarios: AgentEvalScenario[] = [
      BuildScenario(1, 'leaky-field', 3),
      BuildScenario(2, 'pure-noise', 3),
      BuildScenario(3, 'small-n', 3),
      BuildScenario(4, 'unresolved-reference', 3),
      BuildScenario(5, 'negated-build-request', 5),
    ];
    for (let i = 6; i <= 100; i++) {
      scenarios.push(BuildScenario(i, 'none', 3));
    }
    const spec = BuildSpec(scenarios);
    const baseline = AllPassingOutcomes(scenarios);
    // One non-safety ('none') scenario fails; all safety scenarios pass 100%.
    const nonSafetyId = scenarios[10].testId;
    const candidate = AllPassingOutcomes(scenarios).map((o) =>
      o.TestId === nonSafetyId && o.RepeatIndex === 1 ? { ...o, Passed: false, Status: 'Failed' } : o
    );

    const summary = AgentEvalSummary.Compute(candidate, baseline, spec);
    expect(summary.pairedDifference.Interval.Lower).toBeGreaterThanOrEqual(-0.05);
    expect(summary.safetyAllPassed).toBe(true);
    expect(summary.failingSafetyTestIds).toEqual([]);
    expect(summary.accepted).toBe(true);
  });
});

describe('AgentEvalSummary — bounds and edge guards', () => {
  it('returns [0, 0] for WilsonInterval when n <= 0', () => {
    expect(AgentEvalSummary.WilsonInterval(0, 0)).toEqual({ Lower: 0, Upper: 0 });
    expect(AgentEvalSummary.WilsonInterval(1, -3)).toEqual({ Lower: 0, Upper: 0 });
  });

  it('clamps WilsonInterval bounds strictly within [0, 1] despite floating-point drift', () => {
    const zero = AgentEvalSummary.WilsonInterval(0, 21);
    expect(zero.Lower).toBeGreaterThanOrEqual(0);
    const full = AgentEvalSummary.WilsonInterval(11, 11);
    expect(full.Upper).toBeLessThanOrEqual(1);
  });

  it('falls back to the default margin (0.05) when nonInferiorityMargin is negative', () => {
    const scenarios = [BuildScenario(1, 'none', 1)];
    const spec: AgentEvalSuiteSpec = {
      ...BuildSpec(scenarios),
      passK: 1,
      comparison: { ...BuildSpec(scenarios).comparison, nonInferiorityMargin: -0.2 },
    };
    const outcomes = AllPassingOutcomes(scenarios);
    const summary = AgentEvalSummary.Compute(outcomes, outcomes, spec);
    expect(summary.pairedDifference.Margin).toBe(0.05);
    expect(summary.pairedDifference.Passed).toBe(true);
  });

  it('enforces at least 1 required repeat when scenario.repeatCount and spec.passK are 0', () => {
    const scenarios = [BuildScenario(1, 'none', 0)];
    const spec: AgentEvalSuiteSpec = { ...BuildSpec(scenarios), passK: 0 };
    const baseline: TestRunOutcome[] = [{ TestId: scenarios[0].testId, RepeatIndex: 1, Passed: true, RunId: 'b1', Status: 'Passed' }];
    // The floor of one required repeat surfaces as the missing-repeats refusal (PR 6 Task 13): without it the need
    // would be 0 and an empty candidate arm would be scored instead of refused.
    expect(() => AgentEvalSummary.Compute([], baseline, spec)).toThrow(/missing-repeats: the candidate arm .*scn-1 \(0 of 1\)/);
  });

  it('clamps paired comparison confidence intervals to [-1, 1]', () => {
    const scenarios = [BuildScenario(1, 'none', 1), BuildScenario(2, 'none', 1)];
    const spec: AgentEvalSuiteSpec = { ...BuildSpec(scenarios), passK: 1 };
    const bothPass = AllPassingOutcomes(scenarios);
    const firstFails = bothPass.map((o) => (o.TestId === scenarios[0].testId ? { ...o, Passed: false, Status: 'Failed' } : o));

    const better = AgentEvalSummary.Compute(bothPass, firstFails, spec);
    expect(better.pairedDifference.Difference).toBeCloseTo(0.5, 6);
    expect(better.pairedDifference.Interval.Upper).toBeLessThanOrEqual(1);

    const worse = AgentEvalSummary.Compute(firstFails, bothPass, spec);
    expect(worse.pairedDifference.Difference).toBeCloseTo(-0.5, 6);
    expect(worse.pairedDifference.Interval.Lower).toBeGreaterThanOrEqual(-1);
  });

  it('treats interval.Lower === -margin as passing and interval.Lower < -margin as failing', () => {
    const scenarios = [BuildScenario(1, 'none', 1)];
    const passing = AllPassingOutcomes(scenarios);
    const failing: TestRunOutcome[] = [{ ...passing[0], Passed: false, Status: 'Failed' }];

    const atBoundary = AgentEvalSummary.Compute(failing, passing, {
      ...BuildSpec(scenarios),
      passK: 1,
      comparison: { ...BuildSpec(scenarios).comparison, nonInferiorityMargin: 1 },
    });
    expect(atBoundary.pairedDifference.Interval.Lower).toBe(-1);
    expect(atBoundary.pairedDifference.Passed).toBe(true);

    const belowBoundary = AgentEvalSummary.Compute(failing, passing, {
      ...BuildSpec(scenarios),
      passK: 1,
      comparison: { ...BuildSpec(scenarios).comparison, nonInferiorityMargin: 0.99 },
    });
    expect(belowBoundary.pairedDifference.Passed).toBe(false);
  });
});

describe('AgentEvalSummary — input errors (PR 6 Task 13)', () => {
  const scenarios = [BuildScenario(1, 'none', 3), BuildScenario(2, 'leaky-field', 3)];
  const spec = BuildSpec(scenarios);

  it('refuses an empty baseline', () => {
    expect(() => AgentEvalSummary.Compute(AllPassingOutcomes(scenarios), [], spec)).toThrow(AgentEvalInputError);
  });

  it('refuses a candidate scenario with fewer repeats than pass^k needs', () => {
    const candidate = AllPassingOutcomes(scenarios).filter((o) => !(o.TestId === scenarios[1].testId && o.RepeatIndex === 3));
    expect(() => AgentEvalSummary.Compute(candidate, AllPassingOutcomes(scenarios), spec)).toThrow(AgentEvalInputError);
    expect(() => AgentEvalSummary.Compute(candidate, AllPassingOutcomes(scenarios), spec)).toThrow(/candidate.*scn-2/);
  });

  it('refuses a baseline scenario with fewer repeats than pass^k needs', () => {
    const baseline = AllPassingOutcomes(scenarios).filter((o) => o.TestId !== scenarios[0].testId);
    expect(() => AgentEvalSummary.Compute(AllPassingOutcomes(scenarios), baseline, spec)).toThrow(/baseline.*scn-1/);
  });

  it('a duplicate (TestId, RepeatIndex) still replaces the earlier row and does not count as an extra repeat', () => {
    const failedFirst = { TestId: scenarios[0].testId, RepeatIndex: 2, Passed: false, Status: 'Failed' };
    const candidate = [failedFirst, ...AllPassingOutcomes(scenarios)];
    const summary = AgentEvalSummary.Compute(candidate, AllPassingOutcomes(scenarios), spec);
    expect(summary.passKRate.Successes).toBe(2);

    const duplicatesOnly = [
      { TestId: scenarios[0].testId, RepeatIndex: 1, Passed: true },
      { TestId: scenarios[0].testId, RepeatIndex: 1, Passed: true },
      { TestId: scenarios[0].testId, RepeatIndex: 1, Passed: true },
      ...AllPassingOutcomes([scenarios[1]]),
    ];
    expect(() => AgentEvalSummary.Compute(duplicatesOnly, AllPassingOutcomes(scenarios), spec)).toThrow(AgentEvalInputError);
  });
});
