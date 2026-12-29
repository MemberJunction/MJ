import { describe, expect, it } from 'vitest';

import {
  type BanditAllocationOptions,
  type BanditArmState,
  BuildEliminatedVariantConfiguration,
  BuildRestoredVariantConfiguration,
  ComputeBanditWeights,
  ComputeGoalStatistics,
  ComputeGoalStatisticsDetailed,
  EvaluateEliminationCandidates,
  IsBanditInBurnIn,
  IsVariantEliminated,
  ParseSplitTestBanditConfig,
  ParseVariantEliminationInfo,
  ResolveBanditAlgorithm,
  DistributeWeightBudget,
  GenerateCarryoverToken,
  PlanDropWeights,
  PlanRestoreWeights,
  SelectBanditArm,
  SplitTestEngine,
  type VariantGoalMetricInput,
} from '../index';
import { ValidateSplitTestConfigParam } from '../actions/actionParamValidators';
import type { MJSplitTestEntity } from '@memberjunction/core-entities';
import { UUIDsEqual } from '@memberjunction/global';
import {
  CreateInMemorySplitTestProvider,
  CreateTestContextUser,
  type InMemorySplitTestProvider,
  type InMemorySplitTestProviderOptions,
} from './testProviderHelper';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

function arm(
  id: string,
  exposed: number,
  conversions: number,
  extra: Partial<BanditArmState> = {},
): BanditArmState {
  return {
    VariantID: id,
    VariantKey: id,
    IsHoldout: false,
    TrafficWeight: 50,
    ExposedCount: exposed,
    ConversionsCount: conversions,
    ...extra,
  };
}

function metric(
  id: string,
  exposed: number,
  conversions: number,
  extra: Partial<VariantGoalMetricInput> = {},
): VariantGoalMetricInput {
  return {
    VariantID: id,
    VariantKey: id,
    IsControl: false,
    IsHoldout: false,
    AssignedCount: exposed,
    ExposedCount: exposed,
    ConversionsCount: conversions,
    ValueSum: 0,
    ...extra,
  };
}

function baseOptions(extra: Partial<BanditAllocationOptions> = {}): BanditAllocationOptions {
  return { Strategy: 'Thompson Sampling', Direction: 'Maximize', MinSampleSizePerVariant: 10, Seed: 7, ...extra };
}

function weightOf(result: ReturnType<typeof ComputeBanditWeights>, id: string): number {
  return result.Weights.find((w) => UUIDsEqual(w.VariantID, id))?.NewWeight ?? Number.NaN;
}

function totalWeight(result: ReturnType<typeof ComputeBanditWeights>): number {
  return Math.round(result.Weights.reduce((sum, w) => sum + w.NewWeight, 0) * 10_000) / 10_000;
}

/** Counts which arm SelectBanditArm serves across `n` deterministic seeds. */
function selectionCounts(arms: BanditArmState[], options: Partial<BanditAllocationOptions>, n = 2_000): Record<string, number> {
  const counts: Record<string, number> = {};
  for (let seed = 1; seed <= n; seed++) {
    const chosen = SelectBanditArm(arms, baseOptions({ ...options, Seed: seed }));
    counts[chosen.VariantID] = (counts[chosen.VariantID] ?? 0) + 1;
  }
  return counts;
}

// ---------------------------------------------------------------------------
// Config parsing
// ---------------------------------------------------------------------------

describe('ParseSplitTestBanditConfig', () => {
  it('returns {} for null, empty, malformed, and non-object JSON', () => {
    expect(ParseSplitTestBanditConfig(null)).toEqual({});
    expect(ParseSplitTestBanditConfig('')).toEqual({});
    expect(ParseSplitTestBanditConfig('{not json')).toEqual({});
    expect(ParseSplitTestBanditConfig('[1,2]')).toEqual({});
    expect(ParseSplitTestBanditConfig('42')).toEqual({});
  });

  it('reads top-level keys and falls back to Custom, with top-level winning', () => {
    const parsed = ParseSplitTestBanditConfig(
      JSON.stringify({
        AutoEliminateThreshold: 0.02,
        BanditAlgorithm: 'Softmax',
        Custom: { AutoEliminateThreshold: 0.3, RopeHalfWidth: 0.01, Epsilon: 0.2, ProtectControlFromElimination: false },
      }),
    );
    expect(parsed).toEqual({
      AutoEliminateThreshold: 0.02,
      BanditAlgorithm: 'Softmax',
      RopeHalfWidth: 0.01,
      Epsilon: 0.2,
      ProtectControlFromElimination: false,
    });
  });

  it('preserves MinWeightFloor 0 and falls back to BanditMinWeightFloor (top-level and Custom), including 0', () => {
    expect(ParseSplitTestBanditConfig('{"MinWeightFloor":0,"BanditMinWeightFloor":0.2}').MinWeightFloor).toBe(0);
    expect(ParseSplitTestBanditConfig('{"BanditMinWeightFloor":0}').MinWeightFloor).toBe(0);
    expect(ParseSplitTestBanditConfig('{"Custom":{"BanditMinWeightFloor":0}}').MinWeightFloor).toBe(0);
    expect(ParseSplitTestBanditConfig('{"Custom":{"MinWeightFloor":0}}').MinWeightFloor).toBe(0);
    expect(ParseSplitTestBanditConfig('{"BanditMinWeightFloor":0.15}').MinWeightFloor).toBe(0.15);
  });

  it('drops out-of-bounds, wrong-type, and unknown algorithm values', () => {
    const parsed = ParseSplitTestBanditConfig(
      JSON.stringify({
        AutoEliminateThreshold: 1,
        MinSampleSizeBeforeElimination: -1,
        MinWeightFloor: 1.5,
        ExpectedLossThreshold: -0.1,
        RopeHalfWidth: 0,
        BanditAlgorithm: 'thompson sampling',
        Epsilon: '0.1',
        EpsilonDecay: -2,
        SoftmaxTemperature: 0,
        TopTwoBeta: 1,
        ProtectControlFromElimination: 'yes',
      }),
    );
    expect(parsed).toEqual({});
  });

  it('keeps legal zeros (MinSampleSizeBeforeElimination, ExpectedLossThreshold, Epsilon, EpsilonDecay)', () => {
    const parsed = ParseSplitTestBanditConfig(
      '{"MinSampleSizeBeforeElimination":0,"ExpectedLossThreshold":0,"Epsilon":0,"EpsilonDecay":0}',
    );
    expect(parsed).toEqual({ MinSampleSizeBeforeElimination: 0, ExpectedLossThreshold: 0, Epsilon: 0, EpsilonDecay: 0 });
  });
});

describe('Variant elimination Configuration helpers', () => {
  const original = JSON.stringify({ Payload: { Headline: 'Hi' }, TemplateID: 't-1', Custom: { Team: 'growth' } });

  it('writes elimination state as top-level keys while preserving existing keys', () => {
    const eliminated = BuildEliminatedVariantConfiguration(original, {
      EliminatedAt: '2026-12-16T00:00:00.000Z',
      EliminationReason: 'manual',
      EliminationProbBeatBest: 0.01,
      PreviousTrafficWeight: 33,
    });
    const parsed = JSON.parse(eliminated) as Record<string, string | number | boolean | object>;
    expect(parsed['Payload']).toEqual({ Headline: 'Hi' });
    expect(parsed['TemplateID']).toBe('t-1');
    expect(parsed['Custom']).toEqual({ Team: 'growth' });
    expect(ParseVariantEliminationInfo(eliminated)).toEqual({
      Eliminated: true,
      EliminatedAt: '2026-12-16T00:00:00.000Z',
      EliminationReason: 'manual',
      EliminationProbBeatBest: 0.01,
      PreviousTrafficWeight: 33,
    });
    expect(IsVariantEliminated(eliminated)).toBe(true);
  });

  it('restores by removing only elimination keys, returning null when nothing else remains', () => {
    const eliminated = BuildEliminatedVariantConfiguration(original, {
      EliminatedAt: 'x',
      EliminationReason: 'bayesian_prob_below_threshold',
      EliminationProbBeatBest: null,
      PreviousTrafficWeight: 10,
    });
    expect(JSON.parse(BuildRestoredVariantConfiguration(eliminated) ?? 'null')).toEqual(JSON.parse(original));

    const bare = BuildEliminatedVariantConfiguration(null, {
      EliminatedAt: 'x',
      EliminationReason: 'manual',
      EliminationProbBeatBest: null,
      PreviousTrafficWeight: 10,
    });
    expect(BuildRestoredVariantConfiguration(bare)).toBeNull();
    expect(BuildRestoredVariantConfiguration(null)).toBeNull();
  });

  it('reads elimination state from Custom when top-level Eliminated is absent, and treats junk as not eliminated', () => {
    const viaCustom = JSON.stringify({ Custom: { Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 5 } });
    expect(ParseVariantEliminationInfo(viaCustom)).toMatchObject({ Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 5 });
    // Custom is user-owned: restore shadows the legacy flag at the top level instead of deleting Custom keys.
    const restored = BuildRestoredVariantConfiguration(viaCustom);
    expect(JSON.parse(restored ?? 'null')).toEqual({
      Custom: { Eliminated: true, EliminationReason: 'manual', PreviousTrafficWeight: 5 },
      Eliminated: false,
    });
    expect(IsVariantEliminated(restored)).toBe(false);
    expect(IsVariantEliminated('{bad')).toBe(false);
    expect(IsVariantEliminated('{"Eliminated":"true"}')).toBe(false);
    expect(IsVariantEliminated(null)).toBe(false);
  });
});

