/**
 * L2 Target Binding Compilers (`CompileQueryBindings` & `CompileViewFilterBindings`).
 *
 * Enforces:
 * - FLS denial checks against `DeniedFieldNames` (never reads a denied parent field).
 * - Strict refusal of `IsServerSet === true` target query parameters.
 * - Deterministic transforms (`date-bucket-start`, `date-bucket-end-exclusive`, `date-bucket-end-inclusive`,
 *   `as-array`, `as-string`, `as-number`, `as-year`) and parameter type coercion.
 * - Dual-dialect `PlatformSQL` generation (`{ default, sqlserver, postgresql }`) + multi-instance scoping.
 */

import type { EntityInfo, PlatformSQL, QueryParameterInfo } from '@memberjunction/core';
import {
  BuildDateBucketRange,
  EscapeSqlFilterLiteral,
  ComputeBindingFingerprint,
  InferDateBucketGranularityFromValue,
  TryBuildChildFilterClause,
  TryBuildRowFilterBindingsClause,
  type ChildFilterBuildOptions,
  type DisplayRecord,
  type GridDetailQueryParamBinding,
  type GridDetailRelatedQueryPanelConfig,
  type GridDetailRelatedViewPanelConfig,
  type GridDetailSelfHierarchyPanelConfig,
  type IDatasetSchema,
  type RowBindingScalarValue,
  type RowBindingTransform,
} from '@memberjunction/display-core';
import {
  BuildInstanceCodePlatformSQL,
  ComposePlatformSQLAnd,
} from '../relationships/inbound-relationships.js';
import { GetDeniedFieldSet, type IMJDatasetSchema } from '../schema/mj-dataset-schema.js';

/** Minimal parameter metadata descriptor accepted by {@link CompileQueryBindings}. */
export interface TargetQueryParameterMeta {
  readonly Name: string;
  readonly Type: QueryParameterInfo['Type'];
  readonly IsRequired?: boolean;
  readonly DefaultValue?: string | null;
  readonly IsServerSet?: boolean;
}

/** Optional runtime context passed to {@link CompileQueryBindings}. */
export interface CompileQueryBindingsOptions {
  /** Active runtime parameter values from the parent Query enabling `source: 'parent-param'` pass-through. */
  ParentQueryParameters?: Readonly<Record<string, unknown>> | null;
  /** Optional explicit denied field names (merged with `SourceSchema` denied fields). */
  DeniedFieldNames?: ReadonlySet<string> | null;
  /** Optional parent schema used to extract FLS-denied fields automatically. */
  SourceSchema?: IMJDatasetSchema | IDatasetSchema | null;
}

/** Compiled parameter map ready to pass into `RunQuery({ QueryID, Parameters })`. */
export type CompiledQueryBindingsResult =
  | {
      readonly Ok: true;
      readonly Parameters: Record<string, string | number | boolean | readonly (string | number)[]>;
      readonly BindingFingerprint: string;
      readonly ResolvedSummary: string;
    }
  | {
      readonly Ok: false;
      readonly Reason: 'missing-key' | 'invalid-config' | 'fls-denied';
      readonly Error: string;
    };

/** Optional runtime context passed to {@link CompileViewFilterBindings}. */
export interface CompileViewFilterBindingsOptions {
  /** Active runtime parameter values from the parent Query enabling `source: 'parent-param'` bindings. */
  ParentQueryParameters?: Readonly<Record<string, unknown>> | null;
  /** Optional explicit denied field names (merged with `SourceSchema` denied fields). */
  DeniedFieldNames?: ReadonlySet<string> | null;
  /** Optional parent schema used to extract FLS-denied fields automatically. */
  SourceSchema?: IMJDatasetSchema | IDatasetSchema | null;
  /** Fallback parent key field when delegating to legacy FK child filter builder. */
  DefaultParentKeyField?: string;
  /** Extra options forwarded to `TryBuildChildFilterClause` (polymorphic IDs, join schema). */
  ChildFilterOptions?: ChildFilterBuildOptions;
  /** Optional parent entity metadata for multi-instance `__mj_integration_InstanceCode` scoping. */
  ParentEntity?: EntityInfo | null;
  /** Optional related target entity metadata for multi-instance `__mj_integration_InstanceCode` scoping. */
  RelatedEntity?: EntityInfo | null;
  /** Optional explicit multi-instance `__mj_integration_InstanceCode` value composed with `AND`. */
  InstanceCode?: string | null;
}

