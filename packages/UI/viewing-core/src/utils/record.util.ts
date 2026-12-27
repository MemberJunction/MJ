import {
  CompositeKey,
  EntityFieldInfo,
  EntityInfo,
  EntityRecordNameInput,
  IMetadataProvider,
} from '@memberjunction/core';
import type { ViewGridState } from '@memberjunction/core-entities';
import type { ViewingFieldValue, ViewingRecord } from '../types/view-metadata.types.js';

/** Maximum number of fallback columns selected when an entity has no `DefaultInView` fields. */
const DEFAULT_FALLBACK_FIELD_LIMIT = 10; // UX: bounds initial auto-generated table width when DefaultInView is unconfigured
const MIN_SPARSE_DEFAULT_IN_VIEW_COUNT = 3; // UX: triggers sparse-metadata promotion when fewer than 3 fields have DefaultInView
const SPARSE_PROMOTION_FIELD_LIMIT = 7; // UX: promotes up to 7 readable columns for entities with sparse DefaultInView metadata
const MIN_SPARSE_ENTITY_ELIGIBLE_FIELDS = 4; // Guard: only auto-promote on multi-column entities with >=4 readable non-memo fields
/** Maximum field length included in default fallback columns unless unlimited (`Length < 0`). */
const DEFAULT_FALLBACK_MAX_TEXT_LENGTH = 500; // UX: excludes long-text columns from default grid column sets
/** RFC-4122 UUID pattern (8-4-4-4-12 hexadecimal digits, case-insensitive). */
const RFC4122_UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Normalizes a viewing record key for lookup and comparison:
 * - Lowercases ONLY RFC-4122 UUID-shaped strings (bridging SQL Server uppercase vs PostgreSQL lowercase UUIDs).
 * - Preserves exact case sensitivity for all non-UUID string primary keys (`'A'` !== `'a'`, `'abc'` !== `'ABC'`).
 * - For concatenated composite keys (`Field|Value` or `Field1|Val1||Field2|Val2`), lowercases only
 *   RFC-4122 UUID value segments while leaving non-UUID values and field names case-exact.
 */
