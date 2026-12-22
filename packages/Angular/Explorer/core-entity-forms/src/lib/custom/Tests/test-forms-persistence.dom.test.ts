import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SharedService } from '@memberjunction/ng-shared';
import * as rubricLoader from './rubric-workspace-loader';
import { MJTestFormComponentExtended, TEST_FORM_PREFS_KEY } from './test-form.component';
import { MJTestSuiteFormComponentExtended, TEST_SUITE_FORM_PREFS_KEY } from './test-suite-form.component';

const cdr = { markForCheck: vi.fn(), detectChanges: vi.fn() };

function makeConfigRecord(initial: Record<string, unknown> | null = null) {
  let raw = initial ? JSON.stringify(initial) : null;
  let obj: Record<string, unknown> | null = initial ? { ...initial } : null;
  return {
    ID: 'suite-1',
    Name: 'Core Suite',
    RubricID: 'rubric-suite',
    get Configuration() { return raw; },
    set Configuration(v: string | null) {
      raw = v;
      obj = v ? JSON.parse(v) as Record<string, unknown> : null;
    },
    get ConfigurationObject() { return obj; },
    set ConfigurationObject(v: Record<string, unknown> | null) {
      obj = v;
      raw = v ? JSON.stringify(v) : null;
    },
  };
}