/** Compiled dual-dialect `PlatformSQL` filter ready for `RunView({ ExtraFilter })`. */
export type CompiledViewFilterBindingsResult =
  | {
      readonly Ok: true;
      readonly Filter: PlatformSQL;
      readonly ProvenanceSummary: string;
    }
  | {
      readonly Ok: false;
      readonly Reason: 'missing-key' | 'invalid-config' | 'fls-denied';
      readonly Error: string;
    };

const MS_PER_UTC_DAY = 86_400_000; // Milliseconds in one UTC calendar day for inclusive end-date subtraction
function formatLocalCalendarDate(d: Date): string {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function formatIsoWeekLocal(d: Date): string {
  const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function formatLocalDateForBucket(d: Date, granularity?: GridDetailQueryParamBinding['dateGranularity']): string {
  if (Number.isNaN(d.getTime())) return '';
  const year = d.getFullYear();
  const monthNum = d.getMonth() + 1;
  const month = String(monthNum).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  switch (granularity) {
    case 'year':
      return String(year);
    case 'quarter':
      return `${year}-Q${Math.floor((monthNum - 1) / 3) + 1}`;
    case 'month':
      return `${year}-${month}`;
    case 'week':
      return formatIsoWeekLocal(d);
    default:
      return `${year}-${month}-${day}`;
  }
}

const YEAR_EXTRACT_RE = /^(\d{4})/;

function mergeDeniedFields(
  explicit?: ReadonlySet<string> | null,
  schema?: IMJDatasetSchema | IDatasetSchema | null,
): Set<string> {
  const merged = new Set<string>();
  if (schema) {
    for (const f of GetDeniedFieldSet(schema)) {
      merged.add(f.trim().toLowerCase());
    }
  }
  if (explicit) {
    for (const f of explicit) {
      merged.add(f.trim().toLowerCase());
    }
  }
  return merged;
}

function readCaseInsensitive(record: Readonly<Record<string, unknown>>, key: string): unknown {
  if (key in record) return record[key];
  const lower = key.toLowerCase();
  for (const [k, v] of Object.entries(record)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

function subtractOneIsoDay(isoDate: string): string | null {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return null;
  const dt = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])));
  if (Number.isNaN(dt.getTime())) return null;
  const prev = new Date(dt.getTime() - MS_PER_UTC_DAY);
  const y = String(prev.getUTCFullYear()).padStart(4, '0');
  const m = String(prev.getUTCMonth() + 1).padStart(2, '0');
  const d = String(prev.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function applyRowBindingTransform(
  rawValue: unknown,
  transform: RowBindingTransform | undefined,
  explicitGranularity?: GridDetailQueryParamBinding['dateGranularity'],
): { Ok: true; Value: unknown } | { Ok: false; Error: string } {
  const mode = transform ?? 'identity';
  if (mode === 'identity') {
    return { Ok: true, Value: rawValue };
  }
  if (rawValue === null || rawValue === undefined || String(rawValue).trim() === '') {
    return { Ok: true, Value: null };
  }

  if (mode === 'date-bucket-start' || mode === 'date-bucket-end-exclusive' || mode === 'date-bucket-end-inclusive') {
    const str = rawValue instanceof Date ? formatLocalDateForBucket(rawValue, explicitGranularity) : String(rawValue).trim();
    const gran = explicitGranularity ?? InferDateBucketGranularityFromValue(str);
    if (!gran) {
      return { Ok: false, Error: `Cannot expand "${str}" as a date bucket.` };
    }
    const range = BuildDateBucketRange(str, gran, true);
    if (!range) {
      return { Ok: false, Error: `Invalid ${gran} date bucket "${str}".` };
    }
    if (mode === 'date-bucket-start') return { Ok: true, Value: range.StartDate };
    if (mode === 'date-bucket-end-exclusive') return { Ok: true, Value: range.EndExclusiveDate };
    const inclusive = subtractOneIsoDay(range.EndExclusiveDate);
    return inclusive
      ? { Ok: true, Value: inclusive }
      : { Ok: false, Error: `Failed to compute inclusive end date for "${str}".` };
  }

  if (mode === 'as-array') {
    if (Array.isArray(rawValue)) return { Ok: true, Value: rawValue };
    return { Ok: true, Value: [rawValue] };
  }
  if (mode === 'as-string') {
    return { Ok: true, Value: String(rawValue) };
  }
  if (mode === 'as-number') {
    const num = Number(rawValue);
    return Number.isFinite(num)
      ? { Ok: true, Value: num }
      : { Ok: false, Error: `Cannot coerce "${String(rawValue)}" to a finite number.` };
  }
  if (mode === 'as-year') {
    if (rawValue instanceof Date && !Number.isNaN(rawValue.getTime())) {
      return { Ok: true, Value: rawValue.getFullYear() };
    }
    const match = YEAR_EXTRACT_RE.exec(String(rawValue).trim());
    if (!match) {
      return { Ok: false, Error: `Cannot extract 4-digit year from "${String(rawValue)}".` };
    }
    return { Ok: true, Value: Number(match[1]) };
  }
  return { Ok: true, Value: rawValue };
}

function coerceToQueryParamType(
  value: unknown,
  paramType: QueryParameterInfo['Type'] | undefined,
): { Ok: true; Value: string | number | boolean | readonly (string | number)[] } | { Ok: false; Error: string } {
  if (paramType === 'array') {
    const arr = Array.isArray(value) ? value : [value];
    const normalized = arr
      .filter((item) => item !== null && item !== undefined && String(item).trim() !== '')
      .map((item) => (typeof item === 'number' && Number.isFinite(item) ? item : String(item)));
    return { Ok: true, Value: normalized };
  }
  if (paramType === 'number') {
    const num = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(num)) {
      return { Ok: false, Error: `Value "${String(value)}" is not a valid number.` };
    }
    return { Ok: true, Value: num };
  }
  if (paramType === 'boolean') {
    if (typeof value === 'boolean') return { Ok: true, Value: value };
    const lower = String(value).trim().toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes') return { Ok: true, Value: true };
    if (lower === 'false' || lower === '0' || lower === 'no') return { Ok: true, Value: false };
    return { Ok: false, Error: `Value "${String(value)}" is not a valid boolean.` };
  }
  if (paramType === 'date') {
    if (value instanceof Date) {
      return Number.isNaN(value.getTime())
        ? { Ok: false, Error: 'Invalid Date value.' }
        : { Ok: true, Value: formatLocalCalendarDate(value) };
    }
    return { Ok: true, Value: String(value).trim() };
  }
  if (Array.isArray(value)) {
    return { Ok: true, Value: value.map((v) => String(v)).join(',') };
  }
  return { Ok: true, Value: value instanceof Date ? value.toISOString() : String(value) };
}

function isEmptyBindingValue(val: unknown): boolean {
  if (val === null || val === undefined) return true;
  if (typeof val === 'string' && val.trim().length === 0) return true;
  if (Array.isArray(val) && val.length === 0) return true;
  return false;
}

function formatSummaryPair(key: string, value: unknown): string {
  if (Array.isArray(value)) {
    return `@${key}=[${value.join(', ')}]`;
  }
  return `@${key}=${String(value)}`;
}

/**
 * Compiles a `related-query` panel's `parameterBindings` + `staticParameters` for a specific
 * parent row and optional active parent query parameters.
 * Strictly blocks `IsServerSet` parameters and FLS-denied parent fields.
 */
export function CompileQueryBindings(
  panel: GridDetailRelatedQueryPanelConfig,
  parentRow: DisplayRecord,
  targetParameters: readonly TargetQueryParameterMeta[],
  options?: CompileQueryBindingsOptions,
): CompiledQueryBindingsResult {
  const deniedLower = mergeDeniedFields(options?.DeniedFieldNames, options?.SourceSchema);
  const paramByLower = new Map<string, TargetQueryParameterMeta>();
  for (const p of targetParameters) {
    paramByLower.set(p.Name.trim().toLowerCase(), p);
  }

  const compiled: Record<string, string | number | boolean | readonly (string | number)[]> = {};

  // 1. Apply staticParameters baseline (strictly requiring declared, non-server-set parameter metadata)
  if (panel.staticParameters) {
    for (const [rawName, rawVal] of Object.entries(panel.staticParameters)) {
      const meta = paramByLower.get(rawName.trim().toLowerCase());
      if (!meta) {
        return {
          Ok: false,
          Reason: 'invalid-config',
          Error: `Query parameter "${rawName}" is not declared in target query metadata and cannot be bound.`,
        };
      }
      if (meta.IsServerSet) {
        return {
          Ok: false,
          Reason: 'invalid-config',
          Error: `Query parameter "${meta.Name}" is server-set and cannot be bound by client drilldowns.`,
        };
      }
      if (!isEmptyBindingValue(rawVal)) {
        const coerced = coerceToQueryParamType(rawVal, meta.Type);
        if (!coerced.Ok) {
          return { Ok: false, Reason: 'invalid-config', Error: `Parameter "${rawName}": ${coerced.Error}` };
        }
        compiled[meta.Name] = coerced.Value;
      }
    }
  }

  // 2. Evaluate explicit parameterBindings
  for (const binding of panel.parameterBindings ?? []) {
    const paramName = binding.parameterName?.trim();
    if (!paramName) {
      return { Ok: false, Reason: 'invalid-config', Error: 'Parameter binding is missing parameterName.' };
    }
    const meta = paramByLower.get(paramName.toLowerCase());
    if (!meta) {
      return {
        Ok: false,
        Reason: 'invalid-config',
        Error: `Query parameter "${paramName}" is not declared in target query metadata and cannot be bound.`,
      };
    }
    if (meta.IsServerSet) {
      return {
        Ok: false,
        Reason: 'invalid-config',
        Error: `Query parameter "${meta.Name}" is server-set and cannot be bound by client drilldowns.`,
      };
    }

    let rawValue: unknown;
    if (binding.source === 'row-field') {
      const fieldName = binding.parentField?.trim();
      if (!fieldName) {
        return { Ok: false, Reason: 'invalid-config', Error: `Binding for "${paramName}" requires parentField.` };
      }
      if (deniedLower.has(fieldName.toLowerCase())) {
        return {
          Ok: false,
          Reason: 'fls-denied',
          Error: `Cannot bind parameter "${paramName}" from FLS-restricted field "${fieldName}".`,
        };
      }
      rawValue = readCaseInsensitive(parentRow, fieldName);
    } else if (binding.source === 'parent-param') {
      const pName = binding.parentParam?.trim();
      if (!pName) {
        return { Ok: false, Reason: 'invalid-config', Error: `Binding for "${paramName}" requires parentParam.` };
      }
      rawValue = options?.ParentQueryParameters
        ? readCaseInsensitive(options.ParentQueryParameters, pName)
        : undefined;
    } else {
      rawValue = binding.staticValue as RowBindingScalarValue | undefined;
    }

    const transformed = applyRowBindingTransform(rawValue, binding.transform, binding.dateGranularity);
    if (!transformed.Ok) {
      return { Ok: false, Reason: 'invalid-config', Error: `Parameter "${paramName}": ${transformed.Error}` };
    }

    const isRequired = binding.required === true || Boolean(meta?.IsRequired && !meta?.DefaultValue);
    if (isEmptyBindingValue(transformed.Value)) {
      if (isRequired) {
        return {
          Ok: false,
          Reason: 'missing-key',
          Error: `Required parameter "${meta?.Name ?? paramName}" resolved to an empty value for this row.`,
        };
      }
      continue;
    }

    const coerced = coerceToQueryParamType(transformed.Value, meta?.Type);
    if (!coerced.Ok) {
      return { Ok: false, Reason: 'invalid-config', Error: `Parameter "${paramName}": ${coerced.Error}` };
    }
    compiled[meta?.Name ?? paramName] = coerced.Value;
  }

  // 3. Verify all target required parameters (without DefaultValue and not IsServerSet) are satisfied
  for (const meta of targetParameters) {
    if (meta.IsServerSet || !meta.IsRequired) continue;
    const hasDefault = meta.DefaultValue !== null && meta.DefaultValue !== undefined && String(meta.DefaultValue).trim().length > 0;
    if (hasDefault) continue;
    const supplied = readCaseInsensitive(compiled, meta.Name);
    if (isEmptyBindingValue(supplied)) {
      return {
        Ok: false,
        Reason: 'missing-key',
        Error: `Required query parameter "${meta.Name}" has no value for this row.`,
      };
    }
  }

  const summaryParts = Object.entries(compiled).map(([k, v]) => formatSummaryPair(k, v));
  return {
    Ok: true,
    Parameters: compiled,
    BindingFingerprint: ComputeBindingFingerprint(compiled),
    ResolvedSummary: summaryParts.length > 0 ? summaryParts.join(' · ') : 'No parameters',
  };
}

function buildFilterProvenanceSummary(
  panel: GridDetailRelatedViewPanelConfig,
  parentRow: DisplayRecord,
  parentQueryParams?: Readonly<Record<string, unknown>> | null,
): string {
  const parts: string[] = [];
  for (const fb of panel.filterBindings ?? []) {
    let val: unknown;
    if (fb.source === 'static') {
      val = fb.staticValue ?? null;
    } else if (fb.source === 'parent-param') {
      val = fb.parentParam && parentQueryParams ? readCaseInsensitive(parentQueryParams, fb.parentParam) : undefined;
      if (val === undefined) continue;
    } else {
      val = fb.parentField ? readCaseInsensitive(parentRow, fb.parentField) : undefined;
    }
    const formatted =
      val === null
        ? '(Blank)'
        : val instanceof Date
          ? formatLocalDateForBucket(val, fb.dateGranularity)
          : Array.isArray(val)
            ? `[${val.join(', ')}]`
            : String(val);
    const opSymbol =
      fb.op === 'gte' ? '>=' : fb.op === 'lte' ? '<=' : fb.op === 'contains' ? 'contains' : '=';
    parts.push(`${fb.targetField} ${opSymbol} ${formatted}`);
  }
  return parts.length > 0 ? parts.join(' · ') : panel.relatedEntityName;
}

/**
 * Compiles a `related-view` (with optional generalized `filterBindings[]`) or `self-hierarchy`
 * panel into dual-dialect `PlatformSQL` (`{ default, sqlserver, postgresql }`), enforcing FLS
 * checks and optionally composing `__mj_integration_InstanceCode`.
 */
export function CompileViewFilterBindings(
  panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  parentRow: DisplayRecord,
  options?: CompileViewFilterBindingsOptions,
): CompiledViewFilterBindingsResult {
  const deniedLower = mergeDeniedFields(options?.DeniedFieldNames, options?.SourceSchema);
  const instanceSql =
    options?.ParentEntity && options?.RelatedEntity
      ? BuildInstanceCodePlatformSQL(options.ParentEntity, parentRow, options.RelatedEntity)
      : options?.InstanceCode?.trim()
        ? {
            default: `__mj_integration_InstanceCode = '${EscapeSqlFilterLiteral(options.InstanceCode.trim())}'`,
            sqlserver: `[__mj_integration_InstanceCode] = '${EscapeSqlFilterLiteral(options.InstanceCode.trim())}'`,
            postgresql: `"__mj_integration_InstanceCode" = '${EscapeSqlFilterLiteral(options.InstanceCode.trim())}'`,
          }
        : null;

  if (panel.type === 'related-view' && panel.filterBindings && panel.filterBindings.length > 0) {
    const relatedFieldsLower =
      options?.RelatedEntity?.Fields && options.RelatedEntity.Fields.length > 0
        ? new Set(options.RelatedEntity.Fields.map((f) => f.Name.trim().toLowerCase()))
        : null;
    for (const fb of panel.filterBindings) {
      if (fb.source === 'row-field' && fb.parentField && deniedLower.has(fb.parentField.trim().toLowerCase())) {
        return {
          Ok: false,
          Reason: 'fls-denied',
          Error: `Cannot filter on "${fb.targetField}" using FLS-restricted parent field "${fb.parentField}".`,
        };
      }
      if (relatedFieldsLower && !relatedFieldsLower.has(fb.targetField.trim().toLowerCase())) {
        return {
          Ok: false,
          Reason: 'invalid-config',
          Error: `Target field "${fb.targetField}" does not exist on entity "${options?.RelatedEntity?.Name ?? panel.relatedEntityName}".`,
        };
      }
    }

    const rowOpts = {
      ParentQueryParameters: options?.ParentQueryParameters ?? null,
      DeniedFieldNames: deniedLower,
    };
    const ansi = TryBuildRowFilterBindingsClause(panel.filterBindings, parentRow, 'ansi', rowOpts);
    if (!ansi.Ok) return ansi;
    const sqlserver = TryBuildRowFilterBindingsClause(panel.filterBindings, parentRow, 'sqlserver', rowOpts);
    if (!sqlserver.Ok) return sqlserver;
    const postgresql = TryBuildRowFilterBindingsClause(panel.filterBindings, parentRow, 'postgresql', rowOpts);
    if (!postgresql.Ok) return postgresql;

    const baseFilter: PlatformSQL = {
      default: sqlserver.Clause,
      sqlserver: sqlserver.Clause,
      postgresql: postgresql.Clause,
    };
    const composed = instanceSql ? ComposePlatformSQLAnd(baseFilter, instanceSql) : baseFilter;
    return {
      Ok: true,
      Filter: composed,
      ProvenanceSummary: buildFilterProvenanceSummary(panel, parentRow, options?.ParentQueryParameters),
    };
  }

  // Legacy FK / M:N / Polymorphic / Self-Hierarchy delegation
  const defaultParentKey = options?.DefaultParentKeyField ?? 'ID';
  const parentFieldToCheck =
    panel.type === 'related-view'
      ? panel.parentKeyField || defaultParentKey
      : panel.keyField || defaultParentKey;
  if (parentFieldToCheck && deniedLower.has(parentFieldToCheck.trim().toLowerCase())) {
    return {
      Ok: false,
      Reason: 'fls-denied',
      Error: `Cannot build child filter using FLS-restricted parent key "${parentFieldToCheck}".`,
    };
  }

  if (panel.type === 'related-view' && panel.keyBindings && panel.keyBindings.length > 0) {
    for (const kb of panel.keyBindings) {
      if (kb.parentField && deniedLower.has(kb.parentField.trim().toLowerCase())) {
        return {
          Ok: false,
          Reason: 'fls-denied',
          Error: `Cannot build child filter using FLS-restricted parent key "${kb.parentField}".`,
        };
      }
    }
  }
  const existingDenied = options?.ChildFilterOptions?.DeniedParentFields;
  const combinedDenied =
    deniedLower.size > 0 || existingDenied
      ? new Set<string>([
          ...Array.from(deniedLower),
          ...(existingDenied ? Array.from(existingDenied, (f) => f.trim().toLowerCase()) : []),
        ])
      : undefined;
  const mergedChildOpts =
    combinedDenied && combinedDenied.size > 0
      ? { ...options?.ChildFilterOptions, DeniedParentFields: combinedDenied }
      : options?.ChildFilterOptions;

  const ansi = TryBuildChildFilterClause(panel, parentRow, 'ansi', defaultParentKey, mergedChildOpts);
  if (!ansi.Ok) return ansi;
  const sqlserver = TryBuildChildFilterClause(panel, parentRow, 'sqlserver', defaultParentKey, mergedChildOpts);
  if (!sqlserver.Ok) return sqlserver;
  const postgresql = TryBuildChildFilterClause(panel, parentRow, 'postgresql', defaultParentKey, mergedChildOpts);
  if (!postgresql.Ok) return postgresql;

  const baseFilter: PlatformSQL = {
    default: sqlserver.Clause,
    sqlserver: sqlserver.Clause,
    postgresql: postgresql.Clause,
  };
  const composed = instanceSql ? ComposePlatformSQLAnd(baseFilter, instanceSql) : baseFilter;
  return {
    Ok: true,
    Filter: composed,
    ProvenanceSummary: ansi.Clause,
  };
}
