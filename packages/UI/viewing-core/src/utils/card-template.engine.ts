import type { EntityFieldInfo, EntityInfo } from '@memberjunction/core';
import {
  CardTemplateEngine as DisplayCardTemplateEngine,
  type CardDisplayField as DisplayCardDisplayField,
  type CardTemplate as DisplayCardTemplate,
  type DataFieldType,
  type DisplayRecord,
} from '@memberjunction/display-core';
import { EntitySchemaAdapter } from '../schema/entity-schema.adapter.js';
import { MapSQLTypeToDataFieldType, ToDisplayRecord } from '../schema/sql-type-mapping.util.js';
import type { CardsViewConfigSpec } from '../types/view-config-schemas.js';
import type { CardDisplayField, CardFieldType, CardTemplate, ViewingRecord } from '../types/view-metadata.types.js';

/** Grouped card section returned by {@link CardTemplateEngine.GroupCardsByField}. */
export interface CardRecordGroup {
  Key: string;
  Label: string;
  Records: ViewingRecord[];
}

/** Fallback sort sequence for fields that omit an explicit `Sequence` value. */
const FALLBACK_FIELD_SEQUENCE = 9999; // Ordering sentinel: pushes unsequenced fields to the end

function fromDisplayCardTemplate(template: DisplayCardTemplate): CardTemplate {
  return {
    titleFields: [...template.TitleFields],
    subtitleField: template.SubtitleField,
    descriptionField: template.DescriptionField,
    displayFields: template.DisplayFields.map(
      (df: DisplayCardDisplayField): CardDisplayField => ({
        name: df.Name,
        type: df.Type,
        label: df.Label,
      }),
    ),
    thumbnailFields: [...template.ThumbnailFields],
    badgeField: template.BadgeField,
  };
}

function toDisplayCardTemplate(template: CardTemplate): DisplayCardTemplate {
  return {
    TitleFields: [...template.titleFields],
    SubtitleField: template.subtitleField,
    DescriptionField: template.descriptionField,
    DisplayFields: template.displayFields.map(
      (df): DisplayCardDisplayField => ({
        Name: df.name,
        Type: df.type,
        Label: df.label,
      }),
    ),
    ThumbnailFields: [...template.thumbnailFields],
    BadgeField: template.badgeField,
  };
}

function resolveFieldDataType(field: EntityFieldInfo): DataFieldType {
  if (field.TSType === 'boolean' || field.Type?.toLowerCase() === 'bit') return 'boolean';
  if (field.TSType === 'number') return 'number';
  if (field.TSType === 'Date' || field.Type?.toLowerCase().includes('date')) return 'date';
  return MapSQLTypeToDataFieldType(field.Type, field.Name, field.ExtendedType);
}

/**
 * MJ viewing-core delegating facade over `@memberjunction/display-core`'s `CardTemplateEngine`
 * for `EntityInfo` card template generation, role overrides, presentation attributes, and grouping.
 */
export class CardTemplateEngine {
  /**
   * Auto-generates a {@link CardTemplate} from an entity's field metadata.
   */
  public static GenerateTemplate(entity: EntityInfo | null | undefined): CardTemplate | null {
    const fields = entity?.Fields;
    if (!entity || !fields || fields.length === 0) return null;

    const schema = EntitySchemaAdapter.FromEntity(entity);
    const displayTemplate = DisplayCardTemplateEngine.GenerateTemplate(schema);
    if (!displayTemplate) return null;

    const template = fromDisplayCardTemplate(displayTemplate);
    const nameFields = fields
      .filter((f) => f.IsNameField)
      .sort((a, b) => (a.Sequence ?? FALLBACK_FIELD_SEQUENCE) - (b.Sequence ?? FALLBACK_FIELD_SEQUENCE));
    if (nameFields.length > 1) {
      template.titleFields = nameFields.map((f) => f.Name);
    }
    return template;
  }

  /**
   * Computes a two-character avatar initials string from a display title.
   */
  public static GetInitials(title: string | null | undefined): string {
    return DisplayCardTemplateEngine.GetInitials(title);
  }

  /**
   * Deterministically maps a primary-key string to a `--mj-*` semantic color token.
   */
  public static ComputeRecordColor(pkString: string | null | undefined): string {
    return DisplayCardTemplateEngine.ComputeRecordColor(pkString);
  }

  /**
   * Joins all `template.titleFields` values on `record` with spaces.
   */
  public static GetCombinedTitle(
    record: ViewingRecord,
    template: CardTemplate | null | undefined,
    resolveFieldValue?: (rec: ViewingRecord, fieldName: string) => string,
  ): string {
    if (!template?.titleFields?.length) return '';
    const displayRecord: DisplayRecord = resolveFieldValue
      ? Object.fromEntries(template.titleFields.map((f) => [f, resolveFieldValue(record, f)]))
      : ToDisplayRecord(record as Record<string, unknown>);
    return DisplayCardTemplateEngine.GetCombinedTitle(displayRecord, toDisplayCardTemplate(template));
  }

  /**
   * Applies explicit field-role overrides from {@link CardsViewConfigSpec} onto an auto-generated
   * {@link CardTemplate}, respecting entity field types for display/footer fields.
   */
  public static ApplyRoleConfig(
    entity: EntityInfo | null | undefined,
    baseTemplate: CardTemplate | null,
    config: CardsViewConfigSpec | null | undefined,
  ): CardTemplate | null {
    const resolved = baseTemplate ?? this.GenerateTemplate(entity);
    if (!resolved) return null;
    if (!config) return resolved;

    const schema = entity ? EntitySchemaAdapter.FromEntity(entity) : null;
    const updated = DisplayCardTemplateEngine.ApplyRoleConfig(
      schema,
      toDisplayCardTemplate(resolved),
      config,
    );
    return updated ? fromDisplayCardTemplate(updated) : null;
  }

  /**
   * Groups records into labeled sections by `groupByField` for sectioned Cards galleries.
   */
  public static GroupCardsByField(
    records: readonly ViewingRecord[],
    groupByField: string | null | undefined,
    blankLabel: string = 'Unassigned',
  ): CardRecordGroup[] {
    const originByDisplay = new Map<DisplayRecord, ViewingRecord>();
    const displayRecords = records.map((rec) => {
      const display = ToDisplayRecord(rec as Record<string, unknown>);
      originByDisplay.set(display, rec);
      return display;
    });
    return DisplayCardTemplateEngine.GroupCardsByField(displayRecords, groupByField, blankLabel).map((group) => ({
      Key: group.Key,
      Label: group.Label,
      Records: group.Records.map((d) => originByDisplay.get(d) ?? (d as ViewingRecord)),
    }));
  }

  /**
   * Maps an `EntityFieldInfo` to a {@link CardFieldType}.
   */
  public static GetCardFieldType(field: EntityFieldInfo): CardFieldType {
    return DisplayCardTemplateEngine.GetCardFieldType({
      Name: field.Name,
      DisplayName: field.DisplayNameOrName,
      DataType: resolveFieldDataType(field),
    });
  }
}