export function NormalizeViewingRecordKey(key: string): string {
  if (typeof key !== 'string') {
    return '';
  }
  const trimmed = key.trim();
  if (trimmed.length === 0) {
    return '';
  }
  if (RFC4122_UUID_PATTERN.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  if (!trimmed.includes('|')) {
    return trimmed;
  }
  return trimmed
    .split('||')
    .map((segment) => {
      const sepIndex = segment.indexOf('|');
      if (sepIndex <= 0) {
        return RFC4122_UUID_PATTERN.test(segment) ? segment.toLowerCase() : segment;
      }
      const fieldPart = segment.slice(0, sepIndex);
      const valuePart = segment.slice(sepIndex + 1);
      const normalizedValue = RFC4122_UUID_PATTERN.test(valuePart) ? valuePart.toLowerCase() : valuePart;
      return `${fieldPart}|${normalizedValue}`;
    })
    .join('||');
}

/**
 * Compares two viewing record keys using UUID-only case insensitivity and exact case sensitivity
 * for non-UUID string keys (`'A'` !== `'a'`, `'abc'` !== `'ABC'`).
 */
export function AreViewingRecordKeysEqual(a: string, b: string): boolean {
  const normA = NormalizeViewingRecordKey(a);
  const normB = NormalizeViewingRecordKey(b);
  return normA.length > 0 && normA === normB;
}

/**
 * Build a `CompositeKey` from a plain record using `EntityInfo` primary key fields.
 * Works with both plain objects (`ResultType: 'simple'`) and `BaseEntity` instances.
 */
export function BuildCompositeKey(record: ViewingRecord, entityInfo: EntityInfo): CompositeKey {
  return CompositeKey.FromEntityRecord(entityInfo, record);
}

/** @deprecated Use {@link BuildCompositeKey}. */
export function buildCompositeKey(record: ViewingRecord, entityInfo: EntityInfo): CompositeKey {
  return BuildCompositeKey(record, entityInfo);
}

/**
 * Build a PK concatenated string matching `CompositeKey.ToConcatenatedString()` format.
 * Used as a stable row identifier for selection, tracking, and map keys.
 */
export function BuildPkString(record: ViewingRecord, entityInfo: EntityInfo): string {
  return BuildCompositeKey(record, entityInfo).ToConcatenatedString();
}

/** @deprecated Use {@link BuildPkString}. */
export function buildPkString(record: ViewingRecord, entityInfo: EntityInfo): string {
  return BuildPkString(record, entityInfo);
}

/**
 * Returns the record's primary-key string, or `null` when the record does not carry a complete key.
 * Prevents `"ID|undefined"` collisions when rows omit PK columns.
 */
export function BuildUsablePkString(record: ViewingRecord, entityInfo: EntityInfo): string | null {
  const key = BuildCompositeKey(record, entityInfo);
  if (key.KeyValuePairs.length === 0) {
    return null;
  }
  for (const pair of key.KeyValuePairs) {
    if (pair.Value === null || pair.Value === undefined || String(pair.Value).length === 0) {
      return null;
    }
  }
  return key.ToConcatenatedString();
}

/**
 * Rewrite host-supplied column field names to the entity's canonical spelling.
 * Unchanged columns are returned by reference; changed ones as shallow copies.
 */
export function CanonicalizeColumnFields<T extends { field: string }>(
  entityInfo: EntityInfo,
  columns: readonly T[]
): T[] {
  return columns.map((col) => {
    const field = entityInfo.Fields.find((f) => f.Name.toLowerCase() === col.field.toLowerCase());
    return field && field.Name !== col.field ? { ...col, field: field.Name } : col;
  });
}

/** @deprecated Use {@link CanonicalizeColumnFields}. */
export function canonicalizeColumnFields<T extends { field: string }>(
  entityInfo: EntityInfo,
  columns: readonly T[]
): T[] {
  return CanonicalizeColumnFields(entityInfo, columns);
}

/**
 * Compute the `Fields` array to request from `RunView` based on `EntityInfo` and optional grid state.
 * Includes PK fields, `NameField`, visible display fields, timestamps, geo coordinates, and polymorphic companions.
 */
export function ComputeFieldsList(
  entityInfo: EntityInfo,
  gridState?: ViewGridState | null,
  hostColumnFields?: readonly string[] | null
): string[] {
  const fields = new Set<string>();

  if (hostColumnFields?.length) {
    for (const name of hostColumnFields) {
      const field = entityInfo.Fields.find((f) => f.Name.toLowerCase() === name.toLowerCase());
      if (field) {
        fields.add(field.Name);
      }
    }
  }

  for (const pk of entityInfo.PrimaryKeys) {
    fields.add(pk.Name);
  }

  if (entityInfo.NameField) {
    fields.add(entityInfo.NameField.Name);
  }

  if (gridState?.columnSettings?.length) {
    for (const col of gridState.columnSettings) {
      if (!col.hidden) {
        fields.add(col.Name);
      }
    }
  } else {
    const defaultInViewFields = entityInfo.Fields.filter((f) => f.DefaultInView);

    for (const f of defaultInViewFields) {
      fields.add(f.Name);
    }

    if (defaultInViewFields.length === 0) {
      const fallbackFields = entityInfo.Fields
        .filter(
          (f) =>
            !f.Name.startsWith('__mj_') &&
            !(f.IsPrimaryKey && f.SQLFullType?.toLowerCase() === 'uniqueidentifier') &&
            (f.Length <= DEFAULT_FALLBACK_MAX_TEXT_LENGTH || f.Length < 0)
        )
        .slice(0, DEFAULT_FALLBACK_FIELD_LIMIT);

      for (const f of fallbackFields) {
        fields.add(f.Name);
      }
    } else if (defaultInViewFields.length < MIN_SPARSE_DEFAULT_IN_VIEW_COUNT) {
      // Promote top non-PK, non-GUID-FK, non-system fields (prioritizing virtual FK display names)
      const isGuidFk = (f: EntityFieldInfo): boolean => {
        const isGuid = f.SQLFullType?.toLowerCase() === 'uniqueidentifier' || f.Type?.toLowerCase() === 'uniqueidentifier';
        return isGuid && Boolean(f.IsPrimaryKey || f.RelatedEntityID || f.Name.toLowerCase().endsWith('id'));
      };
      const eligible = entityInfo.Fields.filter(
        (f) =>
          !f.Name.startsWith('__mj_') &&
          !f.IsPrimaryKey &&
          !isGuidFk(f) &&
          !f.IsBinaryFieldType &&
          (f.Length >= 0 && f.Length <= DEFAULT_FALLBACK_MAX_TEXT_LENGTH),
      );
      if (eligible.length >= MIN_SPARSE_ENTITY_ELIGIBLE_FIELDS) {
      const promoted: EntityFieldInfo[] = [];
      const pushPromoted = (f: EntityFieldInfo): void => {
        if (promoted.length >= SPARSE_PROMOTION_FIELD_LIMIT) return;
        if (!promoted.some((p) => p.Name.toLowerCase() === f.Name.toLowerCase())) {
          promoted.push(f);
        }
      };
      if (entityInfo.NameField) pushPromoted(entityInfo.NameField);
      for (const f of eligible.filter((f) => f.IsVirtual).sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0))) {
        pushPromoted(f);
      }
      for (const f of eligible.filter((f) => !f.IsVirtual).sort((a, b) => (a.Sequence ?? 0) - (b.Sequence ?? 0))) {
        pushPromoted(f);
      }
      for (const f of promoted) {
        fields.add(f.Name);
      }
      }
    }
  }

  fields.add('__mj_CreatedAt');
  fields.add('__mj_UpdatedAt');

  for (const f of entityInfo.Fields) {
    if (f.ExtendedType === 'GeoLatitude' || f.ExtendedType === 'GeoLongitude') {
      fields.add(f.Name);
    }
  }
  if (entityInfo.SupportsGeoCoding && entityInfo.Fields.some((f) => f.Name === 'BoundaryGeoJSON')) {
    fields.add('BoundaryGeoJSON');
  }

  for (const f of entityInfo.Fields) {
    if (!fields.has(f.Name)) continue;
    const companionName = f.EntityIDFieldName?.trim();
    if (companionName) {
      const companionField = entityInfo.Fields.find(
        (cf) => cf.Name.toLowerCase() === companionName.toLowerCase()
      );
      if (companionField) {
        fields.add(companionField.Name);
        if (companionField.RelatedEntityNameFieldMap) {
          fields.add(companionField.RelatedEntityNameFieldMap);
        }
      }
    }
    if (f.RelatedEntityNameFieldMap) {
      fields.add(f.RelatedEntityNameFieldMap);
    }
  }

  return Array.from(fields);
}

