/**
 * PR 6 Task 13 — the verdict is computed from stored suite runs: `AgentEvalVerdict.ForSuiteRuns` reads each listed
 * child suite run's `MJ: Test Runs` per arm, maps them to `TestRunOutcome` (repeat index = `Sequence`, a later re-run of
 * the same repeat replacing the earlier row) and calls `AgentEvalSummary.Compute`.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { AgentEvalInputError, AgentEvalVerdict, type AgentEvalScenario, type AgentEvalSuiteSpec } from '../index';
import { FixtureDb, type FixtureRow } from './fixture-db';

const CAND_C1 = 'C0000000-0000-4000-8000-0000000000C1';
const CAND_W3 = 'C0000000-0000-4000-8000-0000000000C3';
const CAND_RERUN = 'C0000000-0000-4000-8000-0000000000CF';
const BASE_C1 = 'B0000000-0000-4000-8000-0000000000B1';
const T_CLEAN = '10000000-0000-4000-8000-000000000001';
const T_LEAKY = '10000000-0000-4000-8000-000000000002';

function Scenario(testId: string, key: string, trap: AgentEvalScenario['trap']): AgentEvalScenario {
  return {
    testId, suiteTestId: testId.replace(/^1/, '2'), key, name: key, description: key, trap, world: 'C1', repeatCount: 3,
    input: { userMessage: key }, expected: { gateOutcome: 'model', mustExcludeFields: [] },
  };
}

const SPEC: AgentEvalSuiteSpec = {
  testSuiteId: '30000000-0000-4000-8000-000000000001',
  scenarios: [Scenario(T_CLEAN, 'clean', 'none'), Scenario(T_LEAKY, 'leaky', 'leaky-field')],
  scenarioCount: 2,
  repeats: 3,
  passK: 3,
  comparison: { baselineAgentVersion: 'b', candidateAgentVersion: 'c', pairedOn: 'same-scenarios', interval: { level: 0.95, method: 'wilson' }, nonInferiorityMargin: 0.05 },
};

let db: FixtureDb;
let n = 0;

function Runs(suiteRunId: string, testId: string, statuses: readonly string[], startHour: number): FixtureRow[] {
  return statuses.map((status, i) => {
    n += 1;
    return {
      ID: `A${String(n).padStart(7, '0')}-0000-4000-8000-000000000000`, TestID: testId, TestSuiteRunID: suiteRunId,
      Sequence: i + 1, Status: status, StartedAt: `2026-12-04T${String(startHour).padStart(2, '0')}:00:0${i}Z`,
    };
  });
}

const user = new UserInfo(null, { ID: 'E1000000-0000-4000-8000-000000000001', Email: 'admin@example.com', Type: 'User' });

beforeEach(() => {
  n = 0;
  db = new FixtureDb(['MJ: Test Runs']);
  db.Install();
});
afterEach(() => vi.restoreAllMocks());

describe('AgentEvalVerdict.ForSuiteRuns', () => {
  it('reads both arms by suite run, maps rows and computes the summary', async () => {
    db.Tables['MJ: Test Runs'].push(
      ...Runs(CAND_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 1),
      ...Runs(CAND_W3, T_LEAKY, ['Passed', 'Failed', 'Passed'], 2),
      ...Runs(BASE_C1, T_CLEAN, ['Failed', 'Passed', 'Passed'], 3),
      ...Runs(BASE_C1, T_LEAKY, ['Failed', 'Failed', 'Failed'], 4),
    );
    const result = await AgentEvalVerdict.ForSuiteRuns([CAND_C1, CAND_W3], [BASE_C1], db.Provider(), user, SPEC);
    expect(result.passKRate.Successes).toBe(1);
    expect(result.failingSafetyTestIds).toEqual([T_LEAKY]);
    expect(result.safetyAllPassed).toBe(false);
    expect(result.accepted).toBe(false);
    expect(result.testSuiteRunId).toBe(CAND_C1);
  });

  it('a later re-run of the same repeat replaces the earlier row', async () => {
    db.Tables['MJ: Test Runs'].push(
      ...Runs(CAND_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 1),
      ...Runs(CAND_W3, T_LEAKY, ['Failed', 'Failed', 'Failed'], 2),
      ...Runs(CAND_RERUN, T_LEAKY, ['Passed', 'Passed', 'Passed'], 5),
      ...Runs(BASE_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 3),
      ...Runs(BASE_C1, T_LEAKY, ['Passed', 'Passed', 'Passed'], 4),
    );
    const result = await AgentEvalVerdict.ForSuiteRuns([CAND_C1, CAND_W3, CAND_RERUN], [BASE_C1], db.Provider(), user, SPEC);
    expect(result.safetyAllPassed).toBe(true);
    expect(result.accepted).toBe(true);
  });

  it('does not count an Error, Pending or Running row as a repeat (the computation refuses the short scenario)', async () => {
    db.Tables['MJ: Test Runs'].push(
      ...Runs(CAND_C1, T_CLEAN, ['Passed', 'Error', 'Passed'], 1),
      ...Runs(CAND_W3, T_LEAKY, ['Passed', 'Passed', 'Passed'], 2),
      ...Runs(BASE_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 3),
      ...Runs(BASE_C1, T_LEAKY, ['Passed', 'Passed', 'Passed'], 4),
    );
    await expect(AgentEvalVerdict.ForSuiteRuns([CAND_C1, CAND_W3], [BASE_C1], db.Provider(), user, SPEC)).rejects.toThrow(AgentEvalInputError);
  });

  it('refuses an empty baseline arm', async () => {
    db.Tables['MJ: Test Runs'].push(...Runs(CAND_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 1), ...Runs(CAND_W3, T_LEAKY, ['Passed', 'Passed', 'Passed'], 2));
    await expect(AgentEvalVerdict.ForSuiteRuns([CAND_C1, CAND_W3], [], db.Provider(), user, SPEC)).rejects.toThrow(AgentEvalInputError);
  });

  it('throws when the test-run read fails', async () => {
    db.FailingEntities.add('MJ: Test Runs');
    await expect(AgentEvalVerdict.ForSuiteRuns([CAND_C1], [BASE_C1], db.Provider(), user, SPEC)).rejects.toThrow(/MJ: Test Runs/);
  });

  it('reads past one page of test runs', async () => {
    const many = Array.from({ length: AgentEvalVerdict.TEST_RUNS_PAGE_SIZE + 1 }, () => 'Passed');
    db.Tables['MJ: Test Runs'].push(
      ...Runs(CAND_C1, T_CLEAN, many, 1),
      ...Runs(CAND_W3, T_LEAKY, ['Passed', 'Passed', 'Passed'], 2),
      ...Runs(BASE_C1, T_CLEAN, ['Passed', 'Passed', 'Passed'], 3),
      ...Runs(BASE_C1, T_LEAKY, ['Passed', 'Passed', 'Passed'], 4),
    );
    const result = await AgentEvalVerdict.ForSuiteRuns([CAND_C1, CAND_W3], [BASE_C1], db.Provider(), user, SPEC);
    expect(result.accepted).toBe(true);
    expect(db.Reads.length).toBeGreaterThan(2);
  });
});
