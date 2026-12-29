/**
 * Pure L0 Master-Detail declarative expansion engine.
 * Zero MemberJunction runtime, zero framework, zero DOM dependencies.
 *
 * Provides self-referencing FK detection, safe non-throwing & strict SQL child filter
 * builders, entity-scoped case-insensitive UUID cycle protection, depth clamping,
 * layout resolution, and FLS-safe record overview field selection.
 */

import type { DisplayRecord, IDataFieldSchema, IDatasetSchema } from '../types/dataset-schema.js';
import type {
  ChartDateBucket,
  DrilldownTargetPanelConfig,
  GridDetailDashboardPanelConfig,
  GridDetailFormContributionPanelConfig,
  GridDetailPanelConfig,
  GridDetailPanelLayout,
  GridDetailQueryParamBinding,
  GridDetailRelatedQueryPanelConfig,
  GridDetailRelatedViewPanelConfig,
  GridDetailRowFilterBinding,
  GridDetailSelfHierarchyPanelConfig,
  GridMasterDetailSlotConfig,
} from '../types/display-config.js';
import { BuildDateBucketRange } from '../utils/date-utils.js';
import { IdsEqual } from '../utils/id-compare.util.js';

/** Default maximum nesting depth for recursive master-detail rows. */
export const DEFAULT_MASTER_DETAIL_MAX_DEPTH = 5; // Prevents deep unintended nesting by default while allowing multi-level drill-in

/** Hard upper ceiling for configured master-detail nesting depth. */
export const MAX_MASTER_DETAIL_DEPTH_LIMIT = 10; // Safety ceiling preventing unbounded DOM/query recursion

/** Default child row query limit inside an expanded master-detail panel. */
export const DEFAULT_DETAIL_PANEL_MAX_ROWS = 100; // Keeps nested detail queries snappy without truncating typical child collections

/** Upper bound for rows fetched by a single nested master-detail panel query to prevent runaway payloads. */
export const MAX_DETAIL_PANEL_ROWS = 500; // Safety cap bounding client memory and RunView payload size for nested detail panels

/** Default number of curated fields displayed in a Record Overview panel when `fields` is omitted. */
const DEFAULT_RECORD_OVERVIEW_FIELD_COUNT = 8; // Fits cleanly in a 2-4 column scannable summary card

/** Panel count threshold at which omitted layout defaults from stacked to tabbed. */
const AUTO_TABBED_PANEL_THRESHOLD = 3; // 1-2 panels read best stacked; 3+ panels stay compact when tabbed

const SQL_IDENTIFIER_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SELF_REF_HEURISTIC_PATTERN = /^(parent.*id|parentkey|managerid|reportstoid|supervisorid|superiorid|upstreamid)$/i;
const UUID_VALUE_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SYNTHETIC_INDEX_KEY_PATTERN = /^row-\d+$/i;
const ANCESTOR_ENTITY_SEP = '::';

/** SQL dialect used when formatting validated column identifiers in child filter clauses. */
export type SqlFilterDialect = 'ansi' | 'sqlserver' | 'postgresql';

/** Non-throwing result returned by {@link TryBuildChildFilterClause}. */
export type ChildFilterClauseResult =
  | { readonly Ok: true; readonly Clause: string }
  | { readonly Ok: false; readonly Reason: 'missing-key' | 'invalid-config'; readonly Error: string };

/** Optional runtime context passed into {@link TryBuildChildFilterClause} for polymorphic and schema-qualified M:N filters. */
export interface ChildFilterBuildOptions {
  /** Parent entity UUID used when `relationshipKind === 'polymorphic'` (overrides `panel.parentEntityId`). */
  ParentEntityId?: string | null;
  /**
   * Candidate serialized record key values for polymorphic `RecordID` matching
   * (e.g., both bare GUID and `ID|<guid>` composite encoding). When omitted, the single
   * resolved parent key value is matched with `=`.
   */
  PolymorphicRecordIds?: readonly string[] | null;
  /** Optional schema name qualifying an unqualified M:N `joinView` (validated strictly). */
  JoinViewSchema?: string | null;
  /** Optional parent field names denied by field-level security; composite bindings referencing denied fields fail closed. */
  DeniedParentFields?: ReadonlySet<string> | readonly string[] | null;
}

/** Target kind encoded in generalized 3-segment ancestor frames (`TargetKind::TargetId::BindingFingerprint`). */
export type AncestorFrameTargetKind = 'entity' | 'query' | 'dashboard';

/** Runtime context passed into {@link TryBuildRowFilterBindingsClause}. */
export interface RowFilterBindingsOptions {
  /** Active parent query parameter values enabling `source: "parent-param"` pass-through. */
  ParentQueryParameters?: Readonly<Record<string, unknown>> | null;
  /** Lower- or original-cased field names denied by FLS for the active user. */
  DeniedFieldNames?: ReadonlySet<string> | null;
}

const FNV1A_64_OFFSET_BASIS = 0xcbf29ce484222325n; // Standard 64-bit FNV-1a offset basis constant
const FNV1A_64_PRIME = 0x100000001b3n; // Standard 64-bit FNV-1a prime multiplier
const FNV1A_64_MASK = 0xffffffffffffffffn; // 64-bit unsigned bitmask for FNV-1a modular arithmetic
const FNV1A_64_HEX_WIDTH = 16; // Fixed 16-hex-character width for 64-bit digest strings
const ISO_YEAR_BUCKET_RE = /^\d{4}$/;
const ISO_QUARTER_BUCKET_RE = /^\d{4}-Q[1-4]$/i;
const ISO_MONTH_BUCKET_RE = /^\d{4}-(?:0[1-9]|1[0-2])$/;
const ISO_WEEK_BUCKET_RE = /^\d{4}-W(?:0[1-9]|[1-4]\d|5[0-3])$/i;
const ISO_DAY_BUCKET_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;

/** Computes a deterministic 64-bit FNV-1a hex digest for sort-invariant Query row identity & binding fingerprints. */
export function ComputeFnv1a64Hex(input: string): string {
  let hash = FNV1A_64_OFFSET_BASIS;
  for (let i = 0; i < input.length; i++) {
    hash ^= BigInt(input.charCodeAt(i));
    hash = (hash * FNV1A_64_PRIME) & FNV1A_64_MASK;
  }
  return hash.toString(16).padStart(FNV1A_64_HEX_WIDTH, '0');
}

