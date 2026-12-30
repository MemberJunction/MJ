import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { VIEW_TYPE_CONFIG_SCHEMAS, type BuiltInViewTypeName } from '@memberjunction/display-core';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { BaseLintRule } from '../lint-rule';
import type { Violation } from '../component-linter';
import type { LinterOptions } from '../linter-options';
import { FindSimilarNames, NodePath, Traverse, Unwrap } from '../lint-utils';

/** Maps `props.displays` widget names to their canonical L0 `BuiltInViewTypeName` schema. */
const DISPLAY_WIDGET_TO_VIEW_TYPE: Readonly<Record<string, BuiltInViewTypeName>> = {
  DataGrid: 'Grid',
  CardGallery: 'Cards',
  KanbanBoard: 'Kanban',
  ChartDisplay: 'Chart',
  PivotTable: 'Pivot',
  TimelineFeed: 'Timeline',
  GanttChart: 'Gantt',
  CalendarDisplay: 'Calendar',
  MapDisplay: 'Map',
  ClusterScatter: 'Cluster',
  WordCloud: 'TagCloud',
  GraphDisplay: 'Graph',
  HierarchyTree: 'Hierarchy',
};

/** Direct widget-level field-reference JSX props outside `Config={{ ... }}`. */
const DIRECT_FIELD_PROPS_BY_WIDGET: Readonly<Record<string, readonly string[]>> = {
  ClusterScatter: ['XField', 'YField', 'ClusterIdField'],
  TreeView: ['ParentField', 'NameField'],
  MapDisplay: ['BoundaryField'],
};

const ALL_TRACKED_DISPLAY_WIDGETS = new Set<string>([
  ...Object.keys(DISPLAY_WIDGET_TO_VIEW_TYPE),
  'TreeView',
  'DataViewer',
]);

function isDisplaysSource(node: t.Node | null | undefined): boolean {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return false;
  if (t.isIdentifier(unwrapped) && unwrapped.name === 'displays') {
    return true;
  }
  if (
    (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped)) &&
    !unwrapped.computed &&
    t.isIdentifier(unwrapped.property) &&
    unwrapped.property.name === 'displays' &&
    t.isIdentifier(Unwrap(unwrapped.object))
  ) {
    return true;
  }
  return false;
}

function getPropertyKeyName(key: t.Node, computed: boolean): string | null {
  if (!computed && t.isIdentifier(key)) {
    return key.name;
  }
  if (t.isStringLiteral(key)) {
    return key.value;
  }
  return null;
}

function extractStringLiteral(node: t.Node | null | undefined): { value: string; loc?: t.SourceLocation | null } | null {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return null;
  if (t.isStringLiteral(unwrapped)) {
    return { value: unwrapped.value, loc: unwrapped.loc };
  }
  if (t.isTemplateLiteral(unwrapped) && unwrapped.expressions.length === 0 && unwrapped.quasis.length === 1) {
    return { value: unwrapped.quasis[0].value.cooked ?? unwrapped.quasis[0].value.raw, loc: unwrapped.loc };
  }
  return null;
}

function extractJsxAttributeValue(attr: t.JSXAttribute): t.Node | null {
  if (t.isStringLiteral(attr.value)) {
    return attr.value;
  }
  if (t.isJSXExpressionContainer(attr.value) && !t.isJSXEmptyExpression(attr.value.expression)) {
    return Unwrap(attr.value.expression);
  }
  return null;
}

