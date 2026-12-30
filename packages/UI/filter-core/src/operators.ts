/**
 * @fileoverview Canonical operator catalog mapping filter field types to available operators.
 * @module @memberjunction/filter-core
 */

import type { FilterOperator } from "./filter-protocol.js";
import type { FilterFieldType } from "./filter-types.js";

export interface OperatorInfo {
  value: FilterOperator;
  label: string;
  requiresValue: boolean;
}

export const STRING_OPERATORS: OperatorInfo[] = [
  { value: "contains", label: "contains", requiresValue: true },
  { value: "doesnotcontain", label: "does not contain", requiresValue: true },
  { value: "eq", label: "equals", requiresValue: true },
  { value: "neq", label: "not equals", requiresValue: true },
  { value: "startswith", label: "starts with", requiresValue: true },
  { value: "endswith", label: "ends with", requiresValue: true },
  { value: "in", label: "is one of", requiresValue: true },
  { value: "notin", label: "is not one of", requiresValue: true },
  { value: "isempty", label: "is empty", requiresValue: false },
  { value: "isnotempty", label: "is not empty", requiresValue: false },
];

export const NUMBER_OPERATORS: OperatorInfo[] = [
  { value: "eq", label: "equals", requiresValue: true },
  { value: "neq", label: "not equals", requiresValue: true },
  { value: "gt", label: "greater than", requiresValue: true },
  { value: "gte", label: "greater than or equal", requiresValue: true },
  { value: "lt", label: "less than", requiresValue: true },
  { value: "lte", label: "less than or equal", requiresValue: true },
  { value: "between", label: "between", requiresValue: true },
  { value: "in", label: "is one of", requiresValue: true },
  { value: "notin", label: "is not one of", requiresValue: true },
  { value: "isnull", label: "is empty", requiresValue: false },
  { value: "isnotnull", label: "is not empty", requiresValue: false },
];

export const BOOLEAN_OPERATORS: OperatorInfo[] = [
  { value: "eq", label: "is", requiresValue: true },
  { value: "neq", label: "is not", requiresValue: true },
  { value: "isnull", label: "is empty", requiresValue: false },
  { value: "isnotnull", label: "is not empty", requiresValue: false },
];

export const DATE_OPERATORS: OperatorInfo[] = [
  { value: "eq", label: "equals", requiresValue: true },
  { value: "neq", label: "not equals", requiresValue: true },
  { value: "gt", label: "is after", requiresValue: true },
  { value: "gte", label: "is on or after", requiresValue: true },
  { value: "lt", label: "is before", requiresValue: true },
  { value: "lte", label: "is on or before", requiresValue: true },
  { value: "between", label: "between", requiresValue: true },
  { value: "isnull", label: "is empty", requiresValue: false },
  { value: "isnotnull", label: "is not empty", requiresValue: false },
];

export const LOOKUP_OPERATORS: OperatorInfo[] = [
  { value: "eq", label: "equals", requiresValue: true },
  { value: "neq", label: "not equals", requiresValue: true },
  { value: "contains", label: "contains", requiresValue: true },
  { value: "doesnotcontain", label: "does not contain", requiresValue: true },
  { value: "startswith", label: "starts with", requiresValue: true },
  { value: "endswith", label: "ends with", requiresValue: true },
  { value: "in", label: "is one of", requiresValue: true },
  { value: "notin", label: "is not one of", requiresValue: true },
  { value: "isnull", label: "is empty", requiresValue: false },
  { value: "isnotnull", label: "is not empty", requiresValue: false },
];

export function GetOperatorsForType(
  type: FilterFieldType,
  allowedOperators?: ReadonlyArray<FilterOperator>,
): OperatorInfo[] {
  let base: OperatorInfo[];
  switch (type) {
    case "string":
      base = STRING_OPERATORS;
      break;
    case "number":
      base = NUMBER_OPERATORS;
      break;
    case "boolean":
      base = BOOLEAN_OPERATORS;
      break;
    case "date":
      base = DATE_OPERATORS;
      break;
    case "lookup":
      base = LOOKUP_OPERATORS;
      break;
    default:
      base = STRING_OPERATORS;
      break;
  }
  if (!allowedOperators || allowedOperators.length === 0) return base;
  const allow = new Set<FilterOperator>(allowedOperators);
  return base.filter((o) => allow.has(o.value));
}

export function GetOperatorInfo(operator: FilterOperator, type: FilterFieldType): OperatorInfo | undefined {
  return GetOperatorsForType(type).find((op) => op.value === operator);
}

export function OperatorRequiresValue(operator: FilterOperator): boolean {
  return operator !== "isnull" && operator !== "isnotnull" && operator !== "isempty" && operator !== "isnotempty";
}