describe('MJTestSuiteFormComponentExtended persistence & parity fixes', () => {
  const notifySpy = vi.fn();
  const getSettingSpy = vi.fn<() => string | undefined>(() => undefined);

  beforeEach(() => {
    notifySpy.mockReset();
    getSettingSpy.mockReset().mockReturnValue(undefined);
    cdr.markForCheck.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({ GetSetting: getSettingSpy, SetSettingDebounced: vi.fn() }),
    });
  });

  function createSuiteForm(overrides: Record<string, unknown> = {}): MJTestSuiteFormComponentExtended {
    return Object.assign(Object.create(MJTestSuiteFormComponentExtended.prototype) as MJTestSuiteFormComponentExtended, {
      cdr,
      record: makeConfigRecord({ schemaVersion: 2, execution: { defaultTrials: 5, budgetCapUSD: 25 } }),
      MemberRubricByTestId: new Map<string, string | null>(),
      ...overrides,
    });
  }

  it('reads and writes execution policy, gates, canary template, and Eval Architect config through ConfigurationObject (PR-3, PR-8)', () => {
    const form = createSuiteForm();
    expect(form.ExecutionDefaultTrials).toBe(5);
    expect(form.ExecutionBudgetCapUSD).toBe(25);

    form.ExecutionBudgetCapUSD = 12.5;
    form.ExecutionMaxConcurrency = 6;
    form.ExecutionFailFast = true;
    form.GateMinPassRate = 0.9;
    form.CanaryDefaultTrafficPct = 15;
    form.EvalArchitectEnabled = true;
    form.EvalArchitectCadence = 'weekly';

    const saved = form.record.ConfigurationObject;
    expect(saved?.schemaVersion).toBe(2);
    expect(saved?.execution?.defaultTrials).toBe(5);
    expect(saved?.execution?.budgetCapUSD).toBe(12.5);
    expect(saved?.execution?.maxConcurrency).toBe(6);
    expect(saved?.execution?.failFast).toBe(true);
    expect(saved?.gate?.minPassRate).toBe(0.9);
    expect(saved?.canaryTemplate?.defaultTrafficPct).toBe(15);
    expect(saved?.evalArchitect?.enabled).toBe(true);
    expect(saved?.evalArchitect?.cadence).toBe('weekly');
  });

  it('saves cohort changes with schemaVersion and reverts with CompleteMessage on Save failure (PR-2)', async () => {
    const form = createSuiteForm();
    let raw = JSON.stringify({ weight: 2 });
    let obj: Record<string, unknown> | null = { weight: 2 };
    const saveSpy = vi.fn().mockResolvedValueOnce(true);
    const revertSpy = vi.fn();
    const row = {
      ID: 'm-1',
      TestID: 't-1',
      get Configuration() { return raw; },
      set Configuration(v: string | null) { raw = v ?? ''; obj = v ? JSON.parse(v) as Record<string, unknown> : null; },
      get ConfigurationObject() { return obj; },
      set ConfigurationObject(v: Record<string, unknown> | null) { obj = v; raw = v ? JSON.stringify(v) : ''; },
      Save: saveSpy,
      Revert: revertSpy,
      LatestResult: { CompleteMessage: 'DB write denied' },
    } as unknown as Parameters<MJTestSuiteFormComponentExtended['OnSetMemberCohort']>[0];

    await form.OnSetMemberCohort(row, 'HeldOut');
    expect(saveSpy).toHaveBeenCalledTimes(1);
    expect(obj).toEqual({ weight: 2, schemaVersion: 1, cohort: 'HeldOut' });
    expect(revertSpy).not.toHaveBeenCalled();

    saveSpy.mockResolvedValueOnce(false);
    await form.OnSetMemberCohort(row, 'Calibration');
    expect(revertSpy).toHaveBeenCalledTimes(1);
    expect(notifySpy).toHaveBeenCalledWith('DB write denied', 'error', 4000);
  });

  it('refuses to overwrite unparseable member Configuration JSON (PR-2)', async () => {
    const form = createSuiteForm();
    const saveSpy = vi.fn();
    const row = {
      ID: 'm-2',
      TestID: 't-2',
      Configuration: '{not-valid-json',
      ConfigurationObject: null,
      Save: saveSpy,
      Revert: vi.fn(),
    } as unknown as Parameters<MJTestSuiteFormComponentExtended['OnSetMemberCohort']>[0];

    await form.OnSetMemberCohort(row, 'HeldOut');
    expect(saveSpy).not.toHaveBeenCalled();
    expect(row.Configuration).toBe('{not-valid-json');
    expect(notifySpy).toHaveBeenCalledWith(expect.stringContaining('unparseable JSON'), 'error', 4000);
  });

  it('distinguishes override, matches, inherits, and none member rubric badges (PR-6)', () => {
    const form = createSuiteForm({
      MemberRubricByTestId: new Map<string, string | null>([
        ['t-override', 'rubric-custom'],
        ['t-match', 'RUBRIC-SUITE'],
        ['t-inherit', null],
      ]),
    });

    type BadgeRow = Parameters<MJTestSuiteFormComponentExtended['GetMemberRubricBadgeLabel']>[0];
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-override' } as BadgeRow)).toBe('Overrides Suite Default');
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-match' } as BadgeRow)).toBe('Pinned (Matches Default)');
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-inherit' } as BadgeRow)).toBe('Inherits Suite Default');

    form.record.RubricID = null;
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-inherit' } as BadgeRow)).toBe('No Rubric');
  });

  it('restores validated suite form preferences from UserInfoEngine (PR-7)', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({
      activeTab: 'config-json',
      cohortFilter: 'HeldOut',
      analyticsView: 'matrix',
      filtersCollapsed: true,
      analyticsTimeRange: '90d',
      matrixSortBy: 'name',
      matrixSortAsc: false,
      showShortcuts: true,
    }));
    const form = createSuiteForm({ ActiveTab: 'overview', CohortFilter: 'All' });
    form.RestoreSuiteFormPrefs();

    expect(getSettingSpy).toHaveBeenCalledWith(TEST_SUITE_FORM_PREFS_KEY);
    expect(form.ActiveTab).toBe('config-json');
    expect(form.CohortFilter).toBe('HeldOut');
    expect(form.AnalyticsView).toBe('matrix');
    expect(form.FiltersCollapsed).toBe(true);
    expect(form.AnalyticsTimeRange).toBe('90d');
    expect(form.MatrixSortBy).toBe('name');
    expect(form.MatrixSortAsc).toBe(false);
    expect(form.ShowShortcuts).toBe(true);
  });
});

