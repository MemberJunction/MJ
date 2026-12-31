import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  CALIBRATION_SLOPE_RANGE,
  CALIBRATION_COVERAGE_RANGE,
  EvaluationProtocol,
  TrainerContract,
  REQUIRED_LIBRARIES,
  TRAINER_COMPLETED_KEYS,
  TRAINER_FAILED_KEYS,
  TRAINER_REQUEST_KEYS,
  type CalibrationReport,
  type CodeVersion,
  type EvaluationProtocolSpec,
  type MetricWithInterval,
  type PreAuthDownload,
  type TrainerCompleted,
  type TrainerFailed,
  type TrainerRequest,
  type TaskType,
} from '../index';

const complete: CodeVersion = {
  psGitSha: 'c92d4a47f957dcc5054cb5bbd52f4a7b39acb673',
  sidecarVersion: '6.2.0',
  libraryVersions: { python: '3.11.15', numpy: '1.26.4', 'scikit-learn': '1.4.2', xgboost: '2.0.3', lightgbm: '4.3.0' },
  threads: 1,
  seed: 0,
};

describe('CodeVersionGaps (a lineage without library versions or a thread count is refused)', () => {
  it('accepts a complete code version', () => {
    expect(TrainerContract.CodeVersionGaps(complete)).toEqual([]);
  });

  it('names every missing library and a missing thread count', () => {
    const partial: CodeVersion = { ...complete, libraryVersions: { python: '3.11.15', numpy: ' ' }, threads: 0 };
    expect(TrainerContract.CodeVersionGaps(partial)).toEqual([
      'libraryVersions.numpy',
      'libraryVersions.scikit-learn',
      'libraryVersions.xgboost',
      'libraryVersions.lightgbm',
      'threads',
    ]);
  });

  it('requires exactly the libraries the lineage rule names', () => {
    expect([...REQUIRED_LIBRARIES]).toEqual(['python', 'numpy', 'scikit-learn', 'xgboost', 'lightgbm']);
  });
});

const score: MetricWithInterval = { metric: 'log-loss', value: 0.41, interval: { level: 0.95, lower: 0.39, upper: 0.43 }, n: 500 };

/** Every member of the completed result: a dropped or renamed member fails compilation of this literal. */
const completed: TrainerCompleted = {
  status: 'completed',
  trainingRunId: 'R1',
  codeVersion: complete,
  computeSeconds: 3.5,
  innerScores: [{ candidate: 'c1', inner: score, folds: 15, optimistic: true }],
  finalist: 'c1',
  holdoutAccess: { accessedAt: '2026-10-28T03:00:00.000Z', count: 1, finalist: 'c1' },
  holdout: { primary: score, secondary: [] },
  baselines: [{ baseline: { kind: 'dummy', name: 'base-rate' }, role: 'dummy', holdout: score }],
  comparisons: { modelVsDummy: { value: 0.05, ci: [0.02, 0.08], beats: true } },
  gate: { outcome: 'model', branch: 'a:beats-best-simple', shipped: 'c1', shippedRole: 'model', note: null },
  artifacts: [{ candidate: 'c1', bytesBase64: '', sha256: 'ab', featureSchemaHash: 'cd', classOrder: ['false', 'true'] }],
  incumbentDiff: null,
  calibration: null,
  slices: [],
  operatingPoint: null,
  cost: { computeSeconds: 3.5, tokens: 0, usd: 0, budget: { maxComputeSeconds: 600, maxTokens: 0, maxCandidates: 3, hardStop: true }, stoppedByBudget: false },
  importance: [],
  leakageFlags: [],
  predictionIntervalCoverage: [],
  residualDiagnostics: null,
  forecast: null,
  innerSplitContrast: null,
};

const failed: TrainerFailed = { status: 'failed', trainingRunId: 'R1', stage: 'inner-cv', message: 'fold 3 has one class', computeSeconds: 1.2 };

const download: PreAuthDownload = {
  fileId: 'F1', url: 'file:///tmp/m.json', issuedAt: '2026-10-28T03:00:00.000Z', driverLifetimeSeconds: null, expiresAt: null, sha256: 'ab',
};

