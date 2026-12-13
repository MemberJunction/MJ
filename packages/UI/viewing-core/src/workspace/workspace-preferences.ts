import { UserInfoEngine } from '@memberjunction/core-entities';
import type { ViewingFieldValue } from '../types/view-metadata.types.js';

/** User setting key for Data Explorer & View Workspace layout and density preferences. */
export const DATA_EXPLORER_LAYOUT_PREFS_KEY = 'mj.dataExplorer.layout.v1';

/** Grid row density options exposed in the View Workspace toolbar and Data Explorer. */
export type GridDensityMode = 'compact' | 'comfortable' | 'spacious';

/** Default left navigation panel width (px) balancing hierarchy readability with grid width. */
export const DEFAULT_NAV_PANEL_WIDTH = 280; // UX layout: balanced default left panel width

/** Minimum allowed navigation panel width (px) before entity names truncate excessively. */
export const MIN_NAV_PANEL_WIDTH = 180; // UX layout: minimum readable entity navigation rail width

/** Maximum allowed navigation panel width (px) so the main workspace remains usable. */
export const MAX_NAV_PANEL_WIDTH = 480; // UX layout: prevents nav panel from crowding main workspace

/** Default right record detail drawer width (px) for legible field labels and values. */
export const DEFAULT_DETAIL_DRAWER_WIDTH = 420; // UX layout: comfortable field label/value column width

/** Minimum allowed detail drawer width (px) to prevent cramped single-column stacking. */
export const MIN_DETAIL_DRAWER_WIDTH = 280; // UX layout: minimum legible detail drawer width

/** Maximum allowed detail drawer width (px) to keep the grid context visible. */
export const MAX_DETAIL_DRAWER_WIDTH = 720; // UX layout: caps detail drawer so grid retains context

/** Default debounce delay (ms) for coalescing split-pane drag updates before UserInfoEngine write. */
export const LAYOUT_PREF_SAVE_DEBOUNCE_MS = 400; // UX tuning: coalesces continuous split-pane drag writes

/** Mapping from grid density mode to row height in pixels for AG Grid rows. */
export const GRID_DENSITY_ROW_HEIGHT: Record<GridDensityMode, number> = {
  compact: 28,
  comfortable: 40,
  spacious: 52,
};

/**
 * Strongly typed persisted layout and density preferences stored in `UserInfoEngine.Instance`
 * under `'mj.dataExplorer.layout.v1'`.
 */
export interface DataExplorerLayoutPrefsV1 {
  version: 1; // case-violation-ok-legacy-back-compat: persisted JSON preference schema v1
  navWidth: number; // case-violation-ok-legacy-back-compat: persisted JSON preference schema v1
  navCollapsed: boolean; // case-violation-ok-legacy-back-compat: persisted JSON preference schema v1
  detailWidth: number; // case-violation-ok-legacy-back-compat: persisted JSON preference schema v1
  density: GridDensityMode; // case-violation-ok-legacy-back-compat: persisted JSON preference schema v1
}

/** Baseline defaults used when no persisted user layout setting exists yet. */
export const DEFAULT_DATA_EXPLORER_LAYOUT_PREFS: DataExplorerLayoutPrefsV1 = {
  version: 1,
  navWidth: DEFAULT_NAV_PANEL_WIDTH,
  navCollapsed: false,
  detailWidth: DEFAULT_DETAIL_DRAWER_WIDTH,
  density: 'comfortable',
};

const VALID_DENSITIES: readonly GridDensityMode[] = ['compact', 'comfortable', 'spacious'] as const;

let layoutSaveTimer: ReturnType<typeof setTimeout> | null = null;
let pendingSerializedPrefs: string | null = null;

function clampNumber(value: ViewingFieldValue, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return fallback;
  }
  return Math.min(max, Math.max(min, Math.round(value)));
}

function isGridDensityMode(value: ViewingFieldValue): value is GridDensityMode {
  return typeof value === 'string' && VALID_DENSITIES.includes(value as GridDensityMode);
}

