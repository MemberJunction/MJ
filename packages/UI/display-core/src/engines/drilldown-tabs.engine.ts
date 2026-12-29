/**
 * Pure L0 Drilldown Tabs & Date-Bucket Range Engine.
 * Framework-free, MJ-free state transitions, in-memory predicate hydration,
 * ISO date-bucket range parsing (`YYYY-MM`, `YYYY-Q#`, `YYYY-W##`, `YYYY`, `YYYY-MM-DD`),
 * and SQL-safe half-open `[StartDate, EndExclusiveDate)` filter generation.
 */

import type { DisplayRecord, IDataFieldSchema, IDatasetSchema } from '../types/dataset-schema.js';

/** Default bottom drill-down pane size as a percentage of the vertical split container. */
export const DEFAULT_DRILLDOWN_SPLIT_SIZE = 42; // Balanced split keeping chart/map clearly visible above grid

/** Minimum bottom drill-down pane size percentage so the tab strip and grid remain legible. */
export const MIN_DRILLDOWN_SPLIT_SIZE = 20; // Prevents collapsing tab bar and header rows

/** Maximum bottom drill-down pane size percentage so the visualization stays visible above. */
export const MAX_DRILLDOWN_SPLIT_SIZE = 75; // Reserves at least 25% height for parent visualization

const MONTHS_PER_YEAR = 12; // Standard Gregorian calendar months per year
const MONTHS_PER_QUARTER = 3; // Standard calendar months per quarter
const DAYS_PER_WEEK = 7; // Standard ISO week duration in days
const ISO_THURSDAY_OFFSET = 4; // ISO-8601 week 1 always contains January 4th
const MS_PER_DAY = 86_400_000; // Milliseconds in one UTC calendar day
const MIN_YEAR_BUCKET = 1900; // Lower bound for 4-digit year bucket recognition
const MAX_YEAR_BUCKET = 2200; // Upper bound for 4-digit year bucket recognition
const MAX_ISO_WEEK = 53; // Maximum valid ISO-8601 week number in a calendar year
const MAX_DAYS_PER_MONTH = 31; // Upper calendar day bound for ISO date validation

const YEAR_MONTH_RE = /^(\d{4})-(\d{2})$/;
const YEAR_QUARTER_RE = /^(\d{4})-Q([1-4])$/i;
const YEAR_WEEK_RE = /^(\d{4})-W(\d{2})$/i;
const YEAR_DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const YEAR_ONLY_RE = /^(\d{4})$/;

/** Half-open ISO calendar date range `[StartDate, EndExclusiveDate)` safe for SQL Server & PostgreSQL. */
export interface DrilldownDateRange {
  Field: string;
  StartDate: string;
  EndExclusiveDate: string;
  Negate?: boolean;
}

/**
 * Serializable filter predicate persisted inside a drill-down tab so tabs can be saved into
 * `DisplayState.viewTypeConfigs` or user preferences and re-hydrated against loaded records.
 */
export interface DrilldownTabPredicate {
  /** Field name to match against loaded records. */
  Field: string;
  /** Optional human-readable field label for rendering tab tooltips and chips. */
  FieldLabel?: string;
  /** Target formatted scalar value, or `null` when matching blank values or `ExcludeValues`. */
  Value: string | null;
  /** True when the predicate targets null/empty values (`(Blank)`). */
  IsBlank?: boolean;
  /** Optional list of formatted category values excluded by an "Other" rollup slice. */
  ExcludeValues?: string[];
  /** Optional inclusive ISO start date (`YYYY-MM-DD`) for date-bucketed drilldowns. */
  StartDate?: string;
  /** Optional exclusive ISO end date (`YYYY-MM-DD`) for date-bucketed drilldowns. */
  EndExclusiveDate?: string;
}