const protocol: EvaluationProtocolSpec = {
  id: 'P1', lineageRootId: 'P1', version: 1, name: 'Renewal grading',
  holdout: { kind: 'date-carved', dateColumn: 'OrderDate', cutoff: '2024-01-01', holdoutEnd: null, newEntityReport: null },
  innerValidation: { kind: 'repeated-stratified-kfold', folds: 5, repeats: 3 },
  seed: 0, holdoutAccessBudget: 1,
  primaryScore: { family: 'binary', metric: 'log-loss' },
  secondaryMetrics: ['auc'],
  baselines: [{ kind: 'dummy', name: 'base-rate' }],
  calibration: { kind: 'platt', fitOn: 'disjoint-calibration-fold' },
  resampling: { kind: 'none' },
  intervals: { level: 0.95, method: 'bootstrap', resamples: 1000, pairedTest: 'paired-bootstrap' },
  promotion: { comparators: [], incumbent: 'none', margin: EvaluationProtocol.ToNonNegative(0), lowerBoundLevel: 0.95, pairedOn: 'same-holdout-rows', decisionTable: 'Q13+Q14+Q15', ...EvaluationProtocol.DefaultPromotionAdditions(EvaluationProtocol.ToNonNegative(0)) },
  allowedOutcomes: ['model', 'keep-simple-baseline', 'no-signal'],
  leakageAudit: { singleFeatureHeldOutAucMax: 0.9, timeShiftedLabelTest: true, dropColumnTest: true, importanceAggregation: 'per-source-column', highCardinalityIdCheck: true },
  exclusions: { denyFields: [], denySources: [] },
  slices: { outOfTime: false, subgroups: [] },
  predictionIntervals: null, residualDiagnostics: null, retrainTriggers: [],
  search: { kind: 'random', candidates: 1 },
  budgets: { maxComputeSeconds: 60, maxTokens: 0, maxCandidates: 1, hardStop: true },
  minMinorityClassRows: 20, guardFieldsEditableBy: 'non-agent',
  authoredBy: { kind: 'human', userId: 'U1' },
};

/** Every member of the request. */
const request: TrainerRequest = {
  trainingRunId: 'R1',
  snapshot: { id: 'S1', contentHash: 'h', featureSchemaHash: 'f', matrix: download, rowManifest: download },
  incumbent: null,
  protocol,
  task: { kind: 'binary', classOrder: ['false', 'true'], adverseIndex: 1 },
  candidates: [{ name: 'c1', algorithmId: 'A1', driverKey: 'lightgbm', hyperparameters: { num_leaves: 31 } }],
  seed: 0,
  threads: 1,
  timeoutSeconds: 600,
  maxRetries: 0,
};

function sortedKeys(o: object): string[] {
  return Object.keys(o).sort();
}

describe('trainer contract member lists', () => {
  it('lists the 23 members of the completed result, baselines among them', () => {
    expect(TRAINER_COMPLETED_KEYS).toHaveLength(23);
    expect(sortedKeys(completed)).toEqual([...TRAINER_COMPLETED_KEYS].sort());
    expect(completed.baselines[0].role).toBe('dummy');
  });

  it('lists the 5 members of the failed result', () => {
    expect(TRAINER_FAILED_KEYS).toHaveLength(5);
    expect(sortedKeys(failed)).toEqual([...TRAINER_FAILED_KEYS].sort());
  });

  it('lists the 10 members of the request', () => {
    expect(TRAINER_REQUEST_KEYS).toHaveLength(10);
    expect(sortedKeys(request)).toEqual([...TRAINER_REQUEST_KEYS].sort());
  });
});