describe('MJTestFormComponentExtended rubric publish & prefs fixes', () => {
  const notifySpy = vi.fn();
  const getSettingSpy = vi.fn<() => string | undefined>(() => undefined);

  beforeEach(() => {
    notifySpy.mockReset();
    getSettingSpy.mockReset().mockReturnValue(undefined);
    cdr.markForCheck.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({ GetSetting: getSettingSpy, SetSettingDebounced: vi.fn() }),
    });
  });

  it('restores validated test form preferences from UserInfoEngine (PR-7)', () => {
    getSettingSpy.mockReturnValue(JSON.stringify({
      activeTab: 'rubrics',
      activeJsonView: 'config',
      historyTimeRange: '7d',
      rubricViewMode: 'draft',
      showShortcuts: true,
    }));
    const form = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      cdr,
      ActiveTab: 'overview',
      ActiveJsonView: 'input',
      HistoryTimeRange: '30d',
      RubricViewMode: 'published',
      ShowShortcuts: false,
    });
    form.RestoreFormPrefs();

    expect(getSettingSpy).toHaveBeenCalledWith(TEST_FORM_PREFS_KEY);
    expect(form.ActiveTab).toBe('rubrics');
    expect(form.ActiveJsonView).toBe('config');
    expect(form.HistoryTimeRange).toBe('7d');
    expect(form.RubricViewMode).toBe('draft');
    expect(form.ShowShortcuts).toBe(true);
  });

  it('publishes rubric draft version and keeps dialog open with CompleteMessage on failure (PR-4)', async () => {
    const versionEntity = {
      InnerLoad: vi.fn().mockResolvedValue(true),
      Save: vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true),
      ChangeSummary: '',
      RequestedBump: null as string | null,
      Status: 'Draft',
      LatestResult: { CompleteMessage: 'Version bump conflict' },
    };
    const loadRubricSpy = vi.fn().mockResolvedValue(undefined);
    const form = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      cdr,
      RubricDraftVersionId: 'rv-1',
      ShowRubricPublishDialog: true,
      IsPublishingRubric: false,
      RubricPublishError: null,
      RubricPublishSummary: 'notes',
      RubricPublishBump: 'Minor',
      LoadRubricData: loadRubricSpy,
    });
    Object.defineProperty(form, 'ProviderToUse', {
      configurable: true,
      get: () => ({
        CurrentUser: { ID: 'u-1' },
        GetEntityObject: vi.fn().mockResolvedValue(versionEntity),
      }),
    });

    await form.OnRubricPublishConfirm({ bump: 'Minor', summary: 'Fix anchor wording' });
    expect(versionEntity.Status).toBe('Published');
    expect(versionEntity.RequestedBump).toBe('Minor');
    expect(versionEntity.ChangeSummary).toBe('Fix anchor wording');
    expect(form.ShowRubricPublishDialog).toBe(true);
    expect(form.RubricPublishError).toBe('Version bump conflict');
    expect(loadRubricSpy).not.toHaveBeenCalled();

    await form.OnRubricPublishConfirm({ bump: 'Patch', summary: 'Retry publish' });
    expect(form.ShowRubricPublishDialog).toBe(false);
    expect(form.RubricPublishError).toBeNull();
    expect(loadRubricSpy).toHaveBeenCalledTimes(1);
  });

  it('normalizes TargetType "AI Agent" to MJ: AI Agent Runs and binds Suites/Cancelled on promotion dialog (PR-5)', () => {
    const form = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      record: { ConfigurationObject: null },
      TestRuns: [{ TargetType: 'AI Agent', TargetLogID: 'agent-run-42' }],
      SuiteTests: [{ SuiteID: 's-1', Suite: 'Suite Alpha' }],
      ReplaySourceEntity: null,
      ReplaySourceRunId: null,
    });
    (form as unknown as { syncReplaySourceFromConfig: () => void }).syncReplaySourceFromConfig();
    expect(form.ReplaySourceEntity).toBe('MJ: AI Agent Runs');
    expect(form.ReplaySourceRunId).toBe('agent-run-42');
    expect(form.ReplaySuiteOptions).toEqual([{ ID: 's-1', Name: 'Suite Alpha' }]);

    const html = readFileSync(resolve(__dirname, 'test-form.component.html'), 'utf8');
    expect(html).toContain('[Suites]="ReplaySuiteOptions"');
    expect(html).toContain('(Cancelled)="ShowReplayHooks = false"');
    expect(html).toContain('(AnswersChange)="OnRubricAnswersChange($event)"');
  });

  it('saves and restores every test form preference key round-trip (PR-6)', async () => {
    let stored: string | undefined;
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({
        UserSettings: [],
        GetSetting: () => stored,
        SetSettingDebounced: (_key: string, value: string) => { stored = value; },
      }),
    });
    const form = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      cdr,
      ActiveTab: 'overview',
      ActiveJsonView: 'input',
      HistoryTimeRange: '30d',
      RubricViewMode: 'published',
      ShowShortcuts: false,
      HistoryLoaded: true,
      LoadHistory: vi.fn(),
      triggerTabDataLoad: vi.fn(),
    });
    Object.defineProperty(form, 'ProviderToUse', {
      configurable: true,
      get: () => ({ CurrentUser: null }),
    });

    form.ChangeTab('rubrics');
    form.SetJsonView('config');
    form.SetHistoryTimeRange('7d');
    form.OnRubricViewingChange('draft');
    await form.ToggleShortcuts();

    const restored = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      cdr,
      ActiveTab: 'overview',
      ActiveJsonView: 'input',
      HistoryTimeRange: '30d',
      RubricViewMode: 'published',
      ShowShortcuts: false,
    });
    restored.RestoreFormPrefs();
    expect(restored.ActiveTab).toBe('rubrics');
    expect(restored.ActiveJsonView).toBe('config');
    expect(restored.HistoryTimeRange).toBe('7d');
    expect(restored.RubricViewMode).toBe('draft');
    expect(restored.ShowShortcuts).toBe(true);
  });

  it('computes RubricScoreResult on AnswersChange, drops stale rubric loads, and invalidates on DiscardChanges (PR-7)', async () => {
    const versionSnapshot = {
      id: 'rv-1',
      rubricId: 'r-1',
      majorVersion: 1,
      minorVersion: 0,
      patchVersion: 0,
      instructions: null,
      passThreshold: 0.7,
      notApplicablePolicy: 'ExcludeAndRedistribute' as const,
      scoreDisplayMin: 0,
      scoreDisplayMax: 100,
      scales: [
        {
          id: 'sc-1',
          name: 'Binary',
          scaleType: 'Levels' as const,
          minValue: 0,
          maxValue: 1,
          step: null,
          higherIsBetter: true,
          levels: [
            { id: 'lv-0', label: 'Fail', value: 0, normalizedValue: 0, sequence: 1 },
            { id: 'lv-1', label: 'Pass', value: 1, normalizedValue: 1, sequence: 2 },
          ],
        },
      ],
      nodes: [
        {
          id: 'c-1',
          parentId: null,
          nodeType: 'Criterion' as const,
          key: 'accuracy',
          name: 'Accuracy',
          description: null,
          guidance: null,
          scaleId: 'sc-1',
          weight: 1,
          sequence: 1,
          isGate: false,
          gateMinimumScore: null,
          isAdvisory: false,
          rollupMethod: null,
          notApplicablePolicy: null,
          rationaleRequired: false,
          evidenceRequired: false,
          anchors: [],
        },
      ],
      bands: [],
    };
    const form = Object.assign(Object.create(MJTestFormComponentExtended.prototype) as MJTestFormComponentExtended, {
      cdr,
      RubricPublishedVersion: versionSnapshot,
      RubricSampleAnswers: [],
      RubricScoreResult: null,
      RubricWorkspaceLoaded: true,
      RubricLoading: false,
      rubricLoadSeq: 0,
      ActiveTab: 'rubrics',
      TagDraft: 'dirty',
      confirmService: { Confirm: vi.fn().mockResolvedValue(true) },
      parseJsonFields: vi.fn(),
      record: { ID: 't-1', RubricID: 'r-1', Dirty: true, Revert: vi.fn() },
    });

    form.OnRubricAnswersChange([{ criterionId: 'c-1', scaleLevelId: 'lv-1' }]);
    expect(form.RubricScoreResult?.normalizedScore).toBe(1);
    expect(form.RubricScoreResult?.passed).toBe(true);

    let resolveFirst!: (val: rubricLoader.LoadedRubricWorkspace) => void;
    let resolveSecond!: (val: rubricLoader.LoadedRubricWorkspace) => void;
    let loadCalls = 0;
    const loaderSpy = vi.spyOn(rubricLoader, 'LoadRubricWorkspace').mockImplementation(() => {
      loadCalls += 1;
      return new Promise((resolve) => {
        if (loadCalls === 1) resolveFirst = resolve;
        else resolveSecond = resolve;
      });
    });

    try {
      Object.defineProperty(form, 'ProviderToUse', { configurable: true, get: () => ({ CurrentUser: null }) });
      const first = form.LoadRubricData();
      form.record.RubricID = 'r-2';
      const second = form.LoadRubricData();

      resolveSecond({ ...rubricLoader.CreateEmptyRubricWorkspace('r-2'), RubricName: 'Second Rubric' });
      await second;
      resolveFirst({ ...rubricLoader.CreateEmptyRubricWorkspace('r-1'), RubricName: 'STALE FIRST' });
      await first;

      expect(form.EffectiveRubricId).toBe('r-2');
      expect(form.RubricSourceLabel).toContain('Second Rubric');

      // Discard resets workspace loaded flag & clears stale score preview
      await form.DiscardChanges();
      expect(form.RubricScoreResult).toBeNull();
    } finally {
      loaderSpy.mockRestore();
    }
  });
});

