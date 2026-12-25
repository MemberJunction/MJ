/**
 * Pure L0 layout utilities for grid columns: default selection, importance ranking,
 * width estimation, header tooltips, and restricted-field sort filtering.
 */

import type { IDatasetSchema, IDataFieldSchema } from '../types/dataset-schema.js';

const MIN_COLUMN_WIDTH_PX = 80; // UX: prevents headers and short values from clipping
const MAX_COLUMN_WIDTH_PX = 350; // UX: caps wide text columns to prevent horizontal sprawl
const DEFAULT_FALLBACK_COLUMN_COUNT = 10; // UX: bounds initial auto-generated columns
const MIN_DEFAULT_VISIBLE_COLUMNS = 3; // UX: triggers sparse-metadata promotion when fewer than 3 fields have DefaultVisible
const SPARSE_PROMOTION_TARGET_COLUMNS = 7; // UX: promotes up to 7 readable columns for entities with sparse DefaultInView metadata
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

  /**
   * Resolves default visible grid columns from a field list, automatically promoting
   * `title` (`IsNameField`), virtual FK display-value siblings (e.g. `Person`, `Organization`),
   * and top-sequence non-PK, non-GUID-FK, non-`__mj_*` fields up to `targetColumns` when an
   * entity has sparse `DefaultVisible` (`DefaultInView`) metadata (`< minColumns`).
   */
  public static ResolveDefaultVisibleFields(
    fields: readonly IDataFieldSchema[],
    minColumns: number = MIN_DEFAULT_VISIBLE_COLUMNS,
    targetColumns: number = SPARSE_PROMOTION_TARGET_COLUMNS,
  ): IDataFieldSchema[] {
    const eligible = fields.filter(
      (f) =>
        !f.Name.startsWith('__mj_') &&
        !(f.IsKey && f.DataType === 'uuid') &&
        f.DataType !== 'binary' &&
        f.DataType !== 'vector',
    );
    const explicit = eligible.filter((f) => f.Capabilities?.DefaultVisible !== false);
    if (explicit.length >= minColumns || eligible.length <= explicit.length) {
      return explicit;
    }

    const fkDisplaySiblingNames = new Set<string>();
    for (const f of fields) {
      if (f.DisplayValueField) {
        fkDisplaySiblingNames.add(f.DisplayValueField.toLowerCase());
      }
    }

    const isRawGuidFk = (f: IDataFieldSchema): boolean => {
      if (f.DataType !== 'uuid') return false;
      const lower = f.Name.toLowerCase();
      return Boolean(f.IsKey || f.IsLinkable || f.DisplayValueField || lower === 'id' || lower.endsWith('id'));
    };

    const chosen: IDataFieldSchema[] = [];
    const seen = new Set<string>();
    const pushIfNew = (f: IDataFieldSchema): void => {
      const key = f.Name.toLowerCase();
      if (seen.has(key) || chosen.length >= targetColumns) return;
      seen.add(key);
      chosen.push(f);
    };

    // 1. Title / Name field first (e.g. MemberNumber)
    for (const f of eligible) {
      if (f.SemanticRole === 'title') {
        pushIfNew(f);
      }
    }

    // 2. Virtual FK display siblings (e.g. Person, Organization)
    const virtualSiblings = eligible
      .filter((f) => fkDisplaySiblingNames.has(f.Name.toLowerCase()) && !isRawGuidFk(f))
      .sort((a, b) => (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER));
    for (const f of virtualSiblings) {
      pushIfNew(f);
    }

    // 3. Remaining non-PK, non-GUID-FK scalar fields by Sequence (preserving metadata order)
    const remaining = eligible
      .filter((f) => !seen.has(f.Name.toLowerCase()) && !f.IsKey && !isRawGuidFk(f))
      .sort((a, b) => {
        const aExplicit = a.Capabilities?.DefaultVisible !== false ? 0 : 1;
        const bExplicit = b.Capabilities?.DefaultVisible !== false ? 0 : 1;
        if (aExplicit !== bExplicit) return aExplicit - bExplicit;
        const seqDiff = (a.Sequence ?? Number.MAX_SAFE_INTEGER) - (b.Sequence ?? Number.MAX_SAFE_INTEGER);
        if (seqDiff !== 0) return seqDiff;
        return this.GetFieldPriority(a) - this.GetFieldPriority(b);
      });
    for (const f of remaining) {
      pushIfNew(f);
    }

    // 4. Always keep any explicitly DefaultVisible fields even if targetColumns was already hit
    for (const f of explicit) {
      const key = f.Name.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        chosen.push(f);
      }
    }

    return chosen;
  }

  /** Sorts fields by display importance (lower priority rank appears earlier). */
  public static SortFieldsByImportance(fields: readonly IDataFieldSchema[]): IDataFieldSchema[] {
    return [...fields].sort((a, b) => this.GetFieldPriority(a) - this.GetFieldPriority(b));
  }

  /** Importance rank for initial column ordering. */
  public static GetFieldPriority(field: IDataFieldSchema): number {
    if (field.Name.startsWith('__mj_')) return 100;
    if (field.SemanticRole === 'title') return 0;

    const lower = field.Name.toLowerCase();
    const semanticPriority = this.resolveSemanticPriority(field, lower);
    if (semanticPriority !== null) return semanticPriority;

    if (field.DataType === 'date' || field.DataType === 'datetime') return 50;
    if (field.SemanticRole === 'assignee' || field.SemanticRole === 'parent-key') return 60;
    if (field.DataType === 'number') return 70;
    if (field.DataType === 'boolean') return 80;
    return 40;
  }

  private static resolveSemanticPriority(field: IDataFieldSchema, lower: string): number | null {
    if (lower === 'name' || lower === 'title') return 1;
    if (field.SemanticRole === 'category' || lower === 'type' || lower === 'category' || lower.endsWith('type')) return 3;
    if (
      (lower.endsWith('name') && !lower.endsWith('typename')) ||
      (lower.includes('organization') && !field.IsLinkable && !lower.endsWith('id'))
    ) {
      return 4;
    }
    if (lower.includes('jobtitle') || lower.includes('job_title')) return 5;
    if (field.SemanticRole === 'description' || lower.includes('description')) return 10;

    const contactPriority = this.resolveContactPriority(lower);
    if (contactPriority !== null) return contactPriority;

    if (field.SemanticRole === 'status' || lower === 'status') return 45;
    return null;
  }

  private static resolveContactPriority(lower: string): number | null {
    if (lower.includes('email') && !lower.includes('domain')) return 20;
    if (lower.includes('website') || lower === 'url') return 21;
    if (
      lower.includes('phone') ||
      lower === 'tel' ||
      lower === 'telephone' ||
      lower.endsWith('_tel') ||
      lower.endsWith('telephone')
    ) {
      return 22;
    }
    return null;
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
