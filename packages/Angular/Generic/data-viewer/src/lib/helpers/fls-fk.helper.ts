import type { IMetadataProvider } from '@memberjunction/core';
import type { DisplayRecord, IDataFieldSchema, IDatasetSchema } from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';
import { GetDeniedFieldSet, IsMJDatasetSchema, type IMJDataFieldSchema } from '@memberjunction/viewing-core';

/** Resolved FK or polymorphic FK navigation target for a cell value. */
export interface ResolvedRelatedTarget {
  TargetEntityName: string;
  RecordKey: string;
  FieldName: string;
  IsPolymorphic: boolean;
}

/**
 * Returns a lowercase set of FLS-denied field names from an `IMJDatasetSchema` (empty for pure L0 schemas).
 */
export function CollectDeniedFieldNames(schema: IDatasetSchema | null | undefined): Set<string> {
  return GetDeniedFieldSet(schema);
}

/**
 * Returns true when `fieldName` is denied by FLS / entity Read permissions.
 */
export function IsFieldDeniedByFLS(
  schema: IDatasetSchema | null | undefined,
  fieldName: string | null | undefined,
): boolean {
  if (!fieldName) {
    return false;
  }
  return CollectDeniedFieldNames(schema).has(fieldName.trim().toLowerCase());
}

/**
 * Returns true when `fieldName` may be mutated given FLS rules and schema editability.
 * Fails closed when `fieldName` is denied by FLS, explicitly non-editable, or the dataset is read-only.
 */