describe('ResolveBanditAlgorithm', () => {
  it('returns null for fixed strategies and the override or strategy for bandit strategies', () => {
    expect(ResolveBanditAlgorithm('Random', 'Softmax')).toBeNull();
    expect(ResolveBanditAlgorithm('Stratified')).toBeNull();
    expect(ResolveBanditAlgorithm('Thompson Sampling')).toBe('Thompson Sampling');
    expect(ResolveBanditAlgorithm('Upper Confidence Bound')).toBe('Upper Confidence Bound');
    expect(ResolveBanditAlgorithm('Thompson Sampling', 'Epsilon-Greedy')).toBe('Epsilon-Greedy');
  });
});

// ---------------------------------------------------------------------------
// Bandit algorithms
// ---------------------------------------------------------------------------

describe('Top-Two Thompson Sampling', () => {
  const arms = [arm('a', 1_000, 100), arm('b', 1_000, 125)];

  it('allocates materially more traffic to the challenger than plain Thompson Sampling', () => {
    const ts = ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: 0 }));
    const ttts = ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: 0, BanditAlgorithm: 'Top-Two Thompson Sampling' }));
    expect(weightOf(ts, 'a')).toBeLessThan(10);
    expect(weightOf(ttts, 'a')).toBeGreaterThan(30);
    expect(totalWeight(ttts)).toBe(100);
  });

  it('serves the top draw more often as TopTwoBeta rises', () => {
    const lowBeta = ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: 0, BanditAlgorithm: 'Top-Two Thompson Sampling', TopTwoBeta: 0.5 }));
    const highBeta = ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: 0, BanditAlgorithm: 'Top-Two Thompson Sampling', TopTwoBeta: 0.9 }));
    expect(weightOf(highBeta, 'b')).toBeGreaterThan(weightOf(lowBeta, 'b'));
  });

  it('selects online with a challenger share near 1 - beta', () => {
    const counts = selectionCounts(arms, { MinWeightFloor: 0, BanditAlgorithm: 'Top-Two Thompson Sampling' });
    const challengerShare = (counts['a'] ?? 0) / 2_000;
    expect(challengerShare).toBeGreaterThan(0.3);
    expect(challengerShare).toBeLessThan(0.6);
  });

  it('is deterministic for a fixed seed', () => {
    const opts = baseOptions({ BanditAlgorithm: 'Top-Two Thompson Sampling' });
    expect(ComputeBanditWeights(arms, opts)).toEqual(ComputeBanditWeights(arms, opts));
    expect(SelectBanditArm(arms, opts).VariantID).toBe(SelectBanditArm(arms, opts).VariantID);
  });
});

describe('Epsilon-Greedy', () => {
  const arms = [arm('a', 100, 10, { TrafficWeight: 40 }), arm('b', 100, 30, { TrafficWeight: 30 }), arm('c', 100, 20, { TrafficWeight: 30 })];

  it('gives 1 - ε to the unique leader and ε / (k - 1) to each other arm', () => {
    const result = ComputeBanditWeights(arms, baseOptions({ BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.1, MinWeightFloor: 0 }));
    expect(weightOf(result, 'b')).toBeCloseTo(90, 3);
    expect(weightOf(result, 'a')).toBeCloseTo(5, 3);
    expect(weightOf(result, 'c')).toBeCloseTo(5, 3);
    expect(totalWeight(result)).toBe(100);
  });

  it('defaults ε to 0.10 and still applies MinWeightFloor', () => {
    const result = ComputeBanditWeights(arms, baseOptions({ BanditAlgorithm: 'Epsilon-Greedy', MinWeightFloor: 0.1 }));
    // floor 0.1 each + 0.7 residual × (0.9 | 0.05 | 0.05)
    expect(weightOf(result, 'b')).toBeCloseTo(73, 3);
    expect(weightOf(result, 'a')).toBeCloseTo(13.5, 3);
  });

  it('decays ε with total exposures when EpsilonDecay > 0', () => {
    const decayed = ComputeBanditWeights(arms, baseOptions({ BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.3, EpsilonDecay: 0.01, MinWeightFloor: 0 }));
    // ε_eff = 0.3 / sqrt(1 + 0.01 × 300) = 0.15
    expect(weightOf(decayed, 'b')).toBeCloseTo(85, 3);
    expect(weightOf(decayed, 'a')).toBeCloseTo(7.5, 3);
  });

  it('splits 1 - ε across tied leaders and is uniform when every arm ties', () => {
    const tied = [arm('a', 100, 30, { TrafficWeight: 40 }), arm('b', 100, 30, { TrafficWeight: 30 }), arm('c', 100, 10, { TrafficWeight: 30 })];
    const result = ComputeBanditWeights(tied, baseOptions({ BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.2, MinWeightFloor: 0 }));
    expect(weightOf(result, 'a')).toBeCloseTo(40, 3);
    expect(weightOf(result, 'b')).toBeCloseTo(40, 3);
    expect(weightOf(result, 'c')).toBeCloseTo(20, 3);

    const allTied = [arm('a', 100, 30), arm('b', 100, 30)];
    const uniform = ComputeBanditWeights(allTied, baseOptions({ BanditAlgorithm: 'Epsilon-Greedy', MinWeightFloor: 0 }));
    expect(weightOf(uniform, 'a')).toBeCloseTo(50, 3);
  });

  it('picks the lowest-rate leader under Minimize', () => {
    const result = ComputeBanditWeights(arms, baseOptions({ Direction: 'Minimize', BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.1, MinWeightFloor: 0 }));
    expect(weightOf(result, 'a')).toBeCloseTo(90, 3);
  });

  it('serves the leader online with probability ≈ 1 - ε', () => {
    const counts = selectionCounts(arms, { BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.2, MinWeightFloor: 0 });
    expect((counts['b'] ?? 0) / 2_000).toBeGreaterThan(0.75);
    expect((counts['b'] ?? 0) / 2_000).toBeLessThan(0.85);
    expect(counts['a'] ?? 0).toBeGreaterThan(0);
    expect(counts['c'] ?? 0).toBeGreaterThan(0);
  });
});

describe('Softmax (Boltzmann)', () => {
  const arms = [arm('a', 100, 10), arm('b', 100, 15)];

  it('matches the Boltzmann formula and concentrates as temperature drops', () => {
    const warm = ComputeBanditWeights(arms, baseOptions({ BanditAlgorithm: 'Softmax', SoftmaxTemperature: 0.05, MinWeightFloor: 0 }));
    const expectedB = 1 / (1 + Math.exp((0.1 - 0.15) / 0.05));
    expect(weightOf(warm, 'b')).toBeCloseTo(expectedB * 100, 2);
    const cold = ComputeBanditWeights(arms, baseOptions({ BanditAlgorithm: 'Softmax', SoftmaxTemperature: 0.01, MinWeightFloor: 0 }));
    expect(weightOf(cold, 'b')).toBeGreaterThan(weightOf(warm, 'b'));
  });

  it('favors the lower rate under Minimize', () => {
    const result = ComputeBanditWeights(arms, baseOptions({ Direction: 'Minimize', BanditAlgorithm: 'Softmax', MinWeightFloor: 0 }));
    expect(weightOf(result, 'a')).toBeGreaterThan(weightOf(result, 'b'));
  });

  it('stays numerically stable for a ~0 temperature and extreme gaps', () => {
    const extreme = [arm('a', 1_000, 0), arm('b', 1_000, 1_000)];
    const result = ComputeBanditWeights(extreme, baseOptions({ BanditAlgorithm: 'Softmax', SoftmaxTemperature: 1e-12, MinWeightFloor: 0 }));
    expect(result.Weights.every((w) => Number.isFinite(w.NewWeight))).toBe(true);
    expect(weightOf(result, 'b')).toBe(100);
    expect(SelectBanditArm(extreme, baseOptions({ BanditAlgorithm: 'Softmax', SoftmaxTemperature: 1e-12, MinWeightFloor: 0 })).VariantID).toBe('b');
  });

  it('samples online in proportion to the softmax distribution', () => {
    const counts = selectionCounts(arms, { BanditAlgorithm: 'Softmax', SoftmaxTemperature: 0.05, MinWeightFloor: 0 });
    const expectedB = 1 / (1 + Math.exp(-1));
    expect((counts['b'] ?? 0) / 2_000).toBeGreaterThan(expectedB - 0.05);
    expect((counts['b'] ?? 0) / 2_000).toBeLessThan(expectedB + 0.05);
  });
});

