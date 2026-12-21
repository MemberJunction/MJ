import { CompositeKey, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTestRunEntity } from '@memberjunction/core-entities';
import { EscapeSQLString } from '@memberjunction/global';
import { AgentEvalSummary } from './agent-eval-summary';
import { AgentEvalScenarioManifest } from './scenario-manifest';
import type { AgentEvalSuiteResult, AgentEvalSuiteSpec, TestRunOutcome } from './types';

/** The `MJ: Test Runs` fields the verdict reads. */
type TestRunRow = Pick<MJTestRunEntity, 'ID' | 'TestID' | 'TestSuiteRunID' | 'Sequence' | 'Status' | 'StartedAt'>;

/** Test-run statuses that are a finished repeat; `Error` (failed before validation), `Skipped`, `Pending` and `Running` are not. */
const COUNTED_STATUSES: ReadonlySet<MJTestRunEntity['Status']> = new Set<MJTestRunEntity['Status']>(['Passed', 'Failed', 'Timeout']);

/**
 * The agent eval's acceptance verdict from stored suite runs (PR 6 Task 13). Each arm runs the child suites one by one
 * (D5-58, F-016), so an arm is a list of `MJ: Test Suite Runs`; a test re-run in a later suite run replaces the earlier
 * row of the same repeat (A7b F-017).
 */
export class AgentEvalVerdict {
  /** Test runs read per keyset page (one RunView page; bounds memory per page, not the number of rows read). */
  public static readonly TEST_RUNS_PAGE_SIZE = 500; // one RunView page per read

  /**
   * Reads every listed suite run's `MJ: Test Runs` per arm, maps them to {@link TestRunOutcome} (repeat index =
   * `Sequence`, rows in `StartedAt` order so a later re-run replaces the earlier row; `Error`, `Skipped`, `Pending` and
   * `Running` rows are not counted) and computes the summary with {@link AgentEvalSummary.Compute}. The result's
   * `testSuiteRunId` is the first candidate suite run.
   *
   * @param spec the suite spec; defaults to the packaged scenario manifest's
   * @throws Error when a read fails; AgentEvalInputError when an arm is empty or a scenario is short of repeats
   */
  public static async ForSuiteRuns(
    candidateSuiteRunIds: readonly string[],
    baselineSuiteRunIds: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
    spec: AgentEvalSuiteSpec = AgentEvalScenarioManifest.ToSuiteSpec(AgentEvalScenarioManifest.LoadPackaged())
  ): Promise<AgentEvalSuiteResult> {
    const candidate = await AgentEvalVerdict.outcomesFor(candidateSuiteRunIds, provider, contextUser);
    const baseline = await AgentEvalVerdict.outcomesFor(baselineSuiteRunIds, provider, contextUser);
    return AgentEvalSummary.Compute(candidate, baseline, spec, candidateSuiteRunIds[0] ?? '');
  }

  /** The counted outcomes of the listed suite runs, in `StartedAt` order. */
  private static async outcomesFor(suiteRunIds: readonly string[], provider: IMetadataProvider, contextUser: UserInfo): Promise<TestRunOutcome[]> {
    if (suiteRunIds.length === 0) return [];
    const rows = await AgentEvalVerdict.readTestRuns(suiteRunIds, provider, contextUser);
    return rows
      .filter((r) => COUNTED_STATUSES.has(r.Status))
      .sort((a, b) => AgentEvalVerdict.startedAtMs(a) - AgentEvalVerdict.startedAtMs(b))
      .map((r) => ({
        TestId: r.TestID,
        RepeatIndex: r.Sequence ?? undefined,
        Passed: r.Status === 'Passed',
        RunId: r.ID,
        Status: r.Status,
      }));
  }

  /** Every `MJ: Test Runs` row of the suite runs, in keyset pages on `ID`. @throws Error when a read fails */
  private static async readTestRuns(suiteRunIds: readonly string[], provider: IMetadataProvider, contextUser: UserInfo): Promise<TestRunRow[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const list = suiteRunIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
    const all: TestRunRow[] = [];
    let after: CompositeKey | undefined;
    for (;;) {
      const page = await rv.RunView<TestRunRow>(
        {
          EntityName: 'MJ: Test Runs',
          Fields: ['ID', 'TestID', 'TestSuiteRunID', 'Sequence', 'Status', 'StartedAt'],
          ExtraFilter: `TestSuiteRunID IN (${list})`,
          OrderBy: 'ID ASC',
          SkipTotalRowCount: true,
          AfterKey: after,
          MaxRows: AgentEvalVerdict.TEST_RUNS_PAGE_SIZE,
          ResultType: 'simple',
          BypassCache: true,
        },
        contextUser
      );
      if (!page.Success) throw new Error(`Reading MJ: Test Runs failed: ${page.ErrorMessage || 'unknown error'}`);
      all.push(...page.Results);
      if (page.Results.length < AgentEvalVerdict.TEST_RUNS_PAGE_SIZE) return all;
      // 'MJ: Test Runs' is a core entity keyed by ID.
      after = CompositeKey.FromID(page.Results[page.Results.length - 1].ID);
    }
  }

  private static startedAtMs(row: TestRunRow): number {
    return row.StartedAt ? new Date(row.StartedAt).getTime() : 0;
  }
}
