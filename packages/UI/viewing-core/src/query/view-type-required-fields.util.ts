import {
  EntityFieldInfo,
  EntityInfo,
  PlatformSQL,
  UserInfo,
  type CompositeFilterDescriptor,
} from '@memberjunction/core';
import {
  CollectDisplayConfigRequiredFields,
  NormalizeBuiltInViewTypeName,
  type BuiltInViewTypeName,
  type IDisplayConfiguration,
} from '@memberjunction/display-core';

/**
 * Shared options for normalizing and filtering a projected field list against `EntityInfo`
 * metadata, master-detail bindings, universal refinements, FLS denials, and binary rules.
 */
export interface NormalizeProjectedFieldsOptions {
  /** Always include all `entity.PrimaryKeys` (default `true`). */
  EnsurePrimaryKeys?: boolean;
  /**
   * When `true` (default), drops names not present on `entity.Fields` and rewrites matching
   * names to canonical entity casing. Set `false` for `ComputeFieldsList` Grid projections
   * that intentionally include synthetic timestamp columns (`__mj_CreatedAt`, `__mj_UpdatedAt`).
   */
  ValidateAgainstEntity?: boolean;
  /** Active `OrderBy` clause whose referenced entity columns should be preserved. */
  OrderBy?: string | PlatformSQL | null;
  /** Additional display/config sources scanned for master-detail/drilldown parent-row bindings. */
  DetailSources?: ReadonlyArray<unknown>;
  /** Canonical `IDisplayConfiguration` whose `universalSettings` (`clientFilter`, `sort`, `conditionalFormatRules`) require columns. */
  DisplayConfig?: IDisplayConfiguration | null;
  /** Acting user used to omit FLS-denied fields from the projected list. */
  User?: UserInfo | null;
  /** Explicit denied-read field names merged with `EntityInfo.GetEffectiveDeniedReadFields(User)`. */
  DeniedReadFields?: ReadonlySet<string>;
  /** Whether binary columns are permitted in the projected list (default `false`). */
  IncludeBinaryFields?: boolean;
}

/**
 * Options passed to {@link ResolveViewTypeRequiredFields} controlling OrderBy preservation,
 * master-detail/drilldown parent-row bindings, universal client refinements, and FLS/binary filtering.
 */
export interface ResolveViewTypeRequiredFieldsOptions {
  /** Active `OrderBy` clause whose referenced entity columns should be preserved in the projection. */
  OrderBy?: string | PlatformSQL | null;
  /** Additional display/config sources scanned for master-detail/drilldown parent-row field bindings. */
  DetailSources?: ReadonlyArray<unknown>;
  /** Canonical `IDisplayConfiguration` checked for `universalSettings` (`searchText`, `clientFilter`, `sort`, `conditionalFormatRules`). */
  DisplayConfig?: IDisplayConfiguration | null;
  /** When `true`, free-text client search is active across all columns, so narrowing falls back to `null`. */
  ClientSearchActive?: boolean;
  /** Acting user used to omit FLS-denied fields from the resolved field list. */
  User?: UserInfo | null;
  /** Explicit denied-read field names merged with `EntityInfo.GetEffectiveDeniedReadFields(User)`. */
  DeniedReadFields?: ReadonlySet<string>;
  /** Whether binary columns are permitted in the resolved field list (default `false`). */
  IncludeBinaryFields?: boolean;
}

/** Result returned by {@link NormalizeAndFilterProjectedFields}. */
export interface NormalizedProjectedFieldsResult {
  Fields: string[];
  OmittedFields: string[];
}

/** Result returned by {@link CollectUniversalSettingsRequiredFields}. */
export interface UniversalSettingsRequiredFields {
  /** Field names referenced by `universalSettings.clientFilter`, `sort`, and `conditionalFormatRules`. */
  Fields: string[];
  /** True when `universalSettings.searchText` is non-empty (free-text search scans all columns). */
  HasSearchText: boolean;
}

