/**
 * Canonical L2 schema adapter translating MemberJunction `EntityInfo` metadata into
 * {@link IMJDatasetSchema}, including entity permissions, FLS denial masking,
 * polymorphic FK declarations (`EntityIDFieldName`), value lists, and smart hints.
 */

import { EntityFieldInfo, EntityInfo, IsDateOnlySQLType, UserInfo } from '@memberjunction/core';
import type { IDatasetSchemaHints } from '@memberjunction/display-core';
import { UUIDsEqual } from '@memberjunction/global';
import { ParseEntityViewingHints } from '../utils/smart-view-defaults.js';
import type { IMJDataFieldMetadata, IMJDataFieldSchema, IMJDatasetSchema } from './mj-dataset-schema.js';
import {
  ExtractAllowedValues,
  ExtractSQLBaseType,
  FindDisplayValueSibling,
  InferSQLFieldFormat,
  IsSelfReferencingField,
  MapSQLTypeToDataFieldType,
  ResolveDisplayName,
  ResolveFieldSemanticRole,
} from './sql-type-mapping.util.js';

/** Options controlling {@link EntitySchemaAdapter.FromEntity}. */
export interface EntitySchemaAdapterOptions {
  /** Active user whose entity CRUD permissions and FLS read/update denials are evaluated. */
  User?: UserInfo | null;
  /** When true, includes `__mj_*` system audit columns (default `true`). */
  IncludeSystemFields?: boolean;
  /** When true, includes binary (`varbinary`/`bytea`) columns (default `false`). */
  IncludeBinaryFields?: boolean;
  /** Optional explicit dataset-level hints merged on top of `EntityInfo.Configuration.viewing`. */
  Hints?: IDatasetSchemaHints;
}

/**
 * Translates an `EntityInfo` into a strongly-typed {@link IMJDatasetSchema}.
 */
export class EntitySchemaAdapter {
  /**
   * Builds an {@link IMJDatasetSchema} for `entity`, enforcing entity permissions and FLS when `options.User` is supplied.
   */
  public static FromEntity(
    entity: EntityInfo,
    options?: EntitySchemaAdapterOptions,
  ): IMJDatasetSchema {
    const user = options?.User ?? undefined;
    const includeSystem = options?.IncludeSystemFields ?? true;
    const includeBinary = options?.IncludeBinaryFields ?? false;

    const perms = user ? entity.GetUserPermisions(user) : undefined;
    const deniedRead =
      user && entity.EffectiveReadFieldSecurityApplies
        ? normalizeFieldNameSet(entity.GetEffectiveDeniedReadFields(user))
        : new Set<string>();
    const deniedUpdate =
      user && entity.FieldLevelSecurityApplies
        ? normalizeFieldNameSet(entity.GetDeniedUpdateFields(user))
        : new Set<string>();

    const allFields = entity.Fields ?? [];
    const fields: IMJDataFieldSchema[] = [];
    const deniedNames: string[] = [];
    let hasSelfReference = false;

    for (const field of allFields) {
      if (!includeSystem && field.Name.startsWith('__mj_')) {
        continue;
      }
      if (!includeBinary && field.IsBinaryFieldType) {
        continue;
      }
      const isSelfRef = IsSelfReferencingField(field, entity.ID, entity.Name);
      if (isSelfRef) {
        hasSelfReference = true;
      }
      const isDeniedByFLS =
        (perms !== undefined && !perms.CanRead) ||
        deniedRead.has(field.Name.trim().toLowerCase());
      if (isDeniedByFLS) {
        deniedNames.push(field.Name);
      }
      fields.push(
        adaptEntityField(
          entity,
          field,
          allFields,
          isSelfRef,
          isDeniedByFLS,
          user === undefined
            ? true
            : Boolean(perms?.CanUpdate && !isDeniedByFLS && !deniedUpdate.has(field.Name.trim().toLowerCase())),
        ),
      );
    }

    const keyFields = (entity.PrimaryKeys ?? []).map((pk) => pk.Name);
    const hasGraphEdges =
      fields.some((f) => f.SemanticRole === 'source-key') &&
      fields.some((f) => f.SemanticRole === 'target-key');

    const entityHints = mapEntityViewingHints(entity, options?.Hints);
    const titleField = entity.NameField?.Name;

    return {
      Name: entity.Name,
      DisplayName: entity.DisplayNameOrName || entity.Name,
      SourceKind: 'entity',
      EntityInfo: entity,
      Fields: fields,
      KeyFields: keyFields,
      ...(titleField ? { TitleField: titleField } : {}),
      HasSelfReference: hasSelfReference,
      HasGraphEdges: hasGraphEdges,
      ...(entityHints ? { Hints: entityHints } : {}),
      ...(deniedNames.length > 0 ? { DeniedFieldNames: deniedNames } : {}),
      ...(perms
        ? {
            CanRead: perms.CanRead,
            CanCreate: perms.CanCreate,
            CanUpdate: perms.CanUpdate,
            CanDelete: perms.CanDelete,
          }
        : {}),
    };
  }
}