/**
 * Normalizes untrusted JSON into bounded `DataExplorerLayoutPrefsV1` bounds.
 */
export function NormalizeDataExplorerLayoutPrefs(raw: ViewingFieldValue): DataExplorerLayoutPrefsV1 {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ...DEFAULT_DATA_EXPLORER_LAYOUT_PREFS };
  }

  const record = raw as Partial<Record<keyof DataExplorerLayoutPrefsV1, ViewingFieldValue>>;
  return {
    version: 1,
    navWidth: clampNumber(
      record.navWidth,
      DEFAULT_NAV_PANEL_WIDTH,
      MIN_NAV_PANEL_WIDTH,
      MAX_NAV_PANEL_WIDTH
    ),
    navCollapsed: typeof record.navCollapsed === 'boolean' ? record.navCollapsed : false,
    detailWidth: clampNumber(
      record.detailWidth,
      DEFAULT_DETAIL_DRAWER_WIDTH,
      MIN_DETAIL_DRAWER_WIDTH,
      MAX_DETAIL_DRAWER_WIDTH
    ),
    density: isGridDensityMode(record.density) ? record.density : 'comfortable',
  };
}

/**
 * Reads layout and density preferences strictly via `UserInfoEngine.Instance`.
 * Returns normalized defaults when unset or malformed. Never touches `localStorage`.
 */
export function ReadDataExplorerLayoutPrefs(): DataExplorerLayoutPrefsV1 {
  let raw: string | undefined;
  try {
    raw = UserInfoEngine.Instance.GetSetting(DATA_EXPLORER_LAYOUT_PREFS_KEY);
  } catch {
    return { ...DEFAULT_DATA_EXPLORER_LAYOUT_PREFS };
  }
  if (!raw || typeof raw !== 'string') {
    return { ...DEFAULT_DATA_EXPLORER_LAYOUT_PREFS };
  }

  try {
    return NormalizeDataExplorerLayoutPrefs(JSON.parse(raw));
  } catch {
    return { ...DEFAULT_DATA_EXPLORER_LAYOUT_PREFS };
  }
}

/**
 * Debounces persistence of `DataExplorerLayoutPrefsV1` into `UserInfoEngine.Instance`.
 */
export function WriteDataExplorerLayoutPrefsDebounced(
  prefs: DataExplorerLayoutPrefsV1,
  delayMs: number = LAYOUT_PREF_SAVE_DEBOUNCE_MS
): void {
  const normalized = NormalizeDataExplorerLayoutPrefs(prefs);
  pendingSerializedPrefs = JSON.stringify(normalized);

  if (layoutSaveTimer !== null) {
    clearTimeout(layoutSaveTimer);
  }

  layoutSaveTimer = setTimeout(() => {
    const payload = pendingSerializedPrefs;
    layoutSaveTimer = null;
    pendingSerializedPrefs = null;
    if (payload !== null) {
      void UserInfoEngine.Instance.SetSetting(DATA_EXPLORER_LAYOUT_PREFS_KEY, payload).catch((err: ViewingFieldValue) => {
        console.warn('Failed to persist Data Explorer layout preferences:', err);
      });
    }
  }, Math.max(0, delayMs));
}

/**
 * Immediately persists any queued debounced layout preference write via `UserInfoEngine.Instance`.
 */
export async function FlushDataExplorerLayoutPrefs(): Promise<void> {
  if (layoutSaveTimer !== null) {
    clearTimeout(layoutSaveTimer);
    layoutSaveTimer = null;
  }
  const payload = pendingSerializedPrefs;
  pendingSerializedPrefs = null;
  if (payload !== null) {
    await UserInfoEngine.Instance.SetSetting(DATA_EXPLORER_LAYOUT_PREFS_KEY, payload);
  }
}

/**
 * Cancels any pending debounced layout write without persisting (primarily for test teardown).
 */
export function CancelDataExplorerLayoutPrefs(): void {
  if (layoutSaveTimer !== null) {
    clearTimeout(layoutSaveTimer);
    layoutSaveTimer = null;
  }
  pendingSerializedPrefs = null;
}