function collectAllowedFields(spec: ComponentSpec | undefined, options: LinterOptions | undefined): Set<string> {
  const fields = new Set<string>();
  const addFromSpec = (s: ComponentSpec | undefined) => {
    if (!s?.dataRequirements) return;
    for (const entity of s.dataRequirements.entities ?? []) {
      for (const f of entity.displayFields ?? []) if (f) fields.add(f);
      for (const f of entity.filterFields ?? []) if (f) fields.add(f);
      for (const f of entity.sortFields ?? []) if (f) fields.add(f);
      for (const fm of entity.fieldMetadata ?? []) if (fm?.name) fields.add(fm.name);

      if (entity.name) {
        const metaFromList = options?.entityMetadata?.find(
          (e) => e.Name?.toLowerCase() === entity.name.toLowerCase(),
        );
        const metaFromResolver = options?.entityMetadataResolver?.(entity.name);
        const resolvedFields = Array.isArray(metaFromResolver)
          ? metaFromResolver
          : metaFromList?.Fields ?? (metaFromResolver && 'Fields' in metaFromResolver ? metaFromResolver.Fields : undefined);
        if (Array.isArray(resolvedFields)) {
          for (const f of resolvedFields) {
            if (f?.Name) fields.add(f.Name);
          }
        }
      }
    }
    for (const query of s.dataRequirements.queries ?? []) {
      for (const qf of query.fields ?? []) {
        if (typeof qf === 'string' && qf) {
          fields.add(qf);
        } else if (qf && typeof qf === 'object' && 'name' in qf && typeof qf.name === 'string' && qf.name) {
          fields.add(qf.name);
        }
      }
    }
  };

  addFromSpec(spec);
  for (const dep of spec?.dependencies ?? []) {
    addFromSpec(dep);
  }
  return fields;
}

function collectDisplayBindings(ast: t.File): Map<string, string> {
  const bindings = new Map<string, string>();

  const extractFromObjectPattern = (pattern: t.ObjectPattern) => {
    for (const prop of pattern.properties) {
      if (!t.isObjectProperty(prop)) continue;
      const exportedName = getPropertyKeyName(prop.key, prop.computed);
      if (!exportedName || !ALL_TRACKED_DISPLAY_WIDGETS.has(exportedName)) continue;
      const target = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
      if (t.isIdentifier(target)) {
        bindings.set(target.name, exportedName);
      }
    }
  };

  Traverse(ast, {
    VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
      const init = Unwrap(path.node.init);
      if (!init) return;

      // const { DataGrid, KanbanBoard: Board } = displays;
      if (t.isObjectPattern(path.node.id) && isDisplaysSource(init)) {
        extractFromObjectPattern(path.node.id);
        return;
      }

      // const Board = displays.KanbanBoard; / const Board = displays?.KanbanBoard;
      if (
        t.isIdentifier(path.node.id) &&
        (t.isMemberExpression(init) || t.isOptionalMemberExpression(init)) &&
        !init.computed &&
        t.isIdentifier(init.property) &&
        ALL_TRACKED_DISPLAY_WIDGETS.has(init.property.name) &&
        isDisplaysSource(init.object)
      ) {
        bindings.set(path.node.id.name, init.property.name);
      }
    },
    ObjectProperty(path: NodePath<t.ObjectProperty>) {
      // Nested destructuring in component params: function Foo({ displays: { KanbanBoard } })
      if (!t.isObjectPattern(path.parent)) return;
      const keyName = getPropertyKeyName(path.node.key, path.node.computed);
      if (keyName !== 'displays') return;
      const val = t.isAssignmentPattern(path.node.value) ? path.node.value.left : path.node.value;
      if (t.isObjectPattern(val)) {
        extractFromObjectPattern(val);
      }
    },
  });

  return bindings;
}

function resolveDisplayWidgetName(
  nameNode: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName,
  bindings: ReadonlyMap<string, string>,
): string | null {
  // <displays.KanbanBoard /> or <props.displays.KanbanBoard />
  if (t.isJSXMemberExpression(nameNode) && t.isJSXIdentifier(nameNode.property)) {
    const widget = nameNode.property.name;
    if (!ALL_TRACKED_DISPLAY_WIDGETS.has(widget)) return null;
    const obj = nameNode.object;
    if (t.isJSXIdentifier(obj) && obj.name === 'displays') {
      return widget;
    }
    if (
      t.isJSXMemberExpression(obj) &&
      t.isJSXIdentifier(obj.property) &&
      obj.property.name === 'displays'
    ) {
      return widget;
    }
    return null;
  }

  // <KanbanBoard /> ONLY when bound from `displays` (never collides with legacy `components.DataGrid`)
  if (t.isJSXIdentifier(nameNode)) {
    return bindings.get(nameNode.name) ?? null;
  }

  return null;
}

/**
 * Checks whether a TypeScript type annotation describes a spec row array (`EntityRow_*[]`,
 * `Array<EntityRow_*>`, `readonly QueryRow_*[]`, etc.).
 * Returns `'entity'` for `EntityRow_*`, `'query'` for `QueryRow_*`, or `null` otherwise.
 */
