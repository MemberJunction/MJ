/**
 * Filter Builder UI types.
 *
 * The filter *payload* shapes — `FilterOperator`, `FilterLogic`, `FilterDescriptor`,
 * `CompositeFilterDescriptor` and their type guards — are owned by
 * `@memberjunction/core` (`generic/filters/filter.types.ts`) and are the format
 * `UserView.FilterState` persists. Import them from there, not from here: this file
 * declares only the types the builder's UI needs on top of that payload.
 */

import type {
  CompositeFilterDescriptor,
  FilterDescriptor,
  FilterOperator,
  ListFilterDescriptor,
  RelatedFilterDescriptor,
  RelatedFilterQuantifier,
  RelatedFilterReference,
} from '@memberjunction/core';

/**
 * Field types supported by the filter builder
 */
export type FilterFieldType = 'string' | 'number' | 'boolean' | 'date' | 'lookup';

/**
 * Metadata about a field that can be filtered
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilterFieldInfo {
  /** The field name (must match entity field name) */
  name: string;
  /** Display name shown in the UI */
  displayName: string;
  /** The data type of the field */
  type: FilterFieldType;
  /** Optional description shown as helper text in the field picker */
  description?: string;
  /** Optional underlying SQL or technical type badge shown in the field picker */
  sqlType?: string;
  /** For lookup fields, the entity name to look up records from */
  lookupEntityName?: string;
  /** For fields with a fixed set of values, the available options */
  valueList?: FilterValueOption[];
}

/**
 * A record that can contribute fields to a multi-entity filter.
 * When `sources` is passed to the builder, JSON field names are always `key.name`
 * (e.g. `BillToOrganization.Type`).
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilterSource {
  /** Stable JSON prefix. No dots. */
  key: string;
  /** Staff-facing label (Bill-to organization). */
  label: string;
  /** Optional MJ entity name, for callers that load fields from metadata. */
  entityName?: string;
  /** Bare field names (not prefixed). */
  fields: FilterFieldInfo[];
}

/**
 * Metadata describing a related entity relationship that can be authored as a
 * `RelatedFilterDescriptor` in `<mj-filter-builder>`.
 */
export interface FilterRelatedOption {
  /** Stable option key (e.g. `reverse:MJ: User Roles:UserID`) */
  Key: string;
  /** Human-readable relationship label shown in the picker */
  Label: string;
  /** Optional helper description */
  Description?: string;
  /** Portable relationship reference persisted into `RelatedFilterDescriptor.related` */
  Reference: RelatedFilterReference;
  /** Filterable fields on the target related entity (may be populated lazily via {@link ResolveFields}) */
  Fields: FilterFieldInfo[];
  /** Optional nested related options for multi-hop authoring (may be populated lazily via {@link ResolveRelatedOptions}) */
  RelatedOptions?: FilterRelatedOption[];
  /** Optional entity-scoped list options for the target related entity */
  ListOptions?: FilterListOption[];
  /** Optional lazy resolver for {@link Fields}, invoked once on first access when `Fields` is empty */
  ResolveFields?: () => FilterFieldInfo[];
  /** Optional lazy resolver for {@link RelatedOptions}, invoked once on first access when `RelatedOptions` is undefined */
  ResolveRelatedOptions?: () => FilterRelatedOption[];
}

/**
 * Metadata describing an entity-scoped `MJ: Lists` record that can be authored as a
 * `ListFilterDescriptor` in `<mj-filter-builder>`.
 */
export interface FilterListOption {
  /** UUID of the `MJ: Lists` record */
  ListID: string;
  /** Human-readable list name */
  Name: string;
  /** Optional list description */
  Description?: string;
}

/**
 * A value option for dropdown/select fields
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilterValueOption {
  /** The actual value stored */
  value: string | number | boolean;
  /** The display label shown to the user */
  label: string;
}

/**
 * Configuration options for the filter builder component
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface FilterBuilderConfig {
  /** Allow nested AND/OR groups (default: true) */
  allowGroups: boolean;
  /** Maximum nesting depth for groups (default: 3) */
  maxDepth: number;
  /** Show the Clear All button (default: true) */
  showClearButton: boolean;
  /** Show the Apply button (default: false) */
  showApplyButton: boolean;
  /** Emit filterChange on every change (default: true). If false, only emits on Apply */
  applyOnChange: boolean;
  /** Show quick filter chips at the top (default: false) */
  showQuickFilters?: boolean;
  /** Predefined quick filters to show */
  quickFilters?: QuickFilterDefinition[];
  /** Show the generated filter summary at the bottom (default: false) */
  showSummary?: boolean;
  /** Show the "Add Group" button (default: true) */
  showAddGroup?: boolean;
  /** Placeholder text for empty state (default: "No filters applied") */
  emptyMessage?: string;
}