function canonicalizeTupleValue(value: unknown): string {
  if (value === null) return 'null';
  if (value === undefined) return 'undefined';
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? 'invalid-date' : `date:${value.toISOString()}`;
  if (typeof value === 'string') return `str:${value.trim()}`;
  if (typeof value === 'number') return Number.isFinite(value) ? `num:${value}` : 'num:nan';
  if (typeof value === 'boolean') return `bool:${value}`;
  if (Array.isArray(value)) return `arr:[${value.map((v) => canonicalizeTupleValue(v)).join(',')}]`;
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${canonicalizeTupleValue(v)}`);
    return `obj:{${entries.join(';')}}`;
  }
  return `other:${String(value)}`;
}

function buildCanonicalRowTuple(record: DisplayRecord, fieldNames: readonly string[]): string {
  return fieldNames
    .map((field) => `${field.toLowerCase()}=${canonicalizeTupleValue(readRecordFieldValue(record, field))}`)
    .join('|');
}

function resolveSimpleRecordKey(record: DisplayRecord, keyField: string, fallbackIndex: number): string {
  const val = readRecordFieldValue(record, keyField);
  if (val !== null && val !== undefined && String(val).trim().length > 0) {
    return String(val);
  }
  return `row-${fallbackIndex}`;
}

function tryBuildUniqueQueryPkKeys(
  records: readonly DisplayRecord[],
  keyFields: readonly string[],
): string[] | null {
  if (keyFields.length === 0) return null;
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const rec of records) {
    const parts: string[] = [];
    for (const kf of keyFields) {
      const val = readRecordFieldValue(rec, kf);
      if (val === null || val === undefined || String(val).trim().length === 0) {
        return null;
      }
      parts.push(String(val).trim());
    }
    const key = parts.length === 1 ? parts[0]! : parts.join('||');
    const normalized = key.toLowerCase();
    if (seen.has(normalized)) {
      return null;
    }
    seen.add(normalized);
    keys.push(key);
  }
  return keys;
}

function buildDeniedFieldSetLower(
  schema: MasterDetailSchemaLike | null | undefined,
  deniedFieldNames?: ReadonlySet<string>,
): Set<string> {
  const deniedLower = new Set<string>();
  if (deniedFieldNames) {
    for (const f of deniedFieldNames) {
      if (f && f.trim().length > 0) deniedLower.add(f.trim().toLowerCase());
    }
  }
  for (const f of schema?.Fields ?? []) {
    const metaDenied = (f as { Metadata?: { IsDeniedByFLS?: boolean } }).Metadata?.IsDeniedByFLS === true;
    if (f.IsDenied === true || metaDenied) {
      deniedLower.add(f.Name.trim().toLowerCase());
    }
  }
  return deniedLower;
}

function resolveQueryTupleFields(
  records: readonly DisplayRecord[],
  schema: MasterDetailSchemaLike | null | undefined,
  includeSummary: boolean,
  deniedLower: ReadonlySet<string>,
): string[] {
  if (schema && schema.Fields.length > 0) {
    const picked = schema.Fields
      .filter(
        (f) =>
          !f.Name.startsWith('__mj') &&
          !deniedLower.has(f.Name.trim().toLowerCase()) &&
          (includeSummary || !f.IsAggregate),
      )
      .map((f) => f.Name)
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    if (picked.length > 0) return picked;
  }
  const keySet = new Set<string>();
  for (const rec of records) {
    for (const k of Object.keys(rec)) {
      if (!k.startsWith('__mj') && !deniedLower.has(k.trim().toLowerCase())) {
        keySet.add(k);
      }
    }
  }
  return Array.from(keySet).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

/**
 * Resolves deterministic, sort-invariant row identity keys for every record in `records`.
 *
 * - For Entity / non-query datasets: preserves the existing `ResolveRecordKey` PK behavior unchanged.
 * - For Query datasets (`SourceKind === 'query'`): verifies whether `schema.KeyFields` is strictly
 *   unique across the loaded row set; when it repeats (1:N join) or is empty (`GROUP BY` query),
 *   computes a sort-invariant `qk:<fnv1a64>` digest over canonical non-summary columns (widening to
 *   full tuple and appending `#occ` only for truly identical duplicate rows).
 */
export function ResolveStableRowKeys(
  records: readonly DisplayRecord[],
  schema: (MasterDetailSchemaLike & { SourceKind?: string }) | null | undefined,
  keyField: string = 'ID',
  deniedFieldNames?: ReadonlySet<string>,
): string[] {
  if (records.length === 0) return [];
  const isQuery = schema?.SourceKind === 'query';
  if (!isQuery) {
    const compositeKeyFields = (schema?.KeyFields ?? []).filter((k) => k && k.trim().length > 0);
    if (compositeKeyFields.length > 1) {
      return records.map((rec) =>
        compositeKeyFields.map((name) => `${name}|${String(readRecordFieldValue(rec, name) ?? '')}`).join('||'),
      );
    }
    return records.map((rec, idx) => resolveSimpleRecordKey(rec, keyField, idx));
  }

  const deniedLower = buildDeniedFieldSetLower(schema, deniedFieldNames);
  const declaredKeyFields = (schema?.KeyFields ?? []).filter(
    (k) => k && k.trim().length > 0 && !deniedLower.has(k.trim().toLowerCase()),
  );
  const uniquePkKeys = tryBuildUniqueQueryPkKeys(records, declaredKeyFields);
  if (uniquePkKeys) {
    return uniquePkKeys;
  }

  const nonSummaryFields = resolveQueryTupleFields(records, schema, false, deniedLower);
  const allFields = resolveQueryTupleFields(records, schema, true, deniedLower);
  const primaryHashes = records.map((rec) => ComputeFnv1a64Hex(buildCanonicalRowTuple(rec, nonSummaryFields)));

  const primaryCounts = new Map<string, number>();
  for (const h of primaryHashes) {
    primaryCounts.set(h, (primaryCounts.get(h) ?? 0) + 1);
  }

  const finalCounts = new Map<string, number>();
  return records.map((rec, idx) => {
    const primary = primaryHashes[idx]!;
    const baseKey = (primaryCounts.get(primary) ?? 0) > 1
      ? `qk:${ComputeFnv1a64Hex(buildCanonicalRowTuple(rec, allFields))}`
      : `qk:${primary}`;
    const occ = (finalCounts.get(baseKey) ?? 0) + 1;
    finalCounts.set(baseKey, occ);
    return occ === 1 ? baseKey : `${baseKey}#${occ}`;
  });
}

/** Infers a `ChartDateBucket` granularity from a formatted time-bucket string (e.g. `2025-10`, `2025-Q4`, `2025`). */
export function InferDateBucketGranularityFromValue(value: string): ChartDateBucket | null {
  const trimmed = value.trim();
  if (ISO_DAY_BUCKET_RE.test(trimmed)) return 'day';
  if (ISO_WEEK_BUCKET_RE.test(trimmed)) return 'week';
  if (ISO_MONTH_BUCKET_RE.test(trimmed)) return 'month';
  if (ISO_QUARTER_BUCKET_RE.test(trimmed)) return 'quarter';
  if (ISO_YEAR_BUCKET_RE.test(trimmed)) return 'year';
  return null;
}

/** Validation outcome returned by {@link ValidateFormContributionPanelConfig} and {@link ValidateGridDetailPanelConfig}. */
export type DetailPanelValidationResult =
  | { readonly Valid: true }
  | { readonly Valid: false; readonly Errors: readonly string[] };

/** Optional structural metadata carried by enriched L1/L2 field schemas (e.g. `IMJDataFieldSchema`). */
export interface MasterDetailFieldSchemaLike extends IDataFieldSchema {
  RelatedEntityName?: string | null;
  IsDenied?: boolean;
  ForeignKey?: {
    RelatedEntityName?: string | null;
    DisplayField?: string | null;
  };
}

/** Optional structural dataset schema compatible with both pure L0 `IDatasetSchema` and enriched `IMJDatasetSchema`. */
export interface MasterDetailSchemaLike extends Omit<IDatasetSchema, 'Fields'> {
  Fields: readonly MasterDetailFieldSchemaLike[];
}

/** Detected self-referencing foreign key field candidate on a dataset schema. */
export interface SelfReferencingFieldMatch {
  FieldName: string;
  DisplayName: string;
  RelatedEntityName: string | null;
  Confidence: 'metadata' | 'heuristic';
}

function resolveFieldRelatedEntity(field: MasterDetailFieldSchemaLike): string | null {
  const direct = field.RelatedEntityName?.trim();
  if (direct) return direct;
  const nested = field.ForeignKey?.RelatedEntityName?.trim();
  return nested || null;
}

/**
 * Detects self-referencing parent FK columns on `schema` (e.g. `ParentID`, `ParentTaskID`,
 * `SemanticRole === 'parent-key'`, `Hints.DefaultParentKeyField`, or metadata `RelatedEntityName === schema.Name`).
 * The heuristic pass never proposes fields whose known FK metadata points to a different entity.
 */
export function DetectSelfReferencingFields(
  schema: MasterDetailSchemaLike | null | undefined,
): SelfReferencingFieldMatch[] {
  if (!schema || !schema.Fields || schema.Fields.length === 0) {
    return [];
  }

  const entityName = schema.Name?.trim().toLowerCase() ?? '';
  const hintedParent = schema.Hints?.DefaultParentKeyField?.trim().toLowerCase() ?? '';
  const primaryKeySet = new Set((schema.KeyFields ?? []).map((k) => k.trim().toLowerCase()));
  const seen = new Set<string>();
  const matches: SelfReferencingFieldMatch[] = [];

  for (const field of schema.Fields) {
    const normalizedName = field.Name.trim().toLowerCase();
    if (field.IsKey || primaryKeySet.has(normalizedName) || seen.has(normalizedName)) {
      continue;
    }

    const relatedEntity = resolveFieldRelatedEntity(field);
    const matchesMetadataEntity = Boolean(entityName && relatedEntity && relatedEntity.toLowerCase() === entityName);
    const matchesSemanticOrHint =
      field.SemanticRole === 'parent-key' || (Boolean(hintedParent) && normalizedName === hintedParent);

    if (matchesMetadataEntity || matchesSemanticOrHint) {
      seen.add(normalizedName);
      matches.push({
        FieldName: field.Name,
        DisplayName: field.DisplayName || field.Name,
        RelatedEntityName: relatedEntity ?? (schema.Name || null),
        Confidence: 'metadata',
      });
    }
  }

  for (const field of schema.Fields) {
    const normalizedName = field.Name.trim().toLowerCase();
    if (field.IsKey || primaryKeySet.has(normalizedName) || seen.has(normalizedName)) {
      continue;
    }
    const relatedEntity = resolveFieldRelatedEntity(field);
    // Never propose a field as self-referencing when FK metadata explicitly targets a different entity
    if (relatedEntity && entityName && relatedEntity.toLowerCase() !== entityName) {
      continue;
    }
    if (
      SELF_REF_HEURISTIC_PATTERN.test(field.Name.trim()) &&
      (field.DataType === 'uuid' || field.DataType === 'string' || field.DataType === 'number')
    ) {
      seen.add(normalizedName);
      matches.push({
        FieldName: field.Name,
        DisplayName: field.DisplayName || field.Name,
        RelatedEntityName: relatedEntity,
        Confidence: 'heuristic',
      });
    }
  }

  return matches;
}

/** Escapes a string literal for safe single-quoted SQL comparison (strips NUL bytes, doubles quotes). */
export function EscapeSqlFilterLiteral(value: string): string {
  return value.replace(/\0/g, '').replace(/'/g, "''");
}

/** Validates a SQL column identifier to prevent injection through field names. */
export function ValidateSqlFilterIdentifier(identifier: string): string {
  const trimmed = identifier.trim();
  if (!SQL_IDENTIFIER_PATTERN.test(trimmed)) {
    throw new Error(`Invalid SQL filter identifier: "${identifier}"`);
  }
  return trimmed;
}

/** Formats a validated SQL identifier according to the target dialect. */
export function FormatSqlFilterIdentifier(
  identifier: string,
  dialect: SqlFilterDialect = 'ansi',
): string {
  const safe = ValidateSqlFilterIdentifier(identifier);
  if (dialect === 'sqlserver') {
    return `[${safe}]`;
  }
  if (dialect === 'postgresql') {
    return `"${safe}"`;
  }
  return safe;
}

/**
 * Validates and quotes a SQL object name (either `ViewName` or `SchemaName.ViewName`)
 * for safe inclusion in M:N subquery clauses across SQL Server, PostgreSQL, and ANSI dialects.
 */
export function FormatSqlObjectIdentifier(
  objectName: string,
  dialect: SqlFilterDialect = 'ansi',
  fallbackSchema?: string | null,
): string {
  const trimmed = objectName.trim();
  if (!trimmed) {
    throw new Error('Invalid SQL object identifier: ""');
  }
  const rawParts = trimmed.split('.');
  if (rawParts.length > 2) {
    throw new Error(`Invalid SQL object identifier: "${objectName}"`);
  }
  const firstPart = rawParts[0] ?? '';
  const parts: string[] =
    rawParts.length === 1 && fallbackSchema?.trim()
      ? [fallbackSchema.trim(), firstPart]
      : rawParts;
  return parts
    .map((part) => FormatSqlFilterIdentifier(part.replace(/^[\["]|[\]"]$/g, ''), dialect))
    .join('.');
}

/** Formats a primitive JS value into a safe SQL scalar literal (number, dialect-safe boolean, or single-quoted escaped string). */
function formatSqlScalarLiteral(value: unknown, dialect: SqlFilterDialect): string {
  if (value instanceof Date) {
    return `'${EscapeSqlFilterLiteral(value.toISOString())}'`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'boolean') {
    if (dialect === 'postgresql') {
      return value ? 'TRUE' : 'FALSE';
    }
    return value ? '1' : '0';
  }
  return `'${EscapeSqlFilterLiteral(String(value))}'`;
}

/** Resolves a field value from `record` with case-insensitive fallback. */
function readRecordFieldValue(record: DisplayRecord, fieldName: string): unknown {
  if (fieldName in record) {
    return record[fieldName];
  }
  const target = fieldName.toLowerCase();
  for (const key of Object.keys(record)) {
    if (key.toLowerCase() === target) {
      return record[key];
    }
  }
  return undefined;
}

function tryFormatColumn(
  identifier: string,
  dialect: SqlFilterDialect,
): { Ok: true; Formatted: string } | { Ok: false; Error: string } {
  try {
    return { Ok: true, Formatted: FormatSqlFilterIdentifier(identifier, dialect) };
  } catch (err) {
    return {
      Ok: false,
      Error: err instanceof Error ? err.message : `Invalid SQL filter identifier: "${identifier}"`,
    };
  }
}

function buildPolymorphicChildFilter(
  panel: GridDetailRelatedViewPanelConfig,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect,
  defaultParentKeyField: string,
  options?: ChildFilterBuildOptions,
): ChildFilterClauseResult {
  const entityIdField = panel.entityIdField?.trim();
  const recordIdField = panel.foreignKeyField?.trim();
  const parentEntityId = options?.ParentEntityId?.trim() || panel.parentEntityId?.trim() || '';
  const parentKeyField = panel.parentKeyField?.trim() || defaultParentKeyField;

  if (!entityIdField || !recordIdField || !parentEntityId) {
    return {
      Ok: false,
      Reason: 'invalid-config',
      Error: 'Polymorphic related view requires entityIdField, foreignKeyField, and parentEntityId.',
    };
  }

  const colEntityId = tryFormatColumn(entityIdField, dialect);
  if (!colEntityId.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: colEntityId.Error };
  }
  const colRecordId = tryFormatColumn(recordIdField, dialect);
  if (!colRecordId.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: colRecordId.Error };
  }

  const parentValue = readRecordFieldValue(parentRow, parentKeyField);
  if (parentValue === null || parentValue === undefined || parentValue === '') {
    return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentKeyField}" is empty on this row.` };
  }

  const entityIdLiteral = `'${EscapeSqlFilterLiteral(parentEntityId)}'`;
  const candidates = (options?.PolymorphicRecordIds ?? [])
    .map((v) => v.trim())
    .filter((v, idx, arr) => v.length > 0 && arr.indexOf(v) === idx);

  const recordClause =
    candidates.length > 1
      ? `${colRecordId.Formatted} IN (${candidates.map((c) => `'${EscapeSqlFilterLiteral(c)}'`).join(', ')})`
      : candidates.length === 1
        ? `${colRecordId.Formatted} = '${EscapeSqlFilterLiteral(candidates[0] ?? String(parentValue))}'`
        : `${colRecordId.Formatted} = '${EscapeSqlFilterLiteral(String(parentValue))}'`;

  return {
    Ok: true,
    Clause: `(${colEntityId.Formatted} = ${entityIdLiteral} AND ${recordClause})`,
  };
}