function classifySpecRowTypeNode(typeNode: t.TSType | null | undefined): 'entity' | 'query' | null {
  if (!typeNode) return null;
  if (t.isTSTypeOperator(typeNode)) {
    return classifySpecRowTypeNode(typeNode.typeAnnotation);
  }
  if (t.isTSParenthesizedType(typeNode)) {
    return classifySpecRowTypeNode(typeNode.typeAnnotation);
  }
  if (t.isTSArrayType(typeNode)) {
    return classifySpecRowTypeNode(typeNode.elementType);
  }
  if (t.isTSUnionType(typeNode)) {
    let found: 'entity' | 'query' | null = null;
    for (const member of typeNode.types) {
      if (t.isTSNullKeyword(member) || t.isTSUndefinedKeyword(member)) continue;
      const c = classifySpecRowTypeNode(member);
      if (!c) return null;
      if (found && found !== c) return null;
      found = c;
    }
    return found;
  }
  if (t.isTSTypeReference(typeNode) && t.isIdentifier(typeNode.typeName)) {
    const name = typeNode.typeName.name;
    if (name.startsWith('EntityRow_')) return 'entity';
    if (name.startsWith('QueryRow_')) return 'query';
    if ((name === 'Array' || name === 'ReadonlyArray') && typeNode.typeParameters?.params.length === 1) {
      return classifySpecRowTypeNode(typeNode.typeParameters.params[0]);
    }
  }
  return null;
}

function getMemberPropName(node: t.MemberExpression | t.OptionalMemberExpression): string | null {
  if (!node.computed && t.isIdentifier(node.property)) return node.property.name;
  if (t.isStringLiteral(node.property)) return node.property.value;
  return null;
}

/**
 * Classifies an AST call node as returning RunView/ExecuteView (`'entity'`) or
 * RunQuery/ExecuteQuery (`'query'`) result object, or `null`.
 */
function classifyDataFetchCall(node: t.Node | null | undefined): 'entity' | 'query' | null {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return null;
  if (t.isAwaitExpression(unwrapped)) {
    return classifyDataFetchCall(unwrapped.argument);
  }
  if (!t.isCallExpression(unwrapped) && !t.isOptionalCallExpression(unwrapped)) {
    return null;
  }
  const callee = Unwrap(unwrapped.callee);
  if (!callee || (!t.isMemberExpression(callee) && !t.isOptionalMemberExpression(callee))) {
    return null;
  }
  const method = getMemberPropName(callee);
  if (method === 'RunView' || method === 'RunViews' || method === 'ExecuteView') return 'entity';
  if (method === 'RunQuery' || method === 'ExecuteQuery') return 'query';
  return null;
}

const NON_RESHAPING_ARRAY_METHODS = new Set(['filter', 'slice', 'sort', 'toSorted', 'reverse', 'toReversed', 'concat']);

/**
 * Determines whether `node` evaluates directly to unmodified spec rows (not computed `.map(...)`
 * aggregations or static inline object arrays), returning `'entity'`, `'query'`, or `null`.
 */