describe('MinWeightFloor: 0 is honored (never swallowed by ||)', () => {
  const arms = [arm('a', 2_000, 100), arm('b', 2_000, 400)];

  it('lets a dominated arm fall below the 5% default floor', () => {
    const withDefault = ComputeBanditWeights(arms, baseOptions());
    const withZero = ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: 0 }));
    expect(weightOf(withDefault, 'a')).toBeGreaterThanOrEqual(5);
    expect(weightOf(withZero, 'a')).toBeLessThan(1);
  });

  it('flows from Configuration via both MinWeightFloor and legacy BanditMinWeightFloor', () => {
    for (const raw of ['{"MinWeightFloor":0}', '{"BanditMinWeightFloor":0}']) {
      const floor = ParseSplitTestBanditConfig(raw).MinWeightFloor;
      expect(floor).toBe(0);
      expect(weightOf(ComputeBanditWeights(arms, baseOptions({ MinWeightFloor: floor })), 'a')).toBeLessThan(1);
    }
  });

  it('disables the online exploration gate when 0', () => {
    const counts = selectionCounts(arms, { MinWeightFloor: 0 }, 500);
    expect(counts['a'] ?? 0).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// Bayesian decision metrics
// ---------------------------------------------------------------------------

describe('Expected loss', () => {
  it('is ~0 for a strong winner and positive for the loser (Maximize)', () => {
    const stats = ComputeGoalStatistics([metric('ctrl', 1_000, 100, { IsControl: true }), metric('win', 1_000, 200)], { Direction: 'Maximize', Seed: 1 });
    const ctrl = stats.find((s) => UUIDsEqual(s.VariantID, 'ctrl'));
    const win = stats.find((s) => UUIDsEqual(s.VariantID, 'win'));
    expect(win?.ExpectedLoss).toBeLessThan(0.0001);
    expect(ctrl?.ExpectedLoss).toBeGreaterThan(0.09);
    expect(ctrl?.ExpectedLoss).toBeLessThan(0.11);
  });

  it('measures loss against the minimum under Minimize', () => {
    const stats = ComputeGoalStatistics([metric('low', 1_000, 50), metric('high', 1_000, 150)], { Direction: 'Minimize', Seed: 1 });
    expect(stats.find((s) => UUIDsEqual(s.VariantID, 'low'))?.ExpectedLoss).toBeLessThan(0.0001);
    expect(stats.find((s) => UUIDsEqual(s.VariantID, 'high'))?.ExpectedLoss).toBeGreaterThan(0.09);
  });

  it('is 0 for a single active arm and null for holdout and eliminated arms', () => {
    const stats = ComputeGoalStatistics(
      [
        metric('only', 100, 10),
        metric('hold', 0, 3, { IsHoldout: true, AssignedCount: 50 }),
        metric('gone', 100, 1, { IsEliminated: true }),
      ],
      { Direction: 'Maximize', Seed: 3 },
    );
    expect(stats[0].ExpectedLoss).toBe(0);
    expect(stats[0].BayesianProbBeatBest).toBe(1);
    expect(stats[1].ExpectedLoss).toBeNull();
    expect(stats[1].BayesianProbBeatBest).toBeNull();
    expect(stats[2].ExpectedLoss).toBeNull();
    expect(stats[2].BayesianProbBeatBest).toBeNull();
  });

  it('keeps the PRNG stream identical when an arm is eliminated (credible intervals unchanged)', () => {
    const base = [metric('a', 200, 20), metric('b', 200, 30), metric('c', 200, 5)];
    const before = ComputeGoalStatistics(base, { Direction: 'Maximize', Seed: 9 });
    const after = ComputeGoalStatistics(base.map((m) => (UUIDsEqual(m.VariantID, 'c') ? { ...m, IsEliminated: true } : m)), { Direction: 'Maximize', Seed: 9 });
    expect(after.map((s) => [s.CredibleIntervalLow, s.CredibleIntervalHigh])).toEqual(
      before.map((s) => [s.CredibleIntervalLow, s.CredibleIntervalHigh]),
    );
    expect((after[0].BayesianProbBeatBest ?? 0) + (after[1].BayesianProbBeatBest ?? 0)).toBeCloseTo(1, 6);
  });

  it('ComputeGoalStatistics equals ComputeGoalStatisticsDetailed(...).Variants', () => {
    const inputs = [metric('a', 300, 30, { IsControl: true }), metric('b', 300, 45)];
    expect(ComputeGoalStatistics(inputs, { Direction: 'Maximize', Seed: 5 })).toEqual(
      ComputeGoalStatisticsDetailed(inputs, { Direction: 'Maximize', Seed: 5 }).Variants,
    );
  });
});

describe('Value remaining & ROPE', () => {
  it('reports the 95th-percentile relative value remaining and identifies best / runner-up', () => {
    const { Decision } = ComputeGoalStatisticsDetailed(
      [metric('ctrl', 500, 50, { IsControl: true }), metric('b', 500, 60), metric('c', 500, 30)],
      { Direction: 'Maximize', Seed: 11 },
    );
    expect(Decision.BestVariantID).toBe('b');
    expect(Decision.RunnerUpVariantID).toBe('ctrl');
    expect(Decision.ValueRemaining).toBeGreaterThan(0);
    expect(Decision.ValueRemaining).toBeLessThan(1);
    expect(Decision.ProbInROPE).toBeNull();
    expect(Decision.ProbInROPEVsControl).toBeNull();
  });

  it('shrinks value remaining as evidence separates the arms', () => {
    const close = ComputeGoalStatisticsDetailed([metric('a', 200, 20), metric('b', 200, 22)], { Direction: 'Maximize', Seed: 2 });
    const separated = ComputeGoalStatisticsDetailed([metric('a', 5_000, 500), metric('b', 5_000, 800)], { Direction: 'Maximize', Seed: 2 });
    expect(separated.Decision.ValueRemaining).toBeLessThan(close.Decision.ValueRemaining ?? 0);
    expect(separated.Decision.ValueRemaining).toBe(0);
  });

  it('computes Minimize value remaining relative to the leader and is null with < 2 exposed active arms', () => {
    const minimize = ComputeGoalStatisticsDetailed([metric('a', 300, 30), metric('b', 300, 33)], { Direction: 'Minimize', Seed: 4 });
    expect(minimize.Decision.BestVariantID).toBe('a');
    expect(minimize.Decision.ValueRemaining).toBeGreaterThan(0);

    const oneExposed = ComputeGoalStatisticsDetailed([metric('a', 300, 30), metric('b', 0, 0)], { Direction: 'Maximize', Seed: 4 });
    expect(oneExposed.Decision.ValueRemaining).toBeNull();
    const single = ComputeGoalStatisticsDetailed([metric('a', 300, 30)], { Direction: 'Maximize', Seed: 4 });
    expect(single.Decision.ValueRemaining).toBeNull();
    expect(single.Decision.RunnerUpVariantID).toBeNull();
  });

  it('reports high ROPE mass for identical posteriors and low mass for separated ones', () => {
    const identical = ComputeGoalStatisticsDetailed(
      [metric('ctrl', 4_000, 400, { IsControl: true }), metric('b', 4_000, 400)],
      { Direction: 'Maximize', Seed: 6, RopeHalfWidth: 0.02 },
    );
    expect(identical.Decision.ProbInROPE).toBeGreaterThan(0.95);

    const challengerLeads = ComputeGoalStatisticsDetailed(
      [metric('ctrl', 4_000, 400, { IsControl: true }), metric('b', 4_000, 420)],
      { Direction: 'Maximize', Seed: 6, RopeHalfWidth: 0.02 },
    );
    expect(challengerLeads.Decision.BestVariantID).toBe('b');
    expect(challengerLeads.Decision.ProbInROPEVsControl).toBeGreaterThan(0.95);
    expect(challengerLeads.Decision.ProbInROPEVsControl).toBe(challengerLeads.Decision.ProbInROPE);

    const separated = ComputeGoalStatisticsDetailed(
      [metric('ctrl', 4_000, 400, { IsControl: true }), metric('b', 4_000, 600)],
      { Direction: 'Maximize', Seed: 6, RopeHalfWidth: 0.02 },
    );
    expect(separated.Decision.ProbInROPE).toBeLessThan(0.01);
  });

  it('returns null ROPE for unset/invalid half-width, and null vs-control when control is the leader', () => {
    const inputs = [metric('ctrl', 1_000, 150, { IsControl: true }), metric('b', 1_000, 100), metric('c', 1_000, 90)];
    expect(ComputeGoalStatisticsDetailed(inputs, { Direction: 'Maximize', Seed: 1, RopeHalfWidth: 0 }).Decision.ProbInROPE).toBeNull();
    const withRope = ComputeGoalStatisticsDetailed(inputs, { Direction: 'Maximize', Seed: 1, RopeHalfWidth: 0.01 });
    expect(withRope.Decision.BestVariantID).toBe('ctrl');
    expect(withRope.Decision.ProbInROPE).not.toBeNull();
    expect(withRope.Decision.ProbInROPEVsControl).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Auto-elimination (pure)
// ---------------------------------------------------------------------------

describe('EvaluateEliminationCandidates', () => {
  const arms = [
    arm('ctrl', 100, 5, { IsControl: true, BayesianProbBeatBest: 0.001 }),
    arm('best', 100, 30, { BayesianProbBeatBest: 0.97 }),
    arm('mid', 100, 20, { BayesianProbBeatBest: 0.028 }),
    arm('bad', 100, 2, { BayesianProbBeatBest: 0.001 }),
  ];

  it('is off when the threshold is unset, non-finite, or <= 0', () => {
    for (const threshold of [undefined, null, Number.NaN, 0, -1]) {
      expect(EvaluateEliminationCandidates(arms, { AutoEliminateThreshold: threshold, MinSampleSizeBeforeElimination: 0 })).toEqual([]);
    }
  });

  it('eliminates below-threshold arms lowest-first, protecting control by default', () => {
    const out = EvaluateEliminationCandidates(arms, { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 0 });
    expect(out.map((c) => c.VariantID)).toEqual(['bad', 'mid']);
  });

  it('can eliminate control when ProtectControlFromElimination is false', () => {
    const out = EvaluateEliminationCandidates(arms, { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 0, ProtectControlFromElimination: false });
    expect(out.map((c) => c.VariantID).sort()).toEqual(['bad', 'ctrl', 'mid']);
  });

  it('respects MinSampleSizeBeforeElimination', () => {
    expect(EvaluateEliminationCandidates(arms, { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 101 })).toEqual([]);
  });

  it('never eliminates the single best arm or the last active arm, and skips holdout/eliminated arms', () => {
    const allLow = [
      arm('x', 100, 1, { BayesianProbBeatBest: 0.01 }),
      arm('y', 100, 1, { BayesianProbBeatBest: 0.01 }),
      arm('h', 100, 0, { IsHoldout: true, BayesianProbBeatBest: 0 }),
      arm('e', 100, 0, { IsEliminated: true, BayesianProbBeatBest: 0 }),
    ];
    const out = EvaluateEliminationCandidates(allLow, { AutoEliminateThreshold: 0.5, MinSampleSizeBeforeElimination: 0 });
    expect(out.map((c) => c.VariantID)).toEqual(['y']);
    expect(EvaluateEliminationCandidates([arm('solo', 100, 0, { BayesianProbBeatBest: 0 })], { AutoEliminateThreshold: 0.5, MinSampleSizeBeforeElimination: 0 })).toEqual([]);
  });
});

describe('ComputeBanditWeights with auto-elimination', () => {
  const arms = [
    arm('ctrl', 100, 10, { IsControl: true, TrafficWeight: 34, BayesianProbBeatBest: 0.3 }),
    arm('b', 100, 12, { TrafficWeight: 33, BayesianProbBeatBest: 0.69 }),
    arm('bad', 100, 1, { TrafficWeight: 33, BayesianProbBeatBest: 0.01 }),
  ];

  it('zeroes the eliminated arm, redistributes 100% of the budget to survivors, and reports EliminatedArms', () => {
    const result = ComputeBanditWeights(arms, baseOptions({ AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 0 }));
    expect(result.EliminatedArms.map((e) => e.VariantID)).toEqual(['bad']);
    expect(weightOf(result, 'bad')).toBe(0);
    expect(totalWeight(result)).toBe(100);
    expect(result.WeightsShifted).toBe(true);
  });

  it('eliminates during burn-in and redistributes proportionally without shifting survivors otherwise', () => {
    const burnIn = arms.map((a) => (UUIDsEqual(a.VariantID, 'ctrl') ? { ...a, ExposedCount: 3 } : a));
    const result = ComputeBanditWeights(burnIn, baseOptions({ AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 50 }));
    expect(result.InBurnIn).toBe(true);
    expect(result.EliminatedArms.map((e) => e.VariantID)).toEqual(['bad']);
    expect(weightOf(result, 'ctrl')).toBeCloseTo((34 / 67) * 100, 3);
    expect(weightOf(result, 'b')).toBeCloseTo((33 / 67) * 100, 3);
  });

  it('keeps previously eliminated arms at 0, excludes them from the budget and from burn-in', () => {
    const withPrior = [
      arm('a', 100, 10, { TrafficWeight: 60 }),
      arm('b', 100, 20, { TrafficWeight: 40 }),
      arm('gone', 0, 0, { TrafficWeight: 25, IsEliminated: true }),
    ];
    expect(IsBanditInBurnIn(withPrior, 10)).toBe(false);
    const result = ComputeBanditWeights(withPrior, baseOptions());
    expect(result.InBurnIn).toBe(false);
    expect(weightOf(result, 'gone')).toBe(0);
    expect(totalWeight(result)).toBe(100);
  });

  it('gives the single surviving arm the whole budget', () => {
    const two = [arm('a', 100, 30, { TrafficWeight: 50, BayesianProbBeatBest: 0.99 }), arm('b', 100, 1, { TrafficWeight: 50, BayesianProbBeatBest: 0.01 })];
    const result = ComputeBanditWeights(two, baseOptions({ AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 0 }));
    expect(weightOf(result, 'a')).toBe(100);
    expect(weightOf(result, 'b')).toBe(0);
  });

  it('never serves an eliminated arm online', () => {
    const withPrior = [arm('a', 100, 1), arm('b', 100, 2), arm('gone', 100, 90, { IsEliminated: true })];
    for (const algorithm of ['Thompson Sampling', 'Top-Two Thompson Sampling', 'Upper Confidence Bound', 'Epsilon-Greedy', 'Softmax'] as const) {
      const counts = selectionCounts(withPrior, { BanditAlgorithm: algorithm }, 300);
      expect(counts['gone'] ?? 0).toBe(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Engine integration
// ---------------------------------------------------------------------------

interface ArmSpec {
  Key: string;
  Exposed: number;
  Conversions: number;
  IsControl?: boolean;
  IsHoldout?: boolean;
  Weight?: number;
}

interface EngineFixture {
  Provider: InMemorySplitTestProvider;
  SplitTestID: string;
  Ids: Record<string, string>;
  Metrics: Record<string, { ConversionsCount: number }>;
  Options: { ContextUser: ReturnType<typeof CreateTestContextUser>; Provider: InMemorySplitTestProvider; Now: Date; Seed: number };
}

let fixtureCounter = 0;
const T0 = new Date('2026-12-16T10:00:00.000Z');

async function createFixture(params: {
  Strategy?: MJSplitTestEntity['PartitionStrategy'];
  Configuration?: Record<string, number | boolean | string>;
  MinSample?: number;
  ConfidenceThreshold?: number;
  Arms: ArmSpec[];
  ProviderOptions?: InMemorySplitTestProviderOptions;
}): Promise<EngineFixture> {
  fixtureCounter += 1;
  const provider = CreateInMemorySplitTestProvider(params.ProviderOptions);
  const options = { ContextUser: CreateTestContextUser(), Provider: provider, Now: T0, Seed: 42 };
  const created = await SplitTestEngine.Instance.CreateAndPartition(
    {
      Name: `Pruning Fixture ${fixtureCounter}`,
      Slug: `pruning-fixture-${fixtureCounter}`,
      TargetKind: 'Page',
      PartitionStrategy: params.Strategy ?? 'Random',
      MinSampleSizePerVariant: params.MinSample ?? 10,
      ConfidenceThreshold: params.ConfidenceThreshold ?? 0.95,
      HoldoutPct: params.Arms.some((a) => a.IsHoldout) ? 10 : 0,
      Configuration: params.Configuration ?? null,
      Variants: params.Arms.map((a) => ({
        VariantKey: a.Key,
        Name: a.Key,
        IsControl: a.IsControl === true,
        IsHoldout: a.IsHoldout === true,
        TrafficWeight: a.Weight ?? 50,
        Configuration: { Payload: { Arm: a.Key } },
      })),
      Goals: [{ Name: 'Conv', GoalRole: 'Primary', GoalKind: 'Manual', Direction: 'Maximize' }],
    },
    options,
  );
  insertExposures(provider, created.SplitTestID, created.VariantIDsByKey, params.Arms);
  const metrics: Record<string, { ConversionsCount: number }> = {};
  for (const a of params.Arms) {
    metrics[`${a.Key}:Conv`] = { ConversionsCount: a.Conversions };
  }
  return { Provider: provider, SplitTestID: created.SplitTestID, Ids: created.VariantIDsByKey, Metrics: metrics, Options: options };
}

function insertExposures(
  provider: InMemorySplitTestProvider,
  splitTestId: string,
  ids: Record<string, string>,
  arms: readonly ArmSpec[],
): void {
  arms.forEach((a, armIdx) => {
    for (let i = 0; i < a.Exposed; i++) {
      const visitorId = `${String(fixtureCounter).padStart(8, '0')}-0000-0000-${String(armIdx).padStart(4, '0')}-${String(i).padStart(12, '0')}`;
      provider.InsertRow('MJ: Split Test Assignments', {
        SplitTestID: splitTestId,
        SplitTestVariantID: ids[a.Key],
        SubjectKind: 'Visitor',
        VisitorID: visitorId,
        SubjectKey: `v:${visitorId}`,
        AssignmentSource: 'Hash',
        AssignedAt: T0,
        FirstExposedAt: T0,
        LastExposedAt: T0,
        ExposureCount: 1,
      });
    }
  });
}

function variantRow(fixture: EngineFixture, key: string): { TrafficWeight: number; Configuration: string | null } {
  const row = fixture.Provider.GetTableRows('MJ: Split Test Variants').find(
    (r) => UUIDsEqual(String(r['ID']), fixture.Ids[key]),
  );
  return {
    TrafficWeight: Number(row?.['TrafficWeight'] ?? Number.NaN),
    Configuration: typeof row?.['Configuration'] === 'string' ? row['Configuration'] : null,
  };
}

function activeWeightTotal(fixture: EngineFixture, keys: readonly string[]): number {
  return Math.round(keys.reduce((sum, k) => sum + variantRow(fixture, k).TrafficWeight, 0) * 10_000) / 10_000;
}

const STANDARD_ARMS: ArmSpec[] = [
  { Key: 'control', Exposed: 20, Conversions: 4, IsControl: true, Weight: 34 },
  { Key: 'strong', Exposed: 20, Conversions: 12, Weight: 33 },
  { Key: 'weak', Exposed: 20, Conversions: 0, Weight: 33 },
];

describe('SplitTestEngine auto-elimination in ComputeSnapshots', () => {
  it('eliminates a P(best) < ε arm on a Random test, protecting control and preserving Configuration keys', async () => {
    const fx = await createFixture({ Configuration: { AutoEliminateThreshold: 0.05 }, Arms: STANDARD_ARMS });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);

    expect(result.EliminatedVariants?.map((e) => e.VariantKey)).toEqual(['weak']);
    const weak = variantRow(fx, 'weak');
    expect(weak.TrafficWeight).toBe(0);
    const info = ParseVariantEliminationInfo(weak.Configuration);
    expect(info).toMatchObject({ Eliminated: true, EliminationReason: 'bayesian_prob_below_threshold', PreviousTrafficWeight: 33 });
    expect(info.EliminationProbBeatBest).toBeLessThan(0.05);
    expect(JSON.parse(weak.Configuration ?? '{}')['Payload']).toEqual({ Arm: 'weak' });
    expect(IsVariantEliminated(variantRow(fx, 'control').Configuration)).toBe(false);
    expect(activeWeightTotal(fx, ['control', 'strong'])).toBe(100);
    expect(result.PrimaryDecision?.BestVariantID).toBe(fx.Ids['strong']);
  });

  it('eliminates control too when ProtectControlFromElimination is false', async () => {
    const fx = await createFixture({ Configuration: { AutoEliminateThreshold: 0.05, ProtectControlFromElimination: false }, Arms: STANDARD_ARMS });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.EliminatedVariants?.map((e) => e.VariantKey).sort()).toEqual(['control', 'weak']);
    expect(variantRow(fx, 'strong').TrafficWeight).toBe(100);
  });

  it('is off without AutoEliminateThreshold and respects MinSampleSizeBeforeElimination', async () => {
    const off = await createFixture({ Arms: STANDARD_ARMS });
    const offResult = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: off.SplitTestID, ManualGoalMetrics: off.Metrics }, off.Options);
    expect(offResult.EliminatedVariants).toEqual([]);
    expect(variantRow(off, 'weak').TrafficWeight).toBe(33);

    const gated = await createFixture({ Configuration: { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 50 }, Arms: STANDARD_ARMS });
    const gatedResult = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: gated.SplitTestID, ManualGoalMetrics: gated.Metrics }, gated.Options);
    expect(gatedResult.EliminatedVariants).toEqual([]);
  });

  it('stops eliminated arms from receiving new Assign traffic', async () => {
    const fx = await createFixture({ Configuration: { AutoEliminateThreshold: 0.05 }, Arms: STANDARD_ARMS });
    await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    const served = new Set<string>();
    for (let i = 0; i < 60; i++) {
      const visitorId = `fafafafa-0000-0000-0000-${String(i).padStart(12, '0')}`;
      const res = await SplitTestEngine.Instance.Assign(
        { SplitTestID: fx.SplitTestID, Subject: { SubjectKind: 'Visitor', VisitorID: visitorId } },
        fx.Options,
      );
      served.add(res.VariantKey);
    }
    expect(served.has('weak')).toBe(false);
    expect(served.size).toBe(2);
  });

  it('does not let an eliminated under-sampled arm block burn-in or auto-promotion', async () => {
    const fx = await createFixture({
      Configuration: { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 0, AutoPromoteWinner: true },
      ConfidenceThreshold: 0.9,
      Arms: [
        { Key: 'control', Exposed: 20, Conversions: 4, IsControl: true, Weight: 34 },
        { Key: 'strong', Exposed: 20, Conversions: 12, Weight: 33 },
        { Key: 'weak', Exposed: 5, Conversions: 0, Weight: 33 },
      ],
    });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.EliminatedVariants?.map((e) => e.VariantKey)).toEqual(['weak']);
    expect(result.InBurnIn).toBe(false);
    expect(result.Status).toBe('Promoted');
    expect(result.WinnerVariantID).toBe(fx.Ids['strong']);
  });

  it('redistributes weight on Thompson Sampling bandit tests with the configured algorithm', async () => {
    const fx = await createFixture({
      Strategy: 'Thompson Sampling',
      Configuration: { AutoEliminateThreshold: 0.05, BanditAlgorithm: 'Epsilon-Greedy', Epsilon: 0.2, MinWeightFloor: 0 },
      Arms: STANDARD_ARMS,
    });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.EliminatedVariants?.map((e) => e.VariantKey)).toEqual(['weak']);
    expect(result.BanditWeightsUpdated).toBe(true);
    expect(variantRow(fx, 'weak').TrafficWeight).toBe(0);
    // Epsilon-Greedy across the two survivors: leader 80, other 20
    expect(variantRow(fx, 'strong').TrafficWeight).toBeCloseTo(80, 3);
    expect(variantRow(fx, 'control').TrafficWeight).toBeCloseTo(20, 3);
  });

  it('leaves Paused tests untouched', async () => {
    const fx = await createFixture({ Configuration: { AutoEliminateThreshold: 0.05 }, Arms: STANDARD_ARMS });
    const testRow = fx.Provider.GetTableRows('MJ: Split Tests').find((r) => UUIDsEqual(String(r['ID']), fx.SplitTestID));
    if (testRow) {
      testRow['Status'] = 'Paused';
    }
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.EliminatedVariants).toEqual([]);
    expect(IsVariantEliminated(variantRow(fx, 'weak').Configuration)).toBe(false);
  });
});

describe('Expected-loss stopping rule', () => {
  // Close arms with large samples: P(best) ≈ 0.7 (below 0.95) but expected loss of 'better' ≈ 0.0018.
  const closeArms: ArmSpec[] = [
    { Key: 'control', Exposed: 2_000, Conversions: 200, IsControl: true },
    { Key: 'better', Exposed: 2_000, Conversions: 210 },
  ];

  it('auto-promotes the arm whose expected loss is under ExpectedLossThreshold', async () => {
    const fx = await createFixture({ Configuration: { AutoPromoteWinner: true, ExpectedLossThreshold: 0.003 }, Arms: closeArms });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    const better = result.Snapshots.find((s) => s.VariantKey === 'better');
    expect(better?.BayesianProbBeatBest).toBeLessThan(0.95);
    expect(better?.ExpectedLoss).toBeLessThan(0.003);
    expect(result.Status).toBe('Promoted');
    expect(result.WinnerVariantID).toBe(fx.Ids['better']);
  });

  it('does not promote without ExpectedLossThreshold', async () => {
    const fx = await createFixture({ Configuration: { AutoPromoteWinner: true }, Arms: closeArms });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.Status).toBe('Running');
  });

  it('recommends via expected loss in GetResults and exposes ExpectedLoss + Decision metrics', async () => {
    const fx = await createFixture({ Configuration: { ExpectedLossThreshold: 0.003, RopeHalfWidth: 0.02 }, Arms: closeArms });
    const snap = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    const results = await SplitTestEngine.Instance.GetResults({ SplitTestID: fx.SplitTestID }, fx.Options);
    expect(results.RecommendedWinnerVariantID).toBe(fx.Ids['better']);
    const primary = results.Goals[0];
    const better = primary.Variants.find((v) => v.VariantKey === 'better');
    expect(better?.ExpectedLoss).toBe(snap.Snapshots.find((s) => s.VariantKey === 'better')?.ExpectedLoss);
    expect(better?.Eliminated).toBe(false);
    expect(primary.Decision?.ProbInROPE).toBeGreaterThan(0.9);
    expect(primary.Decision?.ValueRemaining).not.toBeNull();
    expect(primary.Decision).toEqual(snap.PrimaryDecision);

    const noRule = await createFixture({ Arms: closeArms });
    await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: noRule.SplitTestID, ManualGoalMetrics: noRule.Metrics }, noRule.Options);
    const noRuleResults = await SplitTestEngine.Instance.GetResults({ SplitTestID: noRule.SplitTestID }, noRule.Options);
    expect(noRuleResults.RecommendedWinnerVariantID).toBeNull();
    expect(noRuleResults.Goals[0].Decision?.ProbInROPE).toBeNull();
  });
});

