/**
 * @fileoverview Canonical L0 Filter Builder UI field-schema types, pill models, and immutable mutation helpers.
 * @module @memberjunction/filter-core
 */

import {
  FILTER_OPERATOR_LABELS,
  IsCompositeFilter,
  IsListFilter,
  IsRelatedFilter,
  IsSimpleFilter,
  type CompositeFilterDescriptor,
  type FilterDescriptor,
  type FilterLogic,
  type FilterNode,
  type FilterOperator,
  type ListFilterDescriptor,
  type RelatedFilterDescriptor,
  type RelatedFilterQuantifier,
  type RelatedFilterReference,
} from "./filter-protocol.js";
import { OperatorRequiresValue } from "./operators.js";

export type FilterFieldType = "string" | "number" | "boolean" | "date" | "lookup";

export interface FilterValueOption {
  value: string | number | boolean;
  label: string;
}

export interface FilterFieldInfo {
  name: string;
  displayName: string;
  type: FilterFieldType;
  description?: string;
  sqlType?: string;
  lookupEntityName?: string;
  valueList?: FilterValueOption[];
  /** Optional per-field operator allowlist (gates operators cleanly for generic rule schemas). */
  allowedOperators?: ReadonlyArray<FilterOperator>;
}

export interface FilterSource {
  key: string;
  label: string;
  description?: string;
  fields: FilterFieldInfo[];
  related?: FilterRelatedOption[];
}

export interface FilterRelatedOption {
  reference: RelatedFilterReference;
  label: string;
  description?: string;
  fields?: FilterFieldInfo[];
  resolveFields?: () => FilterFieldInfo[];
  nestedRelated?: FilterRelatedOption[];
  resolveNestedRelated?: () => FilterRelatedOption[];
}

export interface FilterListOption {
  listId: string;
  name: string;
  description?: string;
  itemCount?: number;
}

export interface FilterBuilderConfig {
  maxDepth: number;
  allowGroups: boolean;
  showClearButton: boolean;
  showApplyButton: boolean;
  applyOnChange: boolean;
  allowedOperators?: ReadonlyArray<FilterOperator>;
}

export interface FilterPillItem {
  Id: string;
  Kind: "field" | "group" | "related" | "list";
  Label: string;
  Path: number[];
  Removable: boolean;
}

export function CreateEmptyFilter(logic: FilterLogic = "and"): CompositeFilterDescriptor {
  return { logic, filters: [] };
}

export function CreateFilterRule(
  field: string = "",
  operator: FilterOperator = "eq",
  value: unknown = "",
): FilterDescriptor {
  return { field, operator, value };
}

export function CreateRelatedFilter(
  reference: RelatedFilterReference,
  quantifier: RelatedFilterQuantifier = "some",
): RelatedFilterDescriptor {
  return { quantifier, related: reference, where: CreateEmptyFilter("and") };
}

export function CreateListFilter(
  listId: string,
  quantifier: "in" | "none" = "in",
  listName?: string,
): ListFilterDescriptor {
  return { quantifier, list: listName ? { listId, listName } : { listId } };
}

export function CloneCompositeFilter(filter: CompositeFilterDescriptor | null | undefined): CompositeFilterDescriptor {
  if (!filter || !IsCompositeFilter(filter)) {
    return CreateEmptyFilter("and");
  }
  return JSON.parse(JSON.stringify(filter)) as CompositeFilterDescriptor;
}

export function CountFilterRules(filter: CompositeFilterDescriptor | null | undefined): number {
  if (!filter || !Array.isArray(filter.filters)) return 0;
  let total = 0;
  for (const item of filter.filters) {
    if (IsCompositeFilter(item)) {
      total += CountFilterRules(item);
    } else if (IsRelatedFilter(item)) {
      total += 1 + CountFilterRules(item.where);
    } else {
      total += 1;
    }
  }
  return total;
}

export function BuildGenericFilterPills(
  filter: CompositeFilterDescriptor | null | undefined,
  fields: ReadonlyArray<FilterFieldInfo>,
): FilterPillItem[] {
  if (!filter || !Array.isArray(filter.filters)) return [];
  const fieldMap = new Map<string, FilterFieldInfo>();
  for (const f of fields) {
    fieldMap.set(f.name, f);
  }

  const formatNode = (node: FilterNode): string => {
    if (IsSimpleFilter(node)) {
      const f = fieldMap.get(node.field);
      const label = f?.displayName || node.field;
      const op = FILTER_OPERATOR_LABELS[node.operator] || node.operator;
      if (!OperatorRequiresValue(node.operator)) {
        return `${label} ${op}`;
      }
      const valStr = Array.isArray(node.value)
        ? node.value.map(String).join(", ")
        : node.value === null || node.value === undefined
          ? ""
          : String(node.value);
      return `${label} ${op} ${valStr}`.trim();
    }
    if (IsCompositeFilter(node)) {
      const joiner = node.logic === "or" ? " OR " : " AND ";
      return `(${node.filters.map(formatNode).join(joiner)})`;
    }
    if (IsRelatedFilter(node)) {
      return `${node.quantifier === "none" ? "No" : "Has"} ${node.related.relatedEntity}`;
    }
    if (IsListFilter(node)) {
      return `${node.quantifier === "none" ? "Not in" : "In"} ${node.list.listName || node.list.listId}`;
    }
    return "";
  };

  return filter.filters.map((node, idx) => ({
    Id: `pill-${idx}`,
    Kind: IsCompositeFilter(node) ? "group" : IsRelatedFilter(node) ? "related" : IsListFilter(node) ? "list" : "field",
    Label: formatNode(node),
    Path: [idx],
    Removable: true,
  }));
}

export function RemoveFilterAtPath(
  filter: CompositeFilterDescriptor,
  path: ReadonlyArray<number>,
): CompositeFilterDescriptor {
  const cloned = CloneCompositeFilter(filter);
  if (path.length === 0) return cloned;
  let target: CompositeFilterDescriptor = cloned;
  for (let i = 0; i < path.length - 1; i++) {
    const child = target.filters[path[i]];
    if (IsCompositeFilter(child)) {
      target = child;
    } else {
      return cloned;
    }
  }
  const idx = path[path.length - 1];
  if (idx >= 0 && idx < target.filters.length) {
    target.filters.splice(idx, 1);
  }
  return cloned;
}
