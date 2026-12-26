/**
 * Canonical L2 schema adapter translating MemberJunction `QueryInfo` (`MJ: Query Fields` lineage)
 * and optional server-inferred `RunQueryResult.Fields` metadata into {@link IMJDatasetSchema}.
 *
 * Automatically enables clickable FK links, entity record open, currency/date/value-list formatting,
 * FLS enforcement against source entities, and smart defaults across all 13 view types.
 */

import {
  EntityFieldInfo,
  EntityInfo,
  IMetadataProvider,
  IsDateOnlySQLType,
  Metadata,
  QueryFieldInfo,
  QueryInfo,
  RunQueryResultFieldMetadata,
  UserInfo,
} from '@memberjunction/core';
import {
  InferDatasetSchema,
  type IDatasetSchemaHints,
} from '@memberjunction/display-core';
import type { IMJDataFieldMetadata, IMJDataFieldSchema, IMJDatasetSchema } from './mj-dataset-schema.js';
import {
  ExtractAllowedValues,
  ExtractSQLBaseType,
  InferSQLFieldFormat,
  IsSelfReferencingField,
  MapSQLTypeToDataFieldType,
  ResolveDisplayName,
  ResolveFieldSemanticRole,
  ToDisplayRecord,
} from './sql-type-mapping.util.js';

/** Options controlling {@link QuerySchemaAdapter.FromQuery} and {@link QuerySchemaAdapter.FromResultFields}. */
export interface QuerySchemaAdapterOptions {
  /** Active user evaluated for `QueryInfo.UserHasRunPermissions` and source-entity FLS/Read permissions. */
  User?: UserInfo | null;
  /** Provider used to resolve `SourceEntityID` / `SourceEntity` lineage (defaults to `query.OwningProvider ?? Metadata.Provider`). */
  Provider?: IMetadataProvider | null;
  /** Optional server-inferred `RunQueryResult.Fields` fallback metadata. */
  ResultFields?: readonly RunQueryResultFieldMetadata[] | null;
  /** Optional runtime rows used purely as fallback when neither `MJ: Query Fields` nor `ResultFields` are present. */
  SampleRows?: readonly Record<string, unknown>[] | null;
  /** Optional dataset-level hints guiding smart defaults. */
  Hints?: IDatasetSchemaHints;
}

interface NormalizedQueryFieldInput {
  Name: string;
  Description?: string | null;
  Sequence?: number | null;
  SQLBaseType?: string | null;
  SQLFullType?: string | null;
  SourceEntityID?: string | null;
  SourceEntity?: string | null;
  SourceFieldName?: string | null;
  IsComputed?: boolean | null;
  IsSummary?: boolean | null;
  InAllBranchVariants?: boolean | null;
}

interface SourceFieldLineage {
  Entity?: EntityInfo;
  Field?: EntityFieldInfo;
  IsDeniedByFLS: boolean;
}

/**
 * Translates `QueryInfo` + `MJ: Query Fields` (with optional `RunQueryResult.Fields` fallback)
 * into a strongly-typed {@link IMJDatasetSchema}.
 */
export class QuerySchemaAdapter {
  /**
   * Builds an {@link IMJDatasetSchema} for a saved `QueryInfo`.
   */
  public static FromQuery(
    query: QueryInfo,
    options?: QuerySchemaAdapterOptions,
  ): IMJDatasetSchema {
    const provider = options?.Provider ?? query.OwningProvider ?? Metadata.Provider;
    const user = options?.User ?? provider?.CurrentUser ?? undefined;
    const canRun = user ? query.UserHasRunPermissions(user) : undefined;
    const mergedFields = mergeQueryFieldInputs(query.Fields ?? [], options?.ResultFields ?? []);

    if (mergedFields.length === 0 && options?.SampleRows && options.SampleRows.length > 0) {
      return buildFallbackFromSampleRows(query.Name, options.SampleRows, {
        QueryInfo: query,
        CanRead: canRun,
        Hints: options.Hints,
      });
    }

    return buildSchemaFromFieldInputs({
      Name: query.Name,
      DisplayName: query.Name,
      QueryInfo: query,
      FieldInputs: mergedFields,
      Provider: provider,
      User: user,
      CanRead: canRun,
      Hints: options?.Hints,
      SampleRows: options?.SampleRows ?? undefined,
    });
  }