describe('MJTestSuiteFormComponentExtended PR-4, PR-6, PR-8, PR-11 regressions', () => {
  const notifySpy = vi.fn();

  beforeEach(() => {
    notifySpy.mockReset();
    cdr.markForCheck.mockReset();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy }),
    });
  });

  it('defaults Canary eligibility run to latest Completed run, requires challenger override, and sends it to Testing.CreateCanaryDraft (PR-4)', async () => {
    const routeSpy = vi.fn().mockResolvedValue({ Success: true, Output: { SplitTestID: 'st-new' } });
    const openSpy = vi.fn();
    Object.defineProperty(SharedService, 'Instance', {
      configurable: true,
      get: () => ({ CreateSimpleNotification: notifySpy, OpenEntityRecord: openSpy }),
    });

    const form = Object.assign(Object.create(MJTestSuiteFormComponentExtended.prototype) as MJTestSuiteFormComponentExtended, {
      cdr,
      record: makeConfigRecord({ schemaVersion: 1, canaryTemplate: { defaultTrafficPct: 15 } }),
      RunsLoaded: true,
      SuiteRuns: [
        { ID: 'sr-failed', Status: 'Failed' },
        { ID: 'sr-completed', Status: 'Completed' },
      ],
      CanaryDraftSuiteRunId: '',
      CanaryDraftName: '',
      CanaryDraftTargetType: 'Agent',
      CanaryDraftTargetId: 'agent-uuid-1',
      CanaryDraftChallengerModelId: '',
      CanaryDraftChallengerVendorId: '',
      CanaryDraftChallengerConfigId: '',
      CanaryDraftChallengerEffortLevel: null,
      CanaryDraftChallengerMaxTokens: null,
      CanaryDraftChallengerPolicyJson: '',
      CanaryDraftError: null,
      IsCreatingCanary: false,
      ShowCanaryDraftDialog: false,
    });
    Object.defineProperty(form, 'ProviderToUse', {
      configurable: true,
      get: () => ({ RouteOperation: routeSpy }),
    });

    form.OpenCanaryDraftDialog();
    expect(form.CanaryDraftSuiteRunId).toBe('sr-completed');

    // Rejects A/A experiment with no challenger override
    await form.OnCreateCanaryDraft();
    expect(routeSpy).not.toHaveBeenCalled();
    expect(form.CanaryDraftError).toContain('at least one challenger override');

    // Accepts and forwards challenger override
    form.CanaryDraftChallengerModelId = 'model-challenger-1';
    form.CanaryDraftChallengerMaxTokens = 2048;
    await form.OnCreateCanaryDraft();
    expect(routeSpy).toHaveBeenCalledWith(
      'Testing.CreateCanaryDraft',
      expect.objectContaining({
        EligibilitySuiteRunID: 'sr-completed',
        ChallengerModelID: 'model-challenger-1',
        ChallengerMaxTokens: 2048,
      }),
      expect.any(Object),
    );
  });

  it('saves and restores every suite form preference key including selectedTags round-trip (PR-6)', async () => {
    let stored: string | undefined;
    Object.defineProperty(UserInfoEngine, 'Instance', {
      configurable: true,
      get: () => ({
        UserSettings: [],
        GetSetting: () => stored,
        SetSettingDebounced: (_key: string, value: string) => { stored = value; },
      }),
    });
    const form = Object.assign(Object.create(MJTestSuiteFormComponentExtended.prototype) as MJTestSuiteFormComponentExtended, {
      cdr,
      ActiveTab: 'overview',
      CohortFilter: 'All',
      AnalyticsView: 'summary',
      AnalyticsTimeRange: '30d',
      SelectedTags: [],
      MatrixSortBy: 'sequence',
      MatrixSortAsc: true,
      FiltersCollapsed: false,
      ShowShortcuts: false,
      MatrixLoaded: true,
      triggerTabDataLoad: vi.fn(),
      reloadMatrixData: vi.fn(),
      renderChart: vi.fn(),
    });
    Object.defineProperty(form, 'ProviderToUse', { configurable: true, get: () => ({ CurrentUser: null }) });

    form.ChangeTab('analytics');
    form.OnSetCohortFilter('HeldOut');
    form.SetAnalyticsView('matrix');
    form.SetTimeRange('90d');
    form.ToggleTagFilter('smoke');
    form.ToggleMatrixSort('name');
    form.ToggleFilters();
    await form.ToggleShortcuts();

    const restored = Object.assign(Object.create(MJTestSuiteFormComponentExtended.prototype) as MJTestSuiteFormComponentExtended, {
      cdr,
      ActiveTab: 'overview',
      CohortFilter: 'All',
      AnalyticsView: 'summary',
      AnalyticsTimeRange: '30d',
      SelectedTags: [],
      MatrixSortBy: 'sequence',
      MatrixSortAsc: true,
      FiltersCollapsed: false,
      ShowShortcuts: false,
    });
    restored.RestoreSuiteFormPrefs();
    expect(restored.ActiveTab).toBe('analytics');
    expect(restored.CohortFilter).toBe('HeldOut');
    expect(restored.AnalyticsView).toBe('matrix');
    expect(restored.AnalyticsTimeRange).toBe('90d');
    expect(restored.SelectedTags).toEqual(['smoke']);
    expect(restored.MatrixSortBy).toBe('name');
    expect(restored.MatrixSortAsc).toBe(true);
    expect(restored.FiltersCollapsed).toBe(true);
    expect(restored.ShowShortcuts).toBe(true);
  });

  it('confirms wider effect before changing test-level rubric and reverts on cancel or save failure (PR-8)', async () => {
    const confirmSpy = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    const testEntity = {
      InnerLoad: vi.fn().mockResolvedValue(true),
      RubricID: 'rubric-old' as string | null,
      Save: vi.fn().mockResolvedValueOnce(false),
      LatestResult: { CompleteMessage: 'Forbidden' },
    };
    const form = Object.assign(Object.create(MJTestSuiteFormComponentExtended.prototype) as MJTestSuiteFormComponentExtended, {
      cdr,
      confirmService: { Confirm: confirmSpy },
      MemberRubricByTestId: new Map<string, string | null>([['t-1', 'rubric-old']]),
    });
    Object.defineProperty(form, 'ProviderToUse', {
      configurable: true,
      get: () => ({
        CurrentUser: { ID: 'u-1' },
        GetEntityObject: vi.fn().mockResolvedValue(testEntity),
      }),
    });
    const row = { TestID: 't-1', Test: 'My Test' } as Parameters<MJTestSuiteFormComponentExtended['OnSetMemberRubricOverride']>[0];

    // Cancelled confirmation does not save and preserves previous map entry
    const mapBeforeCancel = form.MemberRubricByTestId;
    await form.OnSetMemberRubricOverride(row, 'rubric-new');
    expect(confirmSpy).toHaveBeenCalledWith(expect.stringContaining('every suite'));
    expect(testEntity.Save).not.toHaveBeenCalled();
    expect(form.GetMemberRubricId(row)).toBe('rubric-old');
    expect(form.MemberRubricByTestId).not.toBe(mapBeforeCancel);

    // Failed save reverts value with new map instance
    await form.OnSetMemberRubricOverride(row, 'rubric-new');
    expect(testEntity.Save).toHaveBeenCalledTimes(1);
    expect(form.GetMemberRubricId(row)).toBe('rubric-old');
    expect(notifySpy).toHaveBeenCalledWith('Forbidden', 'error', 4000);
  });

  it('sets Harbor preview ShowActions=false in suite form template (PR-11)', () => {
    const html = readFileSync(resolve(__dirname, 'test-suite-form.component.html'), 'utf8');
    const start = html.indexOf('<mj-harbor-import-preview');
    const block = html.slice(start, html.indexOf('</mj-harbor-import-preview>', start));
    expect(block).toContain('[ShowActions]="false"');
  });
});