function buildManyToManyChildFilter(
  panel: GridDetailRelatedViewPanelConfig,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect,
  defaultParentKeyField: string,
  options?: ChildFilterBuildOptions,
): ChildFilterClauseResult {
  const childJoinField = panel.foreignKeyField?.trim();
  const joinView = panel.joinView?.trim();
  const joinEntityJoinField = panel.joinEntityJoinField?.trim();
  const joinEntityInverseJoinField = panel.joinEntityInverseJoinField?.trim();
  const parentKeyField = panel.parentKeyField?.trim() || defaultParentKeyField;

  if (!childJoinField || !joinView || !joinEntityJoinField || !joinEntityInverseJoinField) {
    return {
      Ok: false,
      Reason: 'invalid-config',
      Error: 'Many-to-many related view requires foreignKeyField, joinView, joinEntityJoinField, and joinEntityInverseJoinField.',
    };
  }

  const colChild = tryFormatColumn(childJoinField, dialect);
  if (!colChild.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: colChild.Error };
  }
  const colJoinParent = tryFormatColumn(joinEntityJoinField, dialect);
  if (!colJoinParent.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: colJoinParent.Error };
  }
  const colJoinInverse = tryFormatColumn(joinEntityInverseJoinField, dialect);
  if (!colJoinInverse.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: colJoinInverse.Error };
  }

  let formattedJoinView: string;
  try {
    formattedJoinView = FormatSqlObjectIdentifier(joinView, dialect, options?.JoinViewSchema);
  } catch (err) {
    return {
      Ok: false,
      Reason: 'invalid-config',
      Error: err instanceof Error ? err.message : `Invalid SQL object identifier: "${joinView}"`,
    };
  }

  const parentValue = readRecordFieldValue(parentRow, parentKeyField);
  if (parentValue === null || parentValue === undefined || parentValue === '') {
    return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentKeyField}" is empty on this row.` };
  }

  const parentLiteral = formatSqlScalarLiteral(parentValue, dialect);
  return {
    Ok: true,
    Clause: `${colChild.Formatted} IN (SELECT ${colJoinInverse.Formatted} FROM ${formattedJoinView} WHERE ${colJoinParent.Formatted} = ${parentLiteral})`,
  };
}

function buildCompositeKeyBindingsFilter(
  panel: GridDetailRelatedViewPanelConfig,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect,
  options?: ChildFilterBuildOptions,
): ChildFilterClauseResult {
  const bindings = panel.keyBindings ?? [];
  if (bindings.length === 0) {
    return { Ok: false, Reason: 'invalid-config', Error: 'Empty keyBindings array on related-view panel.' };
  }

  const deniedLower = options?.DeniedParentFields
    ? new Set(Array.from(options.DeniedParentFields, (f) => f.trim().toLowerCase()))
    : null;
  const parts: string[] = [];
  for (const binding of bindings) {
    const childCol = tryFormatColumn(binding.childField ?? '', dialect);
    if (!childCol.Ok) {
      return { Ok: false, Reason: 'invalid-config', Error: childCol.Error };
    }
    const parentField = binding.parentField?.trim();
    if (!parentField) {
      return { Ok: false, Reason: 'invalid-config', Error: 'Composite keyBinding is missing parentField.' };
    }
    if (deniedLower?.has(parentField.toLowerCase())) {
      return { Ok: false, Reason: 'invalid-config', Error: `Parent field "${parentField}" is restricted by field-level security.` };
    }
    const val = readRecordFieldValue(parentRow, parentField);
    if (val === null || val === undefined || val === '') {
      return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentField}" is empty on this row.` };
    }
    parts.push(`${childCol.Formatted} = ${formatSqlScalarLiteral(val, dialect)}`);
  }

  return {
    Ok: true,
    Clause: parts.length === 1 ? (parts[0] ?? '') : `(${parts.join(' AND ')})`,
  };
}