  /**
   * Builds an {@link IMJDatasetSchema} directly from server-inferred `RunQueryResult.Fields` metadata
   * when no `QueryInfo` object is available.
   */
  public static FromResultFields(
    name: string,
    resultFields: readonly RunQueryResultFieldMetadata[],
    options?: QuerySchemaAdapterOptions,
  ): IMJDatasetSchema {
    const provider = options?.Provider ?? Metadata.Provider;
    const user = options?.User ?? provider?.CurrentUser ?? undefined;
    const normalized = resultFields.map(toNormalizedFromResultField);

    if (normalized.length === 0 && options?.SampleRows && options.SampleRows.length > 0) {
      return buildFallbackFromSampleRows(name, options.SampleRows, {
        Hints: options?.Hints,
      });
    }

    return buildSchemaFromFieldInputs({
      Name: name,
      DisplayName: name,
      FieldInputs: normalized,
      Provider: provider,
      User: user,
      Hints: options?.Hints,
      SampleRows: options?.SampleRows ?? undefined,
    });
  }
}

function toNormalizedFromQueryField(field: QueryFieldInfo): NormalizedQueryFieldInput {
  return {
    Name: field.Name,
    Description: field.Description,
    Sequence: field.Sequence,
    SQLBaseType: field.SQLBaseType,
    SQLFullType: field.SQLFullType,
    SourceEntityID: field.SourceEntityID,
    SourceEntity: field.SourceEntity,
    SourceFieldName: field.SourceFieldName,
    IsComputed: field.IsComputed,
    IsSummary: field.IsSummary,
    InAllBranchVariants: field.InAllBranchVariants,
  };
}

function toNormalizedFromResultField(field: RunQueryResultFieldMetadata): NormalizedQueryFieldInput {
  return {
    Name: field.Name,
    Description: field.Description,
    Sequence: field.Sequence,
    SQLBaseType: field.SQLBaseType,
    SQLFullType: field.SQLFullType,
    SourceEntityID: field.SourceEntityID,
    SourceEntity: field.SourceEntity,
    SourceFieldName: field.SourceFieldName,
    IsComputed: field.IsComputed,
    IsSummary: field.IsSummary,
  };
}

function mergeQueryFieldInputs(
  metadataFields: readonly QueryFieldInfo[],
  resultFields: readonly RunQueryResultFieldMetadata[],
): NormalizedQueryFieldInput[] {
  const merged = metadataFields.map(toNormalizedFromQueryField);
  const byName = new Map<string, NormalizedQueryFieldInput>();
  for (const field of merged) {
    byName.set(field.Name.trim().toLowerCase(), field);
  }

  for (const rf of resultFields) {
    const key = rf.Name.trim().toLowerCase();
    const existing = byName.get(key);
    if (!existing) {
      const added = toNormalizedFromResultField(rf);
      merged.push(added);
      byName.set(key, added);
      continue;
    }
    // Augment missing lineage/type metadata from server-inferred RunQueryResult.Fields
    if (!existing.SQLBaseType && rf.SQLBaseType) existing.SQLBaseType = rf.SQLBaseType;
    if (!existing.SQLFullType && rf.SQLFullType) existing.SQLFullType = rf.SQLFullType;
    if (!existing.SourceEntityID && rf.SourceEntityID) existing.SourceEntityID = rf.SourceEntityID;
    if (!existing.SourceEntity && rf.SourceEntity) existing.SourceEntity = rf.SourceEntity;
    if (!existing.SourceFieldName && rf.SourceFieldName) existing.SourceFieldName = rf.SourceFieldName;
    if (existing.IsSummary == null && rf.IsSummary != null) existing.IsSummary = rf.IsSummary;
    if (existing.IsComputed == null && rf.IsComputed != null) existing.IsComputed = rf.IsComputed;
    if (!existing.Description && rf.Description) existing.Description = rf.Description;
    if (existing.Sequence == null && rf.Sequence != null) existing.Sequence = rf.Sequence;
  }

  return merged.sort((a, b) => (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER));
}

function resolveSourceLineage(
  input: NormalizedQueryFieldInput,
  provider: IMetadataProvider | undefined,
  user: UserInfo | undefined,
): SourceFieldLineage {
  if (!provider) {
    return { IsDeniedByFLS: false };
  }
  const sourceEntity =
    (input.SourceEntityID && typeof provider.EntityByID === 'function'
      ? provider.EntityByID(input.SourceEntityID)
      : undefined) ??
    (input.SourceEntity && typeof provider.EntityByName === 'function'
      ? provider.EntityByName(input.SourceEntity)
      : undefined);
  if (!sourceEntity) {
    return { IsDeniedByFLS: false };
  }

  const targetFieldName = (input.SourceFieldName || input.Name).trim().toLowerCase();
  const sourceField = sourceEntity.Fields?.find((f) => f.Name.trim().toLowerCase() === targetFieldName);

  let isDenied = false;
  if (user) {
    const perms = sourceEntity.GetUserPermisions(user);
    if (!perms.CanRead) {
      isDenied = true;
    } else if (sourceField && sourceEntity.EffectiveReadFieldSecurityApplies) {
      const deniedRead = sourceEntity.GetEffectiveDeniedReadFields(user);
      isDenied = deniedRead.has(sourceField.Name.trim().toLowerCase());
    }
  }

  return { Entity: sourceEntity, Field: sourceField, IsDeniedByFLS: isDenied };
}

