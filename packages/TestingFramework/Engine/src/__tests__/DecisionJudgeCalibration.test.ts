import { describe, it, expect } from 'vitest';
import type { MJTestRunEntity } from '@memberjunction/core-entities';
import {
  CalibrateDecisionJudgeAgainstReference,
  EvaluateTestRunOracleDisagreement,
  ExtractOracleEntry,
  ExtractOracleScore,
  FlagOracleDisagreementForCalibration,
} from '../oracles/DecisionJudgeCalibration';

describe('DecisionJudgeCalibration', () => {
  it('extracts finite oracle scores case-insensitively', () => {
    const results = [
      { oracleType: 'Decision-Judge', passed: true, score: 0.88, message: 'ok' },
      { oracleType: 'llm-judge', passed: false, score: Number.NaN, message: 'bad' },
    ];
    expect(ExtractOracleScore(results, 'decision-judge')).toBe(0.88);
    expect(ExtractOracleScore(results, 'llm-judge')).toBeUndefined();
    expect(ExtractOracleScore(results, 'missing')).toBeUndefined();
  });

  it('evaluates disagreement payloads only when both judges ran', () => {
    expect(
      EvaluateTestRunOracleDisagreement([{ oracleType: 'decision-judge', passed: true, score: 0.9, message: '' }])
    ).toBeUndefined();

    const payload = EvaluateTestRunOracleDisagreement([
      { oracleType: 'decision-judge', passed: true, score: 0.9, message: '' },
      { oracleType: 'llm-judge', passed: false, score: 0.4, message: '' },
    ]);
    expect(payload).toBeDefined();
    expect(payload?.hasDisagreement).toBe(true);
    expect(payload?.flaggedForCalibration).toBe(true);
    expect(payload?.delta).toBeCloseTo(0.5, 12);
  });

  it('calibrates DecisionJudge preferring human rubric scores over llm-judge fallback', () => {
    const metrics = CalibrateDecisionJudgeAgainstReference([
      {
        Id: 's1',
        OracleResults: [
          { oracleType: 'decision-judge', passed: true, score: 0.85, message: '' },
          { oracleType: 'llm-judge', passed: false, score: 0.2, message: '' },
        ],
        HumanReferenceScore: 0.9, // overrides llm-judge disagreement!
      },
      {
        Id: 's2',
        OracleResults: [
          { oracleType: 'decision-judge', passed: false, score: 0.2, message: '' },
          { oracleType: 'llm-judge', passed: false, score: 0.15, message: '' },
        ],
      },
      {
        Id: 's3',
        OracleResults: [
          { oracleType: 'decision-judge', passed: true, score: 0.7, message: '' },
          { oracleType: 'llm-judge', passed: false, score: 0.3, message: '' },
        ],
      },
    ]);

    expect(metrics.SampleCount).toBe(3);
    expect(metrics.Confusion).toEqual({
      TruePositive: 1,
      FalsePositive: 1,
      TrueNegative: 1,
      FalseNegative: 0,
    });
    expect(metrics.DisagreementCount).toBe(1);
    expect(metrics.FlaggedCount).toBe(1);
  });

  it('flags MJTestRunEntity.ConfigurationObject.oracleDisagreement without clobbering sibling fields', () => {
    const mockRun = {
      ConfigurationObject: {
        schemaVersion: 1,
        trial: { index: 2, total: 5, parentTrialGroupId: 'grp-1', seed: 77 },
      },
    } as unknown as MJTestRunEntity;

    const payload = FlagOracleDisagreementForCalibration(mockRun, [
      { oracleType: 'decision-judge', passed: true, score: 0.81, message: '' },
      { oracleType: 'llm-judge', passed: true, score: 0.80, message: '' },
    ]);

    expect(payload?.hasDisagreement).toBe(false);
    expect(mockRun.ConfigurationObject?.trial?.parentTrialGroupId).toBe('grp-1');
    expect(mockRun.ConfigurationObject?.oracleDisagreement?.delta).toBeCloseTo(0.01, 12);
  });

  it('excludes evaluationFailed judge errors and honors each oracle passed verdict (PR-6)', () => {
    const failedResults = [
      { oracleType: 'decision-judge', passed: false, score: 0, message: 'timeout', evaluationFailed: true },
      { oracleType: 'llm-judge', passed: true, score: 0.9, message: 'ok' },
    ];
    expect(ExtractOracleScore(failedResults, 'decision-judge')).toBeUndefined();
    expect(EvaluateTestRunOracleDisagreement(failedResults)).toBeUndefined();

    const bothFailed = [
      { oracleType: 'decision-judge', passed: false, score: 0, message: 'timeout', evaluationFailed: true },
      { oracleType: 'llm-judge', passed: false, score: 0, message: 'missing model', evaluationFailed: true },
    ];
    expect(
      CalibrateDecisionJudgeAgainstReference([{ Id: 'err-pair', OracleResults: bothFailed }]).SampleCount
    ).toBe(0);

    // Same score (0.65) but differing verdicts (DecisionJudge threshold 0.5 -> true, LLMJudge 0.7 -> false)
    const verdictMismatch = [
      { oracleType: 'decision-judge', passed: true, score: 0.65, message: 'pass at 0.5' },
      { oracleType: 'llm-judge', passed: false, score: 0.65, message: 'fail at 0.7' },
    ];
    const disagreement = EvaluateTestRunOracleDisagreement(verdictMismatch);
    expect(disagreement?.hasDisagreement).toBe(true);
    expect(disagreement?.flaggedForCalibration).toBe(true);

    const metrics = CalibrateDecisionJudgeAgainstReference([{ Id: 'vm', OracleResults: verdictMismatch }]);
    expect(metrics.Confusion).toEqual({
      TruePositive: 0,
      FalsePositive: 1,
      TrueNegative: 0,
      FalseNegative: 0,
    });
    expect(metrics.DisagreementCount).toBe(1);
  });

  it('pairs multi-turn judge results in turn order, persists worst pair, and skips failed slots safely (PR-4)', () => {
    const multiTurn = [
      // Turn 1: strong agreement
      { oracleType: 'decision-judge', passed: true, score: 0.9, message: 'Turn 1: ok' },
      { oracleType: 'llm-judge', passed: true, score: 0.9, message: 'Turn 1: ok' },
      // Turn 2: severe disagreement
      { oracleType: 'decision-judge', passed: true, score: 0.95, message: 'Turn 2: pass' },
      { oracleType: 'llm-judge', passed: false, score: 0.05, message: 'Turn 2: fail' },
    ];

    const payload = EvaluateTestRunOracleDisagreement(multiTurn);
    expect(payload?.hasDisagreement).toBe(true);
    expect(payload?.flaggedForCalibration).toBe(true);
    expect(payload?.decisionScore).toBe(0.95);
    expect(payload?.llmJudgeScore).toBe(0.05);
    expect(payload?.delta).toBeCloseTo(0.9, 12);

    const metrics = CalibrateDecisionJudgeAgainstReference([{ Id: 'mt-1', OracleResults: multiTurn }]);
    expect(metrics.SampleCount).toBe(2);
    expect(metrics.DisagreementCount).toBe(1);
    expect(metrics.FlaggedCount).toBe(1);

    // Verdict mismatch beats a larger delta with matching verdicts
    const mismatchWins = [
      { oracleType: 'decision-judge', passed: true, score: 0.95, message: 'Turn 1: pass' },
      { oracleType: 'llm-judge', passed: true, score: 0.6, message: 'Turn 1: pass (delta 0.35)' },
      { oracleType: 'decision-judge', passed: true, score: 0.51, message: 'Turn 2: pass' },
      { oracleType: 'llm-judge', passed: false, score: 0.49, message: 'Turn 2: fail (delta 0.02)' },
    ];
    const worstMismatch = EvaluateTestRunOracleDisagreement(mismatchWins);
    expect(worstMismatch?.hasDisagreement).toBe(true);
    expect(worstMismatch?.flaggedForCalibration).toBe(true);
    expect(worstMismatch?.decisionScore).toBe(0.51);
    expect(worstMismatch?.llmJudgeScore).toBe(0.49);

    // Failed Turn 1 decision-judge skips slot 0 without mispairing Turn 2 decision-judge with Turn 1 llm-judge
    const failedTurn1 = [
      { oracleType: 'decision-judge', passed: false, score: 0, message: 'Turn 1: outage', evaluationFailed: true },
      { oracleType: 'llm-judge', passed: true, score: 0.9, message: 'Turn 1: ok' },
      { oracleType: 'decision-judge', passed: true, score: 0.8, message: 'Turn 2: pass' },
      { oracleType: 'llm-judge', passed: false, score: 0.2, message: 'Turn 2: fail' },
    ];
    expect(ExtractOracleEntry(failedTurn1, 'decision-judge')?.score).toBe(0.8);
    const alignedPayload = EvaluateTestRunOracleDisagreement(failedTurn1);
    expect(alignedPayload?.decisionScore).toBe(0.8);
    expect(alignedPayload?.llmJudgeScore).toBe(0.2);
    expect(alignedPayload?.delta).toBeCloseTo(0.6, 12);
    expect(CalibrateDecisionJudgeAgainstReference([{ Id: 'mt-fail', OracleResults: failedTurn1 }]).SampleCount).toBe(1);
  });
});
