import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SharedService } from '@memberjunction/ng-shared';
import {
  BuildCalibrationSamples,
  BuildParetoCandidates,
  BuildTestResultsMatrixData,
  ParseAICanaryOptions,
  ResolveInspectableRunEntity,
} from './testing-workbench-data';
import { TestingDashboardComponent } from './testing-dashboard.component';

const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() };

describe('testing-workbench-data builders (PR-1)', () => {
  it('returns null/empty cleanly when no rows exist', () => {
    expect(BuildTestResultsMatrixData([], [])).toBeNull();
    expect(BuildParetoCandidates([])).toEqual([]);
    expect(BuildCalibrationSamples([], [])).toEqual([]);
    expect(ParseAICanaryOptions([])).toEqual([]);
  });

  it('builds real matrix columns, rows, pareto candidates, and calibration samples', () => {
    const suiteRuns = [
      {
        ID: 'sr-1',
        SuiteID: 'suite-1',
        Suite: 'Core Eval',
        Status: 'Completed',
        StartedAt: '2026-12-01T10:00:00Z',
        TotalTests: 2,
        PassedTests: 1,
        TotalCostUSD: 0.2,
        TotalDurationSeconds: 10,
        GitCommit: 'abcdef1234',
        AgentVersion: 'v2',
        Tags: '["smoke","p1"]',
        Configuration: null,
      },
    ];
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
        TargetType: 'MJ: AI Agent Runs',
        TargetLogID: 'ar-1',
        Configuration: null,
      },
      {
        ID: 'tr-2',
        TestID: 't-2',
        Test: 'Billing Flow',
        TestSuiteRunID: 'sr-1',
        Status: 'Failed',
        Score: 0.4,
        CostUSD: 0.1,
        DurationSeconds: 6,
        TargetType: 'MJ: AI Prompt Runs',
        TargetLogID: 'pr-1',
        Configuration: null,
      },
    ];
    const feedbacks = [
      {
        ID: 'fb-1',
        TestRunID: 'tr-1',
        Rating: 8,
        Comments: 'Accurate',
        CorrectionSummary: null,
        IsCorrect: true,
      },
    ];

    const matrix = BuildTestResultsMatrixData(suiteRuns, testRuns);
    expect(matrix?.columns).toHaveLength(1);
    expect(matrix?.columns[0].tags).toEqual(['smoke', 'p1']);
    expect(matrix?.rows).toHaveLength(2);
    expect(matrix?.rows[0].medianLatencyMs).toBe(4000);

    const pareto = BuildParetoCandidates(suiteRuns);
    expect(pareto).toHaveLength(1);
    expect(pareto[0].Accuracy).toBe(0.5);
    expect(pareto[0].Label).toBe('Core Eval (v2)');

    const samples = BuildCalibrationSamples(testRuns, feedbacks);
    expect(samples).toHaveLength(1);
    expect(samples[0].DecisionScore).toBe(0.9);
    expect(samples[0].ReferenceScore).toBe(0.8);
  });

  it('filters Split Tests to aiExperiment configs and resolves inspectable entities', () => {
    const canaries = ParseAICanaryOptions([
      { ID: 'st-1', Name: 'Plain Split', Slug: 'plain', Status: 'Running', Configuration: '{}' },
      { ID: 'st-2', Name: 'AI Canary', Slug: 'ai', Status: 'Running', Configuration: JSON.stringify({ aiExperiment: { targetType: 'Agent' } }) },
    ]);
    expect(canaries.map((c) => c.SplitTestID)).toEqual(['st-2']);
    expect(ResolveInspectableRunEntity('AI Agent Run')).toBe('MJ: AI Agent Runs');
    expect(ResolveInspectableRunEntity('MJ: AI Prompt Runs')).toBe('MJ: AI Prompt Runs');
    expect(ResolveInspectableRunEntity('Other')).toBeNull();
  });
});

describe('TestingDashboardComponent wiring, bindings, deep-links, and keyboard resize', () => {
  const notifySpy = vi.fn();

  beforeEach(() => {
    notifySpy.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
  });

  it('keeps template bindings wired to PromoteRunToTest, ControlRequested, KillSwitchRequested, SplitTestId, and mj-split-pane (PR-5, PR-9)', () => {
    const html = readFileSync(resolve(__dirname, 'testing-dashboard.component.html'), 'utf8');
    const panelStart = html.indexOf('<mj-ai-canary-panel');
    const panelBlock = html.slice(panelStart, html.indexOf('</mj-ai-canary-panel>', panelStart));
    expect(panelBlock).toContain('(PromoteRunToTest)="OnPromoteCanaryRun($event)"');
    expect(panelBlock).not.toContain('(PromoteRun)="');
    expect(panelBlock).toContain('(ControlRequested)="OnCanaryControlRequested($event)"');
    expect(html).toContain('(KillSwitchRequested)="OnCanaryControlRequested($event)"');
    expect(html).toContain('[SplitTestId]="ActiveCanarySplitTestId"');
    expect(html).toContain('[SourceEntity]="SelectedEvidenceEntity"');
    expect(html).toContain('[SourceRunId]="SelectedEvidenceRunId"');
    expect(html).toContain('data-testid="evidence-run-picker"');
    expect(html).toContain('<mj-split-pane');
  });

  it('gives valid ?tab= deep link precedence over LoadUserState and ignores invalid tabs (PR-11)', () => {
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

  it('emits null for unavailable flywheel metrics instead of fake zeros (PR-1, PR-6)', () => {
    const comp = Object.assign(Object.create(TestingDashboardComponent.prototype) as TestingDashboardComponent, {
      latestKPIs: null,
      ArchitectDataAvailable: false,
      ArchitectProposals: [],
      CalibrationAvailable: false,
      CalibrationSamples: [],
      ParetoCandidates: [],
      MatrixData: null,
      ActiveCanaryReport: null,
      WorkbenchFilters: { Matrix: { Trials: 3, PassK: 1, SelectedModelId: null }, Canary: { SelectedCanaryId: null, DenominatorMode: 'Evaluated Only' }, OverviewCohort: 'all' },
      computeActiveTestCount: () => 0,
    });
    const m = comp.FlywheelMetrics;
    expect(m.PiiVerifiedClean).toBeNull();
    expect(m.PendingProposals).toBeNull();
    expect(m.OpenConflicts).toBeNull();
    expect(m.BenchmarkEligible).toBeNull();
    expect(m.CanaryStatus).toBeNull();
  });

  it('handles canary promotion and confirmed Testing.ControlCanary remote operation (PR-5)', async () => {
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

  it('supports keyboard resizing on the Copilot drawer handle (PR-9)', () => {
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
});