export function CanMutateDatasetField(
  schema: IDatasetSchema | null | undefined,
  fieldName: string | null | undefined,
  readOnly: boolean = false,
): boolean {
  if (readOnly || !fieldName) {
    return false;
  }
  if (IsFieldDeniedByFLS(schema, fieldName)) {
    return false;
  }
  if (!schema) {
    return true;
  }
  if (IsMJDatasetSchema(schema) && schema.CanUpdate === false) {
    return false;
  }
  const meta = schema.Fields.find((f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase());
  if (meta && meta.IsEditable === false) {
    return false;
  }
  return true;
}

/**
 * Strips FLS-denied fields from a dataset's rows so denied values never reach L1A widgets or exports.
 */
export function ProjectRowsForFLS(
  rows: readonly DisplayRecord[],
  schema: IDatasetSchema | null | undefined,
): DisplayRecord[] {
  const denied = CollectDeniedFieldNames(schema);
  if (denied.size === 0) {
    return [...rows];
  }
  return rows.map((row) => {
    const projected: DisplayRecord = {};
    for (const [key, value] of Object.entries(row)) {
      if (!denied.has(key.trim().toLowerCase())) {
        projected[key] = value;
      }
    }
    return projected;
  });
}

/**
 * Filters schema fields excluding any FLS-denied field.
 */
export function FilterVisibleSchemaFields(schema: IDatasetSchema | null | undefined): IDataFieldSchema[] {
  if (!schema) {
    return [];
  }
  const denied = CollectDeniedFieldNames(schema);
  return schema.Fields.filter((f) => !denied.has(f.Name.trim().toLowerCase()));
}

/**
 * Resolves the primary key field name for a dataset without assuming `'ID'` for custom schemas.
 */
export function ResolvePrimaryKeyField(schema: IDatasetSchema | null | undefined): string {
  if (!schema) {
    return 'ID';
  }
  if (schema.KeyFields && schema.KeyFields.length > 0) {
    return schema.KeyFields[0];
  }
  const keyField = schema.Fields.find((f) => f.IsKey);
  if (keyField) {
    return keyField.Name;
  }
  if (IsMJDatasetSchema(schema) && schema.EntityInfo && schema.EntityInfo.PrimaryKeys.length === 1) {
    return schema.EntityInfo.FirstPrimaryKey.Name; // first-pk-ok: guarded single-key lookup for L1A widgets taking one RowKeyField string
  }
  return 'ID';
}

/**
 * Builds a stable string key for a record, supporting composite keys (`Field1|Val1||Field2|Val2`).
 */
export function BuildRowKey(
  record: DisplayRecord,
  schema: IDatasetSchema | null | undefined,
  fallbackIndex: number = 0,
): string {
  const keyFields =
    schema?.KeyFields && schema.KeyFields.length > 0
      ? schema.KeyFields
      : schema?.Fields.filter((f) => f.IsKey).map((f) => f.Name) ?? [];

  if (keyFields.length === 1) {
    const raw = record[keyFields[0]];
    if (raw !== null && raw !== undefined && String(raw).trim().length > 0) {
      return String(raw);
    }
  } else if (keyFields.length > 1) {
    return keyFields.map((name) => `${name}|${String(record[name] ?? '')}`).join('||');
  }

  const pkFallback = ResolvePrimaryKeyField(schema);
  const direct = record[pkFallback] ?? record['ID'] ?? record['id'];
  return direct !== null && direct !== undefined && String(direct).trim().length > 0
    ? String(direct)
    : `row-${fallbackIndex}`;
}

/**
 * Case-insensitive UUID-aware key equality helper (exact match for non-UUID keys).
 */
export function RowKeysEqual(left: string | null | undefined, right: string | null | undefined): boolean {
  if (!left || !right) {
    return left === right;
  }
  return UUIDsEqual(left, right);
}

/**
 * Resolves standard FK and polymorphic FK (`EntityIDFieldName`) targets strictly from
 * `IMJDataFieldMetadata` (never guessing entity names by column naming convention).
 */
export function ResolveRelatedRecordTarget(
  record: DisplayRecord,
  fieldName: string,
  schema: IDatasetSchema | null | undefined,
  provider?: IMetadataProvider | null,
): ResolvedRelatedTarget | null {
  if (!schema || !IsMJDatasetSchema(schema) || IsFieldDeniedByFLS(schema, fieldName)) {
    return null;
  }
  const fieldMeta = schema.Fields.find(
    (f) => f.Name.toLowerCase() === fieldName.trim().toLowerCase(),
  ) as IMJDataFieldSchema | undefined;
  const mjMeta = fieldMeta?.MJ;
  if (!mjMeta) {
    return null;
  }
  const rawValue = record[fieldMeta.Name];
  if (rawValue === null || rawValue === undefined || String(rawValue).trim().length === 0) {
    return null;
  }
  const recordKey = String(rawValue).trim();

  // Polymorphic FK: strictly read target entity from declared `EntityIDFieldName`
  if (mjMeta.EntityIDFieldName) {
    if (IsFieldDeniedByFLS(schema, mjMeta.EntityIDFieldName)) {
      return null;
    }
    const entityRef = record[mjMeta.EntityIDFieldName];
    if (entityRef === null || entityRef === undefined || String(entityRef).trim().length === 0) {
      return null;
    }
    const entityRefStr = String(entityRef).trim();
    const resolvedEntity = provider?.Entities?.find(
      (e) => UUIDsEqual(e.ID, entityRefStr) || e.Name.toLowerCase() === entityRefStr.toLowerCase(),
    );
    const targetName = resolvedEntity?.Name ?? entityRefStr;
    return {
      TargetEntityName: targetName,
      RecordKey: recordKey,
      FieldName: fieldMeta.Name,
      IsPolymorphic: true,
    };
  }

  if (mjMeta.RelatedEntityName) {
    return {
      TargetEntityName: mjMeta.RelatedEntityName,
      RecordKey: recordKey,
      FieldName: fieldMeta.Name,
      IsPolymorphic: false,
    };
  }

  return null;
}

/**
 * Picks the best human-readable title field for a dataset (respects FLS).
 */
export function ResolveTitleField(schema: IDatasetSchema | null | undefined): string {
  const fields = FilterVisibleSchemaFields(schema);
  if (schema?.TitleField && fields.some((f) => f.Name.toLowerCase() === schema.TitleField!.toLowerCase())) {
    return schema.TitleField;
  }
  const byRole = fields.find((f) => f.SemanticRole === 'title');
  if (byRole) return byRole.Name;
  const byName = fields.find((f) => /^(name|title|subject|label|displayname)$/i.test(f.Name));
  if (byName) return byName.Name;
  const firstStr = fields.find((f) => f.DataType === 'string' && !f.IsKey);
  return firstStr?.Name ?? fields[0]?.Name ?? ResolvePrimaryKeyField(schema);
}