function classifySpecRowExpression(
  node: t.Node | null | undefined,
  rowBindings: ReadonlyMap<string, 'entity' | 'query'>,
  resultBindings: ReadonlyMap<string, 'entity' | 'query'>,
): 'entity' | 'query' | null {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return null;

  if (t.isIdentifier(unwrapped)) {
    return rowBindings.get(unwrapped.name) ?? null;
  }

  // res.Results / ev.RunViewResult.Results / eq.RunQueryResult.Results
  if (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped)) {
    const prop = getMemberPropName(unwrapped);
    if (prop === 'Results') {
      const obj = Unwrap(unwrapped.object);
      if (t.isIdentifier(obj) && resultBindings.has(obj.name)) {
        return resultBindings.get(obj.name)!;
      }
      if (obj && (t.isMemberExpression(obj) || t.isOptionalMemberExpression(obj))) {
        const innerProp = getMemberPropName(obj);
        if (innerProp === 'RunViewResult') return 'entity';
        if (innerProp === 'RunQueryResult') return 'query';
      }
      const directCall = classifyDataFetchCall(obj);
      if (directCall) return directCall;
    }
    return null;
  }

  // rows ?? [] / rows || []
  if (t.isLogicalExpression(unwrapped) && (unwrapped.operator === '??' || unwrapped.operator === '||')) {
    return classifySpecRowExpression(unwrapped.left, rowBindings, resultBindings);
  }

  // cond ? rows : []
  if (t.isConditionalExpression(unwrapped)) {
    const a = classifySpecRowExpression(unwrapped.consequent, rowBindings, resultBindings);
    const b = classifySpecRowExpression(unwrapped.alternate, rowBindings, resultBindings);
    if (a && (!b || a === b)) return a;
    if (b && !a) return b;
    return null;
  }

  // [...rows] (spread of spec rows only; static inline [{ ... }] is NOT a spec row array)
  if (t.isArrayExpression(unwrapped) && unwrapped.elements.length > 0) {
    let kind: 'entity' | 'query' | null = null;
    for (const el of unwrapped.elements) {
      if (!el || !t.isSpreadElement(el)) return null;
      const spreadKind = classifySpecRowExpression(el.argument, rowBindings, resultBindings);
      if (!spreadKind) return null;
      if (kind && kind !== spreadKind) return null;
      kind = spreadKind;
    }
    return kind;
  }

  // Non-reshaping array methods (filter, slice, sort, ...) or useMemo(() => <spec-row expr>, deps)
  if (t.isCallExpression(unwrapped) || t.isOptionalCallExpression(unwrapped)) {
    const callee = Unwrap(unwrapped.callee);
    if (callee && (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee))) {
      const method = getMemberPropName(callee);
      if (method && NON_RESHAPING_ARRAY_METHODS.has(method)) {
        return classifySpecRowExpression(callee.object, rowBindings, resultBindings);
      }
      if (method === 'useMemo' && unwrapped.arguments[0]) {
        return classifyMemoReturn(unwrapped.arguments[0], rowBindings, resultBindings);
      }
    }
    if (t.isIdentifier(callee) && callee.name === 'useMemo' && unwrapped.arguments[0]) {
      return classifyMemoReturn(unwrapped.arguments[0], rowBindings, resultBindings);
    }
  }

  return null;
}

function classifyMemoReturn(
  fnNode: t.Node,
  rowBindings: ReadonlyMap<string, 'entity' | 'query'>,
  resultBindings: ReadonlyMap<string, 'entity' | 'query'>,
): 'entity' | 'query' | null {
  const fn = Unwrap(fnNode);
  if (!fn || (!t.isArrowFunctionExpression(fn) && !t.isFunctionExpression(fn))) return null;
  if (!t.isBlockStatement(fn.body)) {
    return classifySpecRowExpression(fn.body, rowBindings, resultBindings);
  }
  const returnKinds = new Set<'entity' | 'query'>();
  let sawNonEmptyUnknownReturn = false;
  for (const stmt of fn.body.body) {
    if (t.isReturnStatement(stmt) && stmt.argument) {
      const arg = Unwrap(stmt.argument);
      if (t.isArrayExpression(arg) && arg.elements.length === 0) continue;
      const k = classifySpecRowExpression(arg, rowBindings, resultBindings);
      if (k) returnKinds.add(k);
      else sawNonEmptyUnknownReturn = true;
    }
  }
  if (sawNonEmptyUnknownReturn || returnKinds.size !== 1) return null;
  return Array.from(returnKinds)[0]!;
}

/**
 * Collects variable bindings known to hold unmodified spec rows (`EntityRow_*` / `QueryRow_*`
 * or `RunView`/`RunQuery`/`ExecuteView`/`ExecuteQuery` `.Results`), deliberately excluding
 * `.map(...)` aggregations, computed objects, and static inline row arrays.
 */
