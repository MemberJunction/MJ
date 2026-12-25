import type { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';
import {
  ColumnLayoutEngine,
  type DataFieldSemanticRole,
  type DataFieldType,
  type IDataFieldSchema,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { MapSQLTypeToDataFieldType } from '../schema/sql-type-mapping.util.js';

/** Maximum text field length included in default fallback columns unless unlimited (`Length < 0`). */
const DEFAULT_FALLBACK_MAX_TEXT_LENGTH = 500; // UX: keeps long memo columns out of default fallback column lists
/** Priority rank assigned to long memo columns in {@link ColumnLayoutCore.GetFieldPriority}. */
const LONG_TEXT_FIELD_PRIORITY = 90; // UX ordering: places long text fields after standard scalars and before __mj_ columns
/** Default string-field priority returned by `ColumnLayoutEngine.GetFieldPriority`. */
const DEFAULT_STRING_FIELD_PRIORITY = 40; // Parity with display-core default scalar priority rank

function toColumnFieldSchema(field: EntityFieldInfo): IDataFieldSchema {
  const lower = field.Name.toLowerCase();
  const dataType: DataFieldType =
    field.SQLFullType?.toLowerCase() === 'uniqueidentifier'
      ? 'uuid'
      : field.TSType === 'boolean'
        ? 'boolean'
        : field.TSType === 'Date'
          ? 'date'
          : field.TSType === 'number'
            ? 'number'
            : MapSQLTypeToDataFieldType(field.Type, field.Name, field.ExtendedType);

  let role: DataFieldSemanticRole | undefined;
  if (field.IsNameField) role = 'title';
  else if (lower === 'status') role = 'status';
  else if (lower === 'type' || lower === 'category') role = 'category';
  else if (lower.includes('description')) role = 'description';
  else if (
    field.TSType === 'number' &&
    ['amount', 'price', 'cost', 'total'].some((k) => lower.includes(k))
  ) {
    role = 'currency';
  } else if (field.RelatedEntityID) {
    role = 'parent-key';
  }

  return {
    Name: field.Name,
    DisplayName: field.DisplayName || field.Name,
    DataType: dataType,
    IsKey: Boolean(field.IsPrimaryKey),
    ...(role ? { SemanticRole: role } : {}),
    ...(field.Description ? { Description: field.Description } : {}),
    Capabilities: {
      DefaultVisible: field.DefaultInView === true,
      ...(field.DefaultColumnWidth && field.DefaultColumnWidth > 0
        ? { DefaultColumnWidth: field.DefaultColumnWidth }
        : {}),
    },
  };
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `ColumnLayoutEngine`
 * for entity grid column visibility, importance ordering, width estimation, tooltips, and FLS sort filtering.
 */
export class ColumnLayoutCore {
  /** Returns `true` if `field` should be displayed in an entity's default view layout. */
  public static ShouldShowField(field: EntityFieldInfo): boolean {
    return ColumnLayoutEngine.ShouldShowField(toColumnFieldSchema(field));
  }

  /** Fallback column list when an entity has no `DefaultInView` fields configured. */
  public static GetDefaultFieldsFallback(entity: EntityInfo): EntityFieldInfo[] {
    const eligible = entity.Fields.filter(
      (f) => f.Length <= DEFAULT_FALLBACK_MAX_TEXT_LENGTH || f.Length < 0,
    );
    const byName = new Map<string, EntityFieldInfo>(eligible.map((f) => [f.Name, f]));
    const schema = { ...EntitySchemaAdapter.FromEntity(entity), Fields: eligible.map(toColumnFieldSchema) };
    return ColumnLayoutEngine.GetDefaultFieldsFallback(schema)
      .map((sf) => byName.get(sf.Name))
      .filter((f): f is EntityFieldInfo => f !== undefined);
  }

  /** Returns fields sorted by importance for initial column ordering. */
  public static SortFieldsByImportance(fields: readonly EntityFieldInfo[]): EntityFieldInfo[] {
    return [...fields].sort((a, b) => this.GetFieldPriority(a) - this.GetFieldPriority(b));
  }

  /** Importance rank used by {@link SortFieldsByImportance} (lower ranks appear earlier). */
  public static GetFieldPriority(field: EntityFieldInfo): number {
    const priority = ColumnLayoutEngine.GetFieldPriority(toColumnFieldSchema(field));
    if (
      priority === DEFAULT_STRING_FIELD_PRIORITY &&
      (field.Length > DEFAULT_FALLBACK_MAX_TEXT_LENGTH || field.Length < 0)
    ) {
      return LONG_TEXT_FIELD_PRIORITY;
    }
    return priority;
  }

  /** Estimates an appropriate pixel column width from `DefaultColumnWidth`, header text, and data type. */
  public static EstimateColumnWidth(field: EntityFieldInfo): number {
    return ColumnLayoutEngine.EstimateColumnWidth(toColumnFieldSchema(field));
  }

  /**
   * Filters saved column/sort items to those referencing fields that still exist on `entity`.
   * Deliberately preserves FLS-denied columns so user column preferences survive temporary denial.
   */
  public static FilterToExistingFields<T>(
    items: readonly T[],
    entity: EntityInfo | null | undefined,
    nameOf: (item: T) => string,
  ): T[] {
    return ColumnLayoutEngine.FilterToExistingFields(
      items,
      entity ? EntitySchemaAdapter.FromEntity(entity, { IncludeBinaryFields: true }) : null,
      nameOf,
    );
  }

  /** Filters saved sort settings to existing fields that `user` is permitted to read under FLS. */
  public static FilterToSortableFields<T>(
    items: readonly T[],
    entity: EntityInfo | null | undefined,
    user: UserInfo | null | undefined,
    nameOf: (item: T) => string,
  ): T[] {
    const denied = entity && user ? entity.GetEffectiveDeniedReadFields(user) : undefined;
    return ColumnLayoutEngine.FilterToSortableFields(
      items,
      entity ? EntitySchemaAdapter.FromEntity(entity, { IncludeBinaryFields: true }) : null,
      denied,
      nameOf,
    );
  }

  /** Builds a multi-line tooltip describing the column's internal name, description, and SQL type. */
  public static BuildHeaderTooltip(field: EntityFieldInfo): string {
    const baseLines = ColumnLayoutEngine.BuildHeaderTooltip(toColumnFieldSchema(field)).split('\n');
    const typeInfo = field.Type + (field.Length && field.Length > 0 ? `(${field.Length})` : '');
    baseLines[baseLines.length - 1] = `Type: ${typeInfo}`;
    return baseLines.join('\n');
  }
}
