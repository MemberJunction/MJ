/**
 * @fileoverview Canonical L0 filter protocol shapes, type guards, and natural-language summary formatter.
 * Zero MJ runtime or framework dependencies; wire-compatible with `@memberjunction/core` `CompositeFilterDescriptor`.
 * @module @memberjunction/filter-core
 */

export type FilterLogic = "and" | "or";

export type FilterOperator =
  | "eq"
  | "neq"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "contains"
  | "doesnotcontain"
  | "startswith"
  | "endswith"
  | "isnull"
  | "isnotnull"
  | "isempty"
  | "isnotempty"
  | "in"
  | "notin"
  | "between";

export type RelativeDateDirection = "last" | "next";

export interface RelativeDateValue {
  relative: RelativeDateDirection;
  amount: number;
}

export type FilterScalarValue = string | number | boolean | Date | null;
export type FilterValue =
  | FilterScalarValue
  | RelativeDateValue
  | ReadonlyArray<FilterScalarValue | RelativeDateValue>;

export interface FilterDescriptor {
  field: string;
  operator: FilterOperator;
  value?: FilterValue | unknown;
  ignoreCase?: boolean;
}

export type RelatedFilterQuantifier = "some" | "none";

export interface RelatedFilterReference {
  kind: "forward" | "reverse";
  field?: string;
  relatedEntity: string;
  foreignKey?: string;
}

export interface RelatedFilterDescriptor {
  quantifier: RelatedFilterQuantifier;
  related: RelatedFilterReference;
  where: CompositeFilterDescriptor;
}

export interface ListFilterDescriptor {
  quantifier: "in" | "none";
  list: { listId: string; listName?: string };
}

export type FilterNode =
  | FilterDescriptor
  | CompositeFilterDescriptor
  | RelatedFilterDescriptor
  | ListFilterDescriptor;

export interface CompositeFilterDescriptor {
  logic: FilterLogic;
  filters: Array<FilterNode>;
}

export function IsRelativeDateValue(value: unknown): value is RelativeDateValue {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  return (obj["relative"] === "last" || obj["relative"] === "next") && typeof obj["amount"] === "number";
}

export function IsCompositeFilter(item: unknown): item is CompositeFilterDescriptor {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  return (obj["logic"] === "and" || obj["logic"] === "or") && Array.isArray(obj["filters"]);
}

export function IsRelatedFilter(item: unknown): item is RelatedFilterDescriptor {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  return typeof obj["related"] === "object" && obj["related"] !== null && IsCompositeFilter(obj["where"]);
}

export function IsListFilter(item: unknown): item is ListFilterDescriptor {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  return typeof obj["list"] === "object" && obj["list"] !== null && typeof (obj["list"] as Record<string, unknown>)["listId"] === "string";
}

export function IsSimpleFilter(item: unknown): item is FilterDescriptor {
  if (!item || typeof item !== "object") return false;
  const obj = item as Record<string, unknown>;
  return typeof obj["field"] === "string" && typeof obj["operator"] === "string";
}

export function ParseFilterField(rawField: string): { Source: string | null; Name: string } {
  const dot = rawField.indexOf(".");
  if (dot > 0 && dot < rawField.length - 1) {
    return { Source: rawField.slice(0, dot), Name: rawField.slice(dot + 1) };
  }
  return { Source: null, Name: rawField };
}

export function FormatFilterField(source: string, name: string): string {
  return `${source}.${name}`;
}

export const FILTER_OPERATOR_LABELS: Readonly<Record<FilterOperator, string>> = {
  eq: "equals",
  neq: "does not equal",
  gt: "is greater than",
  gte: "is greater than or equal to",
  lt: "is less than",
  lte: "is less than or equal to",
  contains: "contains",
  doesnotcontain: "does not contain",
  startswith: "starts with",
  endswith: "ends with",
  isnull: "is empty",
  isnotnull: "is not empty",
  isempty: "is empty",
  isnotempty: "is not empty",
  in: "is one of",
  notin: "is not one of",
  between: "is between",
};

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatSummaryValue(value: unknown): string {
  if (IsRelativeDateValue(value)) {
    const unit = value.amount === 1 ? "day" : "days";
    return value.relative === "last" ? `${value.amount} ${unit} ago` : `${value.amount} ${unit} from now`;
  }
  if (value === null || value === undefined) return "null";
  if (typeof value === "string") return `"${escapeHtml(value)}"`;
  if (Array.isArray(value)) return `[${value.map(formatSummaryValue).join(", ")}]`;
  return escapeHtml(String(value));
}

