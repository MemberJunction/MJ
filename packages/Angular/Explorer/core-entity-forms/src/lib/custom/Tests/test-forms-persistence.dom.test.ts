import { beforeEach, describe, expect, it, vi } from 'vitest';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { SharedService } from '@memberjunction/ng-shared';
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

    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-override' } as never)).toBe('Overrides Suite Default');
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-match' } as never)).toBe('Pinned (Matches Default)');
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-inherit' } as never)).toBe('Inherits Suite Default');

    form.record.RubricID = null;
    expect(form.GetMemberRubricBadgeLabel({ TestID: 't-inherit' } as never)).toBe('No Rubric');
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
});
