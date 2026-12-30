import { Traverse, NodePath, Unwrap } from '../lint-utils';
import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import { ComponentSpec } from '@memberjunction/interactive-component-types';

const REGISTRY_PROP_NAMES = new Set<string>(['components', 'displays', 'primitives']);

/**
 * True for an expression a component destructures dependencies or host widgets from:
 * `components` / `displays` / `primitives`, `<x>.<prop>`, `<x>?.<prop>`, TS wrappers
 * (`as`, `!`, `satisfies`), or any of those followed by `|| {}` / `?? {}`.
 */
function isRegistrySource(node: t.Node | null | undefined): boolean {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return false;
  if (t.isLogicalExpression(unwrapped) && (unwrapped.operator === '||' || unwrapped.operator === '??')) {
    return isRegistrySource(unwrapped.left);
  }
  if (t.isIdentifier(unwrapped)) return REGISTRY_PROP_NAMES.has(unwrapped.name);
  return (
    (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped)) &&
    !unwrapped.computed &&
    t.isIdentifier(unwrapped.property) &&
    REGISTRY_PROP_NAMES.has(unwrapped.property.name)
  );
}

/**
 * Rule: component-usage-without-destructuring
 *
 * Detects when a component dependency is used directly in JSX without first
 * being destructured from the components prop. Components must either be
 * destructured or accessed via components.Name syntax.
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'component-usage-without-destructuring')
export class ComponentUsageWithoutDestructuringRule extends BaseLintRule {
  get Name() { return 'component-usage-without-destructuring'; }
  get AppliesTo(): 'all' | 'child' | 'root' { return 'all'; }

  Test(ast: t.File, componentName: string, componentSpec?: ComponentSpec): Violation[] {
    const violations: Violation[] = [];

    // Skip if no dependencies
    if (!componentSpec?.dependencies || componentSpec.dependencies.length === 0) {
      return violations;
    }

    // Track React component dependency names (exclude pure-TS utilities which are hoisted at runtime)
    const dependencyNames = new Set(
      componentSpec.dependencies
        .filter((d) => d.name && d.language !== 'ts' && d.type !== 'utility')
        .map((d) => d.name),
    );
    if (dependencyNames.size === 0) {
      return violations;
    }

    // Track what's been bound from components, displays, or primitives props
    const boundComponentNames = new Set<string>();

    const collectPatternBindings = (pattern: t.ObjectPattern) => {
      for (const prop of pattern.properties) {
        if (!t.isObjectProperty(prop)) continue;
        const target = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
        if (t.isIdentifier(target)) {
          boundComponentNames.add(target.name);
        } else if (t.isIdentifier(prop.key)) {
          boundComponentNames.add(prop.key.name);
        }
      }
    };

    Traverse(ast, {
      // Track destructuring or member binding from components / displays / primitives
      VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
        const init = Unwrap(path.node.init);
        if (!init) return;

        if (t.isObjectPattern(path.node.id) && isRegistrySource(init)) {
          collectPatternBindings(path.node.id);
          return;
        }

        // const DataGrid = components.DataGrid; / displays.DataGrid; / primitives.Card;
        if (
          t.isIdentifier(path.node.id) &&
          (t.isMemberExpression(init) || t.isOptionalMemberExpression(init)) &&
          !init.computed &&
          t.isIdentifier(init.property) &&
          isRegistrySource(init.object)
        ) {
          boundComponentNames.add(path.node.id.name);
        }
      },

      // Also check function parameter destructuring (including AssignmentPattern defaults)
      FunctionDeclaration(path: NodePath<t.FunctionDeclaration>) {
        if (path.node.id && path.node.id.name === componentName && path.node.params[0]) {
          const rawParam = path.node.params[0];
          const param = t.isAssignmentPattern(rawParam) ? rawParam.left : rawParam;
          if (t.isObjectPattern(param)) {
            for (const prop of param.properties) {
              if (t.isObjectProperty(prop) && t.isIdentifier(prop.key) && REGISTRY_PROP_NAMES.has(prop.key.name)) {
                const val = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
                if (t.isObjectPattern(val)) {
                  collectPatternBindings(val);
                }
              }
            }
          }
        }
      },

      // Check JSX usage
      JSXElement(path: NodePath<t.JSXElement>) {
        const openingElement = path.node.openingElement;

        // Check for direct component usage (e.g., <ComponentName>)
        if (t.isJSXIdentifier(openingElement.name)) {
          const name = openingElement.name.name;

          // Check if this is one of our dependencies being used directly
          if (dependencyNames.has(name) && !boundComponentNames.has(name)) {
            violations.push({
              rule: 'component-usage-without-destructuring',
              severity: 'critical',
              line: openingElement.loc?.start.line || 0,
              column: openingElement.loc?.start.column || 0,
              message: `Component "${name}" used without destructuring. Either destructure it from components prop (const { ${name} } = components;) or use <components.${name} />`,
              code: `<${name}>`,
              suggestion: {
                text: 'Components must be properly accessed - either destructure from components prop or use dot notation',
                example: `// ❌ WRONG - Using component without destructuring:
function MyComponent({ components }) {
  return <AccountList />; // Error: AccountList not destructured
}

// ✅ CORRECT - Option 1: Destructure from components
function MyComponent({ components }) {
  const { AccountList } = components;
  return <AccountList />;
}

// ✅ CORRECT - Option 2: Use dot notation
function MyComponent({ components }) {
  return <components.AccountList />;
}

// ✅ CORRECT - Option 3: Destructure in function parameters
function MyComponent({ components: { AccountList } }) {
  return <AccountList />;
}`,
              },
            });
          }
        }
      },
    });

    return violations;
  }
}
