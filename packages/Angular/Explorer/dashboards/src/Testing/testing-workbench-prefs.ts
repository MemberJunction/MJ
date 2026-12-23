/**
 * @fileoverview Typed per-user persistence helpers for the Unified Testing Workbench.
 *
 * Strictly uses `UserInfoEngine.Instance` (`MJ: User Settings`) matching `PARITY_AUDIT.md` §5
 * keys — zero `localStorage` or `sessionStorage`.
 */

import { UserInfoEngine } from '@memberjunction/core-entities';

/** `MJ: User Settings` key for Testing Workbench layout/splitter/drawer prefs. */
export const TESTING_WORKBENCH_PREFS_KEY = 'mj.testing.workbench.prefs.v1' as const;

/** `MJ: User Settings` key for Testing Workbench filter/matrix/canary prefs. */
export const TESTING_WORKBENCH_FILTERS_KEY = 'mj.testing.workbench.filters.v1' as const;

/** Persisted layout preferences for the Unified Testing Workbench. */
export interface TestingWorkbenchPrefs {
  ActiveView: string;
  ActiveSuiteId: string | null;
  TopologyExpanded: boolean;
  CopilotOpen: boolean;
  CopilotWidthPx: number;
  Splitters: {
    SuitesLeftPct: number;
    TapeLeftPct: number;
    CalibrationLeftPct: number;
  };
}

/** Persisted filter preferences for the Unified Testing Workbench. */
export interface TestingWorkbenchFilters {
  OverviewCohort: string;
  Matrix: {
    Trials: number;
    PassK: number;
    SelectedModelId: string | null;
  };
  Canary: {
    SelectedCanaryId: string | null;
    DenominatorMode: 'Evaluated Only' | 'Full Cohort';
  };
  Calibration: {
    Threshold: number | null;
  };
}

/** Factory defaults restored by Reset Layout. */
export const DEFAULT_TESTING_WORKBENCH_PREFS: Readonly<TestingWorkbenchPrefs> = {
  ActiveView: 'dashboard',
  ActiveSuiteId: null,
  TopologyExpanded: false,
  CopilotOpen: false,
  CopilotWidthPx: 420,
  Splitters: {
    SuitesLeftPct: 30,
    TapeLeftPct: 54,
    CalibrationLeftPct: 55,
  },
};

/** Factory defaults for workbench filters. */
export const DEFAULT_TESTING_WORKBENCH_FILTERS: Readonly<TestingWorkbenchFilters> = {
  OverviewCohort: 'all',
  Matrix: {
    Trials: 3,
    PassK: 1,
    SelectedModelId: null,
  },
  Canary: {
    SelectedCanaryId: null,
    DenominatorMode: 'Evaluated Only',
  },
  Calibration: {
    Threshold: null,
  },
};

/** Clamp a splitter percentage into a safe usable range. */
export function ClampSplitterPct(value: number, minPct = 25, maxPct = 75): number {
  if (!Number.isFinite(value)) {
    return 50;
  }
  return Math.max(minPct, Math.min(maxPct, Math.round(value)));
}

/** Clamp copilot drawer width into a safe pixel range. */
export function ClampCopilotWidth(value: number): number {
  if (!Number.isFinite(value)) {
    return DEFAULT_TESTING_WORKBENCH_PREFS.CopilotWidthPx;
  }
  return Math.max(300, Math.min(680, Math.round(value)));
}

/** Clone factory layout defaults cleanly. */
export function CreateDefaultWorkbenchPrefs(): TestingWorkbenchPrefs {
  return {
    ...DEFAULT_TESTING_WORKBENCH_PREFS,
    Splitters: { ...DEFAULT_TESTING_WORKBENCH_PREFS.Splitters },
  };
}

/** Clone factory filter defaults cleanly. */
export function CreateDefaultWorkbenchFilters(): TestingWorkbenchFilters {
  return {
    ...DEFAULT_TESTING_WORKBENCH_FILTERS,
    Matrix: { ...DEFAULT_TESTING_WORKBENCH_FILTERS.Matrix },
    Canary: { ...DEFAULT_TESTING_WORKBENCH_FILTERS.Canary },
    Calibration: { ...DEFAULT_TESTING_WORKBENCH_FILTERS.Calibration },
  };
}