/** Serializable representation of an open drill-down tab (no raw record arrays). */
export interface PersistedDrilldownTab {
  /** Deterministic canonical identifier derived from `filterPredicates` for deduplication. */
  id: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Concise human-readable tab title (e.g. `2025-12` or `West × Q1`). */
  label: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Ordered field/value predicates defining which source records belong to this tab. */
  filterPredicates: DrilldownTabPredicate[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  /** Optional semantic CSS color token matching the source chart slice/bar (e.g. `var(--mj-viz-1)`). */
  accentColor?: string; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
}

/** Runtime view-model pairing a persisted drill-down tab with its re-hydrated matching records. */
export interface HydratedDrilldownTab {
  Tab: PersistedDrilldownTab;
  Records: DisplayRecord[];
}

/** Serializable drill-down state persisted in view-type configs. */
export interface PersistedDrilldownState {
  drilldownTabs?: PersistedDrilldownTab[]; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  activeDrilldownTabId?: string | null; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
  drilldownSplitSize?: number; // case-violation-ok-legacy-back-compat: persisted DisplayState JSON key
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

/** SQL-safe drilldown filter payload separating scalar predicates from half-open date ranges. */
export interface SqlDrilldownFilterPayload {
  Filters: Array<{
    Field: string;
    Value: unknown;
    IsBlank?: boolean;
    ExcludeValues?: string[];
    StartDate?: string;
    EndExclusiveDate?: string;
  }>;
  DateRanges: DrilldownDateRange[];
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatUtcIsoDate(year: number, monthIndex0: number, day: number): string {
  const dt = new Date(Date.UTC(year, monthIndex0, day));
  return `${dt.getUTCFullYear()}-${pad2(dt.getUTCMonth() + 1)}-${pad2(dt.getUTCDate())}`;
}

/**
 * Extracts a safe primitive string from an untrusted UI/chart value — never produces `"[object Object]"`
 * or leaks an object into SQL parameter binding.
 */
export function NormalizeDrilldownScalarValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === 'string') return raw;
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    return formatUtcIsoDate(raw.getUTCFullYear(), raw.getUTCMonth(), raw.getUTCDate());
  }
  if (typeof raw === 'object') {
    const obj = raw as Record<string, unknown>;
    for (const key of ['value', 'Value', 'label', 'Label', 'category', 'Category', 'name', 'Name', 'id', 'ID']) {
      const candidate = obj[key];
      if (typeof candidate === 'string' || typeof candidate === 'number' || typeof candidate === 'boolean') {
        return String(candidate);
      }
    }
    return null;
  }
  return String(raw);
}

/**
 * Parses a chart/pivot date-bucket label (`YYYY-MM`, `YYYY-Q1..Q4`, `YYYY-W##`, `YYYY-MM-DD`,
 * or `YYYY` when `allowYearOnly` is true) into a half-open ISO date range `[StartDate, EndExclusiveDate)`.
 */
export function ParseDateBucketRange(
  bucketLabel: string | null | undefined,
  allowYearOnly: boolean = false,
): { StartDate: string; EndExclusiveDate: string } | null {
  if (!bucketLabel) return null;
  const trimmed = bucketLabel.trim();
  if (!trimmed) return null;

  const ym = YEAR_MONTH_RE.exec(trimmed);
  if (ym) {
    const year = Number(ym[1]);
    const month = Number(ym[2]);
    if (month < 1 || month > MONTHS_PER_YEAR) return null;
    const nextYear = month === MONTHS_PER_YEAR ? year + 1 : year;
    const nextMonth = month === MONTHS_PER_YEAR ? 1 : month + 1;
    return {
      StartDate: `${year}-${pad2(month)}-01`,
      EndExclusiveDate: `${nextYear}-${pad2(nextMonth)}-01`,
    };
  }

  const yq = YEAR_QUARTER_RE.exec(trimmed);
  if (yq) {
    const year = Number(yq[1]);
    const q = Number(yq[2]);
    const startMonth = (q - 1) * MONTHS_PER_QUARTER + 1;
    const endMonthRaw = startMonth + MONTHS_PER_QUARTER;
    const endYear = endMonthRaw > MONTHS_PER_YEAR ? year + 1 : year;
    const endMonth = endMonthRaw > MONTHS_PER_YEAR ? 1 : endMonthRaw;
    return {
      StartDate: `${year}-${pad2(startMonth)}-01`,
      EndExclusiveDate: `${endYear}-${pad2(endMonth)}-01`,
    };
  }

  const yw = YEAR_WEEK_RE.exec(trimmed);
  if (yw) {
    const year = Number(yw[1]);
    const week = Number(yw[2]);
    if (week < 1 || week > MAX_ISO_WEEK) return null;
    const jan4 = new Date(Date.UTC(year, 0, ISO_THURSDAY_OFFSET));
    const jan4Dow = jan4.getUTCDay() || DAYS_PER_WEEK;
    const week1Monday = new Date(Date.UTC(year, 0, ISO_THURSDAY_OFFSET - (jan4Dow - 1)));
    const startMs = week1Monday.getTime() + (week - 1) * DAYS_PER_WEEK * MS_PER_DAY;
    const endMs = startMs + DAYS_PER_WEEK * MS_PER_DAY;
    const s = new Date(startMs);
    const e = new Date(endMs);
    return {
      StartDate: formatUtcIsoDate(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()),
      EndExclusiveDate: formatUtcIsoDate(e.getUTCFullYear(), e.getUTCMonth(), e.getUTCDate()),
    };
  }

  const yd = YEAR_DAY_RE.exec(trimmed);
  if (yd) {
    const year = Number(yd[1]);
    const month = Number(yd[2]);
    const day = Number(yd[3]);
    if (month < 1 || month > MONTHS_PER_YEAR || day < 1 || day > MAX_DAYS_PER_MONTH) return null;
    return {
      StartDate: formatUtcIsoDate(year, month - 1, day),
      EndExclusiveDate: formatUtcIsoDate(year, month - 1, day + 1),
    };
  }

  if (allowYearOnly) {
    const yOnly = YEAR_ONLY_RE.exec(trimmed);
    if (yOnly) {
      const year = Number(yOnly[1]);
      if (year >= MIN_YEAR_BUCKET && year <= MAX_YEAR_BUCKET) {
        return {
          StartDate: `${year}-01-01`,
          EndExclusiveDate: `${year + 1}-01-01`,
        };
      }
    }
  }

  return null;
}

