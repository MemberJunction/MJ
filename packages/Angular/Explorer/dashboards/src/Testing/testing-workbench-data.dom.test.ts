import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { RunView } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SharedService } from '@memberjunction/ng-shared';
import { ResolveInspectableRunEntity } from '@memberjunction/ng-testing';
import * as workbenchData from './testing-workbench-data';
import {
  BuildCalibrationDataset,
  BuildCalibrationSamples,
  BuildComparisonSubjectOptions,
  BuildParetoCandidates,
  BuildSubjectComparisonFilter,
  BuildTestResultsMatrixData,
  LoadSubjectComparisonMatrix,
  LoadTestingWorkbenchSnapshot,
  ParseAICanaryOptions,
} from './testing-workbench-data';
import {
  CreateDefaultWorkbenchFilters,
  LoadTestingWorkbenchFilters,
} from './testing-workbench-prefs';
import { TestingDashboardComponent } from './testing-dashboard.component';

const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() };

describe('testing-workbench-data builders (PR-1, PR-3, PR-9)', () => {
  it('returns null/empty cleanly when no rows exist', () => {
    expect(BuildTestResultsMatrixData([], [])).toBeNull();
    expect(BuildParetoCandidates([])).toEqual([]);
    expect(BuildCalibrationSamples([], [])).toEqual([]);
    expect(BuildCalibrationDataset([], []).Mode).toBe('none');
    expect(ParseAICanaryOptions([])).toEqual([]);
  });

  it('builds real matrix columns, aggregates all trials per cell, scopes pass@k per suite/version, and populates PassAtKByK (PR-9)', () => {
    const suiteRuns = [
      {
        ID: 'sr-1',
        SuiteID: 'suite-1',
        Suite: 'Core Eval',
        Status: 'Completed',
        StartedAt: '2026-12-02T10:00:00Z',
        TotalTests: 2,
        PassedTests: 2,
        TotalCostUSD: 0.3,
        TotalDurationSeconds: 10,
        GitCommit: 'abcdef1234',
        AgentVersion: 'v2',
        Tags: '["smoke","p1"]',
        Configuration: null,
      },
      {
        ID: 'sr-2',
        SuiteID: 'suite-2',
        Suite: 'Other Suite',
        Status: 'Completed',
        StartedAt: '2026-12-01T10:00:00Z',
        TotalTests: 1,
        PassedTests: 0,
        TotalCostUSD: 0.1,
        TotalDurationSeconds: 5,
        GitCommit: '9999999999',
        AgentVersion: 'v1',
        Tags: null,
        Configuration: null,
      },
    ];
    // Ordered StartedAt DESC: tr-1b is the newest trial in sr-1 for t-1
    const testRuns = [
      {
        ID: 'tr-1b',
        TestID: 't-1',
        Test: 'Refund Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Passed',
        Score: 1.0,
        CostUSD: 0.12,
        DurationSeconds: 6,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-1b',
        Configuration: null,
      },
      {
        ID: 'tr-1a',
        TestID: 't-1',
        Test: 'Refund Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Failed',
        Score: 0.0,
        CostUSD: 0.08,
        DurationSeconds: 4,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-1a',
        Configuration: null,
      },
      {
        ID: 'tr-1c',
        TestID: 't-1',
        Test: 'Refund Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Passed',
        Score: 1.0,
        CostUSD: 0.1,
        DurationSeconds: 5,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-1c',
        Configuration: null,
      },
      // Unrelated suite/version run for same TestID must NOT contaminate suite-1::v2 pass@k
      {
        ID: 'tr-other',
        TestID: 't-1',
        Test: 'Refund Flow',
        TestSuiteRunID: 'sr-2',
        Status: 'Failed',
        Score: 0.0,
        CostUSD: 0.1,
        DurationSeconds: 20,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-other',
        Configuration: null,
      },
    ];

    const matrix = BuildTestResultsMatrixData(suiteRuns, testRuns);
    expect(matrix?.columns).toHaveLength(2);
    expect(matrix?.columns[0].tags).toEqual(['smoke', 'p1']);
    const cell = matrix?.columns[0].testResults.get('t-1');
    // Latest trial (tr-1b) wins instead of oldest (tr-1a), and cost sums all 3 trials
    expect(cell?.testRunId).toBe('tr-1b');
    expect(cell?.status).toBe('Passed');
    expect(cell?.retryCount).toBe(2);
    expect(cell?.trialTotal).toBe(3);
    expect(cell?.cost).toBeCloseTo(0.3, 6);
    expect(cell?.score).toBeCloseTo(2 / 3, 6);

    // Row pass@k reflects only the 3 trials in suite-1::v2 (2 passed, 1 failed), NOT sr-2
    const row = matrix?.rows.find((r) => r.testId === 't-1');
    expect(row?.passAtK?.[1]).toBeCloseTo(2 / 3, 6);
    expect(row?.passAtK?.[3]).toBeCloseTo(1, 6);
    expect(row?.passHatK?.[3]).toBeCloseTo(0, 6);

    const pareto = BuildParetoCandidates(suiteRuns, testRuns);
    expect(pareto).toHaveLength(2);
    const v2 = pareto.find((p) => p.Label === 'Core Eval (v2)');
    expect(v2?.PassAtKByK?.[1]).toBeCloseTo(2 / 3, 6);
    expect(v2?.PassAtKByK?.[3]).toBeCloseTo(1, 6);
  });

  it('labels human feedback truthfully and does not count agreeing pairs as open conflicts (PR-3)', () => {
    const testRuns = [
      {
        ID: 'tr-1',
        TestID: 't-1',
        Test: 'Refund Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Passed',
        Score: 0.9,
        CostUSD: 0.1,
        DurationSeconds: 4,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-1',
        Configuration: null,
      },
      {
        ID: 'tr-2',
        TestID: 't-2',
        Test: 'Billing Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Failed',
        Score: 0.85,
        CostUSD: 0.1,
        DurationSeconds: 4,
        TargetType: 'AI Agent',
        TargetLogID: 'ar-2',
        Configuration: null,
      },
    ];
    const feedbacks = [
      { ID: 'fb-agree', TestRunID: 'tr-1', Rating: 9, Comments: 'Spot on', CorrectionSummary: null, IsCorrect: true },
      { ID: 'fb-disagree', TestRunID: 'tr-2', Rating: 2, Comments: 'Wrong answer', CorrectionSummary: null, IsCorrect: false },
    ];

    const humanDataset = BuildCalibrationDataset(testRuns, feedbacks);
    expect(humanDataset.Mode).toBe('human-feedback');
    expect(humanDataset.DecisionLabel).toBe('Automated Score');
    expect(humanDataset.ReferenceLabel).toBe('Human Feedback');
    expect(humanDataset.Samples.find((s) => s.Id === 'fb-agree')?.Status).toBe('Resolved');
    expect(humanDataset.Samples.find((s) => s.Id === 'fb-disagree')?.Status).toBe('Open');

    // Oracle pairs take precedence when present and label DecisionJudge vs LLMJudge
    const oracleRuns = [
      {
        ...testRuns[0],
        Configuration: JSON.stringify({
          oracleDisagreement: { decisionScore: 0.88, llmJudgeScore: 0.86, hasDisagreement: false },
        }),
      },
    ];
    const oracleDataset = BuildCalibrationDataset(oracleRuns, feedbacks);
    expect(oracleDataset.Mode).toBe('oracle');
    expect(oracleDataset.DecisionLabel).toBe('DecisionJudge');
    expect(oracleDataset.ReferenceLabel).toBe('LLMJudge');
    expect(oracleDataset.Samples).toHaveLength(1);
    expect(oracleDataset.Samples[0].Status).toBe('Resolved');
  });

  it('filters Split Tests to aiExperiment configs and resolves inspectable entities (PR-5)', () => {
    const canaries = ParseAICanaryOptions([
      { ID: 'st-1', Name: 'Plain Split', Slug: 'plain', Status: 'Running', Configuration: '{}' },
      { ID: 'st-2', Name: 'AI Canary', Slug: 'ai', Status: 'Running', Configuration: JSON.stringify({ aiExperiment: { targetType: 'Agent' } }) },
    ]);
    expect(canaries.map((c) => c.SplitTestID)).toEqual(['st-2']);
    expect(ResolveInspectableRunEntity('AI Agent')).toBe('MJ: AI Agent Runs');
    expect(ResolveInspectableRunEntity('AI Agent Run')).toBe('MJ: AI Agent Runs');
    expect(ResolveInspectableRunEntity('AI Prompt')).toBe('MJ: AI Prompt Runs');
    expect(ResolveInspectableRunEntity('MJ: AI Prompt Runs')).toBe('MJ: AI Prompt Runs');
    expect(ResolveInspectableRunEntity('Other')).toBeNull();
  });
});

