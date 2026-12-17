import {
  EntityInfo,
  IsSimpleFilter,
  ParseFilterField,
  UserInfo,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
  type FilterLogic,
  type FilterOperator,
} from '@memberjunction/core';
import type { ViewingFieldValue } from '../types/view-metadata.types.js';

/** Short ID prefix length shown when a list name cannot be resolved. */
const LIST_SHORT_ID_LENGTH = 8; // UX: compact UUID prefix fallback (#xxxxxxxx) for unresolved list names

/**
 * Portable relative-date filter value supported by runtime-compiled User Views (PR #7481).
 */
export interface RelativeDateValue {
  /** Direction relative to the current time anchor. */
  relative: 'last' | 'next'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  /** Positive integer count of units. */
  amount: number; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  /** Time unit for relative date evaluation. */
  unit: 'days'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
}

/**
 * Target relationship descriptor for a {@link RelatedFilterDescriptor} (PR #7481).
 */
export type RelatedFilterTarget =
  | {
      kind: 'reverse'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      relatedEntity: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      joinField: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      entityKeyField?: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
    }
  | {
      kind: 'forward'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      relatedEntity?: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      field: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
    }
  | {
      kind: 'polymorphic'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      relatedEntity: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      recordIdField: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
      entityIdField?: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
    };

/**
 * Discriminated union node representing a related-entity quantifier predicate (`any` / `none`).
 */
export interface RelatedFilterDescriptor {
  /** Target relationship metadata (`reverse`, `forward`, or `polymorphic`). */
  related: RelatedFilterTarget; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  /** Existential quantifier over matching related rows. */
  quantifier: 'any' | 'none'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  /** Optional nested filter applied to the related entity. */
  where?: ExtendedCompositeFilterDescriptor | FilterAstNode | null; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
}

/**
 * Discriminated union node representing an `MJ: Lists` membership predicate (`any` / `none`).
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ListFilterDescriptor {
  /** Target list reference. */
  list: {
    listId: string; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  }; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
  /** Membership quantifier (`any` = in list, `none` = not in list). */
  quantifier: 'any' | 'none'; // case-violation-ok-legacy-back-compat: PR #7481 JSON AST wire contract
}

/**
 * Any node permitted inside an extended filter AST (standard simple/composite + PR #7481 nodes).
 */
export type FilterAstNode =
  | FilterDescriptor
  | ExtendedCompositeFilterDescriptor
  | RelatedFilterDescriptor
  | ListFilterDescriptor;

/**
 * Portable composite filter group supporting both core {@link FilterDescriptor} leaves
 * and PR #7481 extended AST nodes ({@link RelatedFilterDescriptor}, {@link ListFilterDescriptor}).
 */
export interface ExtendedCompositeFilterDescriptor {
  /** Group boolean combinator (`'and' | 'or'`). */
  logic: FilterLogic; // case-violation-ok-legacy-back-compat: matches core CompositeFilterDescriptor wire contract
  /** Child filter nodes. */
  filters: FilterAstNode[]; // case-violation-ok-legacy-back-compat: matches core CompositeFilterDescriptor wire contract
}

/**
 * Visual category of a rendered filter pill.
 */
export type FilterPillKind = 'field' | 'group' | 'related' | 'list';

/**
 * Framework-agnostic pill view-model produced by {@link FilterPillAdapter}.
 */
export interface FilterPill {
  /** Deterministic identifier derived from the node's AST path. */
  Id: string;
  /** Semantic pill kind. */
  Kind: FilterPillKind;
  /** Human-readable chip label. */
  Label: string;
  /** Referenced field name (when `Kind === 'field'`). */
  Field?: string;
  /** Comparison operator (when `Kind === 'field'`). */
  Operator?: FilterOperator;
  /** Raw filter value (when `Kind === 'field'`). */
  Value?: ViewingFieldValue;
  /** Group logic (when `Kind === 'group'`). */
  Logic?: FilterLogic;
  /** Quantifier (when `Kind === 'related' | 'list'`). */
  Quantifier?: 'any' | 'none';
  /** Referenced list ID (when `Kind === 'list'`). */
  ListId?: string;
  /** Referenced related entity name (when `Kind === 'related'`). */
  RelatedEntity?: string;
  /** Index path from the root `filters` array enabling immutable pill removal. */
  Path: number[];
  /** Whether the user can dismiss this pill individually. */
  Removable: boolean;
}

