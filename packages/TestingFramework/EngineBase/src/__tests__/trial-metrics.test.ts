import { describe, it, expect } from 'vitest';
import {
  ComputeJudgeCalibrationMetrics,
  ComputeLatencyQuantile,
  ComputeParetoFrontier,
  ComputePassAtK,
  ComputePassHatK,
  ComputeTrialSummaryStats,
  DeriveTrialSeed,
  EvaluateOracleDisagreement,
  ProjectParallelParentCost,
  type ParetoCandidate,
} from '../trial-metrics.types';

describe('trial-metrics.types', () => {
  describe('ComputePassAtK / ComputePassHatK (exact combinatorial, overflow-safe)', () => {
    it('computes exact Chen et al. values for small known combinations', () => {
      // n=5, c=2, k=1 => 2/5 = 0.4
      expect(ComputePassAtK(5, 2, 1)).toBeCloseTo(0.4, 12);
      // n=5, c=2, k=2 => 1 - C(3,2)/C(5,2) = 1 - 3/10 = 0.7
      expect(ComputePassAtK(5, 2, 2)).toBeCloseTo(0.7, 12);
      // n=5, c=2, k=3 => 1 - C(3,3)/C(5,3) = 1 - 1/10 = 0.9
      expect(ComputePassAtK(5, 2, 3)).toBeCloseTo(0.9, 12);
      // n=5, c=2, k=4 => n-c=3 < 4 => guaranteed pass = 1.0
      expect(ComputePassAtK(5, 2, 4)).toBe(1);
    });

    it('computes exact pass^k consistency values', () => {
      // n=5, c=3, k=2 => C(3,2)/C(5,2) = 3/10 = 0.3
      expect(ComputePassHatK(5, 3, 2)).toBeCloseTo(0.3, 12);
      // n=5, c=3, k=3 => 1/10 = 0.1
      expect(ComputePassHatK(5, 3, 3)).toBeCloseTo(0.1, 12);
      // c < k => 0
      expect(ComputePassHatK(5, 2, 3)).toBe(0);
    });

    it('handles large n without factorial overflow or NaN', () => {
      const p1 = ComputePassAtK(5000, 1000, 1);
      const p5 = ComputePassAtK(5000, 1000, 5);
      const h5 = ComputePassHatK(5000, 4000, 5);
      expect(Number.isFinite(p1)).toBe(true);
      expect(Number.isFinite(p5)).toBe(true);
      expect(Number.isFinite(h5)).toBe(true);
      expect(p1).toBeCloseTo(0.2, 6);
      expect(p5).toBeGreaterThan(0.67);
      expect(p5).toBeLessThan(0.68);
      expect(h5).toBeGreaterThan(0.32);
      expect(h5).toBeLessThan(0.33);
    });

    it('returns null cleanly on edge/invalid inputs and when k > n', () => {
      expect(ComputePassAtK(0, 0, 1)).toBeNull();
      expect(ComputePassAtK(2, 2, 5)).toBeNull();
      expect(ComputePassAtK(5, 0, 3)).toBe(0);
      expect(ComputePassAtK(5, 3, 0)).toBeNull();
      expect(ComputePassAtK(Number.NaN, 2, 1)).toBeNull();
      expect(ComputePassHatK(0, 0, 1)).toBeNull();
      expect(ComputePassHatK(2, 2, 5)).toBeNull();
      expect(ComputePassHatK(5, 0, 1)).toBe(0);
      expect(ComputePassHatK(5, 3, 0)).toBeNull();
      expect(ComputePassHatK(5, Number.NaN, 1)).toBeNull();
    });
  });

  describe('DeriveTrialSeed', () => {
    it('is deterministic and produces distinct unsigned 32-bit seeds per trial index', () => {
      const s1a = DeriveTrialSeed(42, 1);
      const s1b = DeriveTrialSeed(42, 1);
      const s2 = DeriveTrialSeed(42, 2);
      const s3 = DeriveTrialSeed(42, 3);
      expect(s1a).toBe(s1b);
      expect(new Set([s1a, s2, s3]).size).toBe(3);
      expect(s1a).toBeGreaterThanOrEqual(0);
      expect(s1a).toBeLessThanOrEqual(0xffffffff);
    });
  });

  describe('ComputeTrialSummaryStats & ComputeLatencyQuantile', () => {
    it('computes median, p95, pass@k, pass^k, and total cost without mutating caller inputs', () => {
      const input = [
        { Passed: true, DurationMs: 100, CostUSD: 0.01 },
        { Passed: false, DurationMs: 500, CostUSD: 0.02 },
        { Passed: true, DurationMs: 200, CostUSD: 0.03 },
        { Passed: true, DurationMs: 300, CostUSD: 0.01 },
      ];
      const snapshot = JSON.stringify(input);
      const stats = ComputeTrialSummaryStats(input, [1, 2, 3]);

      expect(JSON.stringify(input)).toBe(snapshot);
      expect(stats.TotalTrials).toBe(4);
      expect(stats.PassedTrials).toBe(3);
      expect(stats.PassRate).toBeCloseTo(0.75, 12);
      expect(stats.PassAtK[1]).toBeCloseTo(0.75, 12);
      expect(stats.PassAtK[2]).toBe(1); // n-c=1 < 2
      expect(stats.PassHatK[2]).toBeCloseTo(0.5, 12); // C(3,2)/C(4,2) = 3/6
      expect(stats.MedianLatencyMs).toBe(250);
      expect(stats.P95LatencyMs).toBeCloseTo(470, 12);
      expect(stats.TotalCostUSD).toBeCloseTo(0.07, 12);
      expect(ComputeLatencyQuantile([], 0.5)).toBeNull();
    });

    it('omits k keys greater than n instead of clamping (PR-7)', () => {
      const stats = ComputeTrialSummaryStats(
        [
          { Passed: true, DurationMs: 100, CostUSD: 0.01 },
          { Passed: true, DurationMs: 200, CostUSD: 0.01 },
        ],
        [1, 2, 5]
      );
      expect(stats.PassAtK).toEqual({ 1: 1, 2: 1 });
      expect(stats.PassHatK).toEqual({ 1: 1, 2: 1 });
      expect(5 in stats.PassAtK).toBe(false);
      expect(5 in stats.PassHatK).toBe(false);
    });
  });

  describe('ProjectParallelParentCost', () => {
    it('never double-counts child trials inside ParallelParent summary records', () => {
      const projection = ProjectParallelParentCost([
        { TestRunId: 'standalone-1', CostUSD: 0.05 },
        { TestRunId: 'group-a-parent', CostUSD: 0.30, ParentTrialGroupId: 'grp-a', IsParallelParent: true },
        { TestRunId: 'group-a-t1', CostUSD: 0.10, ParentTrialGroupId: 'grp-a' },
        { TestRunId: 'group-a-t2', CostUSD: 0.20, ParentTrialGroupId: 'grp-a' },
        // Group with summary only (no loaded children) still contributes its parent cost
        { TestRunId: 'group-b-parent', CostUSD: 0.12, ParentTrialGroupId: 'grp-b', IsParallelParent: true },
      ]);

      expect(projection.StandaloneCostUSD).toBeCloseTo(0.05, 12);
      expect(projection.GroupedCostUSD).toBeCloseTo(0.42, 12);
      expect(projection.TotalCostUSD).toBeCloseTo(0.47, 12);
      expect(projection.GroupCount).toBe(2);
      expect(projection.DeduplicatedParentCount).toBe(1);
      expect(projection.ByGroup['grp-a']).toBeCloseTo(0.30, 12);
      expect(projection.ByGroup['grp-b']).toBeCloseTo(0.12, 12);
    });
  });

  describe('ComputeParetoFrontier', () => {
    it('identifies frontier, dominated, and gate-excluded points without mutating caller arrays', () => {
      const candidates: ParetoCandidate[] = [
        { Id: 'dominated-1', CostUSD: 0.08, Accuracy: 0.85, LatencyMs: 400 },
        { Id: 'frontier-cheap', CostUSD: 0.02, Accuracy: 0.86, LatencyMs: 300 },
        { Id: 'frontier-mid', CostUSD: 0.05, Accuracy: 0.92, LatencyMs: 700 },
        { Id: 'frontier-best', CostUSD: 0.10, Accuracy: 0.96, LatencyMs: 1200 },
        { Id: 'gate-fail', CostUSD: 0.01, Accuracy: 0.99, LatencyMs: 100, GateFailures: 1 },
      ];
      const snapshot = JSON.stringify(candidates);

      const res = ComputeParetoFrontier(candidates);
      expect(JSON.stringify(candidates)).toBe(snapshot);
      expect(res.Frontier.map((p) => p.Candidate.Id)).toEqual(['frontier-cheap', 'frontier-mid', 'frontier-best']);
      expect(res.Dominated.map((p) => p.Candidate.Id)).toEqual(['dominated-1']);
      expect(res.Dominated[0].DominatedByIds).toEqual(['frontier-cheap', 'frontier-mid']);
      expect(res.Excluded.map((p) => p.Candidate.Id)).toEqual(['gate-fail']);
      expect(res.DominanceRelations.some((r) => r.DominatorId === 'frontier-cheap' && r.DominatedId === 'dominated-1')).toBe(true);
    });

    it('handles floating-point rounding ties as co-optimal and supports 3D latency dominance', () => {
      const tied: ParetoCandidate[] = [
        { Id: 'a', CostUSD: 0.1 + 0.2, Accuracy: 0.9, LatencyMs: 200 },
        { Id: 'b', CostUSD: 0.3, Accuracy: 0.9, LatencyMs: 500 },
      ];
      const res2d = ComputeParetoFrontier(tied, { MinimizeLatency: false });
      expect(res2d.Frontier.map((p) => p.Candidate.Id)).toEqual(['a', 'b']);

      const res3d = ComputeParetoFrontier(tied, { MinimizeLatency: true });
      expect(res3d.Frontier.map((p) => p.Candidate.Id)).toEqual(['a']);
      expect(res3d.Dominated.map((p) => p.Candidate.Id)).toEqual(['b']);
    });

    it('produces identical results regardless of input order', () => {
      const a: ParetoCandidate[] = [
        { Id: 'm1', CostUSD: 0.02, Accuracy: 0.8 },
        { Id: 'm2', CostUSD: 0.05, Accuracy: 0.9 },
        { Id: 'm3', CostUSD: 0.06, Accuracy: 0.85 },
      ];
      const b = [...a].reverse();
      expect(ComputeParetoFrontier(a)).toEqual(ComputeParetoFrontier(b));
    });
  });

  describe('EvaluateOracleDisagreement & ComputeJudgeCalibrationMetrics', () => {
    it('flags score deltas and verdict mismatches accurately', () => {
      const agreed = EvaluateOracleDisagreement(0.82, 0.85);
      expect(agreed.hasDisagreement).toBe(false);
      expect(agreed.flaggedForCalibration).toBe(false);
      expect(agreed.delta).toBeCloseTo(0.03, 12);

      const largeDelta = EvaluateOracleDisagreement(0.95, 0.65);
      expect(largeDelta.hasDisagreement).toBe(true);
      expect(largeDelta.flaggedForCalibration).toBe(true);
      expect(largeDelta.delta).toBeCloseTo(0.3, 12);

      const verdictFlip = EvaluateOracleDisagreement(0.49, 0.52);
      expect(verdictFlip.hasDisagreement).toBe(true);
      expect(verdictFlip.flaggedForCalibration).toBe(true);

      const missing = EvaluateOracleDisagreement(0.8, undefined);
      expect(missing.hasDisagreement).toBe(false);
      expect(missing.decisionScore).toBe(0.8);
      expect(missing.llmJudgeScore).toBeUndefined();

      // Explicit verdicts catch mismatches even when scores are identical (e.g., threshold 0.5 vs 0.7)
      const explicitMismatch = EvaluateOracleDisagreement(0.65, 0.65, {
        DecisionPassed: true,
        ReferencePassed: false,
      });
      expect(explicitMismatch.hasDisagreement).toBe(true);
      expect(explicitMismatch.flaggedForCalibration).toBe(true);
      expect(explicitMismatch.delta).toBe(0);
    });

    it('computes confusion matrix, balanced agreement, Cohen kappa, Pearson r, Spearman rho, and MAE', () => {
      const metrics = ComputeJudgeCalibrationMetrics([
        { Id: 'r1', DecisionScore: 0.9, ReferenceScore: 0.85 }, // TP
        { Id: 'r2', DecisionScore: 0.8, ReferenceScore: 0.75 }, // TP
        { Id: 'r3', DecisionScore: 0.2, ReferenceScore: 0.25 }, // TN
        { Id: 'r4', DecisionScore: 0.1, ReferenceScore: 0.20 }, // TN
        { Id: 'r5', DecisionScore: 0.7, ReferenceScore: 0.30 }, // FP + high delta
      ]);

      expect(metrics.SampleCount).toBe(5);
      expect(metrics.Confusion).toEqual({
        TruePositive: 2,
        FalsePositive: 1,
        TrueNegative: 2,
        FalseNegative: 0,
      });
      expect(metrics.AgreementRate).toBeCloseTo(0.8, 12);
      // TPR = 2/2 = 1.0, TNR = 2/3 => balanced = (1 + 2/3)/2 = 5/6
      expect(metrics.BalancedAgreementRate).toBeCloseTo(5 / 6, 12);
      // Po = 0.8; Pe = (3/5)*(2/5) + (2/5)*(3/5) = 0.48; kappa = 0.32 / 0.52
      expect(metrics.CohensKappa).toBeCloseTo(0.32 / 0.52, 10);
      expect(metrics.PearsonR).toBeGreaterThan(0.5);
      expect(metrics.SpearmanRho).toBeGreaterThan(0.5);
      expect(metrics.MeanAbsDelta).toBeCloseTo((0.05 + 0.05 + 0.05 + 0.10 + 0.40) / 5, 12);
      expect(metrics.DisagreementCount).toBe(1);
      expect(metrics.FlaggedCount).toBe(1);
    });

    it('returns null correlations and kappa cleanly for empty or degenerate samples', () => {
      const empty = ComputeJudgeCalibrationMetrics([]);
      expect(empty.SampleCount).toBe(0);
      expect(empty.CohensKappa).toBeNull();
      expect(empty.PearsonR).toBeNull();
      expect(empty.SpearmanRho).toBeNull();

      const singleClass = ComputeJudgeCalibrationMetrics([
        { DecisionScore: 0.9, ReferenceScore: 0.9 },
        { DecisionScore: 0.9, ReferenceScore: 0.9 },
      ]);
      expect(singleClass.CohensKappa).toBeNull();
      expect(singleClass.PearsonR).toBeNull();
      expect(singleClass.SpearmanRho).toBeNull();
      expect(singleClass.AgreementRate).toBe(1);
    });
  });
});
