/** Default bottom drill-down pane size as a percentage of the vertical split container. */
export const DEFAULT_DRILLDOWN_SPLIT_SIZE = 42;

/** Minimum bottom drill-down pane size percentage so the tab strip and grid remain legible. */
export const MIN_DRILLDOWN_SPLIT_SIZE = 20;

/** Maximum bottom drill-down pane size percentage so the chart or pivot canvas stays visible. */
export const MAX_DRILLDOWN_SPLIT_SIZE = 75;

/**
 * Serializable filter predicate persisted inside a drill-down tab so tabs can be saved into
 * `DisplayState.viewTypeConfigs` or `UserInfoEngine` and re-hydrated against loaded records.
 */
export interface DrilldownTabPredicate {
  /** Entity field name to match against loaded records. */
  Field: string;
  /** Optional human-readable field label for rendering tab tooltips and chips. */
  FieldLabel?: string;
  /** Target formatted value, or `null` when matching blank/empty values or an `ExcludeValues` rollup. */
  Value: string | null;
  /** True when the predicate targets null/empty values (`(Blank)`). */
  IsBlank?: boolean;
  /**
   * Optional list of top-N formatted category values excluded by an "Other" rollup slice
   * (matches all records whose formatted field value is NOT in `ExcludeValues`).
   */
  ExcludeValues?: string[];
}

/**
 * Serializable representation of an open drill-down tab (no raw record arrays).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PersistedDrilldownTab {
  /** Deterministic canonical identifier derived from `filterPredicates` for deduplication. */
  id: string;
  /** Concise human-readable tab title (e.g. `Status: Active` or `West × Q1`). */
  label: string;
  /** Ordered field/value predicates defining which source records belong to this tab. */
  filterPredicates: DrilldownTabPredicate[];
  /** Optional semantic CSS color token matching the source chart slice/bar (e.g. `var(--mj-viz-1)`). */
  accentColor?: string;
}

/**
 * Runtime view-model pairing a persisted drill-down tab with its re-hydrated matching records.
 */
export interface HydratedDrilldownTab {
  Tab: PersistedDrilldownTab;
  Records: Record<string, unknown>[];
}

/**
 * Serializable drill-down state persisted in Chart/Pivot `DisplayState.viewTypeConfigs`
 * and in `UserInfoEngine` for unsaved/default views.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PersistedDrilldownState {
  drilldownTabs?: PersistedDrilldownTab[];
  activeDrilldownTabId?: string | null;
  drilldownSplitSize?: number;
}

/** Result of opening or focusing a drill-down tab. */
export interface OpenDrilldownTabResult {
  Tabs: PersistedDrilldownTab[];
  ActiveTabId: string;
  OpenedNew: boolean;
}

/** Result of closing a drill-down tab. */
export interface CloseDrilldownTabResult {
  Tabs: PersistedDrilldownTab[];
  ActiveTabId: string | null;
}

/**
 * Builds a deterministic, case-insensitive tab identifier from a list of filter predicates so
 * clicking the same Chart bar/slice/point or Pivot cell/row/column focuses the existing tab.
 */
export function BuildDrilldownTabId(predicates: readonly DrilldownTabPredicate[]): string {
  const normalized = predicates
    .map((p) => {
      const field = p.Field.trim().toLowerCase();
      if (Array.isArray(p.ExcludeValues) && p.ExcludeValues.length > 0) {
        const excluded = [...p.ExcludeValues]
          .map((v) => String(v).trim().toLowerCase())
          .sort()
          .join(',');
        return `${field}!in[${excluded}]`;
      }
      const val = p.IsBlank || p.Value == null ? '__blank__' : String(p.Value).trim().toLowerCase();
      return `${field}=${val}`;
    })
    .sort();
  return normalized.join('&');
}

/**
 * Opens `candidate` as a new tab, or activates the existing tab if one with the same `id` is
 * already open (preventing duplicate tabs for the same slice/cell).
 */
export function OpenOrFocusDrilldownTab(
  tabs: readonly PersistedDrilldownTab[],
  candidate: PersistedDrilldownTab
): OpenDrilldownTabResult {
  const existing = tabs.find((t) => t.id === candidate.id);
  if (existing) {
    return {
      Tabs: [...tabs],
      ActiveTabId: existing.id,
      OpenedNew: false,
    };
  }
  return {
    Tabs: [...tabs, candidate],
    ActiveTabId: candidate.id,
    OpenedNew: true,
  };
}

/**
 * Closes `tabIdToClose` and resolves the next active tab: prefers the adjacent tab at the same
 * index, falls back to the preceding tab when closing the last tab, or `null` when empty.
 */
export function CloseDrilldownTab(
  tabs: readonly PersistedDrilldownTab[],
  activeTabId: string | null,
  tabIdToClose: string
): CloseDrilldownTabResult {
  const closeIdx = tabs.findIndex((t) => t.id === tabIdToClose);
  if (closeIdx === -1) {
    return { Tabs: [...tabs], ActiveTabId: activeTabId };
  }

  const remaining = tabs.filter((t) => t.id !== tabIdToClose);
  if (remaining.length === 0) {
    return { Tabs: [], ActiveTabId: null };
  }

  if (activeTabId !== tabIdToClose) {
    const stillExists = activeTabId != null && remaining.some((t) => t.id === activeTabId);
    return {
      Tabs: remaining,
      ActiveTabId: stillExists ? activeTabId : remaining[0].id,
    };
  }

  const nextIdx = Math.min(closeIdx, remaining.length - 1);
  return {
    Tabs: remaining,
    ActiveTabId: remaining[nextIdx].id,
  };
}