/**
 * Non-throwing dialect-aware SQL child filter builder for UI renderers/composers.
 * Supports 1:N single FK, multi-FK OR (`foreignKeyFields`), M:N (`joinView` subquery),
 * polymorphic (`entityIdField` + `foreignKeyField`), and composite `keyBindings`.
 * Returns `{ Ok: false, Reason: 'invalid-config' | 'missing-key', Error }` instead of throwing
 * on malformed field identifiers or missing parent keys.
 */
export function TryBuildChildFilterClause(
  panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect = 'ansi',
  defaultParentKeyField: string = 'ID',
  options?: ChildFilterBuildOptions,
): ChildFilterClauseResult {
  if (panel.type === 'related-view') {
    if (panel.relationshipKind === 'polymorphic' || Boolean(panel.entityIdField?.trim())) {
      return buildPolymorphicChildFilter(panel, parentRow, dialect, defaultParentKeyField, options);
    }
    if (panel.relationshipKind === 'many-to-many' || Boolean(panel.joinView?.trim())) {
      return buildManyToManyChildFilter(panel, parentRow, dialect, defaultParentKeyField, options);
    }
    if (panel.keyBindings && panel.keyBindings.length > 0) {
      return buildCompositeKeyBindingsFilter(panel, parentRow, dialect, options);
    }

    const rawMultiFields = panel.foreignKeyFields ?? [];
    const seenLower = new Set<string>();
    const normalizedMultiFields: string[] = [];
    for (const f of rawMultiFields) {
      const trimmed = f.trim();
      if (!trimmed) continue;
      const lower = trimmed.toLowerCase();
      if (seenLower.has(lower)) continue;
      seenLower.add(lower);
      normalizedMultiFields.push(trimmed);
    }

    if (normalizedMultiFields.length > 1) {
      const parentKeyField = panel.parentKeyField?.trim() || defaultParentKeyField;
      if (!parentKeyField) {
        return { Ok: false, Reason: 'invalid-config', Error: 'Missing parent key field for multi-FK filter.' };
      }
      const formattedCols: string[] = [];
      for (const fk of normalizedMultiFields) {
        const col = tryFormatColumn(fk, dialect);
        if (!col.Ok) {
          return { Ok: false, Reason: 'invalid-config', Error: col.Error };
        }
        formattedCols.push(col.Formatted);
      }
      const parentValue = readRecordFieldValue(parentRow, parentKeyField);
      if (parentValue === null || parentValue === undefined || parentValue === '') {
        return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentKeyField}" is empty on this row.` };
      }
      const literal = formatSqlScalarLiteral(parentValue, dialect);
      return {
        Ok: true,
        Clause: `(${formattedCols.map((col) => `${col} = ${literal}`).join(' OR ')})`,
      };
    }

    const effectiveFkField = normalizedMultiFields[0] ?? panel.foreignKeyField;
    const parentKeyField = panel.parentKeyField || defaultParentKeyField;
    if (!effectiveFkField || !parentKeyField) {
      return { Ok: false, Reason: 'invalid-config', Error: 'Missing child foreign key or parent key field.' };
    }
    const formattedCol = tryFormatColumn(effectiveFkField, dialect);
    if (!formattedCol.Ok) {
      return { Ok: false, Reason: 'invalid-config', Error: formattedCol.Error };
    }
    const parentValue = readRecordFieldValue(parentRow, parentKeyField);
    if (parentValue === null || parentValue === undefined || parentValue === '') {
      return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentKeyField}" is empty on this row.` };
    }
    return { Ok: true, Clause: `${formattedCol.Formatted} = ${formatSqlScalarLiteral(parentValue, dialect)}` };
  }

  // Self-hierarchy panel
  const childFkField = panel.parentKeyField;
  const parentKeyField = panel.keyField || defaultParentKeyField;
  if (!childFkField || !parentKeyField) {
    return { Ok: false, Reason: 'invalid-config', Error: 'Missing child foreign key or parent key field.' };
  }

  const formattedCol = tryFormatColumn(childFkField, dialect);
  if (!formattedCol.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: formattedCol.Error };
  }

  const parentValue = readRecordFieldValue(parentRow, parentKeyField);
  if (parentValue === null || parentValue === undefined || parentValue === '') {
    return { Ok: false, Reason: 'missing-key', Error: `Parent key "${parentKeyField}" is empty on this row.` };
  }

  return { Ok: true, Clause: `${formattedCol.Formatted} = ${formatSqlScalarLiteral(parentValue, dialect)}` };
}

/**
 * Strict SQL child filter builder. Throws on invalid SQL identifiers and returns `null`
 * when the parent key value is missing on `parentRow`.
 */
export function BuildChildFilterClause(
  panel: GridDetailRelatedViewPanelConfig | GridDetailSelfHierarchyPanelConfig,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect = 'ansi',
  defaultParentKeyField: string = 'ID',
  options?: ChildFilterBuildOptions,
): string | null {
  const result = TryBuildChildFilterClause(panel, parentRow, dialect, defaultParentKeyField, options);
  if (result.Ok) {
    return result.Clause;
  }
  if (result.Reason === 'invalid-config') {
    throw new Error(result.Error);
  }
  return null;
}

/** Validates a `dashboard` detail panel configuration. */
const DASHBOARD_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function ValidateDashboardDetailPanelConfig(
  panel: GridDetailDashboardPanelConfig,
): DetailPanelValidationResult {
  const errors: string[] = [];
  const dashboardId = typeof panel.dashboardId === 'string' ? panel.dashboardId.trim() : '';
  if (!dashboardId) {
    errors.push('Dashboard detail panel requires a non-empty dashboardId.');
  } else if (!DASHBOARD_UUID_REGEX.test(dashboardId)) {
    errors.push(`Dashboard detail panel dashboardId "${dashboardId}" must be a valid UUID.`);
  }
  const boundEntityName = typeof panel.boundEntityName === 'string' ? panel.boundEntityName.trim() : '';
  if (!boundEntityName) {
    errors.push('Dashboard detail panel requires a non-empty boundEntityName.');
  }
  if (panel.sourceForeignKeyField !== undefined && panel.sourceForeignKeyField !== null) {
    const trimmedFk = typeof panel.sourceForeignKeyField === 'string' ? panel.sourceForeignKeyField.trim() : '';
    if (!trimmedFk) {
      errors.push('Dashboard detail panel sourceForeignKeyField cannot be blank when specified.');
    } else if (!SQL_IDENTIFIER_PATTERN.test(trimmedFk)) {
      errors.push(`Dashboard detail panel sourceForeignKeyField "${panel.sourceForeignKeyField}" is not a valid field identifier.`);
    }
  }
  if (panel.propertyBindings !== undefined) {
    for (const [propName, fieldName] of Object.entries(panel.propertyBindings)) {
      if (!propName.trim() || typeof fieldName !== 'string' || !fieldName.trim()) {
        errors.push('Dashboard detail panel propertyBindings entries must map non-empty property names to non-empty field names.');
        break;
      }
    }
  }
  return errors.length === 0 ? { Valid: true } : { Valid: false, Errors: errors };
}

/**
 * Sanitizes a `dashboard` detail panel configuration, trimming fields and dropping
 * blank `propertyBindings` entries. Returns `null` when required identifiers are missing or invalid.
 */
export function SanitizeDashboardDetailPanelConfig(
  panel: GridDetailDashboardPanelConfig | null | undefined,
): GridDetailDashboardPanelConfig | null {
  if (!panel || panel.type !== 'dashboard') {
    return null;
  }
  const dashboardId = typeof panel.dashboardId === 'string' ? panel.dashboardId.trim() : '';
  const boundEntityName = typeof panel.boundEntityName === 'string' ? panel.boundEntityName.trim() : '';
  if (!dashboardId || !boundEntityName) {
    return null;
  }

  const trimmedFk = typeof panel.sourceForeignKeyField === 'string' ? panel.sourceForeignKeyField.trim() : '';
  let cleanBindings: Record<string, string> | undefined;
  if (panel.propertyBindings) {
    const entries = Object.entries(panel.propertyBindings)
      .map(([k, v]) => [k.trim(), typeof v === 'string' ? v.trim() : ''] as const)
      .filter(([k, v]) => k.length > 0 && v.length > 0);
    if (entries.length > 0) {
      cleanBindings = Object.fromEntries(entries);
    }
  }

  const sanitized: GridDetailDashboardPanelConfig = {
    id: panel.id?.trim() || `dash-${dashboardId.toLowerCase()}`,
    type: 'dashboard',
    kind: 'dashboard',
    ...(panel.title?.trim() ? { title: panel.title.trim() } : {}),
    ...(panel.icon?.trim() ? { icon: panel.icon.trim() } : {}),
    dashboardId,
    ...(panel.dashboardName?.trim() ? { dashboardName: panel.dashboardName.trim() } : {}),
    boundEntityName,
    ...(trimmedFk ? { sourceForeignKeyField: trimmedFk } : {}),
    ...(cleanBindings ? { propertyBindings: cleanBindings } : {}),
    ...(panel.entityAnchor?.entityName?.trim() && panel.entityAnchor?.keyField?.trim()
      ? {
          entityAnchor: {
            entityName: panel.entityAnchor.entityName.trim(),
            keyField: panel.entityAnchor.keyField.trim(),
          },
        }
      : {}),
    ...(panel.showOpenFullButton !== undefined ? { showOpenFullButton: panel.showOpenFullButton } : {}),
  };

  return ValidateDashboardDetailPanelConfig(sanitized).Valid ? sanitized : null;
}

