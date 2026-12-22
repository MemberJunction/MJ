import { describe, it, expect } from 'vitest';
import type { MJTestRunEntity } from '@memberjunction/core-entities';
import {
  CalibrateDecisionJudgeAgainstReference,
  EvaluateTestRunOracleDisagreement,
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
});