describe('Manual DropSplitTestVariant / RestoreSplitTestVariant', () => {
  const dropArms: ArmSpec[] = [
    { Key: 'control', Exposed: 0, Conversions: 0, IsControl: true, Weight: 34 },
    { Key: 'b', Exposed: 0, Conversions: 0, Weight: 33 },
    { Key: 'c', Exposed: 0, Conversions: 0, Weight: 33 },
  ];

  it('drops an arm, redistributes its weight, then restores it to its previous weight', async () => {
    const fx = await createFixture({ Arms: dropArms });
    const dropped = await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['c'] }, fx.Options);
    expect(dropped.Eliminated).toBe(true);
    expect(variantRow(fx, 'c').TrafficWeight).toBe(0);
    expect(variantRow(fx, 'control').TrafficWeight).toBeCloseTo((34 / 67) * 100, 3);
    expect(activeWeightTotal(fx, ['control', 'b'])).toBe(100);
    expect(ParseVariantEliminationInfo(variantRow(fx, 'c').Configuration)).toMatchObject({
      Eliminated: true,
      EliminationReason: 'manual',
      EliminationProbBeatBest: null,
      PreviousTrafficWeight: 33,
      EliminatedAt: T0.toISOString(),
    });

    const restored = await SplitTestEngine.Instance.RestoreSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['c'] }, fx.Options);
    expect(restored.Eliminated).toBe(false);
    expect(variantRow(fx, 'c').TrafficWeight).toBe(33);
    expect(activeWeightTotal(fx, ['control', 'b', 'c'])).toBe(100);
    expect(variantRow(fx, 'control').TrafficWeight).toBeCloseTo(34, 3);
    expect(JSON.parse(variantRow(fx, 'c').Configuration ?? '{}')).toEqual({ Payload: { Arm: 'c' } });
  });

  it('records the latest primary P(best) on drop when snapshots exist', async () => {
    const fx = await createFixture({ Arms: STANDARD_ARMS });
    const snap = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['weak'] }, fx.Options);
    const expected = snap.Snapshots.find((s) => s.VariantKey === 'weak')?.BayesianProbBeatBest;
    expect(ParseVariantEliminationInfo(variantRow(fx, 'weak').Configuration).EliminationProbBeatBest).toBe(expected);
  });

  it('rejects holdout, already-eliminated, last-active-arm, foreign, and non-eliminated restore targets', async () => {
    const fx = await createFixture({
      Arms: [
        { Key: 'control', Exposed: 0, Conversions: 0, IsControl: true, Weight: 50 },
        { Key: 'b', Exposed: 0, Conversions: 0, Weight: 50 },
        { Key: 'holdout', Exposed: 0, Conversions: 0, IsHoldout: true, Weight: 0 },
      ],
    });
    const engine = SplitTestEngine.Instance;
    const input = (key: string): { SplitTestID: string; VariantID: string } => ({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids[key] });

    await expect(engine.DropSplitTestVariant(input('holdout'), fx.Options)).rejects.toThrow(/holdout/);
    await expect(engine.RestoreSplitTestVariant(input('b'), fx.Options)).rejects.toThrow(/not eliminated/);
    await expect(
      engine.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: '00000000-0000-0000-0000-00000000dead' }, fx.Options),
    ).rejects.toThrow(/does not belong/);

    await engine.DropSplitTestVariant(input('b'), fx.Options);
    await expect(engine.DropSplitTestVariant(input('b'), fx.Options)).rejects.toThrow(/already eliminated/);
    await expect(engine.DropSplitTestVariant(input('control'), fx.Options)).rejects.toThrow(/last active arm/);
    expect(variantRow(fx, 'control').TrafficWeight).toBe(100);
  });

  it('marks dropped arms Eliminated in GetResults and excludes them from the recommendation', async () => {
    const fx = await createFixture({ Arms: STANDARD_ARMS, ConfidenceThreshold: 0.6 });
    await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['strong'] }, fx.Options);
    const results = await SplitTestEngine.Instance.GetResults({ SplitTestID: fx.SplitTestID }, fx.Options);
    const strong = results.Goals[0].Variants.find((v) => v.VariantKey === 'strong');
    expect(strong?.Eliminated).toBe(true);
    expect(strong?.EliminationReason).toBe('manual');
    expect(strong?.ExpectedLoss).toBeNull();
    expect(results.RecommendedWinnerVariantID).not.toBe(fx.Ids['strong']);
  });
});