/** Optional supplemental single-string Chart config keys (case-insensitive) beyond the core category/value keys. */
const CHART_SUPPLEMENTAL_FIELD_KEYS: readonly string[] = [
  'secondaryvaluefield',
  'seriesfield',
  'xfield',
  'yfield',
  'sizefield',
  'colorfield',
  'groupfield',
  'labelfield',
];

/** String-array Chart config keys (case-insensitive) whose entries reference entity columns. */
const CHART_ARRAY_FIELD_KEYS: readonly string[] = ['tooltipfields'];

/** Object-array Chart config keys (case-insensitive) whose items carry field reference properties. */
const CHART_SERIES_ARRAY_KEYS: readonly string[] = ['series', 'orderedseries'];

/** Property names inside a Chart `series[]` / `orderedSeries[]` item that represent a measure value. */
const CHART_SERIES_MEASURE_KEYS: ReadonlySet<string> = new Set(['field', 'valuefield', 'yfield', 'sizefield']);

/** Candidate field-reference property names inside a Chart `series[]` / `orderedSeries[]` entry. */
const CHART_SERIES_ITEM_FIELD_KEYS: readonly string[] = [
  'field',
  'valuefield',
  'categoryfield',
  'seriesfield',
  'xfield',
  'yfield',
  'sizefield',
  'colorfield',
  'labelfield',
];

/** Value/aggregate array Pivot config keys (case-insensitive) carrying string or `{ field }` entries. */
const PIVOT_VALUE_ARRAY_KEYS: readonly string[] = ['values', 'valuefields', 'aggregates'];

/** Candidate field-reference property names inside a Pivot `values[]` / `aggregates[]` item. */
const PIVOT_VALUE_ITEM_FIELD_KEYS: readonly string[] = ['field', 'metricfield', 'valuefield'];

/** Valid simple SQL identifier token (column name without operators/functions). */
const SIMPLE_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Extracts simple column identifiers from a SQL `ORDER BY` string or `PlatformSQL` object
 * (e.g. `"[OrderDate] DESC, TotalGross ASC"` -> `['OrderDate', 'TotalGross']`).
 * Skips complex expressions and function calls cleanly.
 */
export function ExtractOrderByFieldNames(orderBy?: string | PlatformSQL | null): string[] {
  if (!orderBy) {
    return [];
  }
  const rawClauses: string[] = [];
  if (typeof orderBy === 'string') {
    rawClauses.push(orderBy);
  } else {
    if (orderBy.default?.trim()) rawClauses.push(orderBy.default);
    if (orderBy.sqlserver?.trim()) rawClauses.push(orderBy.sqlserver);
    if (orderBy.postgresql?.trim()) rawClauses.push(orderBy.postgresql);
  }

  const out: string[] = [];
  const seen = new Set<string>();

  for (const raw of rawClauses) {
    for (const segment of raw.split(',')) {
      const trimmed = segment.trim();
      if (!trimmed || trimmed.includes('(') || trimmed.includes(')')) {
        continue;
      }
      const withoutModifiers = trimmed
        .replace(/\s+NULLS\s+(FIRST|LAST)\s*$/i, '')
        .replace(/\s+(ASC|DESC)\s*$/i, '')
        .trim();
      if (!withoutModifiers) {
        continue;
      }
      const lastDot = withoutModifiers.lastIndexOf('.');
      const colPart = (lastDot >= 0 ? withoutModifiers.slice(lastDot + 1) : withoutModifiers).trim();
      const unquoted = colPart.replace(/^\[|\]$/g, '').replace(/^"|"$/g, '').replace(/^`|`$/g, '').trim();
      if (unquoted && SIMPLE_IDENTIFIER_PATTERN.test(unquoted)) {
        const lower = unquoted.toLowerCase();
        if (!seen.has(lower)) {
          seen.add(lower);
          out.push(unquoted);
        }
      }
    }
  }

  return out;
}

/**
 * Extracts field references required by `DisplayConfig.universalSettings` (`clientFilter`,
 * `sort`, `conditionalFormatRules`) and reports whether free-text `searchText` is active.
 */
