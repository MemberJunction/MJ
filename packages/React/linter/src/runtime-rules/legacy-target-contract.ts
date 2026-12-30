import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import { BaseLintRule } from '../lint-rule';
import type { Violation } from '../component-linter';
import type { LinterOptions } from '../linter-options';
import { NodePath, Traverse } from '../lint-utils';
import { ResolveTsxLanguageInfo } from '../tsx/tsx-type-checker';

const RULE_NAME = 'legacy-target-contract';
const FORBIDDEN_LEGACY_ROOT_PROPS = new Set(['displays', 'primitives']);
const FORBIDDEN_LEGACY_UTILITIES = new Set(['queries', 'views']);

function unwrapExpression(node: t.Node | null | undefined): t.Node | null | undefined {
  let current = node;
  while (current) {
    if (
      t.isParenthesizedExpression(current) ||
      t.isTSAsExpression(current) ||
      t.isTSNonNullExpression(current) ||
      t.isTSSatisfiesExpression(current) ||
      t.isTSTypeAssertion(current)
    ) {
      current = current.expression;
      continue;
    }
    break;
  }
  return current;
}

function getPropertyName(key: t.Node, computed: boolean): string | null {
  if (!computed && t.isIdentifier(key)) {
    return key.name;
  }
  if (t.isStringLiteral(key)) {
    return key.value;
  }
  return null;
}

function readUnwrappedFallbackObject(node: t.Node | null | undefined): t.Node | null | undefined {
  const unwrapped = unwrapExpression(node);
  if (t.isLogicalExpression(unwrapped) && (unwrapped.operator === '||' || unwrapped.operator === '??')) {
    return unwrapExpression(unwrapped.left);
  }
  return unwrapped;
}

function isTargetObjectMatch(
  node: t.Node | null | undefined,
  targetNames: ReadonlySet<string>,
  propsParamName: string | null,
  expectedPropOnProps?: string,
): boolean {
  const unwrapped = readUnwrappedFallbackObject(node);
  if (!unwrapped) return false;
  if (t.isIdentifier(unwrapped) && targetNames.has(unwrapped.name)) {
    return true;
  }
  if (
    expectedPropOnProps &&
    propsParamName &&
    (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped))
  ) {
    const obj = unwrapExpression(unwrapped.object);
    const prop = getPropertyName(unwrapped.property, unwrapped.computed);
    if (t.isIdentifier(obj) && obj.name === propsParamName && prop === expectedPropOnProps) {
      return true;
    }
  }
  return false;
}

function findRootComponentParams(ast: t.File, componentName: string): t.Function['params'] | null {
  for (const stmt of ast.program.body) {
    if (t.isFunctionDeclaration(stmt)) {
      if (!componentName || stmt.id?.name === componentName) {
        return stmt.params;
      }
    }
    if (t.isVariableDeclaration(stmt)) {
      for (const decl of stmt.declarations) {
        if (
          t.isIdentifier(decl.id) &&
          (!componentName || decl.id.name === componentName) &&
          (t.isArrowFunctionExpression(decl.init) || t.isFunctionExpression(decl.init))
        ) {
          return decl.init.params;
        }
      }
    }
  }
  // Fallback: first top-level function/arrow component
  for (const stmt of ast.program.body) {
    if (t.isFunctionDeclaration(stmt)) return stmt.params;
    if (t.isVariableDeclaration(stmt)) {
      for (const decl of stmt.declarations) {
        if (t.isArrowFunctionExpression(decl.init) || t.isFunctionExpression(decl.init)) {
          return decl.init.params;
        }
      }
    }
  }
  return null;
}

function forbiddenPropMessage(componentName: string, propName: string): string {
  return (
    `Component "${componentName}" reads "${propName}" (MJ 6.3+ host prop), which is not available under Target "legacy" ` +
    `(MJ 6.2 contract only provides root props: utilities, styles, components, callbacks, savedUserSettings, onSaveUserSettings). ` +
    `Remove usage of "${propName}" or use Target: "displays" for MJ 6.3+.`
  );
}