// ---------------------------------------------------------------------------
// Review regressions (Codex findings 2–4, 6–10, 12, 14–17)
// ---------------------------------------------------------------------------

function weightUnits(weights: readonly number[]): number {
  return weights.reduce((sum, w) => sum + Math.round(w * 10_000), 0);
}

describe('Largest-remainder weight rounding (finding 9)', () => {
  it('never produces a negative weight and preserves the budget to the 0.0001 unit', () => {
    const out = DistributeWeightBudget([0, 1, 1, 4], 100);
    expect(out.every((w) => w >= 0)).toBe(true);
    expect(weightUnits(out)).toBe(1_000_000);
    expect(out[0]).toBe(0);
    expect(weightUnits(DistributeWeightBudget([1, 1, 1], 33.33335))).toBe(Math.round(33.33335 * 10_000));
  });

  it('dropping 94 from [0, 1, 1, 4, 94] leaves non-negative weights summing to exactly 100', async () => {
    const keys = ['a', 'b', 'c', 'd', 'e'];
    const weights = [0, 1, 1, 4, 94];
    const fx = await createFixture({
      Arms: keys.map((k, i) => ({ Key: k, Exposed: 0, Conversions: 0, IsControl: i === 0, Weight: weights[i] })),
    });
    await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['e'] }, fx.Options);
    const after = keys.map((k) => variantRow(fx, k).TrafficWeight);
    expect(after.every((w) => w >= 0)).toBe(true);
    expect(weightUnits(after)).toBe(1_000_000);
    expect(after[4]).toBe(0);
  });
});