export function CollectUniversalSettingsRequiredFields(
  displayConfig: IDisplayConfiguration | null | undefined,
): UniversalSettingsRequiredFields {
  const universal = displayConfig?.universalSettings;
  if (!universal) {
    return { Fields: [], HasSearchText: false };
  }

  const fields: string[] = [];
  const seenLower = new Set<string>();
  const addRaw = (raw: unknown): void => {
    if (typeof raw !== 'string') return;
    const trimmed = raw.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      fields.push(trimmed);
    }
  };

  if (universal.clientFilter) {
    collectFilterDescriptorFields(universal.clientFilter as CompositeFilterDescriptor, addRaw);
  }
  for (const s of universal.sort ?? []) {
    addRaw(s?.field);
  }
  for (const rule of universal.conditionalFormatRules ?? []) {
    addRaw(rule?.field);
  }

  return {
    Fields: fields,
    HasSearchText: Boolean(universal.searchText?.trim()),
  };
}

function collectFilterDescriptorFields(
  node: CompositeFilterDescriptor | Record<string, unknown> | null | undefined,
  addRaw: (raw: unknown) => void,
): void {
  if (!node || typeof node !== 'object') {
    return;
  }
  const rec = node as Record<string, unknown>;
  if (typeof rec['field'] === 'string') {
    addRaw(rec['field']);
  }
  if (Array.isArray(rec['filters'])) {
    for (const child of rec['filters']) {
      collectFilterDescriptorFields(child as Record<string, unknown>, addRaw);
    }
  }
}

/**
 * Single canonical field-projection normalizer shared across `ResolveViewTypeRequiredFields`,
 * `ViewerQueryPlanner`, and `ResolveRendererRequiredFields`.
 *
 * Ensures primary keys (when requested), appends `OrderBy`, master-detail/drilldown parent-row
 * bindings, and `universalSettings` (`clientFilter`/`sort`/`conditionalFormatRules`) columns,
 * deduplicates case-insensitively, and filters FLS-denied and binary columns consistently.
 */
export function NormalizeAndFilterProjectedFields(
  entity: EntityInfo,
  baseFields: readonly string[],
  options?: NormalizeProjectedFieldsOptions,
): NormalizedProjectedFieldsResult {
  const fieldByLower = buildEntityFieldLookup(entity);
  const ensurePrimaryKeys = options?.EnsurePrimaryKeys !== false;
  const validateAgainstEntity = options?.ValidateAgainstEntity !== false;

  const candidates: string[] = [];
  const seenLower = new Set<string>();

  const pushCandidate = (raw: string, requireEntityField: boolean): void => {
    const trimmed = raw.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    const meta = fieldByLower.get(lower);
    if (requireEntityField && !meta) {
      return;
    }
    const resolved = meta ? meta.Name : trimmed;
    if (!seenLower.has(lower)) {
      seenLower.add(lower);
      candidates.push(resolved);
    }
  };

  if (ensurePrimaryKeys) {
    for (const pk of entity.PrimaryKeys) {
      pushCandidate(pk.Name, validateAgainstEntity);
    }
  }

  for (const fieldName of baseFields) {
    if (typeof fieldName === 'string') {
      pushCandidate(fieldName, validateAgainstEntity);
    }
  }

  for (const orderField of ExtractOrderByFieldNames(options?.OrderBy)) {
    pushCandidate(orderField, true);
  }

  if (options?.DetailSources?.length) {
    for (const refName of CollectDisplayConfigRequiredFields(options.DetailSources)) {
      pushCandidate(refName, true);
    }
  }

  if (options?.DisplayConfig) {
    const universal = CollectUniversalSettingsRequiredFields(options.DisplayConfig);
    for (const refName of universal.Fields) {
      pushCandidate(refName, true);
    }
  }

  const denied = new Set<string>();
  if (options?.User) {
    for (const f of entity.GetEffectiveDeniedReadFields(options.User)) {
      denied.add(f.trim().toLowerCase());
    }
  }
  if (options?.DeniedReadFields) {
    for (const f of options.DeniedReadFields) {
      denied.add(f.trim().toLowerCase());
    }
  }

  const includeBinary = options?.IncludeBinaryFields === true;
  const fields: string[] = [];
  const omitted: string[] = [];

  for (const fieldName of candidates) {
    const lower = fieldName.toLowerCase();
    if (denied.has(lower)) {
      omitted.push(fieldName);
      continue;
    }
    const meta = fieldByLower.get(lower);
    if (!includeBinary && meta?.IsBinaryFieldType) {
      omitted.push(fieldName);
      continue;
    }
    fields.push(fieldName);
  }

  return { Fields: fields, OmittedFields: omitted };
}