function buildSchemaFromFieldInputs(params: {
  Name: string;
  DisplayName: string;
  QueryInfo?: QueryInfo;
  FieldInputs: readonly NormalizedQueryFieldInput[];
  Provider?: IMetadataProvider;
  User?: UserInfo;
  CanRead?: boolean;
  Hints?: IDatasetSchemaHints;
  SampleRows?: readonly Record<string, unknown>[];
}): IMJDatasetSchema {
  const fields: IMJDataFieldSchema[] = [];
  const deniedNames: string[] = [];
  const keyFields: string[] = [];

  const maxFormatSampleRows = 25; // Caps sample scan per column to avoid O(rows * cols) overhead on 10k-row query results
  const sampledRows = params.SampleRows ? params.SampleRows.slice(0, maxFormatSampleRows) : undefined;
  for (const input of params.FieldInputs) {
    const lineage = resolveSourceLineage(input, params.Provider, params.User);
    const lowerName = input.Name.toLowerCase();
    const sampleValues = sampledRows?.map((r) => {
      if (input.Name in r) return r[input.Name];
      const matchKey = Object.keys(r).find((k) => k.toLowerCase() === lowerName);
      return matchKey !== undefined ? r[matchKey] : undefined;
    });
    const adapted = adaptQueryField(input, lineage, params.CanRead === false, sampleValues);
    if (adapted.MJ?.IsDeniedByFLS) {
      deniedNames.push(adapted.Name);
    }
    if (adapted.IsKey) {
      keyFields.push(adapted.Name);
    }
    fields.push(adapted);
  }

  const hasSelfReference = fields.some((f) => f.SemanticRole === 'parent-key');
  const hasGraphEdges =
    fields.some((f) => f.SemanticRole === 'source-key') &&
    fields.some((f) => f.SemanticRole === 'target-key');
  const titleField =
    params.Hints?.DefaultTitleField ??
    fields.find((f) => f.SemanticRole === 'title' && !f.MJ?.IsDeniedByFLS)?.Name;

  return {
    Name: params.Name,
    DisplayName: params.DisplayName,
    SourceKind: 'query',
    ...(params.QueryInfo ? { QueryInfo: params.QueryInfo } : {}),
    Fields: fields,
    ...(keyFields.length > 0 ? { KeyFields: keyFields } : {}),
    ...(titleField ? { TitleField: titleField } : {}),
    HasSelfReference: hasSelfReference,
    HasGraphEdges: hasGraphEdges,
    ...(params.Hints ? { Hints: params.Hints } : {}),
    ...(deniedNames.length > 0 ? { DeniedFieldNames: deniedNames } : {}),
    ...(params.CanRead !== undefined ? { CanRead: params.CanRead } : {}),
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
  };
}