/**
 * Returns `true` when mounting `dashboardId` inside a detail row would re-enter an already
 * active ancestor dashboard (case-insensitive UUID match), preventing infinite recursion.
 */
export function WouldCreateDashboardCycle(
  visitedDashboardIds: readonly string[],
  dashboardId: string | null | undefined,
): boolean {
  const target = dashboardId?.trim();
  if (!target || !visitedDashboardIds || visitedDashboardIds.length === 0) {
    return false;
  }
  return visitedDashboardIds.some((id) => IdsEqual(id, target));
}

/**
 * Returns an immutable list of visited dashboard IDs with `dashboardId` appended (deduplicated
 * case-insensitively) for recursive master-detail cycle protection.
 */
export function BuildNextVisitedDashboardIds(
  visitedDashboardIds: readonly string[],
  dashboardId: string,
): string[] {
  const trimmed = dashboardId.trim();
  if (!trimmed) {
    return [...visitedDashboardIds];
  }
  if (WouldCreateDashboardCycle(visitedDashboardIds, trimmed)) {
    return [...visitedDashboardIds];
  }
  return [...visitedDashboardIds, trimmed];
}

/** Validates a `form-contribution` detail panel configuration. */
export function ValidateFormContributionPanelConfig(
  panel: GridDetailFormContributionPanelConfig,
): DetailPanelValidationResult {
  const errors: string[] = [];
  if (!panel.id || panel.id.trim().length === 0) {
    errors.push('Form contribution panel requires a non-empty id.');
  }
  if (panel.type !== 'form-contribution') {
    errors.push('Form contribution panel type must be "form-contribution".');
  }
  const hasLocator = Boolean(
    panel.contributionKey?.trim() || panel.registrationKey?.trim() || panel.rowId?.trim(),
  );
  if (!hasLocator) {
    errors.push('Form contribution panel requires at least one locator: contributionKey, registrationKey, or rowId.');
  }
  if (panel.source !== undefined && panel.source !== 'class' && panel.source !== 'metadata') {
    errors.push(`Invalid form contribution source: "${String(panel.source)}".`);
  }
  return errors.length === 0 ? { Valid: true } : { Valid: false, Errors: errors };
}

function resolveBindingRawValue(
  binding: Pick<GridDetailRowFilterBinding, 'source' | 'parentField' | 'parentParam' | 'staticValue'>,
  parentRow: DisplayRecord,
  options?: RowFilterBindingsOptions,
): { Ok: true; Value: unknown } | { Ok: false; Reason: 'invalid-config' | 'missing-key'; Error: string } {
  if (binding.source === 'static') {
    return { Ok: true, Value: binding.staticValue };
  }
  if (binding.source === 'parent-param') {
    const paramName = binding.parentParam?.trim();
    if (!paramName) {
      return { Ok: false, Reason: 'invalid-config', Error: 'Binding with source "parent-param" requires parentParam.' };
    }
    const params = options?.ParentQueryParameters;
    if (!params) {
      return { Ok: true, Value: undefined };
    }
    if (paramName in params) {
      return { Ok: true, Value: params[paramName] };
    }
    const lower = paramName.toLowerCase();
    for (const [k, v] of Object.entries(params)) {
      if (k.toLowerCase() === lower) {
        return { Ok: true, Value: v };
      }
    }
    return { Ok: true, Value: undefined };
  }
  const fieldName = binding.parentField?.trim();
  if (!fieldName) {
    return { Ok: false, Reason: 'invalid-config', Error: 'Binding with source "row-field" requires parentField.' };
  }
  if (options?.DeniedFieldNames) {
    const lower = fieldName.toLowerCase();
    for (const denied of options.DeniedFieldNames) {
      if (denied.trim().toLowerCase() === lower) {
        return { Ok: false, Reason: 'invalid-config', Error: `Parent field "${fieldName}" is restricted by field-level security.` };
      }
    }
  }
  return { Ok: true, Value: readRecordFieldValue(parentRow, fieldName) };
}

