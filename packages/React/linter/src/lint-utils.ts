/**
 * Shared utility functions and constants for component linter rules.
 *
 * All commonly-used patterns are consolidated here to avoid duplication
 * across rule files. Rules should import from this module rather than
 * reimplementing these helpers.
 */

import _traverse, { NodePath } from '@babel/traverse';
import * as t from '@babel/types';
import * as parser from '@babel/parser';
import { Violation } from './component-linter';

// ═══════════════════════════════════════════════════════════════════════════
// Babel Traverse Wrapper
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Babel traverse, with the CJS default-export unwrap that Node ESM requires.
 * Import this instead of duplicating the 3-line unwrap in every rule file.
 *
 * @example
 * ```typescript
 * import { traverse } from '../lint-utils';
 * traverse(ast, { CallExpression(path) { ... } });
 * ```
 */
type TraverseModule = typeof _traverse & { default?: typeof _traverse };
export const Traverse = (((_traverse as TraverseModule).default) ?? _traverse) as typeof _traverse;

/** @deprecated Use {@link Traverse}. */
export const traverse = Traverse;

/** Re-export NodePath for convenience so rules don't need a separate @babel/traverse import */
export type { NodePath };

// ═══════════════════════════════════════════════════════════════════════════
// Violation Helpers
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Creates a violation object with consistent structure.
 */
export function CreateViolation(
  rule: string,
  severity: 'critical' | 'high' | 'medium' | 'low',
  node: t.Node | null | undefined,
  message: string,
  code?: string,
  suggestion?: { text: string; example?: string }
): Violation {
  return {
    rule,
    severity,
    line: node?.loc?.start.line || 0,
    column: node?.loc?.start.column || 0,
    message,
    code,
    suggestion,
  };
}

/** @deprecated Use {@link CreateViolation}. */
export function createViolation(
  rule: string,
  severity: 'critical' | 'high' | 'medium' | 'low',
  node: t.Node | null | undefined,
  message: string,
  code?: string,
  suggestion?: { text: string; example?: string }
): Violation {
  return CreateViolation(rule, severity, node, message, code, suggestion);
}

/**
 * Truncates code to a maximum length for display in violations.
 */
export function TruncateCode(code: string, maxLength: number = 100): string {
  if (code.length <= maxLength) return code;
  return code.substring(0, maxLength) + '...';
}

/** @deprecated Use {@link TruncateCode}. */
export function truncateCode(code: string, maxLength: number = 100): string {
  return TruncateCode(code, maxLength);
}

// ═══════════════════════════════════════════════════════════════════════════
// String Similarity
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Levenshtein distance between two strings (case-insensitive).
 */