function normalizeFieldNameSet(names: ReadonlySet<string>): Set<string> {
  const out = new Set<string>();
  for (const name of names) {
    out.add(name.trim().toLowerCase());
  }
  return out;
}

function adaptEntityField(
  entity: EntityInfo,
  field: EntityFieldInfo,
  allFields: readonly EntityFieldInfo[],
  isSelfRef: boolean,
  isDeniedByFLS: boolean,
  userCanUpdateField: boolean,
): IMJDataFieldSchema {
  const sqlBaseType = ExtractSQLBaseType(field.Type);
  const dataType = MapSQLTypeToDataFieldType(field.Type, field.Name, field.ExtendedType);
  const isDateOnly = IsDateOnlySQLType(field.Type);
  const allowedValues = ExtractAllowedValues(field);
  const entityHasExplicitNameField = allFields.some((f) => Boolean(f.IsNameField));
  const semanticRole = ResolveFieldSemanticRole({
    FieldName: field.Name,
    DataType: dataType,
    ExtendedType: field.ExtendedType,
    IsNameField: field.IsNameField,
    EntityHasExplicitNameField: entityHasExplicitNameField,
    HasValueList: Boolean(allowedValues && allowedValues.length > 0),
    IsSelfReference: isSelfRef,
  });
  const displayValueField = FindDisplayValueSibling(field, allFields);
  const hasPolymorphicFk = typeof field.EntityIDFieldName === 'string' && field.EntityIDFieldName.trim().length > 0;
  const hasStandardFk = Boolean(field.RelatedEntityID || field.RelatedEntity);
  const format = InferSQLFieldFormat(field.Type, dataType, field.Name, Boolean(field.IsPrimaryKey), semanticRole, {
    IsForeignKey: hasStandardFk,
  });
  const isLinkable = !isDeniedByFLS && (hasStandardFk || hasPolymorphicFk);
  const isEditable = !isDeniedByFLS && !field.ReadOnly && !field.IsVirtual && !field.IsPrimaryKey && userCanUpdateField;
  const isSystem = field.Name.startsWith('__mj_');

  const mjMeta: IMJDataFieldMetadata = {
    SourceEntityName: entity.Name,
    SourceEntityID: entity.ID,
    SourceFieldName: field.Name,
    ...(field.RelatedEntity ? { RelatedEntityName: field.RelatedEntity } : {}),
    ...(field.RelatedEntityID ? { RelatedEntityID: field.RelatedEntityID } : {}),
    ...(field.RelatedEntityFieldName ? { RelatedEntityFieldName: field.RelatedEntityFieldName } : {}),
    ...(field.RelatedEntityNameFieldMap ? { RelatedEntityNameFieldMap: field.RelatedEntityNameFieldMap } : {}),
    ...(hasPolymorphicFk ? { EntityIDFieldName: field.EntityIDFieldName.trim() } : {}),
    IsDeniedByFLS: isDeniedByFLS,
    ...(sqlBaseType ? { SQLBaseType: sqlBaseType } : {}),
    ...(field.SQLFullType ? { SQLFullType: field.SQLFullType } : {}),
    ...(field.ExtendedType ? { ExtendedType: field.ExtendedType } : {}),
    ...(field.ValueListType ? { ValueListType: field.ValueListType } : {}),
  };

  return {
    Name: field.Name,
    DisplayName: ResolveDisplayName(field.DisplayName, field.Name),
    DataType: dataType,
    ...(semanticRole ? { SemanticRole: semanticRole } : {}),
    IsDateOnly: isDateOnly,
    IsKey: Boolean(field.IsPrimaryKey),
    ...(allowedValues ? { AllowedValues: allowedValues } : {}),
    ...(format ? { Format: format } : {}),
    IsAggregate: false,
    IsEditable: isEditable,
    IsLinkable: isLinkable,
    ...(displayValueField ? { DisplayValueField: displayValueField } : {}),
    ...(field.Description ? { Description: field.Description } : {}),
    ...(typeof field.Sequence === 'number' ? { Sequence: field.Sequence } : {}),
    Capabilities: {
      Sortable: !isDeniedByFLS && !field.IsBinaryFieldType && dataType !== 'vector',
      Filterable: !isDeniedByFLS && !field.IsBinaryFieldType && dataType !== 'vector',
      Groupable: !isDeniedByFLS && !field.IsPrimaryKey && dataType !== 'binary' && dataType !== 'vector',
      Aggregatable: !isDeniedByFLS && dataType === 'number' && !field.IsPrimaryKey && !hasStandardFk,
      Searchable: !isDeniedByFLS && dataType === 'string' && !isSystem,
      DefaultVisible: !isSystem && Boolean(field.DefaultInView) && !(field.IsPrimaryKey && dataType === 'uuid'),
      ...(typeof field.DefaultColumnWidth === 'number' && field.DefaultColumnWidth > 0
        ? { DefaultColumnWidth: field.DefaultColumnWidth }
        : {}),
    },
    MJ: mjMeta,
  };
}