/**
 * Resolves the minimum required entity `Fields` list for analytical built-in view types
 * (`ChartViewType`, `PivotViewType`) purely from `entity` metadata and the persisted view-type
 * configuration — before any renderer mounts and regardless of whether rendering flows through
 * `<mj-data-viewer>` or a dynamic `IViewRenderer`.
 *
 * Returns `null` when:
 * - The view type is not a field-narrowable analytical type (`Chart` / `Pivot`), OR
 * - Free-text client search is active (`ClientSearchActive` or `DisplayConfig.universalSettings.searchText`), OR
 * - The Chart/Pivot configuration is unconfigured or partially configured such that
 *   `BuildSmartDisplayConfigForModality` would auto-fill an unprojected dimension or measure
 *   (preventing silent zero-value bars or blank pivot axes).
 */
export function ResolveViewTypeRequiredFields(
  entity: EntityInfo | null | undefined,
  viewTypeKey: string | null | undefined,
  config: Record<string, unknown> | null | undefined,
  options?: ResolveViewTypeRequiredFieldsOptions,
): string[] | null {
  if (!entity || !entity.Fields?.length || !viewTypeKey) {
    return null;
  }

  const canonicalType: BuiltInViewTypeName | null = NormalizeBuiltInViewTypeName(viewTypeKey);
  if (canonicalType !== 'Chart' && canonicalType !== 'Pivot') {
    return null;
  }

  if (options?.ClientSearchActive) {
    return null;
  }

  if (options?.DisplayConfig && CollectUniversalSettingsRequiredFields(options.DisplayConfig).HasSearchText) {
    return null;
  }

  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    return null;
  }

  const fieldByLower = buildEntityFieldLookup(entity);
  const configuredFields =
    canonicalType === 'Chart'
      ? extractCompleteChartFields(config, fieldByLower)
      : extractCompletePivotFields(config, fieldByLower);

  if (!configuredFields || configuredFields.length === 0) {
    return null;
  }

  const detailSources: ReadonlyArray<unknown> = options?.DetailSources?.length
    ? options.DetailSources
    : [config];

  return NormalizeAndFilterProjectedFields(entity, configuredFields, {
    EnsurePrimaryKeys: true,
    ValidateAgainstEntity: true,
    OrderBy: options?.OrderBy,
    DetailSources: detailSources,
    DisplayConfig: options?.DisplayConfig,
    User: options?.User,
    DeniedReadFields: options?.DeniedReadFields,
    IncludeBinaryFields: options?.IncludeBinaryFields,
  }).Fields;
}

function buildEntityFieldLookup(entity: EntityInfo): Map<string, EntityFieldInfo> {
  const map = new Map<string, EntityFieldInfo>();
  for (const field of entity.Fields) {
    const key = field.Name.trim().toLowerCase();
    if (key && !map.has(key)) {
      map.set(key, field);
    }
  }
  return map;
}

function resolveValidFieldName(
  raw: unknown,
  fieldByLower: ReadonlyMap<string, EntityFieldInfo>,
): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*') {
    return null;
  }
  return fieldByLower.get(trimmed.toLowerCase())?.Name ?? null;
}