export function LevenshteinDistance(a: string, b: string): number {
  const al = a.toLowerCase();
  const bl = b.toLowerCase();
  const m = al.length;
  const n = bl.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = al[i - 1] === bl[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

/** @deprecated Use {@link LevenshteinDistance}. */
export function levenshteinDistance(a: string, b: string): number {
  return LevenshteinDistance(a, b);
}

/**
 * Find the closest matching string from a list of candidates using Levenshtein distance.
 * Returns null if no match is within the maximum allowed distance.
 */
export function FindClosestMatch(target: string, candidates: string[] | Set<string>, maxDistance?: number): string | null {
  let bestMatch: string | null = null;
  let bestDistance = Infinity;
  const max = maxDistance ?? Math.max(3, Math.floor(target.length * 0.5));

  for (const candidate of candidates) {
    const dist = LevenshteinDistance(target, candidate);
    if (dist < bestDistance && dist > 0 && dist <= max) {
      bestDistance = dist;
      bestMatch = candidate;
    }
  }

  return bestMatch;
}

/** @deprecated Use {@link FindClosestMatch}. */
export function findClosestMatch(target: string, candidates: string[] | Set<string>, maxDistance?: number): string | null {
  return FindClosestMatch(target, candidates, maxDistance);
}

/**
 * Find a case-insensitive match that differs only in casing.
 */
export function FindCaseMismatch(target: string, candidates: string[] | Set<string>): string | null {
  for (const candidate of candidates) {
    if (candidate.toLowerCase() === target.toLowerCase() && candidate !== target) {
      return candidate;
    }
  }
  return null;
}

/** Shortest name that counts as "containing" another; below this, containment matches too much. */
const MIN_CONTAINED_LENGTH = 3;

/**
 * Up to `limit` candidates that resemble `target`, best first. A candidate qualifies when,
 * ignoring case, it contains `target` or is contained in it (`Revenue` and `TotalRevenue`),
 * or when it is within the same edit distance {@link FindClosestMatch} allows. Containment
 * ranks ahead of edit distance, because a guessed field name is more often a fragment of the
 * real one than a misspelling of it. Ties break on edit distance.
 */
export function FindSimilarNames(target: string, candidates: string[] | Set<string>, limit: number = 3): string[] {
  const lowerTarget = target.toLowerCase();
  const maxDistance = Math.max(3, Math.floor(target.length * 0.5));
  const scored: Array<{ name: string; contains: boolean; distance: number }> = [];

  for (const candidate of candidates) {
    if (candidate === target) continue;
    const lowerCandidate = candidate.toLowerCase();
    const distance = LevenshteinDistance(lowerTarget, lowerCandidate);
    const contains = isContainedEitherWay(lowerTarget, lowerCandidate);
    if (contains || distance <= maxDistance) {
      scored.push({ name: candidate, contains, distance });
    }
  }

  return scored
    .sort((a, b) => Number(b.contains) - Number(a.contains) || a.distance - b.distance)
    .slice(0, limit)
    .map(s => s.name);
}

function isContainedEitherWay(a: string, b: string): boolean {
  const [shorter, longer] = a.length <= b.length ? [a, b] : [b, a];
  return shorter.length >= MIN_CONTAINED_LENGTH && longer.includes(shorter);
}

/** @deprecated Use {@link FindCaseMismatch}. */
export function findCaseMismatch(target: string, candidates: string[] | Set<string>): string | null {
  return FindCaseMismatch(target, candidates);
}

// ═══════════════════════════════════════════════════════════════════════════
// AST Type Checking Helpers
// ═══════════════════════════════════════════════════════════════════════════

/** Checks if a node is a MemberExpression or OptionalMemberExpression. */
export function IsMemberOrOptionalMember(
  node: t.Node | null | undefined,
): node is t.MemberExpression | t.OptionalMemberExpression {
  return t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
}

/**
 * Extracts the static property name from a dot or bracket member expression
 * (e.g. `obj.foo`, `obj['foo']`, ``obj[`foo`]``, `obj?.foo`, `obj?.['foo']`).
 */
export function GetMemberPropertyName(
  node: t.MemberExpression | t.OptionalMemberExpression,
): string | null {
  if (!node.computed && t.isIdentifier(node.property)) {
    return node.property.name;
  }
  if (node.computed) {
    if (t.isStringLiteral(node.property)) {
      return node.property.value;
    }
    if (
      t.isTemplateLiteral(node.property) &&
      node.property.expressions.length === 0 &&
      node.property.quasis.length === 1
    ) {
      return node.property.quasis[0].value.cooked ?? node.property.quasis[0].value.raw;
    }
  }
  return null;
}

/**
 * Recursively strips TypeScript expression wrappers (`as T`, `!`, `satisfies T`, `<T>expr`)
 * and `ParenthesizedExpression` nodes so AST rules inspect the underlying JS/JSX node uniformly
 * across JSX and TSX code.
 */
export function Unwrap(node: t.Node): t.Node;
export function Unwrap(node: t.Node | null | undefined): t.Node | null | undefined;
export function Unwrap(node: t.Node | null | undefined): t.Node | null | undefined {
  let current = node;
  while (current) {
    if (
      t.isTSAsExpression(current) ||
      t.isTSNonNullExpression(current) ||
      t.isTSSatisfiesExpression(current) ||
      t.isTSTypeAssertion(current) ||
      t.isParenthesizedExpression(current)
    ) {
      current = current.expression;
    } else {
      break;
    }
  }
  return current;
}

/** Checks if a node is null or undefined literal */
export function IsNullOrUndefined(node: t.Node): boolean {
  const unwrapped = Unwrap(node);
  return t.isNullLiteral(unwrapped) || (t.isIdentifier(unwrapped) && unwrapped.name === 'undefined');
}

/** @deprecated Use {@link IsNullOrUndefined}. */
export function isNullOrUndefined(node: t.Node): boolean {
  return IsNullOrUndefined(node);
}

/** Checks if a node is likely a string value (literal, template, identifier, call, etc.) */
export function IsStringLike(node: t.Node, depth: number = 0): boolean {
  if (depth > 3) return false;
  const unwrapped = Unwrap(node);
  if (t.isConditionalExpression(unwrapped)) {
    const consequentOk = IsStringLike(unwrapped.consequent, depth + 1) || IsNullOrUndefined(unwrapped.consequent);
    const alternateOk = IsStringLike(unwrapped.alternate, depth + 1) || IsNullOrUndefined(unwrapped.alternate);
    return consequentOk && alternateOk;
  }
  if (t.isLogicalExpression(unwrapped)) {
    return IsStringLike(unwrapped.right, depth + 1) || IsStringLike(unwrapped.left, depth + 1);
  }
  if (t.isObjectExpression(unwrapped) || t.isArrayExpression(unwrapped)) return false;
  return (
    t.isStringLiteral(unwrapped) ||
    t.isTemplateLiteral(unwrapped) ||
    t.isBinaryExpression(unwrapped) ||
    t.isIdentifier(unwrapped) ||
    t.isCallExpression(unwrapped) ||
    t.isOptionalCallExpression(unwrapped) ||
    t.isMemberExpression(unwrapped) ||
    t.isOptionalMemberExpression(unwrapped)
  );
}

/** @deprecated Use {@link IsStringLike}. */
export function isStringLike(node: t.Node, depth: number = 0): boolean {
  return IsStringLike(node, depth);
}

/** Checks if a node is likely a number value */
export function IsNumberLike(node: t.Node): boolean {
  const unwrapped = Unwrap(node);
  return (
    t.isNumericLiteral(unwrapped) ||
    t.isBinaryExpression(unwrapped) ||
    t.isLogicalExpression(unwrapped) ||
    t.isUnaryExpression(unwrapped) ||
    t.isConditionalExpression(unwrapped) ||
    t.isIdentifier(unwrapped) ||
    t.isCallExpression(unwrapped) ||
    t.isOptionalCallExpression(unwrapped) ||
    t.isMemberExpression(unwrapped) ||
    t.isOptionalMemberExpression(unwrapped)
  );
}

/** @deprecated Use {@link IsNumberLike}. */
export function isNumberLike(node: t.Node): boolean {
  return IsNumberLike(node);
}

/** Checks if a node is likely an array value */
export function IsArrayLike(node: t.Node): boolean {
  const unwrapped = Unwrap(node);
  return (
    t.isArrayExpression(unwrapped) ||
    t.isIdentifier(unwrapped) ||
    t.isCallExpression(unwrapped) ||
    t.isOptionalCallExpression(unwrapped) ||
    t.isMemberExpression(unwrapped) ||
    t.isOptionalMemberExpression(unwrapped) ||
    t.isConditionalExpression(unwrapped) ||
    t.isLogicalExpression(unwrapped)
  );
}

/** @deprecated Use {@link IsArrayLike}. */
export function isArrayLike(node: t.Node): boolean {
  return IsArrayLike(node);
}

/** Checks if a node is likely an object value (not array) */
export function IsObjectLike(node: t.Node): boolean {
  const unwrapped = Unwrap(node);
  if (t.isArrayExpression(unwrapped)) return false;
  return (
    t.isObjectExpression(unwrapped) ||
    t.isIdentifier(unwrapped) ||
    t.isCallExpression(unwrapped) ||
    t.isOptionalCallExpression(unwrapped) ||
    t.isMemberExpression(unwrapped) ||
    t.isOptionalMemberExpression(unwrapped) ||
    t.isConditionalExpression(unwrapped) ||
    t.isLogicalExpression(unwrapped) ||
    t.isSpreadElement(unwrapped)
  );
}

/** @deprecated Use {@link IsObjectLike}. */
export function isObjectLike(node: t.Node): boolean {
  return IsObjectLike(node);
}

// ═══════════════════════════════════════════════════════════════════════════
// Object Property Extraction
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Extract a string literal value from an ObjectExpression property by key name.
 * Returns null if the property doesn't exist or its value isn't a string literal.
 *
 * @example
 * ```typescript
 * // For: { QueryName: 'My Query', MaxRows: 100 }
 * getStringProperty(objectExpr, 'QueryName') // → 'My Query'
 * getStringProperty(objectExpr, 'MaxRows')   // → null (not a string)
 * ```
 */
export function GetStringProperty(objectExpr: t.ObjectExpression, propName: string): string | null {
  for (const prop of objectExpr.properties) {
    if (t.isObjectProperty(prop) && t.isIdentifier(prop.key) &&
        prop.key.name === propName && t.isStringLiteral(prop.value)) {
      return prop.value.value;
    }
  }
  return null;
}

/** @deprecated Use {@link GetStringProperty}. */
export function getStringProperty(objectExpr: t.ObjectExpression, propName: string): string | null {
  return GetStringProperty(objectExpr, propName);
}

/**
 * Get the AST node for a specific property value in an ObjectExpression.
 * Returns the ObjectProperty if found, null otherwise.
 */
export function GetObjectProperty(objectExpr: t.ObjectExpression, propName: string): t.ObjectProperty | null {
  for (const prop of objectExpr.properties) {
    if (t.isObjectProperty(prop) && t.isIdentifier(prop.key) && prop.key.name === propName) {
      return prop;
    }
  }
  return null;
}

/** @deprecated Use {@link GetObjectProperty}. */
export function getObjectProperty(objectExpr: t.ObjectExpression, propName: string): t.ObjectProperty | null {
  return GetObjectProperty(objectExpr, propName);
}

/**
 * Get all property names from an ObjectExpression.
 */
export function GetPropertyNames(objectExpr: t.ObjectExpression): string[] {
  return objectExpr.properties
    .filter((prop): prop is t.ObjectProperty => t.isObjectProperty(prop) && t.isIdentifier(prop.key))
    .map((prop) => (prop.key as t.Identifier).name);
}

/** @deprecated Use {@link GetPropertyNames}. */
export function getPropertyNames(objectExpr: t.ObjectExpression): string[] {
  return GetPropertyNames(objectExpr);
}

// ═══════════════════════════════════════════════════════════════════════════
// Utility Method Call Detection
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Check if a CallExpression callee matches the pattern `utilities.<service>.<method>`.
 * Returns the service and method names if matched, null otherwise.
 *
 * @example
 * ```typescript
 * // For: utilities.rv.RunView(...)
 * getUtilitiesCallInfo(callee) // → { service: 'rv', method: 'RunView' }
 *
 * // For: utilities.rq.RunQuery(...)
 * getUtilitiesCallInfo(callee) // → { service: 'rq', method: 'RunQuery' }
 *
 * // For: utilities.search?.Search(...)
 * getUtilitiesCallInfo(callee) // → { service: 'search', method: 'Search' }
 * ```
 */
function isMemberOrOptionalMember(node: t.Node): node is t.MemberExpression | t.OptionalMemberExpression {
  return t.isMemberExpression(node) || t.isOptionalMemberExpression(node);
}

function isUtilitiesRootNode(node: t.Node): boolean {
  const unwrapped = Unwrap(node);
  if (t.isIdentifier(unwrapped) && unwrapped.name === 'utilities') {
    return true;
  }
  // Support props.utilities.* or <ident>.utilities.*
  if (
    isMemberOrOptionalMember(unwrapped) &&
    !unwrapped.computed &&
    t.isIdentifier(unwrapped.property) &&
    unwrapped.property.name === 'utilities' &&
    t.isIdentifier(Unwrap(unwrapped.object))
  ) {
    return true;
  }
  return false;
}

export function GetUtilitiesCallInfo(callee: t.Node): { service: string; method: string } | null {
  const outer = Unwrap(callee);
  if (!isMemberOrOptionalMember(outer) || outer.computed || !t.isIdentifier(outer.property)) {
    return null;
  }
  const middle = Unwrap(outer.object);
  if (!isMemberOrOptionalMember(middle) || middle.computed || !t.isIdentifier(middle.property)) {
    return null;
  }
  if (!isUtilitiesRootNode(middle.object)) {
    return null;
  }
  return { service: middle.property.name, method: outer.property.name };
}

/** @deprecated Use {@link GetUtilitiesCallInfo}. */
export function getUtilitiesCallInfo(callee: t.Node): { service: string; method: string } | null {
  return GetUtilitiesCallInfo(callee);
}

/** Check if a CallExpression callee is `utilities.rv.RunView` or `utilities.rv.RunViews` */
export function IsRunViewCall(callee: t.Node): boolean {
  const info = GetUtilitiesCallInfo(callee);
  return info !== null && info.service === 'rv' && (info.method === 'RunView' || info.method === 'RunViews');
}

/** @deprecated Use {@link IsRunViewCall}. */
export function isRunViewCall(callee: t.Node): boolean {
  return IsRunViewCall(callee);
}

/** Check if a CallExpression callee is `utilities.rq.RunQuery` */
export function IsRunQueryCall(callee: t.Node): boolean {
  const info = GetUtilitiesCallInfo(callee);
  return info !== null && info.service === 'rq' && info.method === 'RunQuery';
}

/** @deprecated Use {@link IsRunQueryCall}. */
export function isRunQueryCall(callee: t.Node): boolean {
  return IsRunQueryCall(callee);
}

/** Check if a CallExpression callee is `utilities.views.ExecuteView` */
export function IsExecuteViewCall(callee: t.Node): boolean {
  const info = GetUtilitiesCallInfo(callee);
  return info !== null && info.service === 'views' && info.method === 'ExecuteView';
}

/** Check if a CallExpression callee is `utilities.queries.ExecuteQuery` */
export function IsExecuteQueryCall(callee: t.Node): boolean {
  const info = GetUtilitiesCallInfo(callee);
  return info !== null && info.service === 'queries' && info.method === 'ExecuteQuery';
}

/** Check if a CallExpression callee is `utilities.search.Search` or `PreviewSearch` */
export function IsSearchCall(callee: t.Node): boolean {
  const info = GetUtilitiesCallInfo(callee);
  return info !== null && info.service === 'search' && (info.method === 'Search' || info.method === 'PreviewSearch');
}

/** @deprecated Use {@link IsSearchCall}. */
export function isSearchCall(callee: t.Node): boolean {
  return IsSearchCall(callee);
}

// ═══════════════════════════════════════════════════════════════════════════
// Child Component Code Analysis
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Parse component code and extract QueryName values from RunQuery, ExecuteQuery,
 * and `<displays.QueryViewer>` / `<QueryViewer>` usages.
 * Uses full AST analysis to avoid false positives from comments or string literals.
 */
export function ExtractRunQueryNamesFromCode(code: string): Set<string> {
  const queryNames = new Set<string>();
  try {
    const ast = parser.parse(code, {
      sourceType: 'module',
      plugins: ['jsx', 'typescript'],
      errorRecovery: true,
    });
    const inspectCall = (node: t.CallExpression | t.OptionalCallExpression) => {
      const arg = node.arguments[0] ? Unwrap(node.arguments[0]) : undefined;
      if (!arg || !t.isObjectExpression(arg)) {
        return;
      }
      if (IsRunQueryCall(node.callee)) {
        const queryName = GetStringProperty(arg, 'QueryName');
        if (queryName) queryNames.add(queryName);
      } else if (IsExecuteQueryCall(node.callee)) {
        const queryName = GetStringProperty(arg, 'queryName');
        if (queryName) queryNames.add(queryName);
      }
    };
    Traverse(ast, {
      CallExpression(path: NodePath<t.CallExpression>) {
        inspectCall(path.node);
      },
      OptionalCallExpression(path: NodePath<t.OptionalCallExpression>) {
        inspectCall(path.node);
      },
      JSXOpeningElement(path: NodePath<t.JSXOpeningElement>) {
        const nameNode = path.node.name;
        const isQueryViewer =
          (t.isJSXIdentifier(nameNode) && nameNode.name === 'QueryViewer') ||
          (t.isJSXMemberExpression(nameNode) &&
            t.isJSXIdentifier(nameNode.property) &&
            nameNode.property.name === 'QueryViewer');
        if (!isQueryViewer) {
          return;
        }
        for (const attr of path.node.attributes) {
          if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === 'QueryName') {
            if (t.isStringLiteral(attr.value) && attr.value.value) {
              queryNames.add(attr.value.value);
            } else if (t.isJSXExpressionContainer(attr.value) && !t.isJSXEmptyExpression(attr.value.expression)) {
              const expr = Unwrap(attr.value.expression);
              if (t.isStringLiteral(expr) && expr.value) {
                queryNames.add(expr.value);
              }
            }
          }
        }
      },
    });
  } catch {
    // If parsing fails, return empty set
  }
  return queryNames;
}

/** @deprecated Use {@link ExtractRunQueryNamesFromCode}. */
export function extractRunQueryNamesFromCode(code: string): Set<string> {
  return ExtractRunQueryNamesFromCode(code);
}

// ═══════════════════════════════════════════════════════════════════════════
// Shared Constants
// ═══════════════════════════════════════════════════════════════════════════

/** Standard array iteration method names */
export const ARRAY_METHODS = new Set([
  'map', 'filter', 'forEach', 'reduce', 'find', 'some', 'every',
  'sort', 'concat', 'flatMap', 'flat', 'slice', 'reverse',
]);

/** Functions that expect array arguments */
export const ARRAY_EXPECTING_FUNCS = new Set([
  'map', 'filter', 'forEach', 'reduce', 'sort', 'concat',
  'processChartData', 'processData', 'transformData',
  'setData', 'setItems', 'setResults', 'setRows',
]);

/** Functions that coerce values to numbers */
export const NUMERIC_COERCION_FUNCTIONS = new Set(['parseInt', 'parseFloat', 'Number']);

/**
 * Common DOM/React/JS properties that should never be validated as entity fields.
 * Used to prevent false positives when scope resolution picks up a variable name
 * collision (e.g., `e` used as both a .map() callback param and an onChange event param).
 */
export const NON_ENTITY_PROPERTIES = new Set([
  // DOM event properties
  'target', 'currentTarget', 'preventDefault', 'stopPropagation', 'nativeEvent',
  'type', 'bubbles', 'cancelable', 'defaultPrevented', 'eventPhase', 'isTrusted',
  // DOM element properties
  'value', 'checked', 'selectedIndex', 'innerHTML', 'textContent', 'className',
  'style', 'classList', 'dataset', 'children', 'parentNode', 'parentElement',
  'offsetWidth', 'offsetHeight', 'scrollTop', 'scrollLeft', 'clientWidth', 'clientHeight',
  // React/JS common
  'current', 'then', 'catch', 'finally', 'prototype', 'constructor', 'length',
  'map', 'filter', 'reduce', 'forEach', 'find', 'some', 'every', 'includes',
  'push', 'pop', 'shift', 'unshift', 'splice', 'slice', 'concat', 'join',
  'keys', 'values', 'entries', 'toString', 'valueOf', 'hasOwnProperty',
]);

// ═══════════════════════════════════════════════════════════════════════════
// JSX Helpers
// ═══════════════════════════════════════════════════════════════════════════

/** Extracts the name of a JSX element (handles member expressions like Antd.Button) */
export function GetJSXElementName(node: t.JSXOpeningElement): string | null {
  if (t.isJSXIdentifier(node.name)) {
    return node.name.name;
  } else if (t.isJSXMemberExpression(node.name)) {
    const parts: string[] = [];
    let current: t.JSXMemberExpression | t.JSXIdentifier = node.name;
    while (t.isJSXMemberExpression(current)) {
      if (t.isJSXIdentifier(current.property)) parts.unshift(current.property.name);
      current = current.object;
    }
    if (t.isJSXIdentifier(current)) parts.unshift(current.name);
    return parts.join('.');
  }
  return null;
}

/** @deprecated Use {@link GetJSXElementName}. */
export function getJSXElementName(node: t.JSXOpeningElement): string | null {
  return GetJSXElementName(node);
}

/** Checks if a JSX element has a specific attribute */
export function HasJSXAttribute(element: t.JSXOpeningElement, attributeName: string): boolean {
  return element.attributes.some(
    (attr) => t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === attributeName
  );
}

/** @deprecated Use {@link HasJSXAttribute}. */
export function hasJSXAttribute(element: t.JSXOpeningElement, attributeName: string): boolean {
  return HasJSXAttribute(element, attributeName);
}

/** Gets a JSX attribute by name */
export function GetJSXAttribute(element: t.JSXOpeningElement, attributeName: string): t.JSXAttribute | null {
  const attr = element.attributes.find(
    (a) => t.isJSXAttribute(a) && t.isJSXIdentifier(a.name) && a.name.name === attributeName
  );
  return t.isJSXAttribute(attr) ? attr : null;
}

/** @deprecated Use {@link GetJSXAttribute}. */
export function getJSXAttribute(element: t.JSXOpeningElement, attributeName: string): t.JSXAttribute | null {
  return GetJSXAttribute(element, attributeName);
}

/** Checks if a function parameter is destructuring props */
export function IsPropsDestructuring(param: t.LVal): boolean {
  return t.isObjectPattern(param);
}

/** @deprecated Use {@link IsPropsDestructuring}. */
export function isPropsDestructuring(param: t.LVal): boolean {
  return IsPropsDestructuring(param);
}

/** Extracts property names from an object pattern (destructuring) */
export function ExtractDestructuredProps(pattern: t.ObjectPattern): string[] {
  return pattern.properties
    .filter((prop): prop is t.ObjectProperty => t.isObjectProperty(prop))
    .filter((prop) => t.isIdentifier(prop.key))
    .map((prop) => (prop.key as t.Identifier).name);
}

/** @deprecated Use {@link ExtractDestructuredProps}. */
export function extractDestructuredProps(pattern: t.ObjectPattern): string[] {
  return ExtractDestructuredProps(pattern);
}

/** Checks if a node is at the top level of the program */
export function IsTopLevel(path: { getFunctionParent: () => unknown; scope: { path: { type: string } } }): boolean {
  return path.getFunctionParent() === null || path.scope.path.type === 'Program';
}

/** @deprecated Use {@link IsTopLevel}. */
export function isTopLevel(path: { getFunctionParent: () => unknown; scope: { path: { type: string } } }): boolean {
  return IsTopLevel(path);
}