function mapEntityViewingHints(
  entity: EntityInfo,
  overrideHints?: IDatasetSchemaHints,
): IDatasetSchemaHints | undefined {
  const parsed = ParseEntityViewingHints(entity);
  if (!parsed && !overrideHints) {
    return undefined;
  }
  const merged: IDatasetSchemaHints = {
    ...(parsed?.DefaultChartGroupBy ? { DefaultChartCategoryField: parsed.DefaultChartGroupBy } : {}),
    ...(parsed?.DefaultChartSeries ? { DefaultChartSeriesField: parsed.DefaultChartSeries } : {}),
    ...(parsed?.DefaultChartMeasure ? { DefaultChartMeasureField: parsed.DefaultChartMeasure } : {}),
    ...(parsed?.DefaultPivotRowField ? { DefaultPivotRowField: parsed.DefaultPivotRowField } : {}),
    ...(parsed?.DefaultPivotColumnField ? { DefaultPivotColumnField: parsed.DefaultPivotColumnField } : {}),
    ...(parsed?.DefaultPivotMeasure ? { DefaultPivotMeasureField: parsed.DefaultPivotMeasure } : {}),
    ...(parsed?.DefaultKanbanGroupBy ? { DefaultGroupByField: parsed.DefaultKanbanGroupBy } : {}),
    ...(parsed?.RecommendedGroupByFields ? { RecommendedGroupByFields: parsed.RecommendedGroupByFields } : {}),
    ...(overrideHints ?? {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

/**
 * Helper checking whether `candidateEntityId` matches `entity` using UUID-safe comparison.
 */
export function MatchesEntityId(entity: EntityInfo, candidateEntityId: string | null | undefined): boolean {
  return Boolean(candidateEntityId && entity.ID && UUIDsEqual(entity.ID, candidateEntityId));
}