describe('Shared drop/restore weight policy (findings 7 and 8)', () => {
  it('scales [previous, ...survivors] when previousWeight >= activeTotal so no survivor starves', () => {
    const plan = PlanRestoreWeights([{ ID: 's', TrafficWeight: 1 }], 2);
    expect(plan.RestoredWeight).toBe(0.6667);
    expect(plan.SurvivorWeights).toEqual([0.3333]);
  });

  it('targets an equal share when previousWeight is 0 or missing', () => {
    const survivors = [{ ID: 'x', TrafficWeight: 50 }, { ID: 'y', TrafficWeight: 50 }];
    for (const previous of [0, null]) {
      const plan = PlanRestoreWeights(survivors, previous);
      expect(plan.RestoredWeight).toBe(33.3333);
      expect(weightUnits([plan.RestoredWeight, ...plan.SurvivorWeights])).toBe(1_000_000);
    }
  });

  it('splits 100 equally when every survivor weight is 0', () => {
    const plan = PlanRestoreWeights([{ ID: 'x', TrafficWeight: 0 }], 25);
    expect([plan.RestoredWeight, ...plan.SurvivorWeights]).toEqual([50, 50]);
  });

  it('records the effective uniform share when dropping from an all-zero (uniform hash) test', () => {
    const plan = PlanDropWeights([{ ID: 'a', TrafficWeight: 0 }, { ID: 'c', TrafficWeight: 0 }], [{ ID: 'b', TrafficWeight: 0 }]);
    expect(plan.PreviousWeights).toEqual([33.3333]);
    expect(plan.SurvivorWeights).toEqual([50, 50]);
  });

  it('round-trips [50, 30, 20] exactly through drop + restore in the engine', async () => {
    const fx = await createFixture({
      Arms: [
        { Key: 'a', Exposed: 0, Conversions: 0, IsControl: true, Weight: 50 },
        { Key: 'b', Exposed: 0, Conversions: 0, Weight: 30 },
        { Key: 'c', Exposed: 0, Conversions: 0, Weight: 20 },
      ],
    });
    const target = { SplitTestID: fx.SplitTestID, VariantID: fx.Ids['c'] };
    await SplitTestEngine.Instance.DropSplitTestVariant(target, fx.Options);
    expect(['a', 'b', 'c'].map((k) => variantRow(fx, k).TrafficWeight)).toEqual([62.5, 37.5, 0]);
    await SplitTestEngine.Instance.RestoreSplitTestVariant(target, fx.Options);
    expect(['a', 'b', 'c'].map((k) => variantRow(fx, k).TrafficWeight)).toEqual([50, 30, 20]);
  });

  it('never starves the middle arm of a [0, 0, 0] test across drop + restore', async () => {
    const fx = await createFixture({
      Arms: ['a', 'b', 'c'].map((k, i) => ({ Key: k, Exposed: 0, Conversions: 0, IsControl: i === 0, Weight: 0 })),
    });
    const target = { SplitTestID: fx.SplitTestID, VariantID: fx.Ids['b'] };
    await SplitTestEngine.Instance.DropSplitTestVariant(target, fx.Options);
    expect(['a', 'b', 'c'].map((k) => variantRow(fx, k).TrafficWeight)).toEqual([50, 0, 50]);
    expect(ParseVariantEliminationInfo(variantRow(fx, 'b').Configuration).PreviousTrafficWeight).toBe(33.3333);
    await SplitTestEngine.Instance.RestoreSplitTestVariant(target, fx.Options);
    const restored = ['a', 'b', 'c'].map((k) => variantRow(fx, k).TrafficWeight);
    expect(restored[1]).toBe(33.3333);
    restored.forEach((w) => expect(w).toBeCloseTo(33.3333, 3));
    expect(weightUnits(restored)).toBe(1_000_000);
  });
});