function collectSpecRowBindings(ast: t.File): {
  rowBindings: Map<string, 'entity' | 'query'>;
  resultBindings: Map<string, 'entity' | 'query'>;
} {
  const rowBindings = new Map<string, 'entity' | 'query'>();
  const resultBindings = new Map<string, 'entity' | 'query'>();
  const setterToStateVar = new Map<string, string>();
  const taintedStateVars = new Set<string>();

  // Pass 1: type annotations, useState<EntityRow_*[]>, and data-fetch result variables
  Traverse(ast, {
    VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
      const id = path.node.id;
      const init = path.node.init ? Unwrap(path.node.init) : null;

      // const rows: EntityRow_Deals[] = ...
      if (t.isIdentifier(id) && t.isTSTypeAnnotation(id.typeAnnotation)) {
        const kind = classifySpecRowTypeNode(id.typeAnnotation.typeAnnotation);
        if (kind) rowBindings.set(id.name, kind);
      }

      // const res = await utilities.rv.RunView(...)
      if (t.isIdentifier(id) && init) {
        const fetchKind = classifyDataFetchCall(init);
        if (fetchKind) resultBindings.set(id.name, fetchKind);
      }

      // const [resA, resB] = await utilities.rv.RunViews(...)
      if (t.isArrayPattern(id) && init) {
        const fetchKind = classifyDataFetchCall(init);
        if (fetchKind) {
          for (const el of id.elements) {
            if (t.isIdentifier(el)) resultBindings.set(el.name, fetchKind);
          }
        }
      }

      // const [rows, setRows] = useState<EntityRow_Deals[]>([])
      if (
        t.isArrayPattern(id) &&
        id.elements.length >= 2 &&
        t.isIdentifier(id.elements[0]) &&
        t.isIdentifier(id.elements[1]) &&
        init &&
        t.isCallExpression(init)
      ) {
        const callee = Unwrap(init.callee);
        const isUseState =
          (t.isIdentifier(callee) && callee.name === 'useState') ||
          (callee &&
            (t.isMemberExpression(callee) || t.isOptionalMemberExpression(callee)) &&
            getMemberPropName(callee) === 'useState');
        if (isUseState) {
          const stateName = id.elements[0].name;
          const setterName = id.elements[1].name;
          setterToStateVar.set(setterName, stateName);
          if (init.typeParameters?.params.length === 1) {
            const kind = classifySpecRowTypeNode(init.typeParameters.params[0]);
            if (kind) rowBindings.set(stateName, kind);
          }
        }
      }
    },
  });

  // Pass 2 (fixed point): propagate non-reshaping derivations & setRows(res.Results) calls
  for (let iter = 0; iter < 3; iter++) {
    let changed = false;
    Traverse(ast, {
      VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
        if (!t.isIdentifier(path.node.id) || !path.node.init) return;
        const name = path.node.id.name;
        if (rowBindings.has(name)) return;
        const kind = classifySpecRowExpression(path.node.init, rowBindings, resultBindings);
        if (kind) {
          rowBindings.set(name, kind);
          changed = true;
        }
      },
      CallExpression(path: NodePath<t.CallExpression>) {
        const callee = Unwrap(path.node.callee);
        if (!t.isIdentifier(callee) || !setterToStateVar.has(callee.name)) return;
        const stateName = setterToStateVar.get(callee.name)!;
        const arg = path.node.arguments[0] ? Unwrap(path.node.arguments[0]) : null;
        if (!arg || (t.isArrayExpression(arg) && arg.elements.length === 0)) return;
        const kind = classifySpecRowExpression(arg, rowBindings, resultBindings);
        if (kind) {
          if (!taintedStateVars.has(stateName) && !rowBindings.has(stateName)) {
            rowBindings.set(stateName, kind);
            changed = true;
          }
        } else {
          // State setter received computed/custom rows -> do not treat as raw spec rows
          taintedStateVars.add(stateName);
          if (rowBindings.delete(stateName)) {
            changed = true;
          }
        }
      },
    });
    if (!changed) break;
  }

  return { rowBindings, resultBindings };
}

