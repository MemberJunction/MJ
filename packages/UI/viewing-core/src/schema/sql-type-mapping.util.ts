/**
 * Shared SQL-to-L0 type mapping, format inference, and semantic-role helpers
 * consumed by `EntitySchemaAdapter` and `QuerySchemaAdapter`.
 */

import { EntityFieldInfo, IsDateOnlySQLType } from '@memberjunction/core';
import {
  ComputeSampleMaxAbs,
  FormatFieldDisplayName,
  InferFieldSemanticRole,
  InferPercentScaleFromSamples,
  IsCurrencyFieldName,
  IsNonGroupedIntegerFieldName,
  IsPercentFieldName,
  type DataFieldSemanticRole,
  type DataFieldType,
  type DisplayFieldValue,
  type DisplayRecord,
  type IDataFieldFormat,
} from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';

const NUMERIC_INTEGER_SQL_TYPES = new Set([
  'int',
  'bigint',
  'smallint',
  'tinyint',
  'integer',
  'int2',
  'int4',
  'int8',
  'serial',
  'bigserial',
]);

const NUMERIC_DECIMAL_SQL_TYPES = new Set([
  'decimal',
  'numeric',
  'float',
  'real',
  'double precision',
  'double',
  'float4',
  'float8',
  'money',
  'smallmoney',
]);

const CURRENCY_SQL_TYPES = new Set(['money', 'smallmoney']);
const BOOLEAN_SQL_TYPES = new Set(['bit', 'boolean', 'bool']);
const UUID_SQL_TYPES = new Set(['uniqueidentifier', 'uuid']);
const BINARY_SQL_TYPES = new Set(['binary', 'varbinary', 'image', 'bytea', 'blob']);
const JSON_SQL_TYPES = new Set(['json', 'jsonb']);
const VECTOR_SQL_TYPES = new Set(['vector', 'halfvec', 'sparsevec']);

/** Additional inference hints controlling {@link InferSQLFieldFormat}. */
export interface InferSQLFieldFormatOptions {
  /** True when the field is a foreign key (suppresses thousands separators on integer FKs). */
  IsForeignKey?: boolean;
  /** True when the field is an aggregate/summary expression (e.g. COUNT(*) AS TotalX — never currency when integer). */
  IsSummary?: boolean;
  /** Optional sample values for the column used to infer percent scale (`'fraction'` vs `'whole'`) and rate heuristics. */
  SampleValues?: readonly unknown[];
}

/**
 * Strips length/precision parameters from a SQL type string (e.g. `'nvarchar(100)'` -> `'nvarchar'`).
 */
export function ExtractSQLBaseType(rawType: string | null | undefined): string | undefined {
  if (!rawType) {
    return undefined;
  }
  const trimmed = rawType.trim().toLowerCase();
  if (!trimmed) {
    return undefined;
  }
  const parenIndex = trimmed.indexOf('(');
  return (parenIndex >= 0 ? trimmed.slice(0, parenIndex) : trimmed).trim() || undefined;
}

/**
 * Maps a SQL base or full type name to `@memberjunction/display-core`'s logical {@link DataFieldType}.
 */
export function MapSQLTypeToDataFieldType(
  sqlType: string | null | undefined,
  fieldName?: string,
  extendedType?: EntityFieldInfo['ExtendedType'],
): DataFieldType {
  const base = ExtractSQLBaseType(sqlType) ?? '';
  const nameLower = (fieldName ?? '').trim().toLowerCase();

  if (VECTOR_SQL_TYPES.has(base) || (nameLower.includes('embedding') && base !== 'uniqueidentifier')) {
    if (VECTOR_SQL_TYPES.has(base) || nameLower.endsWith('vector')) {
      return 'vector';
    }
  }
  if (UUID_SQL_TYPES.has(base)) {
    return 'uuid';
  }
  if (BOOLEAN_SQL_TYPES.has(base)) {
    return 'boolean';
  }
  if (BINARY_SQL_TYPES.has(base)) {
    return 'binary';
  }
  if (JSON_SQL_TYPES.has(base) || extendedType === 'JSON') {
    return 'json';
  }
  if (NUMERIC_INTEGER_SQL_TYPES.has(base) || NUMERIC_DECIMAL_SQL_TYPES.has(base)) {
    return 'number';
  }
  if (IsDateOnlySQLType(base)) {
    return 'date';
  }
  if (base.includes('date') || base.includes('timestamp')) {
    return 'datetime';
  }
  return 'string';
}

/**
 * Infers an {@link IDataFieldFormat} from SQL type, data type, field name, and semantic role.
 */