function escapeSqlLikePattern(value: string, dialect: SqlFilterDialect): string {
  const withoutNulls = value.replace(/\0/g, '');
  const escapedWildcards = withoutNulls
    .replace(/\\/g, '\\\\')
    .replace(/%/g, '\\%')
    .replace(/_/g, '\\_');
  const dialectEscaped = dialect === 'sqlserver'
    ? escapedWildcards.replace(/\[/g, '\\[')
    : escapedWildcards;
  return EscapeSqlFilterLiteral(dialectEscaped);
}

function formatIsoWeekLocal(d: Date): string {
  const tmp = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const dayNum = tmp.getUTCDay() || 7;
  tmp.setUTCDate(tmp.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(tmp.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((tmp.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${tmp.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

function formatDateValueForBucket(value: Date, granularity?: ChartDateBucket): string | null {
  if (Number.isNaN(value.getTime())) return null;
  const year = value.getFullYear();
  const monthNum = value.getMonth() + 1;
  const month = String(monthNum).padStart(2, '0');
  const day = String(value.getDate()).padStart(2, '0');
  switch (granularity) {
    case 'year':
      return String(year);
    case 'quarter':
      return `${year}-Q${Math.floor((monthNum - 1) / 3) + 1}`;
    case 'month':
      return `${year}-${month}`;
    case 'week':
      return formatIsoWeekLocal(value);
    default:
      return `${year}-${month}-${day}`;
  }
}

type SingleBindingPredicateResult =
  | { readonly Ok: true; readonly Clause: string | null }
  | { readonly Ok: false; readonly Reason: 'invalid-config' | 'missing-key'; readonly Error: string };

function buildSingleFilterBindingPredicate(
  binding: GridDetailRowFilterBinding,
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect,
  options?: RowFilterBindingsOptions,
): SingleBindingPredicateResult {
  const formattedCol = tryFormatColumn(binding.targetField, dialect);
  if (!formattedCol.Ok) {
    return { Ok: false, Reason: 'invalid-config', Error: formattedCol.Error };
  }
  const resolved = resolveBindingRawValue(binding, parentRow, options);
  if (!resolved.Ok) {
    return resolved;
  }
  const val = resolved.Value;
  const col = formattedCol.Formatted;
  const matchNull = binding.matchNullAsIsNull !== false;

  // Distinguish absent values (`undefined`) from explicit SQL `null`:
  // - Optional unprovided `parent-param` is skipped (never silently turned into `IS NULL`).
  // - Absent row fields or static values return `missing-key` so missing columns never fabricate `IS NULL`.
  if (val === undefined) {
    if (binding.source === 'parent-param') {
      return { Ok: true, Clause: null };
    }
    return {
      Ok: false,
      Reason: 'missing-key',
      Error: `Binding for "${binding.targetField}" could not be resolved because source value is absent.`,
    };
  }

  switch (binding.op) {
    case 'eq': {
      if (val === null) {
        return matchNull
          ? { Ok: true, Clause: `${col} IS NULL` }
          : { Ok: false, Reason: 'missing-key', Error: `Binding for "${binding.targetField}" resolved to null.` };
      }
      return { Ok: true, Clause: `${col} = ${formatSqlScalarLiteral(val, dialect)}` };
    }
    case 'date-bucket': {
      if (val === null) {
        return matchNull
          ? { Ok: true, Clause: `${col} IS NULL` }
          : { Ok: false, Reason: 'missing-key', Error: `Date bucket for "${binding.targetField}" is null.` };
      }
      const bucketStr = val instanceof Date ? (formatDateValueForBucket(val, binding.dateGranularity) ?? '') : String(val).trim();
      if (bucketStr === '') {
        return { Ok: false, Reason: 'missing-key', Error: `Date bucket for "${binding.targetField}" is empty.` };
      }
      const granularity = binding.dateGranularity ?? InferDateBucketGranularityFromValue(bucketStr);
      if (!granularity) {
        return { Ok: false, Reason: 'invalid-config', Error: `Cannot determine date bucket granularity for value "${bucketStr}".` };
      }
      const range = BuildDateBucketRange(bucketStr, granularity, true);
      if (!range) {
        return { Ok: false, Reason: 'invalid-config', Error: `Invalid ${granularity} date bucket value "${bucketStr}".` };
      }
      return {
        Ok: true,
        Clause: `(${col} >= '${EscapeSqlFilterLiteral(range.StartDate)}' AND ${col} < '${EscapeSqlFilterLiteral(range.EndExclusiveDate)}')`,
      };
    }
    case 'in': {
      const list = (Array.isArray(val) ? val : [val]).filter((item) => item !== null && item !== undefined && String(item).trim() !== '');
      if (list.length === 0) {
        return { Ok: false, Reason: 'missing-key', Error: `Binding list for "${binding.targetField}" is empty.` };
      }
      const formatted = list.map((item) => formatSqlScalarLiteral(item, dialect)).join(', ');
      return { Ok: true, Clause: `${col} IN (${formatted})` };
    }
    case 'gte':
    case 'lte': {
      if (val === null || String(val).trim() === '') {
        return { Ok: false, Reason: 'missing-key', Error: `Bound value for "${binding.targetField}" is empty.` };
      }
      const opSql = binding.op === 'gte' ? '>=' : '<=';
      return { Ok: true, Clause: `${col} ${opSql} ${formatSqlScalarLiteral(val, dialect)}` };
    }
    case 'contains': {
      if (val === null || String(val).trim() === '') {
        return { Ok: false, Reason: 'missing-key', Error: `Contains filter value for "${binding.targetField}" is empty.` };
      }
      const pattern = escapeSqlLikePattern(String(val), dialect);
      if (dialect === 'postgresql') {
        return { Ok: true, Clause: `${col} ILIKE '%${pattern}%' ESCAPE '\\'` };
      }
      const prefix = dialect === 'sqlserver' ? 'N' : '';
      return { Ok: true, Clause: `${col} LIKE ${prefix}'%${pattern}%' ESCAPE '\\'` };
    }
    default:
      return { Ok: false, Reason: 'invalid-config', Error: `Unsupported filter binding operator "${String((binding as { op?: unknown }).op)}".` };
  }
}

/**
 * Compiles generalized `filterBindings[]` into a dialect-safe SQL `WHERE` predicate for
 * Query -> View or View -> View drilldowns (supporting `eq` + `IS NULL`, half-open `date-bucket`
 * ranges, `in`, `gte`, `lte`, and escaped `contains`, with strict identifier validation and FLS checks).
 */
export function TryBuildRowFilterBindingsClause(
  bindings: readonly GridDetailRowFilterBinding[],
  parentRow: DisplayRecord,
  dialect: SqlFilterDialect = 'ansi',
  options?: RowFilterBindingsOptions,
): ChildFilterClauseResult {
  if (!bindings || bindings.length === 0) {
    return { Ok: false, Reason: 'invalid-config', Error: 'At least one filter binding is required.' };
  }
  const clauses: string[] = [];
  for (const binding of bindings) {
    const built = buildSingleFilterBindingPredicate(binding, parentRow, dialect, options);
    if (!built.Ok) {
      return built;
    }
    if (built.Clause !== null) {
      clauses.push(built.Clause);
    }
  }
  if (clauses.length === 0) {
    return { Ok: false, Reason: 'missing-key', Error: 'No filter bindings resolved to a concrete value.' };
  }
  return { Ok: true, Clause: clauses.join(' AND ') };
}

function validateQueryParamBinding(binding: GridDetailQueryParamBinding, index: number): string[] {
  const errors: string[] = [];
  if (!binding.parameterName?.trim()) {
    errors.push(`Parameter binding #${index + 1} requires parameterName.`);
  }
  if (binding.source === 'row-field' && !binding.parentField?.trim()) {
    errors.push(`Parameter binding "${binding.parameterName || index + 1}" with source "row-field" requires parentField.`);
  }
  if (binding.source === 'parent-param' && !binding.parentParam?.trim()) {
    errors.push(`Parameter binding "${binding.parameterName || index + 1}" with source "parent-param" requires parentParam.`);
  }
  return errors;
}

/** Validates a `related-query` detail panel configuration. */
export function ValidateRelatedQueryPanelConfig(
  panel: GridDetailRelatedQueryPanelConfig,
): DetailPanelValidationResult {
  const errors: string[] = [];
  if (!panel.id || panel.id.trim().length === 0) {
    errors.push('Related query panel requires a non-empty id.');
  }
  if (panel.type !== 'related-query') {
    errors.push('Related query panel type must be "related-query".');
  }
  if (!panel.queryId?.trim()) {
    errors.push('Related query panel requires a non-empty queryId.');
  }
  if (!Array.isArray(panel.parameterBindings)) {
    errors.push('Related query panel requires parameterBindings array.');
  } else {
    panel.parameterBindings.forEach((b, i) => errors.push(...validateQueryParamBinding(b, i)));
  }
  if (panel.maxRows !== undefined && (!Number.isFinite(panel.maxRows) || panel.maxRows <= 0)) {
    errors.push('Related query panel maxRows must be a positive number.');
  }
  if (panel.masterDetail?.panels) {
    for (const nested of panel.masterDetail.panels) {
      const nestedCheck = ValidateGridDetailPanelConfig(nested);
      if (!nestedCheck.Valid) {
        errors.push(...nestedCheck.Errors);
      }
    }
  }
  return errors.length === 0 ? { Valid: true } : { Valid: false, Errors: errors };
}

/** Validates any declarative master-detail panel configuration. */
export function ValidateGridDetailPanelConfig(panel: GridDetailPanelConfig): DetailPanelValidationResult {
  if (!panel.id || panel.id.trim().length === 0) {
    return { Valid: false, Errors: ['Detail panel requires a non-empty id.'] };
  }
  switch (panel.type) {
    case 'form-contribution':
      return ValidateFormContributionPanelConfig(panel);
    case 'dashboard':
      return ValidateDashboardDetailPanelConfig(panel);
    case 'related-query':
      return ValidateRelatedQueryPanelConfig(panel);
    case 'record-overview':
    case 'custom-slot':
      return { Valid: true };
    case 'self-hierarchy':
      if (!panel.parentKeyField?.trim()) {
        return { Valid: false, Errors: ['Self-hierarchy panel requires parentKeyField.'] };
      }
      return { Valid: true };
    case 'related-view': {
      const errors: string[] = [];
      if (!panel.relatedEntityName?.trim()) {
        errors.push('Related view panel requires relatedEntityName.');
      }
      if (panel.filterBindings && panel.filterBindings.length > 0) {
        for (const fb of panel.filterBindings) {
          if (!fb.targetField?.trim()) {
            errors.push('Every filterBinding requires targetField.');
          }
          if (fb.source === 'row-field' && !fb.parentField?.trim()) {
            errors.push(`Filter binding on "${fb.targetField}" requires parentField.`);
          }
          if (fb.source === 'parent-param' && !fb.parentParam?.trim()) {
            errors.push(`Filter binding on "${fb.targetField}" requires parentParam.`);
          }
        }
      } else if (panel.relationshipKind === 'many-to-many' || panel.joinView?.trim()) {
        if (!panel.joinView?.trim() || !panel.joinEntityJoinField?.trim() || !panel.joinEntityInverseJoinField?.trim() || !panel.foreignKeyField?.trim()) {
          errors.push('Many-to-many related view requires foreignKeyField, joinView, joinEntityJoinField, and joinEntityInverseJoinField.');
        }
      } else if (panel.relationshipKind === 'polymorphic' || panel.entityIdField?.trim()) {
        if (!panel.entityIdField?.trim() || !panel.foreignKeyField?.trim()) {
          errors.push('Polymorphic related view requires entityIdField and foreignKeyField.');
        }
      } else if (panel.keyBindings && panel.keyBindings.length > 0) {
        if (panel.keyBindings.some((b) => !b.childField?.trim() || !b.parentField?.trim())) {
          errors.push('Every composite keyBinding requires childField and parentField.');
        }
      } else if (!panel.foreignKeyField?.trim() && !(panel.foreignKeyFields && panel.foreignKeyFields.some((f) => f.trim()))) {
        errors.push('Related view panel requires foreignKeyField, foreignKeyFields, or filterBindings.');
      }
      return errors.length === 0 ? { Valid: true } : { Valid: false, Errors: errors };
    }
  }
}

/** Clamps a configured max depth into `[1, MAX_MASTER_DETAIL_DEPTH_LIMIT]`. */
export function ClampMasterDetailMaxDepth(maxDepth?: number | null): number {
  if (typeof maxDepth !== 'number' || !Number.isFinite(maxDepth)) {
    return DEFAULT_MASTER_DETAIL_MAX_DEPTH;
  }
  const rounded = Math.floor(maxDepth);
  return Math.max(1, Math.min(MAX_MASTER_DETAIL_DEPTH_LIMIT, rounded));
}

/** Encodes an entity-scoped ancestor entry (`entity::key`) preventing cross-entity ID collisions. */
export function FormatAncestorEntry(entityName: string | null | undefined, rowKey: string): string {
  const normalizedEntity = entityName?.trim().toLowerCase() ?? '';
  return normalizedEntity ? `${normalizedEntity}${ANCESTOR_ENTITY_SEP}${rowKey}` : rowKey;
}

function parseAncestorEntry(entry: string): { Entity: string; Key: string } {
  const parts = entry.split(ANCESTOR_ENTITY_SEP);
  if (parts.length >= 3) {
    const kind = parts[0]?.trim().toLowerCase();
    if (kind === 'entity') {
      return {
        Entity: (parts[1] ?? '').trim().toLowerCase(),
        Key: parts.slice(2).join(ANCESTOR_ENTITY_SEP),
      };
    }
    return { Entity: `__query__:${(parts[1] ?? '').trim().toLowerCase()}`, Key: parts.slice(2).join(ANCESTOR_ENTITY_SEP) };
  }
  if (parts.length === 2) {
    return {
      Entity: (parts[0] ?? '').trim().toLowerCase(),
      Key: parts[1] ?? '',
    };
  }
  return { Entity: '', Key: entry };
}

/**
 * Returns `true` when expanding `currentKey` (optionally scoped to `entityName`) would revisit
 * an ancestor row key, using case-insensitive UUID comparison (`IdsEqual`).
 * Synthetic index fallback keys (`row-0`, `row-1`) are ignored so keyless tables never false-positive.
 */
export function WouldCreateCycle(
  ancestorKeys: readonly string[],
  currentKey: string | null | undefined,
  entityName?: string | null,
): boolean {
  if (!currentKey || SYNTHETIC_INDEX_KEY_PATTERN.test(currentKey)) {
    return false;
  }
  const targetEntity = entityName?.trim().toLowerCase() ?? '';
  const targetParsed = targetEntity ? { Entity: targetEntity, Key: currentKey } : parseAncestorEntry(currentKey);

  return ancestorKeys.some((entry) => {
    const parsed = parseAncestorEntry(entry);
    if (SYNTHETIC_INDEX_KEY_PATTERN.test(parsed.Key)) {
      return false;
    }
    if (targetParsed.Entity && parsed.Entity && targetParsed.Entity !== parsed.Entity) {
      return false;
    }
    return IdsEqual(parsed.Key, targetParsed.Key);
  });
}

/**
 * Depth-safe and cycle-safe expansion guard for recursive master-detail rows.
 * Returns `true` only when `ancestorKeys.length < maxDepth` and `currentKey` is not an ancestor.
 */
export function CanExpandFurther(
  ancestorKeys: readonly string[],
  currentKey: string | null | undefined,
  maxDepth?: number | null,
  entityName?: string | null,
): boolean {
  if (!currentKey) {
    return false;
  }
  const effectiveMax = ClampMasterDetailMaxDepth(maxDepth);
  if (ancestorKeys.length >= effectiveMax) {
    return false;
  }
  return !WouldCreateCycle(ancestorKeys, currentKey, entityName);
}

/** Returns a new entity-scoped ancestor key chain with `currentKey` appended (immutable). */
export function BuildNextAncestorKeys(
  ancestorKeys: readonly string[],
  currentKey: string,
  entityName?: string | null,
): string[] {
  return [...ancestorKeys, FormatAncestorEntry(entityName, currentKey)];
}

/**
 * Computes a deterministic canonical fingerprint from a map of bound parameters or filter values
 * (key-order independent and case-insensitive for strings/UUIDs) for target-scoped cycle detection.
 */
export function ComputeBindingFingerprint(bindings: Readonly<Record<string, unknown>>): string {
  const entries = Object.entries(bindings)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => [k.trim().toLowerCase(), normalizeFingerprintValue(v)] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  if (entries.length === 0) {
    return 'empty';
  }
  const canonical = entries.map(([k, v]) => `${k}=${v}`).join('&');
  return ComputeFnv1a64Hex(canonical);
}

function normalizeFingerprintValue(value: unknown): string {
  if (value === null) return 'null';
  if (value instanceof Date) return value.toISOString().toLowerCase();
  if (typeof value === 'string') return value.trim().toLowerCase();
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    return `[${value.map((item) => normalizeFingerprintValue(item)).sort().join(',')}]`;
  }
  return canonicalizeTupleValue(value).toLowerCase();
}

/**
 * Encodes a generalized 3-segment ancestor frame: `${targetKind}::${targetId}::${bindingFingerprint}`.
 * Backwards-compatible with legacy 2-segment `entity::rowKey` entries.
 */
export function FormatTargetAncestorFrame(
  targetKind: AncestorFrameTargetKind,
  targetId: string,
  bindingFingerprint: string,
): string {
  return `${targetKind}${ANCESTOR_ENTITY_SEP}${targetId.trim().toLowerCase()}${ANCESTOR_ENTITY_SEP}${bindingFingerprint.trim().toLowerCase()}`;
}

function parseGeneralizedAncestorFrame(
  entry: string,
): { Kind: AncestorFrameTargetKind; TargetId: string; Fingerprint: string } | null {
  const parts = entry.split(ANCESTOR_ENTITY_SEP);
  if (parts.length >= 3) {
    const rawKind = parts[0]?.trim().toLowerCase();
    if (rawKind === 'entity' || rawKind === 'query') {
      return {
        Kind: rawKind,
        TargetId: (parts[1] ?? '').trim().toLowerCase(),
        Fingerprint: parts.slice(2).join(ANCESTOR_ENTITY_SEP).trim().toLowerCase(),
      };
    }
  }
  if (parts.length === 2) {
    return {
      Kind: 'entity',
      TargetId: (parts[0] ?? '').trim().toLowerCase(),
      Fingerprint: (parts[1] ?? '').trim().toLowerCase(),
    };
  }
  return null;
}

/**
 * Returns `true` when expanding `(targetKind, targetId, bindingFingerprint)` would revisit an
 * identical frame already present in `ancestorKeys` (blocking `Query A(x) -> Query B -> Query A(x)`
 * while allowing hierarchical `Query A(All) -> Query A(Alpine)` up to `maxDepth`).
 * Backwards-compatible with 2-segment `entity::rowKey` ancestor entries.
 */
export function WouldCreateTargetCycle(
  ancestorKeys: readonly string[],
  targetKind: AncestorFrameTargetKind,
  targetId: string,
  bindingFingerprint: string,
): boolean {
  const normTargetId = targetId.trim().toLowerCase();
  const normFingerprint = bindingFingerprint.trim().toLowerCase();
  if (!normTargetId || !normFingerprint || SYNTHETIC_INDEX_KEY_PATTERN.test(normFingerprint)) {
    return false;
  }
  return ancestorKeys.some((entry) => {
    const parsed = parseGeneralizedAncestorFrame(entry);
    if (!parsed || SYNTHETIC_INDEX_KEY_PATTERN.test(parsed.Fingerprint)) {
      return false;
    }
    return (
      parsed.Kind === targetKind &&
      parsed.TargetId === normTargetId &&
      IdsEqual(parsed.Fingerprint, normFingerprint)
    );
  });
}

/** Depth-safe and generalized cycle-safe expansion guard for both Entity Views and Parameterized Queries. */
export function CanExpandTargetFurther(
  ancestorKeys: readonly string[],
  targetKind: AncestorFrameTargetKind,
  targetId: string,
  bindingFingerprint: string,
  maxDepth?: number | null,
): boolean {
  if (!targetId.trim() || !bindingFingerprint.trim()) {
    return false;
  }
  const effectiveMax = ClampMasterDetailMaxDepth(maxDepth);
  if (ancestorKeys.length >= effectiveMax) {
    return false;
  }
  return !WouldCreateTargetCycle(ancestorKeys, targetKind, targetId, bindingFingerprint);
}

/** Returns an immutable ancestor chain with the generalized `TargetKind::TargetId::BindingFingerprint` frame appended. */
export function BuildNextTargetAncestorKeys(
  ancestorKeys: readonly string[],
  targetKind: AncestorFrameTargetKind,
  targetId: string,
  bindingFingerprint: string,
): string[] {
  return [...ancestorKeys, FormatTargetAncestorFrame(targetKind, targetId, bindingFingerprint)];
}

/**
 * Resolves the effective panel layout (`'stacked'` vs `'tabbed'`) for a master-detail config.
 * Defaults to `'stacked'` for 1–2 panels and `'tabbed'` for 3+ panels when unspecified.
 */
export function ResolveEffectiveDetailLayout(
  config: GridMasterDetailSlotConfig | null | undefined,
): GridDetailPanelLayout {
  if (config?.layout === 'stacked' || config?.layout === 'tabbed') {
    return config.layout;
  }
  const panelCount = config?.panels?.length ?? 0;
  return panelCount >= AUTO_TABBED_PANEL_THRESHOLD ? 'tabbed' : 'stacked';
}

function isDeniedField(fieldName: string, deniedLower: ReadonlySet<string>): boolean {
  return deniedLower.has(fieldName.trim().toLowerCase());
}

function hasDisplayProjection(field: MasterDetailFieldSchemaLike): boolean {
  return Boolean(field.DisplayValueField || field.ForeignKey?.DisplayField);
}

function scoreOverviewField(field: MasterDetailFieldSchemaLike, value: unknown): number {
  const lower = field.Name.toLowerCase();
  if (lower.startsWith('__mj_')) return -100;
  if (field.IsKey) return -60;
  if (field.DataType === 'uuid' && !hasDisplayProjection(field)) return -50;
  if (typeof value === 'string' && UUID_VALUE_PATTERN.test(value) && !hasDisplayProjection(field)) {
    return -45;
  }
  let score = 10;
  if (field.SemanticRole === 'title' || lower === 'name' || lower === 'title') score += 40;
  else if (field.SemanticRole === 'status' || lower === 'status' || lower === 'state') score += 35;
  else if (field.SemanticRole === 'subtitle' || field.SemanticRole === 'description' || lower === 'description') score += 25;
  else if (field.SemanticRole === 'category' || lower.includes('type') || lower.includes('category')) score += 20;
  else if (field.DataType === 'number' || field.DataType === 'date' || field.DataType === 'datetime') score += 15;
  if (value !== null && value !== undefined && value !== '') score += 8;
  return score;
}

/**
 * Selects human-readable fields for a `record-overview` detail panel.
 * Honors explicit `configuredFields` when provided while strictly enforcing FLS:
 * when `schema` defines fields, any configured field not present in `schema.Fields`
 * is never synthesized from raw record keys.
 */
export function SelectRecordOverviewFields(
  schema: MasterDetailSchemaLike | null | undefined,
  record: DisplayRecord,
  configuredFields?: readonly string[],
  deniedFields?: ReadonlySet<string>,
  maxFields: number = DEFAULT_RECORD_OVERVIEW_FIELD_COUNT,
): IDataFieldSchema[] {
  const deniedLower = new Set<string>();
  if (deniedFields) {
    for (const f of deniedFields) {
      deniedLower.add(f.trim().toLowerCase());
    }
  }
  for (const f of schema?.Fields ?? []) {
    if (f.IsDenied) {
      deniedLower.add(f.Name.trim().toLowerCase());
    }
  }

  const hasSchemaFields = Boolean(schema && schema.Fields.length > 0);
  const schemaByLower = new Map<string, MasterDetailFieldSchemaLike>();
  for (const f of schema?.Fields ?? []) {
    schemaByLower.set(f.Name.trim().toLowerCase(), f);
  }

  if (configuredFields && configuredFields.length > 0) {
    const selected: IDataFieldSchema[] = [];
    for (const name of configuredFields) {
      if (isDeniedField(name, deniedLower)) continue;
      const match = schemaByLower.get(name.trim().toLowerCase());
      if (match) {
        selected.push(match);
      } else if (!hasSchemaFields && readRecordFieldValue(record, name) !== undefined) {
        selected.push({ Name: name, DisplayName: name, DataType: 'string' });
      }
    }
    return selected;
  }

  const candidates: MasterDetailFieldSchemaLike[] = hasSchemaFields
    ? schema!.Fields.filter((f) => !isDeniedField(f.Name, deniedLower))
    : Object.keys(record)
        .filter((k) => !k.startsWith('__mj') && !isDeniedField(k, deniedLower))
        .map((k): MasterDetailFieldSchemaLike => ({ Name: k, DisplayName: k, DataType: 'string' }));

  const ranked = candidates
    .map((field, index) => ({
      field,
      index,
      score: scoreOverviewField(field, readRecordFieldValue(record, field.Name)),
    }))
    .filter((entry) => entry.score > -40);

  const pool = ranked.length > 0 ? ranked : candidates.map((field, index) => ({ field, index, score: 0 }));
  pool.sort((a, b) => b.score - a.score || a.index - b.index);
  return pool.slice(0, Math.max(1, maxFields)).map((entry) => entry.field);
}

function addUniqueFieldName(target: string[], seenLower: Set<string>, raw: unknown): void {
  if (typeof raw !== 'string') return;
  const trimmed = raw.trim();
  if (!trimmed) return;
  const lower = trimmed.toLowerCase();
  if (!seenLower.has(lower)) {
    seenLower.add(lower);
    target.push(trimmed);
  }
}

function collectPanelParentFields(
  panel: GridDetailPanelConfig | DrilldownTargetPanelConfig | null | undefined,
  out: string[],
  seenLower: Set<string>,
): void {
  if (!panel || typeof panel !== 'object') return;
  switch (panel.type) {
    case 'dashboard': {
      addUniqueFieldName(out, seenLower, panel.sourceForeignKeyField);
      addUniqueFieldName(out, seenLower, panel.entityAnchor?.keyField);
      if (panel.propertyBindings && typeof panel.propertyBindings === 'object') {
        for (const sourceField of Object.values(panel.propertyBindings)) {
          addUniqueFieldName(out, seenLower, sourceField);
        }
      }
      break;
    }
    case 'related-view': {
      addUniqueFieldName(out, seenLower, panel.parentKeyField);
      for (const binding of panel.keyBindings ?? []) {
        addUniqueFieldName(out, seenLower, binding?.parentField);
      }
      for (const fb of panel.filterBindings ?? []) {
        if (fb?.source === 'row-field') {
          addUniqueFieldName(out, seenLower, fb.parentField);
        }
      }
      break;
    }
    case 'related-query': {
      for (const pb of panel.parameterBindings ?? []) {
        if (pb?.source === 'row-field') {
          addUniqueFieldName(out, seenLower, pb.parentField);
        }
      }
      break;
    }
    case 'self-hierarchy': {
      addUniqueFieldName(out, seenLower, panel.keyField);
      addUniqueFieldName(out, seenLower, panel.parentKeyField);
      break;
    }
    case 'record-overview': {
      for (const f of panel.fields ?? []) {
        addUniqueFieldName(out, seenLower, f);
      }
      addUniqueFieldName(out, seenLower, panel.entityAnchor?.keyField);
      break;
    }
    case 'form-contribution': {
      addUniqueFieldName(out, seenLower, panel.entityAnchor?.keyField);
      break;
    }
    case 'custom-slot':
    default:
      break;
  }
}

/**
 * Collects every parent-row field name referenced by declarative Master-Detail panels
 * (`dashboard`, `related-view`, `related-query`, `self-hierarchy`, `record-overview`,
 * `form-contribution`) and/or a target-bound `drilldownTarget`.
 *
 * Callers merge these into SQL `RunView.Fields` projections (validated against entity metadata
 * and FLS) so hidden FK columns such as `PersonID` or `BillToPersonID` remain available on
 * expanded rows without forcing raw GUID columns into visible grid layouts.
 */
export function CollectMasterDetailRequiredParentFields(
  masterDetail?: GridMasterDetailSlotConfig | null,
  drilldownTarget?: DrilldownTargetPanelConfig | null,
): string[] {
  const out: string[] = [];
  const seenLower = new Set<string>();

  if (masterDetail && masterDetail.enabled !== false && Array.isArray(masterDetail.panels)) {
    for (const panel of masterDetail.panels) {
      collectPanelParentFields(panel, out, seenLower);
    }
  }
  if (drilldownTarget) {
    collectPanelParentFields(drilldownTarget, out, seenLower);
  }
  return out;
}

function inspectConfigObjectForDetailFields(
  obj: unknown,
  out: string[],
  seenLower: Set<string>,
): void {
  if (!obj) return;
  let candidate: unknown = obj;
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (!trimmed || (trimmed[0] !== '{' && trimmed[0] !== '[')) return;
    try {
      candidate = JSON.parse(trimmed);
    } catch {
      return;
    }
  }
  if (!candidate || typeof candidate !== 'object') return;
  const rec = candidate as Record<string, unknown>;

  // Direct masterDetail / legacy rowDetail / drilldownTarget properties on a view-type config or GridState
  const md = (rec['masterDetail'] ?? rec['rowDetail']) as GridMasterDetailSlotConfig | null | undefined;
  const dt = rec['drilldownTarget'] as DrilldownTargetPanelConfig | null | undefined;
  for (const field of CollectMasterDetailRequiredParentFields(md, dt)) {
    addUniqueFieldName(out, seenLower, field);
  }

  // Canonical IDisplayConfiguration: inspect each viewTypeConfigs[*].config entry
  const vtc = rec['viewTypeConfigs'];
  if (Array.isArray(vtc)) {
    for (const entry of vtc) {
      if (entry && typeof entry === 'object') {
        inspectConfigObjectForDetailFields((entry as Record<string, unknown>)['config'], out, seenLower);
      }
    }
  }
}

/**
 * Inspects one or more configuration sources (view-type config object, `GridMasterDetailSlotConfig`,
 * `IDisplayConfiguration`, `ViewGridState`, or serialized `UserView.DisplayState` JSON) and
 * returns all deduplicated parent-row field names required by their row-detail / drilldown bindings.
 */
export function CollectDisplayConfigRequiredFields(sources: ReadonlyArray<unknown>): string[] {
  const out: string[] = [];
  const seenLower = new Set<string>();
  for (const src of sources) {
    if (!src) continue;
    if (
      typeof src === 'object' &&
      !Array.isArray(src) &&
      Array.isArray((src as Record<string, unknown>)['panels'])
    ) {
      for (const field of CollectMasterDetailRequiredParentFields(src as GridMasterDetailSlotConfig)) {
        addUniqueFieldName(out, seenLower, field);
      }
    }
    inspectConfigObjectForDetailFields(src, out, seenLower);
  }
  return out;
}