/**
 * Options passed to {@link FilterPillAdapter.ToPills}.
 */
export interface FilterPillAdapterOptions {
  /** Optional entity metadata for resolving field display names and FLS read permissions. */
  EntityInfo?: EntityInfo | null;
  /** Optional acting user for field-level security (FLS) filtering. */
  User?: UserInfo | null;
  /** Explicit allowlist of readable field names (case-insensitive). When provided, fields outside this set are omitted. */
  AllowedFields?: ReadonlySet<string>;
  /** Explicit set of FLS-denied field names (case-insensitive) merged with `EntityInfo.GetDeniedReadFields(User)`. */
  DeniedFields?: ReadonlySet<string>;
  /** Optional callback resolving a list UUID to its display name; falls back to `#<shortId>`. */
  ResolveListName?: (listId: string) => string | undefined;
}

/** Type guard for PR #7481 {@link RelativeDateValue}. */
export function IsRelativeDateValue(value: ViewingFieldValue): value is RelativeDateValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<RelativeDateValue>;
  return (
    (candidate.relative === 'last' || candidate.relative === 'next') &&
    typeof candidate.amount === 'number' &&
    Number.isFinite(candidate.amount) &&
    candidate.unit === 'days'
  );
}

/** Type guard for PR #7481 {@link RelatedFilterDescriptor}. */
export function IsRelatedFilterDescriptor(node: ViewingFieldValue): node is RelatedFilterDescriptor {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return false;
  }
  const candidate = node as Partial<RelatedFilterDescriptor>;
  if (!candidate.related || typeof candidate.related !== 'object') {
    return false;
  }
  if (candidate.quantifier !== 'any' && candidate.quantifier !== 'none') {
    return false;
  }
  const rel = candidate.related as Partial<RelatedFilterTarget>;
  const hasRelatedEntity = typeof rel.relatedEntity === 'string' && rel.relatedEntity.trim().length > 0;
  if (rel.kind === 'reverse') {
    return hasRelatedEntity && 'joinField' in rel && typeof rel.joinField === 'string';
  }
  if (rel.kind === 'forward') {
    return 'field' in rel && typeof rel.field === 'string' && rel.field.trim().length > 0;
  }
  if (rel.kind === 'polymorphic') {
    return hasRelatedEntity && 'recordIdField' in rel && typeof rel.recordIdField === 'string';
  }
  return false;
}

/** Type guard for PR #7481 {@link ListFilterDescriptor}. */
export function IsListFilterDescriptor(node: ViewingFieldValue): node is ListFilterDescriptor {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return false;
  }
  const candidate = node as Partial<ListFilterDescriptor>;
  return (
    candidate.list != null &&
    typeof candidate.list === 'object' &&
    typeof candidate.list.listId === 'string' &&
    (candidate.quantifier === 'any' || candidate.quantifier === 'none')
  );
}

/** Type guard for composite filter group nodes (compatible with both core and extended ASTs). */
export function IsExtendedCompositeFilter(node: ViewingFieldValue): node is ExtendedCompositeFilterDescriptor {
  if (!node || typeof node !== 'object' || Array.isArray(node)) {
    return false;
  }
  const candidate = node as Partial<ExtendedCompositeFilterDescriptor>;
  return (
    (candidate.logic === 'and' || candidate.logic === 'or') &&
    Array.isArray(candidate.filters)
  );
}

/**
 * Returns `true` when `filter` contains any PR #7481 extended AST construct
 * (`RelatedFilterDescriptor`, `ListFilterDescriptor`, or `RelativeDateValue`) that requires
 * runtime compilation rather than legacy `GenerateWhereClauseFromFilterState` literal SQL.
 */