function addValidField(
  raw: unknown,
  fieldByLower: ReadonlyMap<string, EntityFieldInfo>,
  out: string[],
  seenLower: Set<string>,
): string | null {
  const canonical = resolveValidFieldName(raw, fieldByLower);
  if (!canonical) {
    return null;
  }
  const lower = canonical.toLowerCase();
  if (!seenLower.has(lower)) {
    seenLower.add(lower);
    out.push(canonical);
  }
  return canonical;
}

function buildCaseInsensitiveRecord(obj: Record<string, unknown>): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const [k, v] of Object.entries(obj)) {
    const lower = k.trim().toLowerCase();
    if (lower && !map.has(lower)) {
      map.set(lower, v);
    }
  }
  return map;
}

/**
 * Extracts validated Chart fields ONLY when the configuration is complete enough that
 * `BuildSmartDisplayConfigForModality('Chart', ...)` will not auto-fill an unfetched category
 * or value measure:
 * - Must have a valid category/X field (`categoryField`, `xField`, or `groupField`), AND
 * - Must have a valid measure (`valueField`, `yField`, or `series[]`/`orderedSeries[]` entry)
 *   OR explicit `op: 'count'` (except `scatter`, which always needs both X and Y fields), AND
 * - For `combo`, if `secondaryOp` is non-count and `secondaryValueField` is set, it must be valid.
 */
function extractCompleteChartFields(
  config: Record<string, unknown>,
  fieldByLower: ReadonlyMap<string, EntityFieldInfo>,
): string[] | null {
  const entries = buildCaseInsensitiveRecord(config);
  const out: string[] = [];
  const seenLower = new Set<string>();

  const categoryField =
    addValidField(entries.get('categoryfield'), fieldByLower, out, seenLower) ??
    addValidField(entries.get('xfield'), fieldByLower, out, seenLower) ??
    addValidField(entries.get('groupfield'), fieldByLower, out, seenLower);

  if (!categoryField) {
    return null;
  }

  const valueField =
    addValidField(entries.get('valuefield'), fieldByLower, out, seenLower) ??
    addValidField(entries.get('yfield'), fieldByLower, out, seenLower);

  const rawOp = typeof entries.get('op') === 'string' ? (entries.get('op') as string).trim().toLowerCase() : '';
  const rawChartType =
    typeof entries.get('charttype') === 'string' ? (entries.get('charttype') as string).trim().toLowerCase() : '';

  for (const key of CHART_SUPPLEMENTAL_FIELD_KEYS) {
    addValidField(entries.get(key), fieldByLower, out, seenLower);
  }

  for (const key of CHART_ARRAY_FIELD_KEYS) {
    const arr = entries.get(key);
    if (Array.isArray(arr)) {
      for (const item of arr) {
        addValidField(item, fieldByLower, out, seenLower);
      }
    }
  }

  let hasValidSeriesMeasure = false;
  for (const key of CHART_SERIES_ARRAY_KEYS) {
    const arr = entries.get(key);
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === 'string') {
        if (addValidField(item, fieldByLower, out, seenLower)) hasValidSeriesMeasure = true;
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const itemEntries = buildCaseInsensitiveRecord(item as Record<string, unknown>);
        for (const propKey of CHART_SERIES_ITEM_FIELD_KEYS) {
          if (addValidField(itemEntries.get(propKey), fieldByLower, out, seenLower) && CHART_SERIES_MEASURE_KEYS.has(propKey)) {
            hasValidSeriesMeasure = true;
          }
        }
      }
    }
  }

  // Scatter always requires both an X (categoryField/xField) and Y (valueField/yField) measure.
  if (rawChartType === 'scatter' && !valueField) {
    return null;
  }

  // Non-count charts without a valid valueField or explicit series[] would have
  // BuildSmartDisplayConfigForModality auto-fill a default measure not in our projection.
  const hasExplicitMeasureOrCount = Boolean(valueField) || hasValidSeriesMeasure || rawOp === 'count';
  if (!hasExplicitMeasureOrCount) {
    return null;
  }

  // Combo chart with an explicit invalid secondaryValueField (when secondaryOp isn't count):
  // guard against a misspelled secondary measure silently producing empty lines.
  if (rawChartType === 'combo') {
    const rawSecondary = entries.get('secondaryvaluefield');
    const rawSecondaryOp =
      typeof entries.get('secondaryop') === 'string' ? (entries.get('secondaryop') as string).trim().toLowerCase() : '';
    if (typeof rawSecondary === 'string' && rawSecondary.trim() && !resolveValidFieldName(rawSecondary, fieldByLower)) {
      return null;
    }
    if (!rawSecondary && rawSecondaryOp && rawSecondaryOp !== 'count') {
      return null;
    }
  }

  return out;
}

