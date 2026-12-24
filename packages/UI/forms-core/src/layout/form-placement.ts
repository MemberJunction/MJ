import type { FieldValidationError } from '../types/field-descriptor.js';
import type { FormPanelSlot } from '../types/declarative-contribution.js';
import type {
  FormChromeLayoutMode,
  FormSectionSchema,
  FormWhenEmptyMode,
} from '../types/form-schema.js';

/**
 * Pure L0 layout, slot-order, panel-hide, validation-merge, and chrome helpers.
 * Zero MJ runtime or framework dependencies.
 */

const SLOT_ORDER_BANDS: Record<FormPanelSlot, number> = {
  'header': -3_000_000,
  'top-area': -2_000_000,
  'before-fields': -1_000_000,
  'after-fields': 1_000_000,
  'after-related': 2_000_000,
  'after-everything': 3_000_000,
};

/** Computes deterministic CSS flex order for a slot-mounted panel; higher sortKey renders earlier. */
export function SlotDisplayOrder(slot: FormPanelSlot, sortKey = 0): number {
  return (SLOT_ORDER_BANDS[slot] ?? SLOT_ORDER_BANDS['after-everything']) - sortKey;
}

/** Slots anchored between document sections rather than pinned at form boundaries. */
export const ANCHORED_SLOTS: ReadonlySet<FormPanelSlot> = new Set<FormPanelSlot>([
  'before-fields',
  'after-fields',
  'after-related',
]);

export interface FormValidationResult {
  Success: boolean;
  Errors: FieldValidationError[];
}

/**
 * Folds mounted contribution/panel validation results into the base record validation.
 * Base field errors stay first so field-level messages retain deterministic ordering.
 */
export function MergeFieldValidationResults(
  base: FormValidationResult,
  panels: readonly FormValidationResult[],
): FormValidationResult {
  if (panels.length === 0) return base;
  return {
    Success: base.Success && panels.every((p) => p.Success),
    Errors: [...base.Errors, ...panels.flatMap((p) => p.Errors)],
  };
}

/** Filters items whose resolved hide key is in the hidden key set, preserving reference when empty. */
export function FilterHiddenByKey<T>(
  items: readonly T[],
  hiddenKeys: readonly string[],
  getKey: (item: T) => string | null,
): readonly T[] {
  if (hiddenKeys.length === 0) return items;
  const hiddenSet = new Set(hiddenKeys);
  return items.filter((item) => {
    const key = getKey(item);
    return key === null || !hiddenSet.has(key);
  });
}

export interface SectionIndicatorSummary {
  SectionKey: string;
  DirtyCount: number;
  ErrorCount: number;
  WarningCount: number;
  RequiredEmptyCount: number;
  TotalFieldCount: number;
  FilledFieldCount: number;
}

export interface SectionIndicatorInput {
  SectionKey: string;
  FieldNames: readonly string[];
  DirtyFieldNames: ReadonlySet<string>;
  RequiredEmptyFieldNames: ReadonlySet<string>;
  FilledFieldNames: ReadonlySet<string>;
  Errors: readonly FieldValidationError[];
}

/** Computes per-section dirty, error, warning, and completion indicators for section badges. */
export function ComputeSectionIndicator(input: SectionIndicatorInput): SectionIndicatorSummary {
  const fieldSet = new Set(input.FieldNames);
  let dirtyCount = 0;
  let requiredEmptyCount = 0;
  let filledFieldCount = 0;
  for (const name of input.FieldNames) {
    if (input.DirtyFieldNames.has(name)) dirtyCount++;
    if (input.RequiredEmptyFieldNames.has(name)) requiredEmptyCount++;
    if (input.FilledFieldNames.has(name)) filledFieldCount++;
  }
  let errorCount = 0;
  let warningCount = 0;
  for (const err of input.Errors) {
    if (!fieldSet.has(err.Source)) continue;
    if (err.Type === 'Warning') {
      warningCount++;
    } else {
      errorCount++;
    }
  }
  return {
    SectionKey: input.SectionKey,
    DirtyCount: dirtyCount,
    ErrorCount: errorCount,
    WarningCount: warningCount,
    RequiredEmptyCount: requiredEmptyCount,
    TotalFieldCount: input.FieldNames.length,
    FilledFieldCount: filledFieldCount,
  };
}

const DEFAULT_LEFT_NAV_SECTION_THRESHOLD = 5; // Forms with 5+ total sections benefit from left-nav rail chrome

/**
 * Resolves effective form chrome layout (`accordion` vs `left-nav`) from explicit preference,
 * viewport constraint, and total section count.
 */
export function ResolveChromeLayoutMode(options: {
  PreferredMode?: FormChromeLayoutMode | 'auto';
  SectionCount: number;
  IsNarrowViewport?: boolean;
  LeftNavThreshold?: number;
}): FormChromeLayoutMode {
  if (options.IsNarrowViewport) {
    return 'accordion';
  }
  if (options.PreferredMode === 'accordion' || options.PreferredMode === 'left-nav') {
    return options.PreferredMode;
  }
  const threshold = options.LeftNavThreshold ?? DEFAULT_LEFT_NAV_SECTION_THRESHOLD;
  return options.SectionCount >= threshold ? 'left-nav' : 'accordion';
}

export type EmptySectionPlacement = 'visible' | 'more' | 'hidden';

/** Classifies a section with known count according to its `whenEmpty` policy. */
export function ClassifySectionByCount(
  count: number | undefined,
  whenEmpty: FormWhenEmptyMode,
): EmptySectionPlacement {
  if (count === undefined || count > 0) {
    return 'visible';
  }
  if (whenEmpty === 'hide') return 'hidden';
  if (whenEmpty === 'more') return 'more';
  return 'visible';
}

/**
 * Filters sections by a search query matching section title, field display name,
 * field name, or field description. Returns sections with matching fields preserved.
 */
export function FilterSectionsBySearch(
  sections: readonly FormSectionSchema[],
  query: string,
): FormSectionSchema[] {
  const trimmed = query.trim().toLowerCase();
  if (trimmed.length === 0) {
    return [...sections];
  }
  const results: FormSectionSchema[] = [];
  for (const section of sections) {
    const sectionMatches =
      section.Name.toLowerCase().includes(trimmed) ||
      (section.Description?.toLowerCase().includes(trimmed) ?? false);
    if (sectionMatches) {
      results.push(section);
      continue;
    }
    const matchingFields = section.Fields.filter(
      (f) =>
        f.DisplayName.toLowerCase().includes(trimmed) ||
        f.Name.toLowerCase().includes(trimmed) ||
        (f.Description?.toLowerCase().includes(trimmed) ?? false),
    );
    if (matchingFields.length > 0) {
      results.push({
        ...section,
        Fields: matchingFields,
      });
    }
  }
  return results;
}

/** Sorts form sections deterministically by Order, then Name. */
export function SortFormSections(sections: readonly FormSectionSchema[]): FormSectionSchema[] {
  return [...sections].sort((a, b) => {
    if (a.Order !== b.Order) return a.Order - b.Order;
    return a.Name.localeCompare(b.Name);
  });
}

/** Normalizes an arbitrary section or category name into a stable camelCase key. */
export function ToFormSectionKey(label: string): string {
  const cleaned = label
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim();
  if (cleaned.length === 0) return 'details';
  const parts = cleaned.split(/\s+/);
  return parts
    .map((part, idx) =>
      idx === 0
        ? part.toLowerCase()
        : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join('');
}