export function HasExtendedFilterNodes(
  filter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | FilterAstNode | null | undefined
): boolean {
  if (!filter || typeof filter !== 'object') {
    return false;
  }
  if (IsRelatedFilterDescriptor(filter) || IsListFilterDescriptor(filter)) {
    return true;
  }
  if (IsExtendedCompositeFilter(filter)) {
    return filter.filters.some((child) => HasExtendedFilterNodes(child));
  }
  if (IsSimpleFilter(filter as FilterDescriptor | CompositeFilterDescriptor)) {
    return IsRelativeDateValue((filter as FilterDescriptor).value);
  }
  return false;
}

/**
 * Walks an AST recursively and returns all unique `list.listId` values in encounter order.
 */
export function CollectListFilterIds(
  filter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | FilterAstNode | null | undefined
): string[] {
  const seen = new Set<string>();
  const ordered: string[] = [];

  const visit = (
    node: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | FilterAstNode | null | undefined
  ): void => {
    if (!node || typeof node !== 'object') {
      return;
    }
    if (IsListFilterDescriptor(node)) {
      const id = node.list.listId.trim();
      if (id.length > 0 && !seen.has(id)) {
        seen.add(id);
        ordered.push(id);
      }
      return;
    }
    if (IsRelatedFilterDescriptor(node)) {
      if (node.where) {
        visit(node.where);
      }
      return;
    }
    if (IsExtendedCompositeFilter(node)) {
      for (const child of node.filters) {
        visit(child);
      }
    }
  };

  visit(filter);
  return ordered;
}

const OPERATOR_LABELS: Record<FilterOperator, string> = {
  eq: '=',
  neq: '!=',
  gt: '>',
  gte: '>=',
  lt: '<',
  lte: '<=',
  contains: 'contains',
  doesnotcontain: 'does not contain',
  startswith: 'starts with',
  endswith: 'ends with',
  isnull: 'is empty',
  isnotnull: 'is not empty',
  isempty: 'is empty',
  isnotempty: 'is not empty',
  in: 'in',
  notin: 'not in',
  between: 'between',
};

const VALUELESS_OPERATORS = new Set<FilterOperator>([
  'isnull',
  'isnotnull',
  'isempty',
  'isnotempty',
]);

/**
 * Converts portable filter ASTs (including PR #7481 `related`, `list`, and `relative` date nodes)
 * into FLS-safe pill view-models and supports immutable pill dismissal.
 */
export class FilterPillAdapter {
  /**
   * Produces top-level pills for `filter`, omitting any nodes that reference FLS-denied fields
   * or fields outside an explicit `AllowedFields` allowlist.
   */
  public static ToPills(
    filter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | FilterAstNode | null | undefined,
    options?: FilterPillAdapterOptions
  ): FilterPill[] {
    if (!filter || typeof filter !== 'object') {
      return [];
    }

    const deniedSet = this.resolveDeniedFields(options);
    const allowedSet = this.normalizeFieldSet(options?.AllowedFields);

    if (IsExtendedCompositeFilter(filter)) {
      const pills: FilterPill[] = [];
      filter.filters.forEach((child, index) => {
        const pill = this.nodeToPill(child, [index], options, deniedSet, allowedSet);
        if (pill) {
          pills.push(pill);
        }
      });
      return pills;
    }

    const single = this.nodeToPill(filter, [0], options, deniedSet, allowedSet);
    return single ? [single] : [];
  }

  /**
   * Returns a new filter tree with the node at `path` removed, collapsing empty child groups.
   */
  public static RemovePill(
    filter: CompositeFilterDescriptor | ExtendedCompositeFilterDescriptor | null | undefined,
    path: readonly number[]
  ): ExtendedCompositeFilterDescriptor {
    if (!filter || !IsExtendedCompositeFilter(filter) || path.length === 0) {
      return { logic: 'and', filters: [] };
    }

    const removeAt = (
      group: ExtendedCompositeFilterDescriptor,
      depth: number
    ): ExtendedCompositeFilterDescriptor => {
      const targetIndex = path[depth];
      if (depth === path.length - 1) {
        return {
          logic: group.logic,
          filters: group.filters.filter((_, idx) => idx !== targetIndex),
        };
      }

      const nextFilters: FilterAstNode[] = [];
      group.filters.forEach((child, idx) => {
        if (idx !== targetIndex) {
          nextFilters.push(child);
          return;
        }
        if (IsExtendedCompositeFilter(child)) {
          const updatedChild = removeAt(child, depth + 1);
          if (updatedChild.filters.length > 0) {
            nextFilters.push(updatedChild);
          }
        } else {
          nextFilters.push(child);
        }
      });

      return {
        logic: group.logic,
        filters: nextFilters,
      };
    };

    return removeAt(filter as ExtendedCompositeFilterDescriptor, 0);
  }