/**
 * Filters loaded records against a tab's serialized `filterPredicates`, handling blank/null values
 * consistently with Chart and Pivot bucket formatting.
 */
export function FilterRecordsByDrilldownPredicates(
  records: readonly Record<string, unknown>[],
  predicates: readonly DrilldownTabPredicate[],
  blankLabel = '(Blank)'
): Record<string, unknown>[] {
  if (predicates.length === 0) {
    return [];
  }
  return records.filter((rec) => {
    for (const pred of predicates) {
      const raw = rec[pred.Field];
      const formatted = raw == null || String(raw).trim() === '' ? blankLabel : String(raw).trim();
      if (Array.isArray(pred.ExcludeValues) && pred.ExcludeValues.length > 0) {
        if (pred.ExcludeValues.some((excluded) => excluded.trim() === formatted)) {
          return false;
        }
      } else if (pred.IsBlank || pred.Value == null) {
        if (formatted !== blankLabel) {
          return false;
        }
      } else if (formatted !== String(pred.Value).trim()) {
        return false;
      }
    }
    return true;
  });
}

/** Re-hydrates every persisted tab with its currently matching records from `records`. */
export function HydrateDrilldownTabs(
  tabs: readonly PersistedDrilldownTab[],
  records: readonly Record<string, unknown>[],
  blankLabel = '(Blank)'
): HydratedDrilldownTab[] {
  return tabs.map((tab) => ({
    Tab: tab,
    Records: FilterRecordsByDrilldownPredicates(records, tab.filterPredicates, blankLabel),
  }));
}

/** Clamps a persisted split-pane percentage into `[MIN_DRILLDOWN_SPLIT_SIZE, MAX_DRILLDOWN_SPLIT_SIZE]`. */
export function ClampDrilldownSplitSize(size: number | null | undefined): number {
  if (typeof size !== 'number' || !Number.isFinite(size)) {
    return DEFAULT_DRILLDOWN_SPLIT_SIZE;
  }
  return Math.max(MIN_DRILLDOWN_SPLIT_SIZE, Math.min(MAX_DRILLDOWN_SPLIT_SIZE, Math.round(size)));
}

/** Validates and deduplicates persisted drill-down tabs loaded from JSON metadata or user settings. */
export function NormalizePersistedDrilldownTabs(rawTabs: unknown): PersistedDrilldownTab[] {
  if (!Array.isArray(rawTabs)) {
    return [];
  }
  const seen = new Set<string>();
  const normalized: PersistedDrilldownTab[] = [];
  for (const item of rawTabs) {
    if (!item || typeof item !== 'object') {
      continue;
    }
    const candidate = item as Partial<PersistedDrilldownTab>;
    if (!Array.isArray(candidate.filterPredicates) || candidate.filterPredicates.length === 0) {
      continue;
    }
    const predicates: DrilldownTabPredicate[] = [];
    for (const rawPred of candidate.filterPredicates) {
      if (!rawPred || typeof rawPred !== 'object') {
        continue;
      }
      const p = rawPred as Partial<DrilldownTabPredicate>;
      if (typeof p.Field !== 'string' || p.Field.trim().length === 0) {
        continue;
      }
      const excludeValues = Array.isArray(p.ExcludeValues)
        ? p.ExcludeValues.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim())
        : [];
      predicates.push({
        Field: p.Field.trim(),
        ...(typeof p.FieldLabel === 'string' && p.FieldLabel.trim().length > 0 ? { FieldLabel: p.FieldLabel.trim() } : {}),
        Value: excludeValues.length > 0 || p.IsBlank || p.Value == null ? null : String(p.Value),
        IsBlank: excludeValues.length === 0 && Boolean(p.IsBlank || p.Value == null),
        ...(excludeValues.length > 0 ? { ExcludeValues: excludeValues } : {}),
      });
    }
    if (predicates.length === 0) {
      continue;
    }
    const id = typeof candidate.id === 'string' && candidate.id.trim().length > 0
      ? candidate.id.trim()
      : BuildDrilldownTabId(predicates);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const label = typeof candidate.label === 'string' && candidate.label.trim().length > 0
      ? candidate.label.trim()
      : predicates.map((p) => `${p.FieldLabel ?? p.Field}: ${p.IsBlank ? '(Blank)' : String(p.Value)}`).join(' × ');
    const accentColor = typeof candidate.accentColor === 'string' && candidate.accentColor.trim().length > 0
      ? candidate.accentColor.trim()
      : undefined;
    normalized.push({
      id,
      label,
      filterPredicates: predicates,
      ...(accentColor ? { accentColor } : {}),
    });
  }
  return normalized;
}

/** Resolves a valid active tab ID from `tabs`, falling back to the first tab or `null`. */
export function ResolveActiveDrilldownTabId(
  tabs: readonly PersistedDrilldownTab[],
  preferredId: string | null | undefined
): string | null {
  if (tabs.length === 0) {
    return null;
  }
  if (preferredId && tabs.some((t) => t.id === preferredId)) {
    return preferredId;
  }
  return tabs[0].id;
}