function forbiddenUtilityMessage(componentName: string, subName: string): string {
  const replacement = subName === 'queries' ? 'utilities.rq.RunQuery' : 'utilities.rv.RunView';
  return (
    `Component "${componentName}" reads "utilities.${subName}" (MJ 6.3+ utility), which is not available under Target "legacy" ` +
    `(MJ 6.2 utilities only provide: rv, rq, md, ai). Use ${replacement} instead, or use Target: "displays" for MJ 6.3+.`
  );
}

/**
 * Rule: legacy-target-contract
 *
 * Active ONLY when `options.Target === 'legacy'`. Enforces the exact MJ 6.2 component contract:
 * - Rejects `language: 'tsx'` / `'ts'` (and inline TypeScript-only syntax).
 * - Rejects any read of 6.3-only root props (`displays`, `primitives`).
 * - Rejects any read of 6.3-only utilities (`utilities.queries`, `utilities.views`).
 *
 * Every violation explicitly names the disallowed 6.3 feature and Target "legacy".
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, RULE_NAME)
export class LegacyTargetContractRule extends BaseLintRule {
  get Name() {
    return RULE_NAME;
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
    if (options?.Target !== 'legacy') {
      return [];
    }

    const violations: Violation[] = [];
    const seenKeys = new Set<string>();
    const pushUnique = (v: Violation) => {
      const key = `${v.line}:${v.column}:${v.code ?? ''}:${v.message}`;
      if (!seenKeys.has(key)) {
        seenKeys.add(key);
        violations.push(v);
      }
    };

    // 1. Reject language: 'tsx' or 'ts' on root spec and embedded dependencies
    const checkSpecLanguage = (spec: ComponentSpec | undefined, label: string, visited: Set<ComponentSpec>) => {
      if (!spec || visited.has(spec)) return;
      visited.add(spec);
      const lang = ResolveTsxLanguageInfo(spec).language;
      if (lang !== 'jsx') {
        pushUnique({
          rule: RULE_NAME,
          severity: 'critical',
          line: 1,
          column: 0,
          message:
            `Component "${label}" uses language "${lang}", which is not supported under Target "legacy" ` +
            `(MJ 6.2 contract supports JSX only). Omit "language" or set language: "jsx" and remove TypeScript syntax, ` +
            `or use Target: "displays" for MJ 6.3+.`,
          code: `language: "${lang}"`,
        });
      }
      for (const dep of spec.dependencies ?? []) {
        if (dep) {
          checkSpecLanguage(dep, dep.name || label, visited);
        }
      }
    };
    checkSpecLanguage(componentSpec, componentName, new Set());

    // 2. Reject inline TypeScript-only syntax even when language was omitted
    let reportedInlineTs = false;
    const reportInlineTs = (node: t.Node, kind: string) => {
      if (reportedInlineTs) return;
      reportedInlineTs = true;
      pushUnique({
        rule: RULE_NAME,
        severity: 'critical',
        line: node.loc?.start.line || 1,
        column: node.loc?.start.column || 0,
        message:
          `Component "${componentName}" contains TypeScript syntax (${kind}), which is not supported under Target "legacy" ` +
          `(MJ 6.2 contract supports JSX only). Remove TypeScript syntax or use Target: "displays" for MJ 6.3+.`,
        code: kind,
      });
    };

    // Track root parameter bindings for props and utilities
    let propsParamName: string | null = null;
    const utilitiesAliases = new Set<string>(['utilities']);
    const propsAliases = new Set<string>();

    const inspectUtilitiesPattern = (pattern: t.ObjectPattern) => {
      for (const prop of pattern.properties) {
        if (t.isObjectProperty(prop)) {
          const propName = getPropertyName(prop.key, prop.computed);
          if (propName && FORBIDDEN_LEGACY_UTILITIES.has(propName)) {
            pushUnique({
              rule: RULE_NAME,
              severity: 'critical',
              line: prop.loc?.start.line || 1,
              column: prop.loc?.start.column || 0,
              message: forbiddenUtilityMessage(componentName, propName),
              code: `utilities.${propName}`,
            });
          }
        }
      }
    };

    const inspectRootParam = (param: t.Node | undefined) => {
      if (!param) return;
      const unwrapped = t.isAssignmentPattern(param) ? param.left : param;
      if (t.isIdentifier(unwrapped)) {
        propsParamName = unwrapped.name;
        propsAliases.add(unwrapped.name);
        return;
      }
      if (t.isObjectPattern(unwrapped)) {
        for (const prop of unwrapped.properties) {
          if (t.isRestElement(prop) && t.isIdentifier(prop.argument)) {
            propsAliases.add(prop.argument.name);
            continue;
          }
          if (!t.isObjectProperty(prop)) continue;
          const propName = getPropertyName(prop.key, prop.computed);
          if (!propName) continue;
          if (FORBIDDEN_LEGACY_ROOT_PROPS.has(propName)) {
            pushUnique({
              rule: RULE_NAME,
              severity: 'critical',
              line: prop.loc?.start.line || 1,
              column: prop.loc?.start.column || 0,
              message: forbiddenPropMessage(componentName, propName),
              code: propName,
            });
          } else if (propName === 'utilities') {
            const val = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
            if (t.isIdentifier(val)) {
              utilitiesAliases.add(val.name);
            } else if (t.isObjectPattern(val)) {
              inspectUtilitiesPattern(val);
            }
          }
        }
      }
    };

    const rootParams = findRootComponentParams(ast, componentName);
    if (rootParams && rootParams.length > 0) {
      inspectRootParam(rootParams[0]);
    }

    // 3. Walk AST to catch TS syntax, alias propagation, props.*, utilities.*, and free displays/primitives reads
    Traverse(ast, {
      TSTypeAnnotation(path: NodePath<t.TSTypeAnnotation>) {
        reportInlineTs(path.node, 'type annotation');
      },
      TSInterfaceDeclaration(path: NodePath<t.TSInterfaceDeclaration>) {
        reportInlineTs(path.node, 'interface declaration');
      },
      TSTypeAliasDeclaration(path: NodePath<t.TSTypeAliasDeclaration>) {
        reportInlineTs(path.node, 'type alias');
      },
      TSAsExpression(path: NodePath<t.TSAsExpression>) {
        reportInlineTs(path.node, 'as assertion');
      },
      TSSatisfiesExpression(path: NodePath<t.TSSatisfiesExpression>) {
        reportInlineTs(path.node, 'satisfies expression');
      },
      TSEnumDeclaration(path: NodePath<t.TSEnumDeclaration>) {
        reportInlineTs(path.node, 'enum declaration');
      },
      TSTypeParameterInstantiation(path: NodePath<t.TSTypeParameterInstantiation>) {
        reportInlineTs(path.node, 'type arguments');
      },

      VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
        const init = readUnwrappedFallbackObject(path.node.init);
        if (!init) return;

        // Track alias: const u = utilities / const u = props.utilities
        if (
          t.isIdentifier(path.node.id) &&
          isTargetObjectMatch(init, utilitiesAliases, propsParamName, 'utilities')
        ) {
          utilitiesAliases.add(path.node.id.name);
        }

        // Track alias: const p = props
        if (t.isIdentifier(path.node.id) && t.isIdentifier(init) && propsAliases.has(init.name)) {
          propsAliases.add(path.node.id.name);
        }

        // Destructuring from props: const { displays, primitives, utilities } = props
        if (t.isObjectPattern(path.node.id) && t.isIdentifier(init) && propsAliases.has(init.name)) {
          for (const prop of path.node.id.properties) {
            if (!t.isObjectProperty(prop)) continue;
            const propName = getPropertyName(prop.key, prop.computed);
            if (!propName) continue;
            if (FORBIDDEN_LEGACY_ROOT_PROPS.has(propName)) {
              pushUnique({
                rule: RULE_NAME,
                severity: 'critical',
                line: prop.loc?.start.line || 1,
                column: prop.loc?.start.column || 0,
                message: forbiddenPropMessage(componentName, propName),
                code: `${init.name}.${propName}`,
              });
            } else if (propName === 'utilities') {
              const val = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
              if (t.isIdentifier(val)) {
                utilitiesAliases.add(val.name);
              } else if (t.isObjectPattern(val)) {
                inspectUtilitiesPattern(val);
              }
            }
          }
        }

        // Destructuring from utilities / props.utilities: const { views, queries } = utilities
        if (
          t.isObjectPattern(path.node.id) &&
          isTargetObjectMatch(init, utilitiesAliases, propsParamName, 'utilities')
        ) {
          inspectUtilitiesPattern(path.node.id);
        }
      },

      MemberExpression(path: NodePath<t.MemberExpression>) {
        const propName = getPropertyName(path.node.property, path.node.computed);
        if (!propName) return;

        // props.displays / props.primitives
        const obj = unwrapExpression(path.node.object);
        if (t.isIdentifier(obj) && propsAliases.has(obj.name) && FORBIDDEN_LEGACY_ROOT_PROPS.has(propName)) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenPropMessage(componentName, propName),
            code: `${obj.name}.${propName}`,
          });
          return;
        }

        // utilities.views / utilities.queries / props.utilities.views
        if (
          FORBIDDEN_LEGACY_UTILITIES.has(propName) &&
          isTargetObjectMatch(path.node.object, utilitiesAliases, propsParamName, 'utilities')
        ) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenUtilityMessage(componentName, propName),
            code: `utilities.${propName}`,
          });
        }
      },

      OptionalMemberExpression(path: NodePath<t.OptionalMemberExpression>) {
        const propName = getPropertyName(path.node.property, path.node.computed);
        if (!propName) return;

        const obj = unwrapExpression(path.node.object);
        if (t.isIdentifier(obj) && propsAliases.has(obj.name) && FORBIDDEN_LEGACY_ROOT_PROPS.has(propName)) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenPropMessage(componentName, propName),
            code: `${obj.name}?.${propName}`,
          });
          return;
        }

        if (
          FORBIDDEN_LEGACY_UTILITIES.has(propName) &&
          isTargetObjectMatch(path.node.object, utilitiesAliases, propsParamName, 'utilities')
        ) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenUtilityMessage(componentName, propName),
            code: `utilities?.${propName}`,
          });
        }
      },

      JSXMemberExpression(path: NodePath<t.JSXMemberExpression>) {
        // <props.displays.DataGrid /> or <displays.DataGrid />
        const obj = path.node.object;
        const prop = path.node.property;
        if (t.isJSXIdentifier(obj) && propsAliases.has(obj.name) && FORBIDDEN_LEGACY_ROOT_PROPS.has(prop.name)) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenPropMessage(componentName, prop.name),
            code: `<${obj.name}.${prop.name}.*>`,
          });
          return;
        }
        if (
          t.isJSXIdentifier(obj) &&
          FORBIDDEN_LEGACY_ROOT_PROPS.has(obj.name) &&
          !path.scope.hasBinding(obj.name)
        ) {
          pushUnique({
            rule: RULE_NAME,
            severity: 'critical',
            line: path.node.loc?.start.line || 1,
            column: path.node.loc?.start.column || 0,
            message: forbiddenPropMessage(componentName, obj.name),
            code: `<${obj.name}.${prop.name} />`,
          });
        }
      },

      Identifier(path: NodePath<t.Identifier>) {
        const name = path.node.name;
        if (!FORBIDDEN_LEGACY_ROOT_PROPS.has(name)) return;
        if (!path.isReferencedIdentifier()) return;
        if (path.scope.hasBinding(name)) return;
        pushUnique({
          rule: RULE_NAME,
          severity: 'critical',
          line: path.node.loc?.start.line || 1,
          column: path.node.loc?.start.column || 0,
          message: forbiddenPropMessage(componentName, name),
          code: name,
        });
      },
    });

    return violations;
  }
}