  /**
   * Formats a {@link RelativeDateValue} into a concise human-readable label (e.g. `'last 30 days'`).
   */
  public static FormatRelativeDate(value: RelativeDateValue): string {
    const unitLabel = value.amount === 1 ? 'day' : value.unit;
    return `${value.relative} ${value.amount} ${unitLabel}`;
  }

  private static nodeToPill(
    node: FilterAstNode,
    path: number[],
    options: FilterPillAdapterOptions | undefined,
    deniedSet: ReadonlySet<string>,
    allowedSet: ReadonlySet<string> | null
  ): FilterPill | null {
    const id = `pill-${path.join('.')}`;

    if (IsListFilterDescriptor(node)) {
      const listId = node.list.listId.trim();
      const resolved = options?.ResolveListName?.(listId)?.trim();
      const displayName = resolved && resolved.length > 0
        ? resolved
        : `#${listId.slice(0, LIST_SHORT_ID_LENGTH)}`;
      const prefix = node.quantifier === 'none' ? 'Not in list' : 'In list';
      return {
        Id: id,
        Kind: 'list',
        Label: `${prefix}: ${displayName}`,
        Quantifier: node.quantifier,
        ListId: listId,
        Path: [...path],
        Removable: true,
      };
    }

    if (IsRelatedFilterDescriptor(node)) {
      const prefix = node.quantifier === 'none' ? 'No' : 'Has';
      const relEntity =
        node.related.relatedEntity?.trim() ||
        (node.related.kind === 'forward' ? node.related.field : 'Related');
      const whereSummary = node.where
        ? this.summarizeNestedWhere(node.where, options)
        : '';
      const label = whereSummary
        ? `${prefix} ${relEntity} (${whereSummary})`
        : `${prefix} ${relEntity}`;
      return {
        Id: id,
        Kind: 'related',
        Label: label,
        Quantifier: node.quantifier,
        RelatedEntity: relEntity,
        Path: [...path],
        Removable: true,
      };
    }

    if (IsExtendedCompositeFilter(node)) {
      const childSummaries: string[] = [];
      node.filters.forEach((child, idx) => {
        const childPill = this.nodeToPill(child, [...path, idx], options, deniedSet, allowedSet);
        if (childPill) {
          childSummaries.push(childPill.Label);
        }
      });
      if (childSummaries.length === 0) {
        return null;
      }
      const joiner = node.logic.toUpperCase();
      return {
        Id: id,
        Kind: 'group',
        Label: `(${childSummaries.join(` ${joiner} `)})`,
        Logic: node.logic,
        Path: [...path],
        Removable: true,
      };
    }

    if (IsSimpleFilter(node as FilterDescriptor | CompositeFilterDescriptor)) {
      const simple = node as FilterDescriptor;
      if (!this.isFieldPermitted(simple.field, options?.EntityInfo, deniedSet, allowedSet)) {
        return null;
      }
      return {
        Id: id,
        Kind: 'field',
        Label: this.formatSimpleLabel(simple, options?.EntityInfo),
        Field: simple.field,
        Operator: simple.operator,
        Value: simple.value,
        Path: [...path],
        Removable: true,
      };
    }

    return null;
  }