function adaptQueryField(
  input: NormalizedQueryFieldInput,
  lineage: SourceFieldLineage,
  queryReadDenied: boolean,
  sampleValues?: readonly unknown[],
): IMJDataFieldSchema {
  const sf = lineage.Field;
  const se = lineage.Entity;
  const isDenied = queryReadDenied || lineage.IsDeniedByFLS;
  const effectiveSqlType = input.SQLBaseType || input.SQLFullType || sf?.Type;
  const sqlBaseType = ExtractSQLBaseType(effectiveSqlType);
  const dataType = MapSQLTypeToDataFieldType(effectiveSqlType, input.Name, sf?.ExtendedType);
  const isDateOnly = IsDateOnlySQLType(effectiveSqlType);
  const allowedValues = sf ? ExtractAllowedValues(sf) : undefined;
  const isSummary = Boolean(input.IsSummary);
  const isSourcePk = Boolean(sf?.IsPrimaryKey && !isSummary);
  const hasPolymorphicFk = Boolean(sf?.EntityIDFieldName && sf.EntityIDFieldName.trim().length > 0);
  const hasStandardFk = Boolean(sf?.RelatedEntityID || sf?.RelatedEntity);
  const isSelfRef = Boolean(sf && se && IsSelfReferencingField(sf, se.ID, se.Name));
  const isLinkable = !isDenied && !isSummary && Boolean(isSourcePk || hasStandardFk || hasPolymorphicFk);
  const semanticRole = ResolveFieldSemanticRole({
    FieldName: sf?.Name ?? input.Name,
    DataType: dataType,
    ExtendedType: sf?.ExtendedType,
    IsNameField: Boolean(sf?.IsNameField && !isSummary),
    HasValueList: Boolean(allowedValues && allowedValues.length > 0),
    IsSelfReference: isSelfRef,
  });
  const format = InferSQLFieldFormat(effectiveSqlType, dataType, input.Name, isSourcePk, semanticRole, {
    IsForeignKey: hasStandardFk,
    IsSummary: isSummary,
    ...(sampleValues && sampleValues.length > 0 ? { SampleValues: sampleValues } : {}),
  });

  const sourceEntityName = se?.Name ?? input.SourceEntity ?? undefined;
  const sourceEntityID = se?.ID ?? input.SourceEntityID ?? undefined;
  const sourceFieldName = sf?.Name ?? input.SourceFieldName ?? undefined;

  const mjMeta: IMJDataFieldMetadata = {
    ...(sourceEntityName ? { SourceEntityName: sourceEntityName } : {}),
    ...(sourceEntityID ? { SourceEntityID: sourceEntityID } : {}),
    ...(sourceFieldName ? { SourceFieldName: sourceFieldName } : {}),
    ...(sf?.RelatedEntity ? { RelatedEntityName: sf.RelatedEntity } : {}),
    ...(sf?.RelatedEntityID ? { RelatedEntityID: sf.RelatedEntityID } : {}),
    ...(sf?.RelatedEntityFieldName ? { RelatedEntityFieldName: sf.RelatedEntityFieldName } : {}),
    ...(sf?.RelatedEntityNameFieldMap ? { RelatedEntityNameFieldMap: sf.RelatedEntityNameFieldMap } : {}),
    ...(hasPolymorphicFk && sf?.EntityIDFieldName ? { EntityIDFieldName: sf.EntityIDFieldName.trim() } : {}),
    IsDeniedByFLS: isDenied,
    ...(sqlBaseType ? { SQLBaseType: sqlBaseType } : {}),
    ...(input.SQLFullType ?? sf?.SQLFullType ? { SQLFullType: input.SQLFullType ?? sf?.SQLFullType ?? undefined } : {}),
    ...(sf?.ExtendedType ? { ExtendedType: sf.ExtendedType } : {}),
    ...(sf?.ValueListType ? { ValueListType: sf.ValueListType } : {}),
    IsSummary: isSummary,
    IsComputed: Boolean(input.IsComputed),
    ...(input.InAllBranchVariants != null ? { InAllBranchVariants: input.InAllBranchVariants } : {}),
  };

  return {
    Name: input.Name,
    DisplayName: ResolveDisplayName(sf?.DisplayName && input.Name === sf.Name ? sf.DisplayName : undefined, input.Name),
    DataType: dataType,
    ...(semanticRole ? { SemanticRole: semanticRole } : {}),
    IsDateOnly: isDateOnly,
    IsKey: isSourcePk,
    ...(allowedValues ? { AllowedValues: allowedValues } : {}),
    ...(format ? { Format: format } : {}),
    IsAggregate: isSummary,
    IsEditable: false,
    IsLinkable: isLinkable,
    ...(input.Description ?? sf?.Description ? { Description: input.Description ?? sf?.Description ?? undefined } : {}),
    ...(typeof input.Sequence === 'number' ? { Sequence: input.Sequence } : {}),
    Capabilities: {
      Sortable: !isDenied && dataType !== 'binary' && dataType !== 'vector',
      Filterable: !isDenied && dataType !== 'binary' && dataType !== 'vector',
      Groupable: !isDenied && !isSourcePk && dataType !== 'binary' && dataType !== 'vector',
      Aggregatable: !isDenied && dataType === 'number' && !isSourcePk && !hasStandardFk,
      Searchable: !isDenied && dataType === 'string',
      DefaultVisible: !input.Name.startsWith('__mj_') && dataType !== 'binary' && dataType !== 'vector',
    },
    MJ: mjMeta,
  };
}

function buildFallbackFromSampleRows(
  name: string,
  rows: readonly Record<string, unknown>[],
  extras: { QueryInfo?: QueryInfo; CanRead?: boolean; Hints?: IDatasetSchemaHints },
): IMJDatasetSchema {
  const inferred = InferDatasetSchema(rows.map(ToDisplayRecord), name);
  return {
    ...inferred,
    DisplayName: name,
    ...(extras.Hints ? { Hints: extras.Hints } : {}),
    SourceKind: 'query',
    ...(extras.QueryInfo ? { QueryInfo: extras.QueryInfo } : {}),
    Fields: inferred.Fields.map((field) => ({
      ...field,
      IsEditable: false,
      IsLinkable: false,
      MJ: { IsDeniedByFLS: false, IsSummary: false, IsComputed: false },
    })),
    ...(extras.CanRead !== undefined ? { CanRead: extras.CanRead } : {}),
    CanCreate: false,
    CanUpdate: false,
    CanDelete: false,
  };
}