describe('TestingDashboardComponent wiring, bindings, deep-links, PR-1, PR-2, PR-10, PR-11, PR-12', () => {
  const notifySpy = vi.fn();

  beforeEach(() => {
    notifySpy.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
  });

  it('points Testing app default nav item at TestingDashboard and preserves Explorer/Runs/Analytics/Review (PR-1)', () => {
    const appJsonPath = resolve(__dirname, '../../../../../../metadata/applications/.testing-application.json');
    const appJson = JSON.parse(readFileSync(appJsonPath, 'utf8')) as {
      fields: { DefaultNavItems: Array<{ Label: string; DriverClass: string; isDefault?: boolean }> };
    };
    const navItems = appJson.fields.DefaultNavItems;
    const defaultItem = navItems.find((i) => i.isDefault);
    expect(defaultItem?.DriverClass).toBe('TestingDashboard');
    expect(navItems.some((i) => i.DriverClass === 'TestingExplorerResource')).toBe(true);
    expect(navItems.some((i) => i.DriverClass === 'TestingRunsResource')).toBe(true);
    expect(navItems.some((i) => i.DriverClass === 'TestingAnalyticsResource')).toBe(true);
    expect(navItems.some((i) => i.DriverClass === 'TestingReviewResource')).toBe(true);

    const dashSource = readFileSync(resolve(__dirname, 'testing-dashboard.component.ts'), 'utf8');
    expect(dashSource).toContain("@RegisterClass(BaseResourceComponent, 'TestingDashboard')");
  });

  it('keeps template bindings wired for Overview intelligence, canary controls, labels, and Harbor ShowActions=false (PR-1, PR-2, PR-3, PR-11)', () => {
    const html = readFileSync(resolve(__dirname, 'testing-dashboard.component.html'), 'utf8');
    expect(html).toContain('[ShowWorkbenchIntelligence]="true"');
    expect(html).toContain('(CanaryControlRequested)="OnCanaryControlRequested($event)"');
    expect(html).toContain('(PromoteCanaryRun)="OnPromoteCanaryRun($event)"');
    expect(html).toContain('(CanaryDenominatorChange)="OnCanaryDenominatorChange($event)"');
    expect(html).toContain('[DecisionLabel]="CalibrationDecisionLabel"');
    expect(html).toContain('[ReferenceLabel]="CalibrationReferenceLabel"');

    const harborStart = html.indexOf('<mj-harbor-import-preview');
    const harborBlock = html.slice(harborStart, html.indexOf('</mj-harbor-import-preview>', harborStart));
    expect(harborBlock).toContain('[ShowActions]="false"');

    const panelStart = html.indexOf('<mj-ai-canary-panel');
    const panelBlock = html.slice(panelStart, html.indexOf('</mj-ai-canary-panel>', panelStart));
    expect(panelBlock).toContain('(PromoteRunToTest)="OnPromoteCanaryRun($event)"');
    expect(panelBlock).not.toContain('(PromoteRun)="');
    expect(panelBlock).toContain('(ControlRequested)="OnCanaryControlRequested($event)"');
    // Canaries tab must render a single canary summary (no duplicate mj-canary-health-widget stacked above mj-ai-canary-panel).
    const canariesTabStart = html.indexOf("activeTab === 'canaries'");
    const canariesTabEnd = html.indexOf("activeTab === 'review'", canariesTabStart);
    const canariesTabBlock = html.slice(canariesTabStart, canariesTabEnd);
    expect(canariesTabBlock).not.toContain('<mj-canary-health-widget');
    expect(canariesTabBlock).toContain('<mj-ai-canary-panel');
    // Overview tab keeps the compact health widget wired to KillSwitchRequested.
    const overviewHtml = readFileSync(resolve(__dirname, 'components/testing-dashboard-tab.component.ts'), 'utf8');
    expect(overviewHtml).toContain('(KillSwitchRequested)="CanaryControlRequested.emit($event)"');
    expect(html).toContain('[SourceEntity]="SelectedEvidenceEntity"');
    expect(html).toContain('[SourceRunId]="SelectedEvidenceRunId"');
    expect(html).toContain('data-testid="evidence-run-picker"');
    expect(html).toContain('<mj-split-pane');
  });

  it('gives valid ?tab= deep link precedence over LoadUserState and ignores invalid tabs', () => {
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      cdr,
      hasTabQueryParam: true,
      ActiveTab: 'matrix',
      SelectedIndex: 3,
      NavigationItems: ['dashboard', 'runs', 'analytics', 'matrix', 'canaries', 'review', 'harbor'],
      NavigationConfig: Array.from({ length: 7 }, () => ({ text: '', icon: '', selected: false })),
      visitedTabs: new Set<string>(['matrix']),
    });
    comp.LoadUserState({ activeTab: 'analytics' });
    expect(comp.ActiveTab).toBe('matrix');

    (comp as unknown as { hasTabQueryParam: boolean }).hasTabQueryParam = false;
    comp.LoadUserState({ activeTab: 'bogus-tab' });
    expect(comp.ActiveTab).toBe('matrix');
    comp.LoadUserState({ activeTab: 'harbor' });
    expect(comp.ActiveTab).toBe('harbor');
  });

  it('emits null for unavailable or proxy flywheel metrics instead of defaults (PR-3, PR-10)', () => {
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      latestKPIs: null,
      ArchitectDataAvailable: false,
      ArchitectProposals: [],
      CalibrationAvailable: true,
      CalibrationSamples: [],
      CalibrationDecisionLabel: 'DecisionJudge',
      CalibrationReferenceLabel: 'LLMJudge',
      ObservedModelCount: null,
      MaxExecutedTrials: null,
      ParetoCandidates: [{ Id: 'g1', Label: 'Group', Accuracy: 0.5, CostUSD: 1 }],
      MatrixData: { columns: [{ suiteRunId: 'sr-1', date: new Date(), tags: [], status: 'Completed', passRate: 50, testResults: new Map() }], rows: [] },
      ActiveCanaryReport: null,
      WorkbenchFilters: { Matrix: { Trials: 3, PassK: 1, SelectedModelId: null }, Canary: { SelectedCanaryId: null, DenominatorMode: 'Evaluated Only' }, OverviewCohort: 'all' },
      computeActiveTestCount: () => 0,
    });
    const m = comp.FlywheelMetrics;
    expect(m.PiiVerifiedClean).toBeNull();
    expect(m.PendingProposals).toBeNull();
    expect(m.OpenConflicts).toBeNull();
    expect(m.CalibrationSampleCount).toBe(0);
    expect(m.TrialsCount).toBeNull();
    expect(m.EnabledModelCount).toBeNull();
    expect(m.BenchmarkEligible).toBeNull();
    expect(m.CanaryStatus).toBeNull();
  });

  it('discards stale loadCanaryReport responses arriving out of order for the same canary (PR-12)', async () => {
    let resolveFirst!: (val: { Report: { Name: string } | null; ErrorMessage: string | null }) => void;
    let resolveSecond!: (val: { Report: { Name: string } | null; ErrorMessage: string | null }) => void;
    let callCount = 0;
    const fetchSpy = vi.spyOn(workbenchData, 'FetchCanaryReport').mockImplementation(() => {
      callCount += 1;
      return new Promise((resolve) => {
        if (callCount === 1) resolveFirst = resolve as typeof resolveFirst;
        else resolveSecond = resolve as typeof resolveSecond;
      }) as ReturnType<typeof workbenchData.FetchCanaryReport>;
    });

    try {
      const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
        cdr,
        canaryLoadSeq: 0,
        ActiveCanarySplitTestId: 'canary-1',
        ActiveCanaryReport: null,
        CanaryLoading: false,
        CanaryErrorMessage: null,
        WorkbenchFilters: {
          Matrix: { Trials: 3, PassK: 1, SelectedModelId: null },
          Canary: { SelectedCanaryId: 'canary-1', DenominatorMode: 'Evaluated Only' },
          OverviewCohort: 'all',
        },
      });
      Object.defineProperty(comp, 'ProviderToUse', { configurable: true, get: () => ({}) });

      const firstPromise = (comp as unknown as { loadCanaryReport: (id: string) => Promise<void> }).loadCanaryReport('canary-1');
      const secondPromise = (comp as unknown as { loadCanaryReport: (id: string) => Promise<void> }).loadCanaryReport('canary-1');

      // Stale first response arrives BEFORE second finishes
      resolveFirst({ Report: { Name: 'STALE REPORT' }, ErrorMessage: null });
      await firstPromise;
      expect(comp.ActiveCanaryReport).toBeNull();
      expect(comp.CanaryLoading).toBe(true);

      // Newer second response arrives and wins
      resolveSecond({ Report: { Name: 'FRESH REPORT' }, ErrorMessage: null });
      await secondPromise;
      expect((comp.ActiveCanaryReport as unknown as { Name: string })?.Name).toBe('FRESH REPORT');
      expect(comp.CanaryLoading).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it('handles canary promotion and confirmed Testing.ControlCanary remote operation', async () => {
    const routeSpy = vi.fn().mockResolvedValue({ Success: true, Output: {} });
    const confirmSpy = vi.fn().mockResolvedValue(true);
    const onTabSpy = vi.fn();
    const loadReportSpy = vi.fn().mockResolvedValue(undefined);
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      cdr,
      confirmService: { Confirm: confirmSpy },
      OnTabChange: onTabSpy,
      loadCanaryReport: loadReportSpy,
      CanaryErrorMessage: null,
      EvidenceView: 'tape',
      SelectedEvidenceRunId: null,
      SelectedEvidenceEntity: null,
    });
    Object.defineProperty(comp, 'ProviderToUse', {
      configurable: true,
      get: () => ({ RouteOperation: routeSpy }),
    });

    comp.OnPromoteCanaryRun({
      SplitTestID: 'st-1',
      ObservationID: 'obs-1',
      RunID: 'ar-9',
      RunEntity: 'MJ: AI Agent Runs',
      VariantKey: 'B',
      Score: 0.2,
      ErrorCode: null,
      Summary: 'Failed check',
      Origin: 'CanaryLoss',
    });
    expect(comp.SelectedEvidenceRunId).toBe('ar-9');
    expect(comp.SelectedEvidenceEntity).toBe('MJ: AI Agent Runs');
    expect(comp.EvidenceView).toBe('promote');
    expect(onTabSpy).toHaveBeenCalledWith('runs');

    await comp.OnCanaryControlRequested({ SplitTestID: 'st-1', Action: 'Pause' });
    expect(confirmSpy).toHaveBeenCalledTimes(1);
    expect(routeSpy).toHaveBeenCalledWith(
      'Testing.ControlCanary',
      { SplitTestID: 'st-1', Action: 'Pause' },
      expect.any(Object),
    );
    expect(loadReportSpy).toHaveBeenCalledWith('st-1');
  });

  it('supports keyboard resizing on the Copilot drawer handle', () => {
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      cdr,
      WorkbenchPrefs: {
        ActiveView: 'dashboard',
        ActiveSuiteId: null,
        TopologyExpanded: false,
        CopilotOpen: true,
        CopilotWidthPx: 420,
        Splitters: { SuitesLeftPct: 30, TapeLeftPct: 54, CalibrationLeftPct: 55 },
      },
      persistWorkbenchPrefs: vi.fn(),
    });
    comp.OnCopilotHandleKeydown({ key: 'ArrowLeft', shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(comp.WorkbenchPrefs.CopilotWidthPx).toBe(436);
    comp.OnCopilotHandleKeydown({ key: 'Home', shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(comp.WorkbenchPrefs.CopilotWidthPx).toBe(300);
    comp.OnCopilotHandleKeydown({ key: 'End', shiftKey: false, preventDefault: vi.fn() } as unknown as KeyboardEvent);
    expect(comp.WorkbenchPrefs.CopilotWidthPx).toBe(680);
  });

  it('scopes workbench rubric comparison matrix to one subject and binds picker/empty state (PR-1)', async () => {
    const html = readFileSync(resolve(__dirname, 'testing-dashboard.component.html'), 'utf8');
    expect(html).toContain('data-testid="workbench-comparison-subject-select"');
    expect(html).toContain('data-testid="workbench-comparison-empty"');

    const headers = [
      { ID: 'e1', RubricID: 'r1', Rubric: 'Quality', RubricMajorVersion: 1, SubjectEntityID: 'ent-1', SubjectEntity: 'MJ: Test Runs', SubjectRecordID: 'sub-A', EvaluatorType: 'Human', Status: 'Submitted' },
      { ID: 'e2', RubricID: 'r1', Rubric: 'Quality', RubricMajorVersion: 1, SubjectEntityID: 'ent-1', SubjectEntity: 'MJ: Test Runs', SubjectRecordID: 'sub-A', EvaluatorType: 'AIPrompt', Status: 'Submitted' },
      { ID: 'e3', RubricID: 'r1', Rubric: 'Quality', RubricMajorVersion: 1, SubjectEntityID: 'ent-1', SubjectEntity: 'MJ: Test Runs', SubjectRecordID: 'sub-B', EvaluatorType: 'Human', Status: 'Submitted' },
    ];
    const opts = BuildComparisonSubjectOptions(headers);
    expect(opts).toHaveLength(2);
    expect(BuildSubjectComparisonFilter(opts[0])).toContain("RubricID='r1' AND RubricMajorVersion=1 AND SubjectEntityID='ent-1' AND Status='Submitted' AND SubjectRecordID='sub-A'");

    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string; ExtraFilter?: string }) => {
        if (params.EntityName === 'MJ: Rubric Evaluations') {
          const match = /SubjectRecordID='([^']+)'/.exec(params.ExtraFilter ?? '');
          return { Success: true, Results: match ? headers.filter((h) => h.SubjectRecordID === match[1]) : headers };
        }
        return { Success: true, Results: [] };
      }),
    } as unknown as RunView);

    try {
      const provider = { CurrentUser: { ID: 'u-1' } } as unknown as Parameters<typeof LoadSubjectComparisonMatrix>[0];
      const mA = await LoadSubjectComparisonMatrix(provider, opts[0]);
      const mB = await LoadSubjectComparisonMatrix(provider, opts[1]);
      expect(mA.Columns.map((c) => c.id)).toEqual(['e1', 'e2']);
      expect(mB.Columns.map((c) => c.id)).toEqual(['e3']);
    } finally {
      rvSpy.mockRestore();
    }
  });

  it('binds observed MaxExecutedTrials on Matrix Pareto widget and wires Version Board Open handler (PR-6, PR-10)', () => {
    const html = readFileSync(resolve(__dirname, 'testing-dashboard.component.html'), 'utf8');
    expect(html).toContain('[TrialsCount]="MaxExecutedTrials"');
    expect(html).not.toContain('[TrialsCount]="WorkbenchFilters.Matrix.Trials"');
    expect(html).toContain('(Open)="OnOpenRubricVersion($event)"');
    expect(html).toContain('[DecisionThreshold]="WorkbenchFilters.Calibration.Threshold ?? DefaultCalibrationThreshold"');

    const openSpy = vi.fn();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy, OpenEntityRecord: openSpy }),
    });
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {});
    comp.OnOpenRubricVersion('ver-123');
    expect(openSpy).toHaveBeenCalledWith('MJ: Rubric Versions', expect.anything());
  });

  it('counts candidateFingerprint.modelIds (not AgentVersion) and batches feedback queries via RunViews (PR-7, PR-8)', async () => {
    const runViewsBatchSizes: number[] = [];
    const manyRuns = Array.from({ length: 220 }, (_, i) => ({
      ID: `tr-${i}`,
      TestID: `t-${i % 5}`,
      Test: `Test ${i % 5}`,
      TestSuiteRunID: 'sr-1',
      Status: 'Passed',
      Score: 1,
      CostUSD: 0.01,
      DurationSeconds: 1,
      TargetType: 'AI Agent',
      TargetLogID: `ar-${i}`,
      Configuration: null,
    }));
    const rvSpy = vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: vi.fn().mockImplementation(async (params: { EntityName: string }) => {
        if (params.EntityName === 'MJ: Test Suite Runs') {
          return {
            Success: true,
            Results: [
              {
                ID: 'sr-1',
                SuiteID: 's-1',
                Suite: 'Suite 1',
                Status: 'Completed',
                StartedAt: '2026-12-01T00:00:00Z',
                TotalTests: 1,
                PassedTests: 1,
                TotalCostUSD: 1,
                TotalDurationSeconds: 2,
                GitCommit: null,
                AgentVersion: 'agent-v99',
                Tags: null,
                Configuration: JSON.stringify({ candidateFingerprint: { modelIds: ['claude-sonnet-5', 'gemini-3'] } }),
              },
              {
                ID: 'sr-2',
                SuiteID: 's-1',
                Suite: 'Suite 1',
                Status: 'Completed',
                StartedAt: '2026-12-02T00:00:00Z',
                TotalTests: 1,
                PassedTests: 1,
                TotalCostUSD: 1,
                TotalDurationSeconds: 2,
                GitCommit: null,
                AgentVersion: 'agent-v100',
                Tags: null,
                Configuration: JSON.stringify({ candidateFingerprint: { modelIds: ['CLAUDE-SONNET-5'] } }),
              },
            ],
          };
        }
        return { Success: true, Results: [] };
      }),
      RunViews: vi.fn().mockImplementation(async (paramsList: Array<{ EntityName: string }>) => {
        if (paramsList[0]?.EntityName === 'MJ: Test Run Feedbacks') {
          runViewsBatchSizes.push(paramsList.length);
          return paramsList.map(() => ({ Success: true, Results: [] }));
        }
        if (paramsList[0]?.EntityName === 'MJ: Test Runs') {
          return paramsList.map(() => ({ Success: true, Results: manyRuns }));
        }
        return paramsList.map(() => ({ Success: true, Results: [] }));
      }),
    } as unknown as RunView);

    try {
      const provider = { CurrentUser: { ID: 'u-1' } } as unknown as Parameters<typeof LoadTestingWorkbenchSnapshot>[0];
      const snap = await LoadTestingWorkbenchSnapshot(provider);
      expect(snap.ObservedModelCount).toBe(2);
      expect(snap.ComparisonColumns).toEqual([]);
      expect(runViewsBatchSizes.length).toBeGreaterThanOrEqual(2);
      expect(runViewsBatchSizes.every((size) => size <= 4)).toBe(true);
    } finally {
      rvSpy.mockRestore();
    }
  });

  it('persists and restores calibration threshold via UserInfoEngine (PR-9)', () => {
    let stored: string | undefined;
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({
        GetSetting: () => stored,
        SetSettingDebounced: (_key: string, val: string) => { stored = val; },
      }),
    });
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      cdr,
      WorkbenchFilters: CreateDefaultWorkbenchFilters(),
      PrefsSyncLabel: '',
    });
    comp.OnCalibrationThresholdChange(0.82);
    expect(comp.WorkbenchFilters.Calibration.Threshold).toBe(0.82);
    expect(comp.PrefsSyncLabel).toBe('Saved via UserInfoEngine');
    const restored = LoadTestingWorkbenchFilters();
    expect(restored.Calibration.Threshold).toBe(0.82);
  });

  it('catches rejected FetchCanaryReport and populates CanaryErrorMessage without throwing (PR-11)', async () => {
    const fetchSpy = vi.spyOn(workbenchData, 'FetchCanaryReport').mockRejectedValue(new Error('RPC timeout'));
    try {
      const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
        cdr,
        canaryLoadSeq: 0,
        ActiveCanarySplitTestId: 'canary-1',
        ActiveCanaryReport: { Name: 'Old' },
        CanaryLoading: false,
        CanaryErrorMessage: null,
        WorkbenchFilters: CreateDefaultWorkbenchFilters(),
      });
      Object.defineProperty(comp, 'ProviderToUse', { configurable: true, get: () => ({}) });
      await (comp as unknown as { loadCanaryReport: (id: string) => Promise<void> }).loadCanaryReport('canary-1');
      expect(comp.ActiveCanaryReport).toBeNull();
      expect(comp.CanaryErrorMessage).toBe('RPC timeout');
      expect(comp.CanaryLoading).toBe(false);
    } finally {
      fetchSpy.mockRestore();
    }
  });
});