/** @deprecated Use {@link ComputeFieldsList}. */
export function computeFieldsList(
  entityInfo: EntityInfo,
  gridState?: ViewGridState | null,
  hostColumnFields?: readonly string[] | null
): string[] {
  return ComputeFieldsList(entityInfo, gridState, hostColumnFields);
}

/**
 * Resolves the target `EntityInfo` for a polymorphic FK field (`field.EntityIDFieldName`)
 * on a plain record or `BaseEntity`-like map. Strictly relies on `field.EntityIDFieldName`.
 */
export function ResolvePolymorphicTargetEntity(
  record: ViewingRecord,
  field: EntityFieldInfo,
  provider: IMetadataProvider | null | undefined
): EntityInfo | undefined {
  const companionName = field.EntityIDFieldName?.trim();
  if (!companionName || !provider || !record) return undefined;
  const rawRef = record[companionName];
  if (rawRef == null) return undefined;
  const refStr = String(rawRef).trim();
  if (!refStr) return undefined;
  return provider.EntityByID(refStr) ?? provider.EntityByName(refStr);
}

/**
 * Builds a `CompositeKey` for a polymorphic `RecordID` value against `targetEntity`.
 */
export function BuildPolymorphicCompositeKey(
  rawRecordId: ViewingFieldValue,
  targetEntity: EntityInfo
): CompositeKey | null {
  if (rawRecordId == null) return null;
  const str = String(rawRecordId).trim();
  if (!str) return null;
  return CompositeKey.FromURLSegment(targetEntity, str);
}

/**
 * Stable lookup key for a resolved polymorphic record name in a view's cache map.
 */
export function PolymorphicCacheKey(entityName: string, key: CompositeKey): string {
  return `${entityName}::${key.ToConcatenatedString()}`;
}

/**
 * Batch-resolves human-readable record names for all polymorphic FK fields (`EntityIDFieldName`)
 * across a page of records using a single `provider.GetEntityRecordNames(...)` call.
 */
export async function BatchResolvePolymorphicRecordNames(
  records: readonly ViewingRecord[],
  entityInfo: EntityInfo | null | undefined,
  provider: IMetadataProvider | null | undefined,
  existingCache?: Map<string, string>
): Promise<Map<string, string>> {
  const cache = existingCache ?? new Map<string, string>();
  if (!entityInfo?.Fields || !provider || !records || records.length === 0) {
    return cache;
  }

  const polyFields = entityInfo.Fields.filter(
    (f) => typeof f.EntityIDFieldName === 'string' && f.EntityIDFieldName.trim().length > 0
  );
  if (polyFields.length === 0) {
    return cache;
  }

  const pendingByKey = new Map<string, EntityRecordNameInput>();
  for (const row of records) {
    for (const pf of polyFields) {
      const rawId = row[pf.Name];
      if (rawId == null || rawId === '') continue;
      const targetEntity = ResolvePolymorphicTargetEntity(row, pf, provider);
      if (!targetEntity) continue;
      const compositeKey = BuildPolymorphicCompositeKey(rawId, targetEntity);
      if (!compositeKey || !compositeKey.HasValue) continue;
      const cacheKey = PolymorphicCacheKey(targetEntity.Name, compositeKey);
      if (!cache.has(cacheKey) && !pendingByKey.has(cacheKey)) {
        pendingByKey.set(cacheKey, {
          EntityName: targetEntity.Name,
          CompositeKey: compositeKey,
        });
      }
    }
  }

  if (pendingByKey.size === 0) {
    return cache;
  }

  try {
    const inputs = Array.from(pendingByKey.values());
    const results = await provider.GetEntityRecordNames(inputs);
    for (const res of results) {
      if (res.Success && res.RecordName) {
        const key = PolymorphicCacheKey(res.EntityName, res.CompositeKey);
        cache.set(key, res.RecordName);
      }
    }
  } catch {
    // Non-fatal: unresolved cells fall back to showing the raw RecordID
  }

  return cache;
}
