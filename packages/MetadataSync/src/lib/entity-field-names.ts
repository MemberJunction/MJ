import type { BaseEntity } from '@memberjunction/core';

/** The entity's spelling of a field name, matched without case; undefined when the entity has no such field. */
export function EntityFieldName(entity: BaseEntity, name: string): string | undefined {
  return entity.GetFieldByName(name)?.Name;
}

/** The field names a record file sets, checked without case. */
export class RecordFieldNames {
  private readonly names: Set<string>;

  constructor(fields: Record<string, unknown> | undefined) {
    this.names = new Set(Object.keys(fields ?? {}).map((name) => name.toLowerCase()));
  }

  /** True when the record sets `name` in any case. */
  Has(name: string): boolean {
    return this.names.has(name.toLowerCase());
  }
}

const ENTITY_FIELDS_NAME_LOWER = 'mj: entity fields';

/**
 * Optional schema- and DB-reflected columns written during the Step 1 direct `INSERT`
 * for a new `MJ: Entity Fields` row (#4769).
 * - `Length`, `Precision`, `Scale`, `AllowsNull`, `DefaultValue`, `AutoIncrement`, `IsVirtual`:
 *   omitted from `spCreateEntityField`.
 * - `IsPrimaryKey`, `IsUnique`, `RelatedEntityID`, `RelatedEntityFieldName`: blocked on update
 *   by `MJEntityFieldEntityExtended.DATABASE_REFLECTED_PROPERTIES`, so they must be written on insert.
 */
export const ENTITY_FIELD_INSERT_OPTIONAL_COLUMNS = [
  'Length',
  'Precision',
  'Scale',
  'AllowsNull',
  'DefaultValue',
  'AutoIncrement',
  'IsVirtual',
  'IsPrimaryKey',
  'IsUnique',
  'RelatedEntityID',
  'RelatedEntityFieldName',
] as const;

const ENTITY_FIELD_SCHEMA_CREATE_FIELDS = new Set<string>([
  'entityid',
  'sequence',
  'name',
  'type',
  ...ENTITY_FIELD_INSERT_OPTIONAL_COLUMNS.map((name) => name.toLowerCase()),
]);

const ENTITY_FIELD_INSERT_COLUMN_SET = new Set<string>([
  'id',
  'allowupdateapi',
  ...ENTITY_FIELD_SCHEMA_CREATE_FIELDS,
]);

/** Returns true when `entityName` refers to `MJ: Entity Fields` (case-insensitive, trimmed). */
export function IsEntityFieldEntityName(entityName: string): boolean {
  return entityName.trim().toLowerCase() === ENTITY_FIELDS_NAME_LOWER;
}

/**
 * Returns true when `fieldName` is a schema-reflected `MJ: Entity Fields` column that
 * MetadataSync can supply when creating a new row (even though it is read-only on updates).
 */
export function IsEntityFieldCreateAllowedField(fieldName: string): boolean {
  return ENTITY_FIELD_SCHEMA_CREATE_FIELDS.has(fieldName.trim().toLowerCase());
}

/** Returns true when `fieldName` is written during the Step 1 direct `INSERT` rather than Step 2 update. */
export function IsEntityFieldInsertColumn(fieldName: string): boolean {
  return ENTITY_FIELD_INSERT_COLUMN_SET.has(fieldName.trim().toLowerCase());
}
