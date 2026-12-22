/**
 * Pure L0 layout utilities for grid columns: default selection, importance ranking,
 * width estimation, header tooltips, and restricted-field sort filtering.
 */

import type { IDatasetSchema, IDataFieldSchema } from '../types/dataset-schema.js';

const MIN_COLUMN_WIDTH_PX = 80; // UX: prevents headers and short values from clipping
const MAX_COLUMN_WIDTH_PX = 350; // UX: caps wide text columns to prevent horizontal sprawl
const DEFAULT_FALLBACK_COLUMN_COUNT = 10; // UX: bounds initial auto-generated columns
const HEADER_CHAR_WIDTH_PX = 7.5; // UX typography: average glyph advance for 13px sans-serif header
const HEADER_CHROME_PADDING_PX = 40; // UX chrome: sort icon + horizontal cell padding

/** Pure schema-driven column layout engine. */
export class ColumnLayoutEngine {
  /** Returns true when `field` should be visible in a default grid layout. */
  public static ShouldShowField(field: IDataFieldSchema): boolean {
    if (field.Name.startsWith('__mj_')) return false;
    if (field.IsKey && field.DataType === 'uuid') return false;
    if (field.DataType === 'binary' || field.DataType === 'vector') return false;
    return field.Capabilities?.DefaultVisible !== false;
  }

  /** Returns default fallback fields when no explicit visibility hints exist. */
  public static GetDefaultFieldsFallback(schema: IDatasetSchema): IDataFieldSchema[] {
    return schema.Fields
      .filter((f) => !f.Name.startsWith('__mj_') && !(f.IsKey && f.DataType === 'uuid') && f.DataType !== 'binary' && f.DataType !== 'vector')
      .slice(0, DEFAULT_FALLBACK_COLUMN_COUNT);
  }

  /** Sorts fields by display importance (lower priority rank appears earlier). */
  public static SortFieldsByImportance(fields: readonly IDataFieldSchema[]): IDataFieldSchema[] {
    return [...fields].sort((a, b) => this.GetFieldPriority(a) - this.GetFieldPriority(b));
  }

  /** Importance rank for initial column ordering. */
  public static GetFieldPriority(field: IDataFieldSchema): number {
    const lower = field.Name.toLowerCase();
    if (field.SemanticRole === 'title') return 0;
    if (lower === 'name' || lower === 'title') return 1;
    if (field.SemanticRole === 'status' || lower === 'status') return 2;
    if (field.SemanticRole === 'category' || lower === 'type' || lower === 'category') return 3;
    if (lower.endsWith('name') && !lower.endsWith('typename')) return 4;
    if (field.SemanticRole === 'description' || lower.includes('description')) return 5;
    if (field.DataType === 'date' || field.DataType === 'datetime') return 50;
    if (field.SemanticRole === 'assignee' || field.SemanticRole === 'parent-key') return 60;
    if (field.DataType === 'number') return 70;
    if (field.DataType === 'boolean') return 80;
    if (field.Name.startsWith('__mj_')) return 100;
    return 40;
  }

  /** Estimates an appropriate pixel column width for `field`. */
  public static EstimateColumnWidth(field: IDataFieldSchema): number {
    if (field.Capabilities?.DefaultColumnWidth && field.Capabilities.DefaultColumnWidth > 0) {
      return field.Capabilities.DefaultColumnWidth;
    }
    const headerText = field.DisplayName || field.Name;
    const headerWidth = Math.ceil(headerText.length * HEADER_CHAR_WIDTH_PX + HEADER_CHROME_PADDING_PX);
    const dataWidth = this.estimateDataWidth(field);
    return Math.max(Math.min(Math.max(headerWidth, dataWidth), MAX_COLUMN_WIDTH_PX), MIN_COLUMN_WIDTH_PX);
  }

  /** Filters saved items to fields present on `schema`. */
  public static FilterToExistingFields<T>(
    items: readonly T[],
    schema: IDatasetSchema | null | undefined,
    nameOf: (item: T) => string,
  ): T[] {
    if (!schema) return [...items];
    const known = new Set(schema.Fields.map((f) => f.Name));
    return items.filter((item) => known.has(nameOf(item)));
  }

  /** Filters saved sort items to existing fields not listed in `deniedFields`. */
  public static FilterToSortableFields<T>(
    items: readonly T[],
    schema: IDatasetSchema | null | undefined,
    deniedFields: ReadonlySet<string> | null | undefined,
    nameOf: (item: T) => string,
  ): T[] {
    const denied = new Set(Array.from(deniedFields ?? []).map((f) => f.trim().toLowerCase()));
    return this.FilterToExistingFields(items, schema, nameOf).filter(
      (item) => !denied.has(nameOf(item).trim().toLowerCase()),
    );
  }

  /** Builds a multi-line tooltip describing a column's name, description, and type. */
  public static BuildHeaderTooltip(field: IDataFieldSchema): string {
    const parts: string[] = [];
    if (field.DisplayName && field.DisplayName !== field.Name) {
      parts.push(`Field: ${field.Name}`);
    }
    if (field.Description) {
      parts.push(field.Description);
    }
    parts.push(`Type: ${field.DataType}`);
    return parts.join('\n');
  }

  private static estimateDataWidth(field: IDataFieldSchema): number {
    const lower = field.Name.toLowerCase();
    if (field.DataType === 'boolean') return 90;
    if (field.DataType === 'date' || field.DataType === 'datetime') return 130;
    if (field.DataType === 'number') {
      if (lower.includes('year') || lower.includes('age')) return 80;
      if (field.SemanticRole === 'currency' || lower.includes('amount') || lower.includes('price') || lower.includes('total')) return 130;
      return 100;
    }
    if (lower.includes('email')) return 220;
    if (lower.includes('url') || lower.includes('website')) return 240;
    if (lower.includes('phone') || lower.includes('mobile')) return 140;
    if (field.SemanticRole === 'status' || field.SemanticRole === 'category') return 130;
    if (field.SemanticRole === 'description') return 260;
    return 180;
  }
}