function resolveFieldLabel(
  rawField: string,
  fields: ReadonlyArray<{ Name: string; DisplayName: string }>,
  sourceLabels: Readonly<Record<string, string>>,
): string {
  const match = fields.find((f) => f.Name === rawField);
  if (match?.DisplayName) return match.DisplayName;
  const parsed = ParseFilterField(rawField);
  const fieldName = parsed.Name || rawField;
  if (parsed.Source && sourceLabels[parsed.Source]) {
    return `${sourceLabels[parsed.Source]} · ${fieldName}`;
  }
  return rawField;
}

export function BuildFilterSummaryHtml(
  filter: CompositeFilterDescriptor,
  options: {
    Fields?: ReadonlyArray<{ Name: string; DisplayName: string }>;
    SourceLabels?: Readonly<Record<string, string>>;
    ListLabels?: Readonly<Record<string, string>>;
  } = {},
  depth: number = 0,
): string {
  const fields = options.Fields ?? [];
  const sourceLabels = options.SourceLabels ?? {};
  const listLabels = options.ListLabels ?? {};
  const indent = "  ".repeat(depth);
  const parts: string[] = [];

  for (const item of filter.filters || []) {
    if (IsCompositeFilter(item)) {
      const inner = BuildFilterSummaryHtml(item, options, depth + 1);
      if (inner) {
        parts.push(
          `<span style="color:var(--mj-text-muted)">(</span>\n${inner}\n${indent}<span style="color:var(--mj-text-muted)">)</span>`,
        );
      }
    } else if (IsRelatedFilter(item)) {
      const prefix = item.quantifier === "none" ? "Has no" : "Has any";
      const ref = item.related;
      const target = ref.kind === "forward" ? ref.relatedEntity || ref.field || "" : ref.relatedEntity;
      const label = sourceLabels[target] || target;
      const inner = BuildFilterSummaryHtml(item.where, options, depth + 1);
      const head = `<span style="color:var(--mj-brand-primary)">${prefix}</span> <span>${escapeHtml(label)}</span>`;
      parts.push(
        inner
          ? `${head} <span style="color:var(--mj-brand-primary)">where</span> (\n${inner}\n${indent})`
          : head,
      );
    } else if (IsListFilter(item)) {
      const verb = item.quantifier === "none" ? "Is not in list" : "Is in list";
      const listLabel = listLabels[item.list.listId] || item.list.listName || item.list.listId;
      parts.push(
        `<span style="color:var(--mj-brand-primary)">${verb}</span> <span>"${escapeHtml(listLabel)}"</span>`,
      );
    } else if (IsSimpleFilter(item) && item.field) {
      const fieldLabel = resolveFieldLabel(item.field, fields, sourceLabels);
      const opLabel = FILTER_OPERATOR_LABELS[item.operator] || item.operator;
      const isNullOp =
        item.operator === "isnull" ||
        item.operator === "isnotnull" ||
        item.operator === "isempty" ||
        item.operator === "isnotempty";
      const rhs = isNullOp ? "" : ` <span>${formatSummaryValue(item.value)}</span>`;
      parts.push(`<strong>${escapeHtml(fieldLabel)}</strong> <em>${escapeHtml(opLabel)}</em>${rhs}`);
    }
  }

  if (parts.length === 0) return "";
  const logicLabel = filter.logic === "and" ? "AND" : "OR";
  const connector = `\n${indent}<span style="color:var(--mj-brand-primary);font-weight:600">${logicLabel}</span>\n${indent}`;
  return `${indent}${parts.join(connector)}`;
}
