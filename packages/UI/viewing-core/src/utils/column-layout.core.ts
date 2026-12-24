import type { EntityFieldInfo, EntityInfo, UserInfo } from '@memberjunction/core';

/** Minimum auto-estimated column width in pixels. */
const MIN_COLUMN_WIDTH_PX = 80; // UX: prevents headers and short values from clipping below readable width
/** Maximum auto-estimated column width in pixels. */
const MAX_COLUMN_WIDTH_PX = 350; // UX: caps wide text columns so multi-column tables fit without horizontal sprawl
/** Default fallback column count when an entity declares zero `DefaultInView` fields. */
const DEFAULT_FALLBACK_COLUMN_COUNT = 10; // UX: bounds initial auto-generated table columns when DefaultInView is empty
/** Maximum text field length included in default fallback columns unless unlimited (`Length < 0`). */
const DEFAULT_FALLBACK_MAX_TEXT_LENGTH = 500; // UX: keeps long memo columns out of default fallback column lists
/** Approximate character width in pixels for grid header width calculation. */
const HEADER_CHAR_WIDTH_PX = 7.5; // UX typography: average glyph advance for 13px sans-serif header font
/** Pixel reserve for header sort icon and cell padding. */
const HEADER_CHROME_PADDING_PX = 40; // UX chrome: 24px sort indicator + 16px horizontal cell padding

/**
 * Pure L0 layout utilities for entity grid columns: default field selection,
 * importance ordering, width estimation, header tooltips, and FLS-safe sort filtering.
 */
export class ColumnLayoutCore {
  /**
   * Returns `true` if `field` should be displayed in an entity's default view layout.
   */
  public static ShouldShowField(field: EntityFieldInfo): boolean {
    if (field.Name.startsWith('__mj_')) return false;
    if (field.IsPrimaryKey && field.SQLFullType?.toLowerCase() === 'uniqueidentifier') {
      return false;
    }
    return field.DefaultInView === true;
  }

  /**
   * Fallback column list when an entity has no `DefaultInView` fields configured.
   */
  public static GetDefaultFieldsFallback(entity: EntityInfo): EntityFieldInfo[] {
    return entity.Fields
      .filter(
        (f) =>
          !f.Name.startsWith('__mj_') &&
          !(f.IsPrimaryKey && f.SQLFullType?.toLowerCase() === 'uniqueidentifier') &&
          (f.Length <= DEFAULT_FALLBACK_MAX_TEXT_LENGTH || f.Length < 0)
      )
      .slice(0, DEFAULT_FALLBACK_COLUMN_COUNT);
  }

  /**
   * Returns fields sorted by importance for initial column ordering.
   */
  public static SortFieldsByImportance(fields: readonly EntityFieldInfo[]): EntityFieldInfo[] {
    return [...fields].sort((a, b) => this.GetFieldPriority(a) - this.GetFieldPriority(b));
  }

  /**
   * Importance rank used by {@link SortFieldsByImportance} (lower ranks appear earlier).
   */
  public static GetFieldPriority(field: EntityFieldInfo): number {
    const nameLower = field.Name.toLowerCase();

    if (field.IsNameField) return 0;
    if (nameLower === 'name' || nameLower === 'title') return 1;
    if (nameLower === 'status') return 2;
    if (nameLower === 'type' || nameLower === 'category') return 3;
    if (nameLower.endsWith('name') && !nameLower.endsWith('typename')) return 4;
    if (nameLower.includes('description')) return 5;
    if (field.TSType === 'Date') return 50;
    if (field.RelatedEntityID) return 60;
    if (field.TSType === 'number') return 70;
    if (field.TSType === 'boolean') return 80;
    if (field.Length > DEFAULT_FALLBACK_MAX_TEXT_LENGTH || field.Length < 0) return 90;
    if (field.Name.startsWith('__mj_')) return 100;
    return 40;
  }