describe('Top-Two Thompson Sampling challenger exploration (finding 10)', () => {
  it('keeps serving the challenger on the (1 - beta) branch even when the leader dominates', () => {
    const result = ComputeBanditWeights(
      [arm('a', 10_000, 100), arm('b', 10_000, 800)],
      baseOptions({ BanditAlgorithm: 'Top-Two Thompson Sampling', TopTwoBeta: 0.1, MinWeightFloor: 0 }),
    );
    expect(weightOf(result, 'a')).toBeGreaterThan(80);
  });

  it('never collapses the challenger branch onto the leader with three or more arms', () => {
    const result = ComputeBanditWeights(
      [arm('a', 10_000, 100), arm('b', 10_000, 800), arm('c', 10_000, 90)],
      baseOptions({ BanditAlgorithm: 'Top-Two Thompson Sampling', TopTwoBeta: 0.1, MinWeightFloor: 0 }),
    );
    expect(weightOf(result, 'b')).toBeLessThan(20);
    expect(totalWeight(result)).toBe(150);
  });
});

describe('Elimination validation parity (finding 16)', () => {
  const arms = [arm('best', 100, 50), arm('loser', 100, 1), arm('mid', 3, 1)];

  it('treats thresholds >= 1 (or <= 0 / non-finite) as disabled, like the config parser', () => {
    for (const threshold of [1, 1.5, 0, Number.NaN]) {
      expect(EvaluateEliminationCandidates(arms, { AutoEliminateThreshold: threshold, MinSampleSizeBeforeElimination: 0 })).toEqual([]);
    }
    expect(ParseSplitTestBanditConfig('{"AutoEliminateThreshold":1}').AutoEliminateThreshold).toBeUndefined();
  });

  it('rounds a fractional exposure gate UP and rejects fractional values in configuration', () => {
    const withProbs = [
      arm('best', 100, 50, { BayesianProbBeatBest: 0.98 }),
      arm('low', 3, 0, { BayesianProbBeatBest: 0.01 }),
    ];
    expect(EvaluateEliminationCandidates(withProbs, { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 2.5 })).toHaveLength(1);
    expect(EvaluateEliminationCandidates(withProbs, { AutoEliminateThreshold: 0.05, MinSampleSizeBeforeElimination: 3.1 })).toEqual([]);
    expect(ParseSplitTestBanditConfig('{"MinSampleSizeBeforeElimination":2.5}').MinSampleSizeBeforeElimination).toBeUndefined();
    expect(ParseSplitTestBanditConfig('{"MinSampleSizeBeforeElimination":3}').MinSampleSizeBeforeElimination).toBe(3);
  });
});

describe('Malformed variant Configuration is never destroyed (finding 14)', () => {
  const info = { EliminatedAt: 'x', EliminationReason: 'manual' as const, EliminationProbBeatBest: null, PreviousTrafficWeight: 10 };

  it('throws on non-empty invalid or non-object JSON instead of replacing it', () => {
    for (const raw of ['{bad', '[1,2]', '42', 'null', '"text"']) {
      expect(() => BuildEliminatedVariantConfiguration(raw, info)).toThrow(/Configuration/);
      expect(() => BuildRestoredVariantConfiguration(raw)).toThrow(/Configuration/);
    }
    expect(BuildRestoredVariantConfiguration('   ')).toBeNull();
    expect(JSON.parse(BuildEliminatedVariantConfiguration('', info))['Eliminated']).toBe(true);
  });

  it('preserves Custom keys untouched, including names that collide with lifecycle fields', () => {
    const original = JSON.stringify({ Payload: { A: 1 }, Custom: { Eliminated: 'note', PreviousTrafficWeight: 'n/a', Team: 'growth' } });
    const eliminated = BuildEliminatedVariantConfiguration(original, info);
    expect(JSON.parse(eliminated)['Custom']).toEqual({ Eliminated: 'note', PreviousTrafficWeight: 'n/a', Team: 'growth' });
    expect(IsVariantEliminated(eliminated)).toBe(true);
    const restored = BuildRestoredVariantConfiguration(eliminated);
    expect(JSON.parse(restored ?? 'null')).toEqual(JSON.parse(original));
    expect(IsVariantEliminated(restored)).toBe(false);
  });

  it('rejects a drop of a variant whose Configuration is malformed, leaving every row untouched', async () => {
    const fx = await createFixture({ Arms: STANDARD_ARMS });
    const row = fx.Provider.GetTableRows('MJ: Split Test Variants').find((r) => UUIDsEqual(String(r['ID']), fx.Ids['weak']));
    if (row) {
      row['Configuration'] = '{not json';
    }
    await expect(
      SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['weak'] }, fx.Options),
    ).rejects.toThrow(/not valid JSON/);
    expect(variantRow(fx, 'weak')).toEqual({ TrafficWeight: 33, Configuration: '{not json' });
    expect(variantRow(fx, 'control').TrafficWeight).toBe(34);
  });
});

describe('Full-precision expected loss (finding 15)', () => {
  // Seed 42: P(best) of 'b-better' = 0.9996 and its expected loss is 4.03e-7, which rounds to 0.
  const tinyLossArms: ArmSpec[] = [
    { Key: 'a-control', Exposed: 1_000, Conversions: 1, IsControl: true },
    { Key: 'b-better', Exposed: 1_000, Conversions: 12 },
  ];

  it('exposes raw loss alongside the rounded presentation value', () => {
    const detailed = ComputeGoalStatisticsDetailed(
      [metric('a', 1_000, 1, { IsControl: true }), metric('b', 1_000, 12)],
      { Direction: 'Maximize', Seed: 42 },
    );
    expect(detailed.Variants[1].ExpectedLoss).toBe(0);
    expect(detailed.RawExpectedLossByVariant.Get('b')).toBeGreaterThan(0);
  });

  it('does not auto-promote or recommend when a positive sub-1e-6 loss would round to a zero threshold', async () => {
    const fx = await createFixture({
      Configuration: { AutoPromoteWinner: true, ExpectedLossThreshold: 0 },
      ConfidenceThreshold: 0.9999,
      Arms: tinyLossArms,
    });
    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(result.Snapshots.find((s) => s.VariantKey === 'b-better')?.ExpectedLoss).toBe(0);
    expect(result.Status).toBe('Running');
    expect(result.WinnerVariantID).toBeNull();
    const results = await SplitTestEngine.Instance.GetResults({ SplitTestID: fx.SplitTestID }, fx.Options);
    expect(results.RecommendedWinnerVariantID).toBeNull();
  });
});

