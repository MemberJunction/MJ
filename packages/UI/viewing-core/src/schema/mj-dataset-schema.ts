/**
 * MJ-aware L2 dataset schema extensions layered over `@memberjunction/display-core`'s pure `IDatasetSchema`.
 * Strict PascalCase public APIs, zero `any`.
 */

import type { EntityFieldInfo, EntityInfo, QueryInfo } from '@memberjunction/core';
import type { IDataFieldSchema, IDatasetSchema } from '@memberjunction/display-core';

/** Discriminator identifying how an {@link IMJDatasetSchema} was produced. */
export type MJDatasetSourceKind = 'entity' | 'query' | 'runtime';

/**
 * MemberJunction-specific field metadata attached to {@link IMJDataFieldSchema.MJ}.
 * Carries entity/query lineage, FK & polymorphic FK metadata, SQL types, and FLS denial flags
 * so L2/L3 viewers across Angular, React, and Vanilla TS share identical MJ intelligence.
 */
export interface IMJDataFieldMetadata {
  /** Name of the MJ entity this field originates from (entity field or query lineage). */
  SourceEntityName?: string;
  /** ID of the MJ entity this field originates from. */
  SourceEntityID?: string;
  /** Original field name on the source entity (may differ from aliased query output column name). */
  SourceFieldName?: string;
  /** Target entity name when this field is a standard foreign key. */
  RelatedEntityName?: string;
  /** Target entity ID when this field is a standard foreign key. */
  RelatedEntityID?: string;
  /** Target key column name on the related entity. */
  RelatedEntityFieldName?: string;
  /** Sibling display column name mapped by MJ metadata for this FK field. */
  RelatedEntityNameFieldMap?: string;
  /** Companion column holding the target Entity ID/Name for a polymorphic RecordID FK field. */
  EntityIDFieldName?: string;
  /** True when the active user is denied read access to this field under FLS or entity Read permissions. */
  IsDeniedByFLS?: boolean;
  /** Base SQL type name without length/precision parameters (e.g. `'nvarchar'`, `'decimal'`, `'date'`). */
  SQLBaseType?: string;
  /** Full SQL type declaration including parameters (e.g. `'nvarchar(100)'`, `'decimal(18,2)'`). */
  SQLFullType?: string;
  /** MemberJunction semantic extended type (e.g. `'GeoLatitude'`, `'Image'`, `'Color'`, `'Email'`). */
  ExtendedType?: EntityFieldInfo['ExtendedType'];
  /** MemberJunction value list mode (`'None'`, `'List'`, `'UserSearch'`, `'ListOrUserEntry'`). */
  ValueListType?: string;
  /** True when a query field represents an aggregate/summary output column (`MJ: Query Fields.IsSummary`). */
  IsSummary?: boolean;
  /** True when a query field is computed rather than directly selected from a source table. */
  IsComputed?: boolean;
  /** True when a query field is emitted by every template branch variant. */
  InAllBranchVariants?: boolean;
}

/**
 * MJ-enriched field schema extending `@memberjunction/display-core`'s pure {@link IDataFieldSchema}.
 */
export interface IMJDataFieldSchema extends IDataFieldSchema {
  /** MemberJunction-specific lineage, FK, polymorphic FK, SQL type, and FLS metadata. */
  MJ?: IMJDataFieldMetadata;
}

/**
 * MJ-enriched dataset schema extending `@memberjunction/display-core`'s pure {@link IDatasetSchema}.
 * Produced by `EntitySchemaAdapter`, `QuerySchemaAdapter`, or `RuntimeSchemaAdapter`.
 */
export interface IMJDatasetSchema extends IDatasetSchema {
  /** Identifies whether this schema describes an Entity, Saved Query, or arbitrary Runtime dataset. */
  SourceKind: MJDatasetSourceKind;
  /** Field descriptors enriched with optional {@link IMJDataFieldMetadata}. */
  Fields: readonly IMJDataFieldSchema[];
  /** Owning MJ entity metadata when `SourceKind === 'entity'`. */
  EntityInfo?: EntityInfo;
  /** Owning MJ query metadata when `SourceKind === 'query'`. */
  QueryInfo?: QueryInfo;
  /** Lower- or original-cased field names denied by FLS / source-entity Read permission for the active user. */
  DeniedFieldNames?: readonly string[];
  /** Effective read permission flag for the active user on this dataset. */
  CanRead?: boolean;
  /** Effective create permission flag (always `false` for saved queries). */
  CanCreate?: boolean;
  /** Effective update permission flag (always `false` for saved queries). */
  CanUpdate?: boolean;
  /** Effective delete permission flag (always `false` for saved queries). */
  CanDelete?: boolean;
}

/**
 * Type guard checking whether an {@link IDatasetSchema} is an MJ-enriched {@link IMJDatasetSchema}.
 */
export function IsMJDatasetSchema(
  schema: IDatasetSchema | null | undefined,
): schema is IMJDatasetSchema {
  if (!schema) {
    return false;
  }
  const candidate = schema as Partial<IMJDatasetSchema>;
  return (
    candidate.SourceKind === 'entity' ||
    candidate.SourceKind === 'query' ||
    candidate.SourceKind === 'runtime'
  );
}

/**
 * Collects a normalized lowercase set of FLS-denied field names from any {@link IDatasetSchema}.
 * Returns an empty set for pure L0 schemas without MJ denial metadata.
 */
export function GetDeniedFieldSet(
  schema: IDatasetSchema | null | undefined,
): Set<string> {
  const denied = new Set<string>();
  if (!IsMJDatasetSchema(schema)) {
    return denied;
  }
  for (const name of schema.DeniedFieldNames ?? []) {
    const normalized = name.trim().toLowerCase();
    if (normalized) {
      denied.add(normalized);
    }
  }
  for (const field of schema.Fields) {
    if (field.MJ?.IsDeniedByFLS) {
      denied.add(field.Name.trim().toLowerCase());
    }
  }
  return denied;
}