/**
 * A predefined quick filter that users can apply with one click
 */
export interface QuickFilterDefinition {
  /** Unique identifier for the quick filter */
  id: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Display label */
  label: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Optional icon class (Font Awesome) */
  icon?: string;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** The filter to apply when clicked */
  filter: CompositeFilterDescriptor;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Event emitted when the filter changes
 */
export interface FilterChangeEvent {
  /** The current filter state */
  filter: CompositeFilterDescriptor;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
  /** Whether the filter is valid (all required values filled) */
  isValid: boolean;  // case-violation-ok-legacy-back-compat: the type is named in an exported signature, so consumers build object literals against it; an interface has no runtime carrier for a stub
}

/**
 * Default empty filter state
 */
export const EMPTY_FILTER: CompositeFilterDescriptor = {
  logic: 'and',
  filters: []
};

/**
 * Create a new empty filter descriptor
 */
export function CreateEmptyFilter(): CompositeFilterDescriptor {
  return { logic: 'and', filters: [] };
}

/**
 * Build a stable option key for a `RelatedFilterReference`.
 */
export function RelatedOptionKey(ref: RelatedFilterReference): string {
  if (ref.kind === 'reverse') {
    return `reverse:${ref.relatedEntity}:${ref.joinField}`;
  }
  if (ref.kind === 'forward') {
    return `forward:${ref.field}:${ref.relatedEntity}`;
  }
  return `polymorphic:${ref.relatedEntity}:${ref.recordIdField}`;
}

/**
 * Resolve `Fields` for a {@link FilterRelatedOption}, invoking and memoizing `ResolveFields` on first access.
 */
export function ResolveRelatedOptionFields(option: FilterRelatedOption | undefined): FilterFieldInfo[] {
  if (!option) return [];
  if (option.Fields.length === 0 && typeof option.ResolveFields === 'function') {
    option.Fields = option.ResolveFields();
  }
  return option.Fields;
}

/**
 * Resolve nested `RelatedOptions` for a {@link FilterRelatedOption}, invoking and memoizing
 * `ResolveRelatedOptions` on first access.
 */
export function ResolveNestedRelatedOptions(option: FilterRelatedOption | undefined): FilterRelatedOption[] {
  if (!option) return [];
  if (option.RelatedOptions === undefined && typeof option.ResolveRelatedOptions === 'function') {
    option.RelatedOptions = option.ResolveRelatedOptions();
  }
  return option.RelatedOptions ?? [];
}

/**
 * Create a new `RelatedFilterDescriptor` seeded with a default child rule when fields exist.
 */
export function CreateRelatedFilter(
  option: FilterRelatedOption,
  quantifier: RelatedFilterQuantifier = 'any',
): RelatedFilterDescriptor {
  const fields = ResolveRelatedOptionFields(option);
  const defaultField = fields[0];
  return {
    related: { ...option.Reference },
    quantifier,
    where: {
      logic: 'and',
      filters: defaultField ? [CreateFilterRule(defaultField.name, defaultField.type)] : [],
    },
  };
}

/**
 * Create a new `ListFilterDescriptor` targeting `listId`.
 */
export function CreateListFilter(
  listId: string,
  quantifier: RelatedFilterQuantifier = 'any',
): ListFilterDescriptor {
  return {
    list: { listId },
    quantifier,
  };
}

/**
 * Create a new filter rule with default values
 * @param field The field name to filter on
 * @param type Optional field type (defaults to 'string')
 */
export function CreateFilterRule(field: string, type: FilterFieldType = 'string'): FilterDescriptor {
  return {
    field,
    operator: GetDefaultOperator(type),
    value: GetDefaultValue(type)
  };
}

/**
 * Get the default operator for a field type
 */
export function GetDefaultOperator(type: FilterFieldType): FilterOperator {
  switch (type) {
    case 'string':
      return 'contains';
    case 'number':
      return 'eq';
    case 'boolean':
      return 'eq';
    case 'date':
      return 'gte';
    case 'lookup':
      return 'eq';
    default:
      return 'eq';
  }
}

/**
 * Get the default value for a field type
 */
export function GetDefaultValue(type: FilterFieldType): unknown {
  switch (type) {
    case 'string':
      return '';
    case 'number':
      return null;
    case 'boolean':
      return true;
    case 'date':
      return null;
    case 'lookup':
      return null;
    default:
      return null;
  }
}