describe('Competitive metrics follow current arm membership (finding 3)', () => {
  it('recommends a restored strongest arm even though the latest snapshot was taken while it was dropped', async () => {
    const fx = await createFixture({ Arms: STANDARD_ARMS });
    const engine = SplitTestEngine.Instance;
    const target = { SplitTestID: fx.SplitTestID, VariantID: fx.Ids['strong'] };

    await engine.DropSplitTestVariant(target, fx.Options);
    await engine.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    await engine.RestoreSplitTestVariant(target, fx.Options);

    const results = await engine.GetResults({ SplitTestID: fx.SplitTestID }, fx.Options);
    expect(UUIDsEqual(results.RecommendedWinnerVariantID ?? '', fx.Ids['strong'])).toBe(true);
    const primary = results.Goals[0];
    expect(UUIDsEqual(primary.Decision?.BestVariantID ?? '', fx.Ids['strong'])).toBe(true);
    const strong = primary.Variants.find((v) => v.VariantKey === 'strong');
    const control = primary.Variants.find((v) => v.VariantKey === 'control');
    expect(strong?.BayesianProbBeatBest ?? 0).toBeGreaterThan(control?.BayesianProbBeatBest ?? 1);
  });

  it('reports null P(best) for a dropped arm instead of its stale snapshot value', async () => {
    const fx = await createFixture({ Arms: STANDARD_ARMS });
    await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: fx.SplitTestID, VariantID: fx.Ids['strong'] }, fx.Options);
    const results = await SplitTestEngine.Instance.GetResults({ SplitTestID: fx.SplitTestID }, fx.Options);
    const variants = results.Goals[0].Variants;
    expect(variants.find((v) => v.VariantKey === 'strong')?.BayesianProbBeatBest).toBeNull();
    const activeSum = variants.reduce((sum, v) => sum + (v.BayesianProbBeatBest ?? 0), 0);
    expect(activeSum).toBeCloseTo(1, 3);
  });

  it('ProbInROPEVsControl is null when the control arm is eliminated (finding 12)', () => {
    const detailed = ComputeGoalStatisticsDetailed(
      [metric('ctrl', 500, 50, { IsControl: true, IsEliminated: true }), metric('b', 500, 60), metric('c', 500, 55)],
      { Direction: 'Maximize', Seed: 3, RopeHalfWidth: 0.02 },
    );
    expect(detailed.Decision.ProbInROPEVsControl).toBeNull();
    expect(detailed.Decision.ProbInROPE).not.toBeNull();
    expect(detailed.Variants[0].BayesianProbBeatBest).toBeNull();
  });
});

describe('Concurrent lifecycle changes during ComputeSnapshots (finding 4)', () => {
  it('never promotes an arm that was dropped concurrently while statistics were being computed', async () => {
    const closeArms: ArmSpec[] = [
      { Key: 'control', Exposed: 2_000, Conversions: 200, IsControl: true, Weight: 50 },
      { Key: 'better', Exposed: 2_000, Conversions: 210, Weight: 50 },
    ];
    let fixtureRef: EngineFixture | null = null;
    let dropped = false;
    const fx = await createFixture({
      Configuration: { AutoPromoteWinner: true, ExpectedLossThreshold: 0.003 },
      Arms: closeArms,
      ProviderOptions: {
        BeforeSaveHook: (entityName) => {
          // Simulate another session dropping the leading arm after the snapshot batch was read.
          if (entityName !== 'MJ: Split Test Snapshots' || dropped || !fixtureRef) {
            return;
          }
          dropped = true;
          const rows = fixtureRef.Provider.GetTableRows('MJ: Split Test Variants');
          for (const row of rows) {
            if (UUIDsEqual(String(row['ID']), fixtureRef.Ids['better'])) {
              row['Configuration'] = BuildEliminatedVariantConfiguration(null, {
                EliminatedAt: T0.toISOString(),
                EliminationReason: 'manual',
                EliminationProbBeatBest: null,
                PreviousTrafficWeight: 50,
              });
              row['TrafficWeight'] = 0;
            } else if (UUIDsEqual(String(row['ID']), fixtureRef.Ids['control'])) {
              row['TrafficWeight'] = 100;
            }
          }
        },
      },
    });
    fixtureRef = fx;

    const result = await SplitTestEngine.Instance.ComputeSnapshots({ SplitTestID: fx.SplitTestID, ManualGoalMetrics: fx.Metrics }, fx.Options);
    expect(dropped).toBe(true);
    expect(result.Status).toBe('Running');
    expect(result.WinnerVariantID).toBeNull();
    const testRow = fx.Provider.GetTableRows('MJ: Split Tests').find((r) => UUIDsEqual(String(r['ID']), fx.SplitTestID));
    expect(testRow?.['WinnerVariantID'] ?? null).toBeNull();
    expect(IsVariantEliminated(variantRow(fx, 'better').Configuration)).toBe(true);
  });
});

describe('Carryover fallback never serves an eliminated arm (finding 2)', () => {
  it("assigns a surviving arm when a valid token targets a dropped control under MissingVariantFallback 'control'", async () => {
    const secret = 'unit-test-hmac-secret-key-2026-pruning';
    const provider = CreateInMemorySplitTestProvider();
    const contextUser = CreateTestContextUser();
    const groupId = '77777777-0000-0000-0000-0000000000aa';
    provider.InsertRow('MJ: Split Test Groups', {
      ID: groupId,
      Name: 'Pruning Carryover Group',
      CohesionKey: 'prune-grp',
      Status: 'Active',
      Configuration: JSON.stringify({ CarryoverTokenTTLHours: 48, MissingVariantFallback: 'control' }),
    });
    const options = { ContextUser: contextUser, Provider: provider, CarryoverSecret: secret };
    const page = await SplitTestEngine.Instance.CreateAndPartition(
      {
        Name: 'Pruning Carryover Page',
        Slug: 'pruning-carryover-page',
        SplitTestGroupID: groupId,
        TargetKind: 'Page',
        Variants: [
          { VariantKey: 'control', Name: 'Control', IsControl: true, TrafficWeight: 50 },
          { VariantKey: 'roi-angle', Name: 'ROI', TrafficWeight: 50 },
        ],
      },
      options,
    );
    await SplitTestEngine.Instance.DropSplitTestVariant({ SplitTestID: page.SplitTestID, VariantID: page.VariantIDsByKey['control'] }, options);

    const assigned = await SplitTestEngine.Instance.Assign(
      {
        SplitTestID: page.SplitTestID,
        Subject: { SubjectKind: 'Visitor', VisitorID: '88888888-0000-0000-0000-0000000000aa' },
        CarryoverToken: GenerateCarryoverToken('prune-grp', 'control', { Secret: secret }),
      },
      options,
    );
    expect(assigned.VariantKey).toBe('roi-angle');
    expect(UUIDsEqual(assigned.VariantID, page.VariantIDsByKey['control'])).toBe(false);
  });
});

describe('Bandit/pruning configuration survives creation (finding 6)', () => {
  const config = {
    AutoPromoteWinner: true,
    AutoEliminateThreshold: 0.05,
    MinSampleSizeBeforeElimination: 200,
    ProtectControlFromElimination: false,
    MinWeightFloor: 0,
    ExpectedLossThreshold: 0.001,
    RopeHalfWidth: 0.01,
    BanditAlgorithm: 'Top-Two Thompson Sampling',
    TopTwoBeta: 0.3,
  } as const;

  it('CreateAndPartition persists every bandit/pruning key next to AutoPromoteWinner', async () => {
    const fx = await createFixture({ Configuration: { ...config }, Arms: STANDARD_ARMS });
    const testRow = fx.Provider.GetTableRows('MJ: Split Tests').find((r) => UUIDsEqual(String(r['ID']), fx.SplitTestID));
    const stored = String(testRow?.['Configuration'] ?? '{}');
    expect(JSON.parse(stored)).toMatchObject(config);
    const { AutoPromoteWinner: _autoPromote, ...banditKeys } = config;
    expect(ParseSplitTestBanditConfig(stored)).toEqual(banditKeys);
  });

  it('the Create action validator preserves valid keys and rejects invalid ones', () => {
    const ok = ValidateSplitTestConfigParam({ ...config });
    expect(ok.Ok).toBe(true);
    if (ok.Ok) {
      expect(ok.Value).toMatchObject(config);
    }
    expect(ValidateSplitTestConfigParam({ AutoEliminateThreshold: 2 }).Ok).toBe(false);
    expect(ValidateSplitTestConfigParam({ BanditAlgorithm: 'Greedy' }).Ok).toBe(false);
    expect(ValidateSplitTestConfigParam({ MinSampleSizeBeforeElimination: 2.5 }).Ok).toBe(false);
    expect(ValidateSplitTestConfigParam({ TopTwoBeta: '0.3' }).Ok).toBe(false);
  });
});