  /**
   * Estimates an appropriate pixel column width from `DefaultColumnWidth`, header text, and data type.
   */
  public static EstimateColumnWidth(field: EntityFieldInfo): number {
    if (field.DefaultColumnWidth && field.DefaultColumnWidth > 0) {
      return field.DefaultColumnWidth;
    }

    const headerText = field.DisplayName || field.Name;
    const headerWidth = Math.ceil(headerText.length * HEADER_CHAR_WIDTH_PX + HEADER_CHROME_PADDING_PX);
    const dataWidth = this.estimateDataWidth(field);
    const estimated = Math.max(headerWidth, dataWidth);
    return Math.max(Math.min(estimated, MAX_COLUMN_WIDTH_PX), MIN_COLUMN_WIDTH_PX);
  }

  /**
   * Filters saved column/sort items to those referencing fields that still exist on `entity`.
   * Deliberately preserves FLS-denied columns so user column preferences survive temporary denial.
   */
  public static FilterToExistingFields<T>(
    items: readonly T[],
    entity: EntityInfo | null | undefined,
    nameOf: (item: T) => string
  ): T[] {
    if (!entity) {
      return [...items];
    }
    return items.filter((item) => entity.Fields.some((f) => f.Name === nameOf(item)));
  }

  /**
   * Filters saved sort settings to existing fields that `user` is permitted to read under FLS.
   */
  public static FilterToSortableFields<T>(
    items: readonly T[],
    entity: EntityInfo | null | undefined,
    user: UserInfo | null | undefined,
    nameOf: (item: T) => string
  ): T[] {
    const denied = entity && user ? entity.GetEffectiveDeniedReadFields(user) : new Set<string>();
    return this.FilterToExistingFields(items, entity, nameOf).filter(
      (item) => !denied.has((nameOf(item) ?? '').trim().toLowerCase())
    );
  }

  /**
   * Builds a multi-line tooltip describing the column's internal name, description, and SQL type.
   */
  public static BuildHeaderTooltip(field: EntityFieldInfo): string {
    const parts: string[] = [];
    if (field.DisplayName && field.DisplayName !== field.Name) {
      parts.push(`Field: ${field.Name}`);
    }
    if (field.Description) {
      parts.push(field.Description);
    }
    const typeInfo = field.Type + (field.Length && field.Length > 0 ? `(${field.Length})` : '');
    parts.push(`Type: ${typeInfo}`);
    return parts.join('\n');
  }

  private static estimateDataWidth(field: EntityFieldInfo): number {
    const fieldNameLower = field.Name.toLowerCase();
    const tsType = field.TSType;

    if (tsType === 'boolean') return 90;
    if (tsType === 'Date') return 130;

    if (tsType === 'number') {
      if (fieldNameLower.includes('year') || fieldNameLower.includes('age')) return 80;
      if (
        fieldNameLower.includes('amount') ||
        fieldNameLower.includes('price') ||
        fieldNameLower.includes('cost') ||
        fieldNameLower.includes('total')
      ) {
        return 130;
      }
      return 100;
    }

    if (fieldNameLower.endsWith('id') && field.Length <= 50) return 100;
    if (fieldNameLower.includes('email')) return 220;
    if (fieldNameLower.includes('url') || fieldNameLower.includes('website')) return 240;
    if (fieldNameLower.includes('phone') || fieldNameLower.includes('mobile') || fieldNameLower.includes('fax')) {
      return 140;
    }
    if (fieldNameLower.includes('status') || fieldNameLower.includes('type') || fieldNameLower.includes('category')) {
      return 130;
    }
    if (fieldNameLower.includes('description') || fieldNameLower.includes('notes') || fieldNameLower.includes('comments')) {
      return 260;
    }

    if (field.Length && field.Length > 0) {
      if (field.Length <= 20) return 120;
      if (field.Length <= 50) return 160;
      if (field.Length <= 150) return 210;
      return 260;
    }

    return 200;
  }
}