/**
 * Extracts validated Pivot fields ONLY when the configuration specifies valid `rowFields`,
 * `columnFields`, AND `values`/`valueFields`/`aggregates` (so `BuildSmartDisplayConfigForModality('Pivot')`
 * will not auto-fill an unfetched row/column/measure dimension).
 */
function extractCompletePivotFields(
  config: Record<string, unknown>,
  fieldByLower: ReadonlyMap<string, EntityFieldInfo>,
): string[] | null {
  const entries = buildCaseInsensitiveRecord(config);
  const out: string[] = [];
  const seenLower = new Set<string>();

  const validRowCount = collectValidStringArray(entries.get('rowfields'), fieldByLower, out, seenLower);
  const validColCount = collectValidStringArray(entries.get('columnfields'), fieldByLower, out, seenLower);

  if (validRowCount === 0 || validColCount === 0) {
    return null;
  }

  let validValueCount = 0;
  for (const key of PIVOT_VALUE_ARRAY_KEYS) {
    const arr = entries.get(key);
    if (!Array.isArray(arr)) continue;
    for (const item of arr) {
      if (typeof item === 'string') {
        if (addValidField(item, fieldByLower, out, seenLower)) {
          validValueCount++;
        }
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const itemEntries = buildCaseInsensitiveRecord(item as Record<string, unknown>);
        const rawOp = typeof itemEntries.get('op') === 'string' ? (itemEntries.get('op') as string).trim().toLowerCase() : '';
        let itemHadValidField = false;
        for (const propKey of PIVOT_VALUE_ITEM_FIELD_KEYS) {
          const rawField = itemEntries.get(propKey);
          if (typeof rawField === 'string' && rawField.trim() === '*' && rawOp === 'count') {
            itemHadValidField = true;
          } else if (addValidField(rawField, fieldByLower, out, seenLower)) {
            itemHadValidField = true;
          }
        }
        if (itemHadValidField) {
          validValueCount++;
        }
      }
    }
  }

  if (validValueCount === 0) {
    return null;
  }

  const dateBuckets = entries.get('datebuckets');
  if (dateBuckets && typeof dateBuckets === 'object' && !Array.isArray(dateBuckets)) {
    for (const bucketField of Object.keys(dateBuckets as Record<string, unknown>)) {
      addValidField(bucketField, fieldByLower, out, seenLower);
    }
  }

  const columnRules = entries.get('columnrules');
  if (Array.isArray(columnRules)) {
    for (const rule of columnRules) {
      if (rule && typeof rule === 'object' && !Array.isArray(rule)) {
        const ruleEntries = buildCaseInsensitiveRecord(rule as Record<string, unknown>);
        addValidField(ruleEntries.get('metricfield'), fieldByLower, out, seenLower);
      }
    }
  }

  return out;
}

function collectValidStringArray(
  raw: unknown,
  fieldByLower: ReadonlyMap<string, EntityFieldInfo>,
  out: string[],
  seenLower: Set<string>,
): number {
  if (!Array.isArray(raw)) {
    return 0;
  }
  let count = 0;
  for (const item of raw) {
    if (addValidField(item, fieldByLower, out, seenLower)) {
      count++;
    }
  }
  return count;
}