export function InferSQLFieldFormat(
  sqlType: string | null | undefined,
  dataType: DataFieldType,
  fieldName: string,
  isKey: boolean,
  semanticRole?: DataFieldSemanticRole,
  options?: InferSQLFieldFormatOptions,
): IDataFieldFormat | undefined {
  const base = ExtractSQLBaseType(sqlType) ?? '';

  if (dataType === 'date') {
    return { Kind: 'date' };
  }
  if (dataType === 'datetime') {
    return { Kind: 'datetime' };
  }
  if (dataType !== 'number') {
    return undefined;
  }

  const isIntSql = NUMERIC_INTEGER_SQL_TYPES.has(base);
  if (isKey || options?.IsForeignKey) {
    return isIntSql ? { Kind: 'integer', UseGrouping: false } : undefined;
  }

  // Integer summary expressions (e.g. COUNT(*) AS TotalEnrollments) and bare integer `Total` (e.g. ML Scoring Runs.Total)
  // must never be classified as currency; decimal/numeric bare `Total` is monetary.
  const isBareTotal = fieldName.trim().toLowerCase() === 'total';
  const allowCurrencyByName = !(options?.IsSummary && isIntSql);
  if (
    CURRENCY_SQL_TYPES.has(base) ||
    (allowCurrencyByName && (semanticRole === 'currency' || IsCurrencyFieldName(fieldName) || (isBareTotal && !isIntSql)))
  ) {
    return { Kind: 'currency', CurrencyCode: 'USD', Decimals: 2 };
  }

  const hasSamples = Boolean(options?.SampleValues && options.SampleValues.length > 0);
  const sampleMaxAbs = hasSamples ? ComputeSampleMaxAbs(options!.SampleValues!) : undefined;
  if (semanticRole === 'progress' || IsPercentFieldName(fieldName, { SampleMaxAbs: sampleMaxAbs })) {
    if (hasSamples && sampleMaxAbs !== undefined) {
      const scale = InferPercentScaleFromSamples(options!.SampleValues!);
      return { Kind: 'percent', Decimals: 1, Scale: scale };
    }
    return { Kind: 'percent', Decimals: 1 };
  }

  if (isIntSql) {
    return IsNonGroupedIntegerFieldName(fieldName)
      ? { Kind: 'integer', UseGrouping: false }
      : { Kind: 'integer' };
  }
  return { Kind: 'decimal', Decimals: 2 };
}

/**
 * Maps an MJ `ExtendedType` plus field metadata onto a {@link DataFieldSemanticRole},
 * falling back to `@memberjunction/display-core`'s pure `InferFieldSemanticRole`.
 */
export function ResolveFieldSemanticRole(params: {
  FieldName: string;
  DataType: DataFieldType;
  ExtendedType?: EntityFieldInfo['ExtendedType'];
  IsNameField?: boolean;
  EntityHasExplicitNameField?: boolean;
  HasValueList?: boolean;
  IsSelfReference?: boolean;
}): DataFieldSemanticRole | undefined {
  if (params.IsSelfReference) {
    return 'parent-key';
  }
  if (params.IsNameField) {
    return 'title';
  }
  switch (params.ExtendedType) {
    case 'GeoLatitude':
      return 'latitude';
    case 'GeoLongitude':
      return 'longitude';
    case 'GeoCountry':
    case 'GeoStateProvince':
      return 'region';
    case 'Image':
      return 'image';
    case 'Icon':
      return 'icon';
    default:
      break;
  }
  const inferred = InferFieldSemanticRole(params.FieldName, params.DataType);
  if (inferred) {
    if (inferred === 'title' && params.EntityHasExplicitNameField && !params.IsNameField) {
      return undefined;
    }
    return inferred;
  }
  if (params.HasValueList && params.DataType === 'string') {
    return 'category';
  }
  return undefined;
}

/**
 * Extracts normalized allowed-value strings from an `EntityFieldInfo` value list.
 */
export function ExtractAllowedValues(field: EntityFieldInfo): string[] | undefined {
  const hasValueList =
    Boolean(field.ValueListType && field.ValueListType !== 'None') ||
    (Array.isArray(field.EntityFieldValues) && field.EntityFieldValues.length > 0);
  if (!hasValueList || !Array.isArray(field.EntityFieldValues) || field.EntityFieldValues.length === 0) {
    return undefined;
  }
  const values = field.EntityFieldValues
    .map((entry) => (entry.Value ?? '').trim())
    .filter((val) => val.length > 0);
  return values.length > 0 ? Array.from(new Set(values)) : undefined;
}

/**
 * Resolves a human-readable display name for an entity field or query column.
 */
export function ResolveDisplayName(explicitDisplayName: string | null | undefined, name: string): string {
  const trimmed = explicitDisplayName?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : FormatFieldDisplayName(name);
}

/**
 * Finds the sibling virtual display column name for a foreign-key field on an entity.
 */
export function FindDisplayValueSibling(
  field: EntityFieldInfo,
  allFields: readonly EntityFieldInfo[],
): string | undefined {
  const explicitMap = field.RelatedEntityNameFieldMap?.trim();
  if (explicitMap) {
    const match = allFields.find((f) => f.Name.toLowerCase() === explicitMap.toLowerCase());
    if (match) {
      return match.Name;
    }
  }
  if (field.RelatedEntityID && field.Name.endsWith('ID') && field.Name.length > 2) {
    const baseLower = field.Name.slice(0, -2).toLowerCase();
    const sibling = allFields.find((f) => f.Name !== field.Name && f.Name.toLowerCase() === baseLower);
    if (sibling) {
      return sibling.Name;
    }
  }
  return undefined;
}

/**
 * Checks whether a non-PK field on `entity` is a self-referencing FK pointing back to `entity`.
 */
export function IsSelfReferencingField(
  field: EntityFieldInfo,
  entityId: string | null | undefined,
  entityName: string | null | undefined,
): boolean {
  if (field.IsPrimaryKey) {
    return false;
  }
  if (field.RelatedEntityID && entityId && UUIDsEqual(field.RelatedEntityID, entityId)) {
    return true;
  }
  if (field.RelatedEntity && entityName && field.RelatedEntity.trim().toLowerCase() === entityName.trim().toLowerCase()) {
    return true;
  }
  return false;
}

/**
 * Safely converts an arbitrary `Record<string, unknown>` row to `@memberjunction/display-core`'s
 * {@link DisplayRecord} without casting to `any`.
 */
export function ToDisplayRecord(row: Record<string, unknown>): DisplayRecord {
  const out: DisplayRecord = {};
  for (const [key, value] of Object.entries(row)) {
    out[key] = toDisplayFieldValue(value);
  }
  return out;
}

function toDisplayFieldValue(value: unknown): DisplayFieldValue {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    value instanceof Date
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value as readonly Record<string, unknown>[];
  }
  return JSON.stringify(value);
}