/**
 * Rule: display-field-validation
 *
 * Schema-driven field-reference validation for host-injected `props.displays` widgets.
 * Reads `IsFieldReference` and `RecordKeyIsFieldReference` directly from L0
 * `VIEW_TYPE_CONFIG_SCHEMAS` in `@memberjunction/display-core` (plus direct widget field
 * props like `KeyField`, `ClusterScatter.{XField,YField,ClusterIdField}`, `TreeView.{ParentField,NameField}`,
 * `MapDisplay.BoundaryField`, `PivotTable.Config.values[].field`, and `DataGrid.Sort[].field`).
 * Works in both JSX and TSX modes without requiring `TypeContext`.
 *
 * Severity: high (nonexistent field), medium (case mismatch)
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'display-field-validation')
export class DisplayFieldValidationRule extends BaseLintRule {
  get Name() {
    return 'display-field-validation';
  }
  get AppliesTo(): 'all' | 'child' | 'root' {
    return 'all';
  }

  Test(
    ast: t.File,
    componentName: string,
    componentSpec?: ComponentSpec,
    options?: LinterOptions,
  ): Violation[] {
    const violations: Violation[] = [];
    const hasDeclaredData =
      Boolean(componentSpec?.dataRequirements?.entities?.length) ||
      Boolean(componentSpec?.dataRequirements?.queries?.length) ||
      Boolean(
        componentSpec?.dependencies?.some(
          (d) =>
            Boolean(d.dataRequirements?.entities?.length) ||
            Boolean(d.dataRequirements?.queries?.length),
        ),
      );
    if (!hasDeclaredData) {
      return violations;
    }

    const allowedFields = collectAllowedFields(componentSpec, options);
    if (allowedFields.size === 0) {
      return violations;
    }

    const lowerToCanonical = new Map<string, string>();
    for (const f of allowedFields) {
      lowerToCanonical.set(f.toLowerCase(), f);
    }

    const displayBindings = collectDisplayBindings(ast);
    const { rowBindings, resultBindings } = collectSpecRowBindings(ast);
    const hasQueryWithoutDeclaredFields =
      Boolean(componentSpec?.dataRequirements?.queries?.some((q) => !q.fields || q.fields.length === 0)) ||
      Boolean(
        componentSpec?.dependencies?.some((d) =>
          d.dataRequirements?.queries?.some((q) => !q.fields || q.fields.length === 0),
        ),
      );

    const checkFieldRef = (
      fieldName: string,
      contextLabel: string,
      loc: t.SourceLocation | null | undefined,
    ) => {
      if (!fieldName || fieldName === '*') {
        return;
      }
      if (allowedFields.has(fieldName)) {
        return;
      }
      const canonical = lowerToCanonical.get(fieldName.toLowerCase());
      if (canonical) {
        violations.push({
          rule: 'display-field-validation',
          severity: 'medium',
          line: loc?.start.line || 0,
          column: loc?.start.column || 0,
          message: `Component "${componentName}" passes field "${fieldName}" in ${contextLabel}, which differs in casing from declared field "${canonical}".`,
          code: `${contextLabel}: "${fieldName}"`,
        });
        return;
      }
      const similar = FindSimilarNames(fieldName, allowedFields, 3);
      const hint = similar.length > 0 ? ` Did you mean ${similar.map((s) => `"${s}"`).join(', ')}?` : '';
      violations.push({
        rule: 'display-field-validation',
        severity: 'high',
        line: loc?.start.line || 0,
        column: loc?.start.column || 0,
        message: `Component "${componentName}" references unknown field "${fieldName}" in ${contextLabel}.${hint}`,
        code: `${contextLabel}: "${fieldName}"`,
      });
    };

    const checkFieldValueNode = (node: t.Node | null | undefined, contextLabel: string) => {
      const unwrapped = Unwrap(node);
      if (!unwrapped) return;
      const lit = extractStringLiteral(unwrapped);
      if (lit) {
        checkFieldRef(lit.value, contextLabel, lit.loc);
        return;
      }
      if (t.isArrayExpression(unwrapped)) {
        for (const el of unwrapped.elements) {
          if (!el || t.isSpreadElement(el)) continue;
          const itemLit = extractStringLiteral(el);
          if (itemLit) {
            checkFieldRef(itemLit.value, contextLabel, itemLit.loc);
          }
        }
      }
    };

    Traverse(ast, {
      JSXOpeningElement(path: NodePath<t.JSXOpeningElement>) {
        const widgetName = resolveDisplayWidgetName(path.node.name, displayBindings);
        if (!widgetName) return;

        // Only validate field references when `Data` is known to hold raw spec rows
        // (`EntityRow_*`, `QueryRow_*`, `RunView`/`RunQuery`/`ExecuteView`/`ExecuteQuery` `.Results`,
        // or non-reshaping derivations like `.filter()`/`.slice()`). Computed/aggregated rows
        // (e.g. `.map(...)` chart rollups) and static arrays have their own schema and are skipped.
        let dataAttrValue: t.Node | null = null;
        for (const attr of path.node.attributes) {
          if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === 'Data') {
            dataAttrValue = extractJsxAttributeValue(attr);
            break;
          }
        }
        const dataKind = classifySpecRowExpression(dataAttrValue, rowBindings, resultBindings);
        if (!dataKind) {
          return;
        }
        // When a spec declares a query with no `fields` list, query rows have an unknown schema;
        // only entity-typed bindings can still be checked reliably.
        if (dataKind === 'query' && hasQueryWithoutDeclaredFields) {
          return;
        }

        // Resolve target L0 ViewType schema (for DataViewer, read literal ViewType prop if present)
        let viewType: BuiltInViewTypeName | undefined = DISPLAY_WIDGET_TO_VIEW_TYPE[widgetName];
        if (widgetName === 'DataViewer') {
          for (const attr of path.node.attributes) {
            if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name) && attr.name.name === 'ViewType') {
              const vtLit = extractStringLiteral(extractJsxAttributeValue(attr));
              if (vtLit && vtLit.value in VIEW_TYPE_CONFIG_SCHEMAS) {
                viewType = vtLit.value as BuiltInViewTypeName;
              }
            }
          }
        }

        const directFieldProps = new Set<string>(['KeyField', ...(DIRECT_FIELD_PROPS_BY_WIDGET[widgetName] ?? [])]);

        for (const attr of path.node.attributes) {
          if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) continue;
          const attrName = attr.name.name;
          const attrVal = extractJsxAttributeValue(attr);
          if (!attrVal) continue;

          // 1. Direct widget field props (`KeyField`, `XField`, `ParentField`, `BoundaryField`, etc.)
          if (directFieldProps.has(attrName)) {
            checkFieldValueNode(attrVal, `${widgetName}.${attrName}`);
            continue;
          }

          // 2. DataGrid `Sort={[{ field: '...', direction: 'asc' }]}`
          if (widgetName === 'DataGrid' && attrName === 'Sort' && t.isArrayExpression(attrVal)) {
            for (const el of attrVal.elements) {
              const obj = el && !t.isSpreadElement(el) ? Unwrap(el) : null;
              if (!obj || !t.isObjectExpression(obj)) continue;
              for (const prop of obj.properties) {
                if (!t.isObjectProperty(prop)) continue;
                const key = getPropertyKeyName(prop.key, prop.computed);
                if (key === 'field') {
                  checkFieldValueNode(prop.value, `${widgetName}.Sort[].field`);
                }
              }
            }
            continue;
          }

          // 3. Schema-driven `Config={{ ... }}` validation from L0 VIEW_TYPE_CONFIG_SCHEMAS
          if (attrName === 'Config' && viewType && t.isObjectExpression(attrVal)) {
            const schema = VIEW_TYPE_CONFIG_SCHEMAS[viewType];
            const propMap = new Map(schema.Properties.map((p) => [p.Name, p]));

            for (const prop of attrVal.properties) {
              if (!t.isObjectProperty(prop)) continue;
              const configKey = getPropertyKeyName(prop.key, prop.computed);
              if (!configKey) continue;
              const desc = propMap.get(configKey);
              const propVal = Unwrap(prop.value);

              if (desc?.IsFieldReference) {
                checkFieldValueNode(propVal, `${widgetName}.Config.${configKey}`);
              }

              if (desc?.RecordKeyIsFieldReference && t.isObjectExpression(propVal)) {
                for (const recProp of propVal.properties) {
                  if (!t.isObjectProperty(recProp)) continue;
                  const recKey = getPropertyKeyName(recProp.key, recProp.computed);
                  if (recKey) {
                    checkFieldRef(recKey, `${widgetName}.Config.${configKey}`, recProp.key.loc);
                  }
                }
              }

              // Pivot.values: Array<{ field: string; ... }> (skipping '*' count wildcard)
              if (viewType === 'Pivot' && configKey === 'values' && t.isArrayExpression(propVal)) {
                for (const item of propVal.elements) {
                  const obj = item && !t.isSpreadElement(item) ? Unwrap(item) : null;
                  if (!obj || !t.isObjectExpression(obj)) continue;
                  for (const valProp of obj.properties) {
                    if (!t.isObjectProperty(valProp)) continue;
                    const vKey = getPropertyKeyName(valProp.key, valProp.computed);
                    if (vKey === 'field') {
                      checkFieldValueNode(valProp.value, `${widgetName}.Config.values[].field`);
                    }
                  }
                }
              }
            }
          }
        }
      },
    });

    return violations;
  }
}
