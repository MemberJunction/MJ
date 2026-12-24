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
  GridDetailFormContributionPanelConfig,
  GridDetailPanelConfig,
  GridDetailPanelLayout,
  GridDetailRelatedViewPanelConfig,
  GridDetailSelfHierarchyPanelConfig,
  GridMasterDetailSlotConfig,
} from '../types/display-config.js';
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
): ChildFilterClauseResult {
  const bindings = panel.keyBindings ?? [];
  if (bindings.length === 0) {
    return { Ok: false, Reason: 'invalid-config', Error: 'Empty keyBindings array on related-view panel.' };
  }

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
      return buildCompositeKeyBindingsFilter(panel, parentRow, dialect);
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

/** Validates any declarative master-detail panel configuration. */
export function ValidateGridDetailPanelConfig(panel: GridDetailPanelConfig): DetailPanelValidationResult {
  if (!panel.id || panel.id.trim().length === 0) {
    return { Valid: false, Errors: ['Detail panel requires a non-empty id.'] };
  }
  switch (panel.type) {
    case 'form-contribution':
      return ValidateFormContributionPanelConfig(panel);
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
      if (panel.relationshipKind === 'many-to-many' || panel.joinView?.trim()) {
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
        errors.push('Related view panel requires foreignKeyField or foreignKeyFields.');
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
  const sepIdx = entry.indexOf(ANCESTOR_ENTITY_SEP);
  if (sepIdx < 0) {
    return { Entity: '', Key: entry };
  }
  return {
    Entity: entry.slice(0, sepIdx).trim().toLowerCase(),
    Key: entry.slice(sepIdx + ANCESTOR_ENTITY_SEP.length),
  };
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