/** Read layout prefs from `UserInfoEngine.Instance`, falling back to defaults cleanly. */
export function LoadTestingWorkbenchPrefs(): TestingWorkbenchPrefs {
  const defaults = CreateDefaultWorkbenchPrefs();
  try {
    const raw = UserInfoEngine.Instance.GetSetting(TESTING_WORKBENCH_PREFS_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<TestingWorkbenchPrefs>;
    return {
      ActiveView: typeof parsed.ActiveView === 'string' ? parsed.ActiveView : defaults.ActiveView,
      ActiveSuiteId: typeof parsed.ActiveSuiteId === 'string' ? parsed.ActiveSuiteId : null,
      TopologyExpanded: typeof parsed.TopologyExpanded === 'boolean' ? parsed.TopologyExpanded : defaults.TopologyExpanded,
      CopilotOpen: typeof parsed.CopilotOpen === 'boolean' ? parsed.CopilotOpen : defaults.CopilotOpen,
      CopilotWidthPx: typeof parsed.CopilotWidthPx === 'number' ? ClampCopilotWidth(parsed.CopilotWidthPx) : defaults.CopilotWidthPx,
      Splitters: {
        SuitesLeftPct: typeof parsed.Splitters?.SuitesLeftPct === 'number'
          ? ClampSplitterPct(parsed.Splitters.SuitesLeftPct, 20, 60)
          : defaults.Splitters.SuitesLeftPct,
        TapeLeftPct: typeof parsed.Splitters?.TapeLeftPct === 'number'
          ? ClampSplitterPct(parsed.Splitters.TapeLeftPct, 30, 72)
          : defaults.Splitters.TapeLeftPct,
        CalibrationLeftPct: typeof parsed.Splitters?.CalibrationLeftPct === 'number'
          ? ClampSplitterPct(parsed.Splitters.CalibrationLeftPct, 30, 72)
          : defaults.Splitters.CalibrationLeftPct,
      },
    };
  } catch {
    return defaults;
  }
}

/** Debounced write of layout prefs to `UserInfoEngine.Instance`. */
export function SaveTestingWorkbenchPrefs(prefs: TestingWorkbenchPrefs): void {
  try {
    UserInfoEngine.Instance.SetSettingDebounced(TESTING_WORKBENCH_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Non-fatal in headless tests without initialized UserInfoEngine
  }
}

/** Read filter prefs from `UserInfoEngine.Instance`, falling back to defaults cleanly. */
export function LoadTestingWorkbenchFilters(): TestingWorkbenchFilters {
  const defaults = CreateDefaultWorkbenchFilters();
  try {
    const raw = UserInfoEngine.Instance.GetSetting(TESTING_WORKBENCH_FILTERS_KEY);
    if (!raw) {
      return defaults;
    }
    const parsed = JSON.parse(raw) as Partial<TestingWorkbenchFilters>;
    return {
      OverviewCohort: typeof parsed.OverviewCohort === 'string' ? parsed.OverviewCohort : defaults.OverviewCohort,
      Matrix: {
        Trials: typeof parsed.Matrix?.Trials === 'number' && parsed.Matrix.Trials > 0
          ? Math.round(parsed.Matrix.Trials)
          : defaults.Matrix.Trials,
        PassK: typeof parsed.Matrix?.PassK === 'number' && parsed.Matrix.PassK > 0
          ? Math.round(parsed.Matrix.PassK)
          : defaults.Matrix.PassK,
        SelectedModelId: typeof parsed.Matrix?.SelectedModelId === 'string' ? parsed.Matrix.SelectedModelId : null,
      },
      Canary: {
        SelectedCanaryId: typeof parsed.Canary?.SelectedCanaryId === 'string' ? parsed.Canary.SelectedCanaryId : null,
        DenominatorMode: parsed.Canary?.DenominatorMode === 'Full Cohort' ? 'Full Cohort' : 'Evaluated Only',
      },
      Calibration: {
        Threshold:
          typeof parsed.Calibration?.Threshold === 'number' &&
          Number.isFinite(parsed.Calibration.Threshold) &&
          parsed.Calibration.Threshold >= 0 &&
          parsed.Calibration.Threshold <= 1
            ? parsed.Calibration.Threshold
            : null,
      },
    };
  } catch {
    return defaults;
  }
}

/** Debounced write of filter prefs to `UserInfoEngine.Instance`. */
export function SaveTestingWorkbenchFilters(filters: TestingWorkbenchFilters): void {
  try {
    UserInfoEngine.Instance.SetSettingDebounced(TESTING_WORKBENCH_FILTERS_KEY, JSON.stringify(filters));
  } catch {
    // Non-fatal in headless tests without initialized UserInfoEngine
  }
}