describe('TrainerContract.CalibrationHidesFamily', () => {
  const report = (slope: number): CalibrationReport => ({ method: 'platt', intercept: 0, slope, reliability: [] });
  const binary: TaskType = { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 1 };
  const multiclass: TaskType = { kind: 'multiclass', classOrder: ['a', 'b', 'c'], adverseIndices: [2] };
  const notCalibrated: readonly TaskType[] = [
    { kind: 'continuous' }, { kind: 'count' }, { kind: 'non-negative', tweediePower: 1.5 }, { kind: 'forecast', valueKind: 'continuous' },
  ];
  it('holds P10–P90 bands only when the 95% Wilson interval misses the accepted range or evidence is missing', () => {
    for (const quantiles of [[0.1, 0.5, 0.9], [0.05, 0.5, 0.95]]) {
      const task: TaskType = { kind: 'quantile', quantiles };
      const raw: CalibrationReport = { ...report(0), method: 'not-applicable' };
      expect(TrainerContract.CalibrationHidesFamily(null, task)).toBe(true);
      expect(TrainerContract.CalibrationHidesFamily(raw, task)).toBe(true);
      for (const p10P90Coverage of [null, NaN, -0.1, 1.1, 0.60, 0.72, 1]) {
        expect(TrainerContract.CalibrationHidesFamily({ ...raw, p10P90Coverage }, task, 100)).toBe(true);
      }
      for (const p10P90Coverage of [0.73, 0.79, 0.8, 0.85, 0.95, 0.96, 0.99]) {
        expect(TrainerContract.CalibrationHidesFamily({ ...raw, method: 'cqr', p10P90Coverage }, task, 100)).toBe(false);
      }
      expect(TrainerContract.CalibrationHidesFamily({ ...raw, p10P90Coverage: 0.73 }, task, 1000)).toBe(true);
      expect(TrainerContract.CalibrationHidesFamily({ ...raw, p10P90Coverage: 0.99 }, task, 1000)).toBe(true);
      expect(TrainerContract.CalibrationHidesFamily({ ...raw, p10P90Coverage: 0.8 }, task, 0)).toBe(true);
    }
    expect(TrainerContract.CalibrationHidesFamily(null, { kind: 'quantile', quantiles: [0.25, 0.75] })).toBe(false);
  });
  it('offers a family with slope inside 0.8–1.2 and hides one outside or undefined', () => {
    expect(TrainerContract.CalibrationHidesFamily(report(0.95), binary)).toBe(false);
    expect(TrainerContract.CalibrationHidesFamily(report(0.7998), binary)).toBe(true);
    expect(TrainerContract.CalibrationHidesFamily(report(1.25), binary)).toBe(true);
    expect(TrainerContract.CalibrationHidesFamily(report(Number.NaN), binary)).toBe(true);
    expect(TrainerContract.CalibrationHidesFamily(report(0.5), multiclass)).toBe(true);
  });

  it('hides a probability task (binary, multiclass) with no report: its slope could not be measured', () => {
    expect(TrainerContract.CalibrationHidesFamily(null, binary)).toBe(true);
    expect(TrainerContract.CalibrationHidesFamily(null, multiclass)).toBe(true);
  });

  it('never hides a task the trainer does not calibrate, with or without a report', () => {
    for (const task of notCalibrated) {
      expect(TrainerContract.CalibrationHidesFamily(null, task)).toBe(false);
      expect(TrainerContract.CalibrationHidesFamily(report(0.5), task)).toBe(false);
    }
  });

  it('keeps both range ends offered', () => {
    expect(TrainerContract.CalibrationHidesFamily(report(0.8), binary)).toBe(false);
    expect(TrainerContract.CalibrationHidesFamily(report(1.2), binary)).toBe(false);
    expect(TrainerContract.CalibrationHidesFamily(report(Number.POSITIVE_INFINITY), binary)).toBe(true);
  });

  it("declares the same slope and coverage ranges as the sidecar's calibration module", () => {
    const calibrationPy = path.resolve(
      path.dirname(fileURLToPath(import.meta.url)),
      '../../../Sidecar/src/python/app/calibration.py',
    );
    const source = readFileSync(calibrationPy, 'utf8');
    const match = /^SLOPE_RANGE = \(([0-9.]+), ([0-9.]+)\)$/m.exec(source);
    expect(match).not.toBeNull();
    expect([Number(match?.[1]), Number(match?.[2])]).toEqual([...CALIBRATION_SLOPE_RANGE]);
    const coverage = /^COVERAGE_RANGE = \(([0-9.]+), ([0-9.]+)\)$/m.exec(source);
    expect([Number(coverage?.[1]), Number(coverage?.[2])]).toEqual([...CALIBRATION_COVERAGE_RANGE]);
  });
});

describe('TrainerContract.ToStoredTrainerResult (artifact bytes are never stored in ValidationResults)', () => {
  const art = (candidate: string) => ({ candidate, bytesBase64: 'AAAA', sha256: 'a'.repeat(64), featureSchemaHash: 'f'.repeat(64), classOrder: null });
  const result = { status: 'completed', finalist: 'xgb', artifacts: [art('xgb'), art('glm')] };
  it('replaces each artifact by its stored file reference', () => {
    const stored = TrainerContract.ToStoredTrainerResult(result, new Map([['xgb', 'F1'], ['glm', 'F2']]));
    expect(stored.artifacts).toEqual([
      { candidate: 'xgb', sha256: 'a'.repeat(64), featureSchemaHash: 'f'.repeat(64), classOrder: null, fileId: 'F1' },
      { candidate: 'glm', sha256: 'a'.repeat(64), featureSchemaHash: 'f'.repeat(64), classOrder: null, fileId: 'F2' },
    ]);
    expect(JSON.stringify(stored)).not.toContain('bytesBase64');
  });
  it('refuses an artifact that was not stored', () => {
    expect(() => TrainerContract.ToStoredTrainerResult(result, new Map([['xgb', 'F1']]))).toThrow("artifact 'glm' has no stored file");
  });
});

describe('TrainerContract.FeatureImportanceOf (held-out permutation importance as stored shares per source column)', () => {
  const column = (sourceColumn: string, value: number) => ({
    sourceColumn, permutationImportance: { metric: 'log-loss' as const, value, interval: { lower: value, upper: value, level: 0.95 }, n: 100 },
  });
  it('stores each source column as its share of the positive loss increase, a decrease counting as zero', () => {
    expect(TrainerContract.FeatureImportanceOf([column('AutoRenew', 0.375), column('EventsAttended', 0.125), column('IncomeK', -0.02)])).toEqual({ AutoRenew: 0.75, EventsAttended: 0.25, IncomeK: 0 });
    expect(TrainerContract.ImportanceKindOf([column('AutoRenew', 0.3)])).toBe('held_out_permutation');
  });
  it('stores every share as 0 when no column increases the loss, and an empty map when nothing was measured', () => {
    expect(TrainerContract.FeatureImportanceOf([column('A', 0), column('B', -0.1)])).toEqual({ A: 0, B: 0 });
    expect(TrainerContract.FeatureImportanceOf([])).toEqual({});
    expect(TrainerContract.ImportanceKindOf([])).toBe('none');
  });
});