function isDateSchemaField(fieldName: string, schema: IDatasetSchema | null | undefined): boolean {
  if (!schema) return false;
  const meta: IDataFieldSchema | undefined = schema.Fields.find(
    (f) => f.Name.trim().toLowerCase() === fieldName.trim().toLowerCase(),
  );
  return meta?.DataType === 'date' || meta?.DataType === 'datetime';
}

function parseRecordTimestampMs(raw: unknown): number | null {
  if (raw === null || raw === undefined) return null;
  if (raw instanceof Date) {
    const t = raw.getTime();
    return Number.isNaN(t) ? null : t;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const bareDay = YEAR_DAY_RE.exec(trimmed);
    if (bareDay) {
      return Date.UTC(Number(bareDay[1]), Number(bareDay[2]) - 1, Number(bareDay[3]));
    }
    const parsed = Date.parse(trimmed);
    return Number.isNaN(parsed) ? null : parsed;
  }
  return null;
}

function parseIsoDayStartMs(isoDate: string): number {
  const m = YEAR_DAY_RE.exec(isoDate.trim());
  if (m) {
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  return Date.parse(isoDate);
}

/**
 * Enriches a predicate with half-open `[StartDate, EndExclusiveDate)` bounds whenever its target
 * field is a date/datetime column (or its value is a canonical date-bucket token like `2025-12`).
 */
export function EnrichDrilldownPredicate(
  predicate: DrilldownTabPredicate,
  schema?: IDatasetSchema | null,
): DrilldownTabPredicate {
  const value = NormalizeDrilldownScalarValue(predicate.Value);
  if (predicate.IsBlank || (predicate.StartDate && predicate.EndExclusiveDate)) {
    return { ...predicate, Value: value };
  }
  const dateField = isDateSchemaField(predicate.Field, schema);
  if (value && value !== '(Blank)') {
    const parsed = ParseDateBucketRange(value, dateField);
    if (parsed && (dateField || !YEAR_ONLY_RE.test(value.trim()))) {
      return {
        ...predicate,
        Value: value,
        StartDate: parsed.StartDate,
        EndExclusiveDate: parsed.EndExclusiveDate,
      };
    }
  }
  return { ...predicate, Value: value };
}

/**
 * Filters in-memory `records` against `predicates`, supporting exact scalar equality,
 * `(Blank)` checks, `ExcludeValues` rollups, and half-open `[StartDate, EndExclusiveDate)` date ranges.
 */
export function FilterRecordsByDrilldownPredicates(
  records: readonly DisplayRecord[],
  predicates: readonly DrilldownTabPredicate[],
  schema?: IDatasetSchema | null,
  deniedFields?: ReadonlySet<string> | null,
): DisplayRecord[] {
  if (predicates.length === 0) return [...records];
  const enriched = predicates.map((p) => EnrichDrilldownPredicate(p, schema));

  return records.filter((rec) => {
    for (const p of enriched) {
      if (deniedFields?.has(p.Field.trim().toLowerCase())) {
        return false;
      }
      const raw = rec[p.Field];

      if (p.StartDate && p.EndExclusiveDate) {
        const ts = parseRecordTimestampMs(raw);
        if (ts === null) return false;
        const startMs = parseIsoDayStartMs(p.StartDate);
        const endMs = parseIsoDayStartMs(p.EndExclusiveDate);
        if (!(ts >= startMs && ts < endMs)) return false;
        continue;
      }

      if (Array.isArray(p.ExcludeValues) && p.ExcludeValues.length > 0) {
        const excludedSet = new Set(p.ExcludeValues.map((v) => v.trim().toLowerCase()));
        const text =
          raw === null || raw === undefined || String(raw).trim() === ''
            ? '(blank)'
            : String(raw).trim().toLowerCase();
        if (excludedSet.has(text)) return false;
        continue;
      }

      const isBlankVal = raw === null || raw === undefined || String(raw).trim() === '';
      if (p.IsBlank || p.Value === null || p.Value === '(Blank)') {
        if (!isBlankVal) return false;
        continue;
      }

      if (isBlankVal) return false;
      if (String(raw).trim().toLowerCase() !== p.Value.trim().toLowerCase()) {
        return false;
      }
    }
    return true;
  });
}

/** Re-hydrates persisted drill-down tabs with their matching rows from `records`. */
export function HydrateDrilldownTabs(
  tabs: readonly PersistedDrilldownTab[],
  records: readonly DisplayRecord[],
  schema?: IDatasetSchema | null,
  deniedFields?: ReadonlySet<string> | null,
): HydratedDrilldownTab[] {
  return tabs.map((tab) => ({
    Tab: tab,
    Records: FilterRecordsByDrilldownPredicates(records, tab.filterPredicates, schema, deniedFields),
  }));
}

/**
 * Converts drilldown predicates into SQL-safe `{ Filters, DateRanges }` so date buckets emit
 * half-open `[Field] >= StartDate AND [Field] < EndExclusiveDate` instead of failing string-to-date casts.
 */
export function BuildDrilldownSqlFilterPredicates(
  predicates: readonly DrilldownTabPredicate[],
  schema?: IDatasetSchema | null,
): SqlDrilldownFilterPayload {
  const filters: SqlDrilldownFilterPayload['Filters'] = [];
  const dateRanges: DrilldownDateRange[] = [];

  for (const rawPred of predicates) {
    const p = EnrichDrilldownPredicate(rawPred, schema);
    if (p.StartDate && p.EndExclusiveDate) {
      dateRanges.push({
        Field: p.Field,
        StartDate: p.StartDate,
        EndExclusiveDate: p.EndExclusiveDate,
      });
      continue;
    }

    if (Array.isArray(p.ExcludeValues) && p.ExcludeValues.length > 0) {
      const dateField = isDateSchemaField(p.Field, schema);
      const nonRangeExcluded: string[] = [];
      for (const ex of p.ExcludeValues) {
        const range = ParseDateBucketRange(ex, dateField);
        if (range && dateField) {
          dateRanges.push({
            Field: p.Field,
            StartDate: range.StartDate,
            EndExclusiveDate: range.EndExclusiveDate,
            Negate: true,
          });
        } else {
          nonRangeExcluded.push(ex);
        }
      }
      if (nonRangeExcluded.length > 0) {
        filters.push({ Field: p.Field, Value: null, IsBlank: false, ExcludeValues: nonRangeExcluded });
      }
      continue;
    }

    const isBlank = Boolean(p.IsBlank || p.Value === null || p.Value === '(Blank)');
    filters.push({
      Field: p.Field,
      Value: isBlank ? null : p.Value,
      IsBlank: isBlank,
    });
  }

  return { Filters: filters, DateRanges: dateRanges };
}

/**
 * Builds a deterministic, case-insensitive tab identifier from a list of filter predicates so
 * clicking the same Chart bar/slice/point or Pivot cell/row/column focuses the existing tab.
 */
export function BuildDrilldownTabId(predicates: readonly DrilldownTabPredicate[]): string {
  const normalized = predicates
    .map((p) => {
      const field = p.Field.trim().toLowerCase();
      if (p.StartDate && p.EndExclusiveDate) {
        return `${field}@[${p.StartDate},${p.EndExclusiveDate})`;
      }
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
  candidate: PersistedDrilldownTab,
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
  tabIdToClose: string,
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
    const stillValid = remaining.some((t) => t.id === activeTabId);
    return {
      Tabs: remaining,
      ActiveTabId: stillValid ? activeTabId : remaining[0]!.id,
    };
  }

  const nextIdx = Math.min(closeIdx, remaining.length - 1);
  return {
    Tabs: remaining,
    ActiveTabId: remaining[nextIdx]!.id,
  };
}

/** Clamps a persisted or dragged drill-down split pane size percentage to safe bounds. */
export function ClampDrilldownSplitSize(size: number | null | undefined): number {
  if (typeof size !== 'number' || !Number.isFinite(size)) {
    return DEFAULT_DRILLDOWN_SPLIT_SIZE;
  }
  return Math.max(MIN_DRILLDOWN_SPLIT_SIZE, Math.min(MAX_DRILLDOWN_SPLIT_SIZE, Math.round(size)));
}

/** Validates and normalizes persisted drill-down tabs loaded from untrusted JSON config. */
export function NormalizePersistedDrilldownTabs(raw: unknown): PersistedDrilldownTab[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const result: PersistedDrilldownTab[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<PersistedDrilldownTab>;
    if (!Array.isArray(obj.filterPredicates) || obj.filterPredicates.length === 0) continue;
    const predicates: DrilldownTabPredicate[] = [];
    for (const rawPred of obj.filterPredicates) {
      if (!rawPred || typeof rawPred !== 'object') continue;
      const p = rawPred as Partial<DrilldownTabPredicate>;
      if (typeof p.Field !== 'string' || !p.Field.trim()) continue;
      const pred: DrilldownTabPredicate = {
        Field: p.Field.trim(),
        Value: p.IsBlank ? null : NormalizeDrilldownScalarValue(p.Value),
      };
      if (typeof p.FieldLabel === 'string' && p.FieldLabel.trim()) pred.FieldLabel = p.FieldLabel.trim();
      if (p.IsBlank) pred.IsBlank = true;
      if (Array.isArray(p.ExcludeValues) && p.ExcludeValues.length > 0) {
        pred.ExcludeValues = p.ExcludeValues.map((v) => String(v));
      }
      if (typeof p.StartDate === 'string' && p.StartDate.trim()) pred.StartDate = p.StartDate.trim();
      if (typeof p.EndExclusiveDate === 'string' && p.EndExclusiveDate.trim()) {
        pred.EndExclusiveDate = p.EndExclusiveDate.trim();
      }
      predicates.push(pred);
    }
    if (predicates.length === 0) continue;
    const id = typeof obj.id === 'string' && obj.id.trim() ? obj.id.trim() : BuildDrilldownTabId(predicates);
    if (seen.has(id)) continue;
    seen.add(id);
    const label =
      typeof obj.label === 'string' && obj.label.trim()
        ? obj.label.trim()
        : predicates.map((p) => (p.IsBlank || p.Value == null ? '(Blank)' : p.Value)).join(' × ');
    const tab: PersistedDrilldownTab = { id, label, filterPredicates: predicates };
    if (typeof obj.accentColor === 'string' && obj.accentColor.trim()) {
      tab.accentColor = obj.accentColor.trim();
    }
    result.push(tab);
  }
  return result;
}

/** Resolves a valid active tab ID from `tabs`, falling back to the first tab or `null`. */
export function ResolveActiveDrilldownTabId(
  tabs: readonly PersistedDrilldownTab[],
  preferredId: string | null | undefined,
): string | null {
  if (tabs.length === 0) return null;
  if (preferredId && tabs.some((t) => t.id === preferredId)) {
    return preferredId;
  }
  return tabs[0]!.id;
}