  private static summarizeNestedWhere(
    where: ExtendedCompositeFilterDescriptor | FilterAstNode,
    options: FilterPillAdapterOptions | undefined
  ): string {
    // Nested `where` targets `relatedEntity` fields rather than root `EntityInfo` fields,
    // so clear root entity metadata and root FLS sets when formatting nested summaries.
    const nestedOptions: FilterPillAdapterOptions | undefined = options
      ? { ...options, EntityInfo: undefined }
      : undefined;
    const emptyDenied = new Set<string>();
    if (IsExtendedCompositeFilter(where)) {
      const joiner = where.logic.toUpperCase();
      const parts = where.filters
        .map((child, idx) =>
          this.nodeToPill(child, [idx], nestedOptions, emptyDenied, null)?.Label
        )
        .filter((s): s is string => Boolean(s));
      return parts.join(` ${joiner} `);
    }
    const pill = this.nodeToPill(where, [0], nestedOptions, emptyDenied, null);
    return pill?.Label ?? '';
  }

  private static formatSimpleLabel(
    filter: FilterDescriptor,
    entityInfo: EntityInfo | null | undefined
  ): string {
    const parsed = ParseFilterField(filter.field);
    const matchedField = entityInfo?.Fields.find(
      (f) => f.Name.toLowerCase() === parsed.Name.toLowerCase()
    );
    const fieldLabel = matchedField
      ? matchedField.DisplayNameOrName
      : parsed.Source
        ? `${parsed.Source}.${parsed.Name}`
        : parsed.Name;

    const opLabel = OPERATOR_LABELS[filter.operator] ?? filter.operator;
    if (VALUELESS_OPERATORS.has(filter.operator)) {
      return `${fieldLabel} ${opLabel}`;
    }

    const formattedValue = this.formatFilterValue(filter.value, filter.operator);
    return `${fieldLabel} ${opLabel} ${formattedValue}`.trim();
  }

  private static formatFilterValue(value: ViewingFieldValue, operator: FilterOperator): string {
    if (IsRelativeDateValue(value)) {
      return this.FormatRelativeDate(value);
    }
    if (Array.isArray(value)) {
      if (operator === 'between' && value.length >= 2) {
        return `${String(value[0])} – ${String(value[1])}`;
      }
      return value.map((item) => (IsRelativeDateValue(item) ? this.FormatRelativeDate(item) : String(item))).join(', ');
    }
    if (value instanceof Date) {
      return value.toISOString().split('T')[0];
    }
    if (value === null || value === undefined) {
      return '';
    }
    return String(value);
  }

  private static resolveDeniedFields(options?: FilterPillAdapterOptions): ReadonlySet<string> {
    const denied = new Set<string>();
    if (options?.DeniedFields) {
      for (const f of options.DeniedFields) {
        denied.add(f.trim().toLowerCase());
      }
    }
    if (options?.EntityInfo && options?.User) {
      for (const f of options.EntityInfo.GetDeniedReadFields(options.User)) {
        denied.add(f.trim().toLowerCase());
      }
    }
    return denied;
  }

  private static normalizeFieldSet(fields?: ReadonlySet<string>): ReadonlySet<string> | null {
    if (!fields) {
      return null;
    }
    const normalized = new Set<string>();
    for (const f of fields) {
      normalized.add(f.trim().toLowerCase());
    }
    return normalized;
  }

  private static isFieldPermitted(
    rawField: string,
    entityInfo: EntityInfo | null | undefined,
    deniedSet: ReadonlySet<string>,
    allowedSet: ReadonlySet<string> | null
  ): boolean {
    const parsed = ParseFilterField(rawField);
    const normalizedName = parsed.Name.toLowerCase();
    const normalizedFull = rawField.trim().toLowerCase();

    if (deniedSet.has(normalizedName) || deniedSet.has(normalizedFull)) {
      return false;
    }

    if (allowedSet) {
      if (!allowedSet.has(normalizedName) && !allowedSet.has(normalizedFull)) {
        return false;
      }
    }

    if (entityInfo && !parsed.Source) {
      const exists = entityInfo.Fields.some((f) => f.Name.toLowerCase() === normalizedName);
      if (!exists && allowedSet) {
        return false;
      }
    }

    return true;
  }
}
