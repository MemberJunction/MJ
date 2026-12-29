import { describe, it, expect } from 'vitest';
import { TaskTypeRules, type TaskType } from '../task-type';
import { JsonParse, type JsonValue } from '../json-value';

function parsed(text: string): JsonValue {
  const r = JsonParse.ParseJsonText(text, 'TaskType');
  if (!r.Ok) throw new Error(r.Errors.join('; '));
  return r.Value;
}

describe('ParseTaskType', () => {
  it('treats a strictly ascending quantile grid as numeric, with no adverse class', () => {
    for (const quantiles of [[0.1, 0.25, 0.5, 0.75, 0.9], [0.25, 0.75]]) {
      const task = { kind: 'quantile' as const, quantiles };
      expect(TaskTypeRules.ParseTaskType(task)).toEqual({ Ok: true, Value: task });
      expect(TaskTypeRules.LegacyProblemTypeForTask(task)).toBe('regression');
      expect(TaskTypeRules.ScoreSemantics(task)).toEqual({ ScoreRefersTo: null, AdverseDirection: 'not-applicable' });
    }
  });

  it('refuses missing, nonnumeric, nonfinite, unordered, repeated and out-of-range levels', () => {
    const grids: JsonValue[] = [null, '', [], [0.5], [0, 0.9], [0.1, 1], [0.5, 0.5], [0.5, 0.1], [0.1, '0.5'], [0.1, NaN], [0.1, Infinity]];
    expect(TaskTypeRules.ParseTaskType({ kind: 'quantile' }).Ok).toBe(false);
    for (const quantiles of grids) expect(TaskTypeRules.ParseTaskType({ kind: 'quantile', quantiles }).Ok).toBe(false);
  });

  it('parses a binary task with its class order and adverse index', () => {
    const r = TaskTypeRules.ParseTaskType(parsed('{"kind":"binary","classOrder":["0","1"],"adverseIndex":0}'));
    expect(r).toEqual({ Ok: true, Value: { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 } });
  });
  it('refuses a binary task with one class label or a bad adverse index', () => {
    const r = TaskTypeRules.ParseTaskType(parsed('{"kind":"binary","classOrder":["1"],"adverseIndex":2}'));
    expect(r.Ok).toBe(false);
    if (!r.Ok) {
      expect(r.Errors).toContain('binary classOrder must list exactly two class labels, in artifact order');
      expect(r.Errors).toContain('binary adverseIndex must be 0 or 1');
    }
  });
  it('refuses a multiclass task with fewer than three classes or an adverse index out of range', () => {
    const fewClasses = TaskTypeRules.ParseTaskType(parsed('{"kind":"multiclass","classOrder":["a","b"],"adverseIndices":[0]}'));
    expect(fewClasses.Ok === false ? fewClasses.Errors : []).toContain('multiclass classOrder must list at least three class labels (two classes is a binary task)');
    const badIndex = TaskTypeRules.ParseTaskType(parsed('{"kind":"multiclass","classOrder":["a","b","c"],"adverseIndices":[5]}'));
    expect(badIndex.Ok === false ? badIndex.Errors : []).toContain('multiclass adverseIndices must index classOrder (0..2)');
  });
  it('parses count, continuous, non-negative and forecast kinds', () => {
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"count"}'))).toEqual({ Ok: true, Value: { kind: 'count' } });
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"continuous"}'))).toEqual({ Ok: true, Value: { kind: 'continuous' } });
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"non-negative","tweediePower":1.5}'))).toEqual({ Ok: true, Value: { kind: 'non-negative', tweediePower: 1.5 } });
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"forecast","valueKind":"count"}'))).toEqual({ Ok: true, Value: { kind: 'forecast', valueKind: 'count' } });
  });
  it('refuses a Tweedie power outside (1, 2) and an unknown kind', () => {
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"non-negative","tweediePower":2}')).Ok).toBe(false);
    expect(TaskTypeRules.ParseTaskType(parsed('{"kind":"classification"}')).Ok).toBe(false);
  });
});

describe('ScoreSemantics', () => {
  it('derives the scored class and the adverse direction from the binary class order', () => {
    const renewal: TaskType = { kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 };
    expect(TaskTypeRules.ScoreSemantics(renewal)).toEqual({ ScoreRefersTo: '1', AdverseDirection: 'lower-score-is-adverse' });
    const churn: TaskType = { kind: 'binary', classOrder: ['stayed', 'churned'], adverseIndex: 1 };
    expect(TaskTypeRules.ScoreSemantics(churn)).toEqual({ ScoreRefersTo: 'churned', AdverseDirection: 'higher-score-is-adverse' });
  });
  it('has no scored class for multiclass and numeric tasks', () => {
    expect(TaskTypeRules.ScoreSemantics({ kind: 'count' })).toEqual({ ScoreRefersTo: null, AdverseDirection: 'not-applicable' });
  });
});

describe('LegacyProblemTypeForTask', () => {
  it('maps classification kinds to classification and every other kind to regression', () => {
    expect(TaskTypeRules.LegacyProblemTypeForTask({ kind: 'binary', classOrder: ['0', '1'], adverseIndex: 0 })).toBe('classification');
    expect(TaskTypeRules.LegacyProblemTypeForTask({ kind: 'multiclass', classOrder: ['a', 'b', 'c'], adverseIndices: [2] })).toBe('classification');
    expect(TaskTypeRules.LegacyProblemTypeForTask({ kind: 'non-negative', tweediePower: 1.5 })).toBe('regression');
  });
});

describe('TaskTypeRules.ClassLabel', () => {
  it('reads a cell as a class label: bits as 1/0, finite numbers as text, dates as their UTC day, text trimmed', () => {
    expect([true, false, 1, 0.5, ' A ', '', null, undefined, Number.NaN].map((v) => TaskTypeRules.ClassLabel(v))).toEqual(['1', '0', '1', '0.5', 'A', null, null, null, null]);
    expect(TaskTypeRules.ClassLabel(new Date('2024-03-05T10:00:00Z'))).toBe('2024-03-05');
  });
});
