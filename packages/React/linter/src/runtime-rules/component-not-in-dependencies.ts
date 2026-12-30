import { Traverse, NodePath, Unwrap } from '../lint-utils';
import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import { ComponentSpec } from '@memberjunction/interactive-component-types';

function isComponentsObjectExpr(node: t.Node | null | undefined): boolean {
  const unwrapped = Unwrap(node);
  if (!unwrapped) return false;
  if (t.isIdentifier(unwrapped) && unwrapped.name === 'components') {
    return true;
  }
  return (
    (t.isMemberExpression(unwrapped) || t.isOptionalMemberExpression(unwrapped)) &&
    !unwrapped.computed &&
    t.isIdentifier(unwrapped.property) &&
    unwrapped.property.name === 'components' &&
    t.isIdentifier(Unwrap(unwrapped.object))
  );
}

/**
 * Rule: component-not-in-dependencies
 *
 * Ensures that all components accessed via components.X or props.components.X
 * are defined in the component spec's dependencies array. Using undefined components
 * will cause runtime errors.
 *
 * Severity: critical (causes runtime errors)
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'component-not-in-dependencies')
export class ComponentNotInDependenciesRule extends BaseLintRule {
  get Name() { return 'component-not-in-dependencies'; }
  get AppliesTo(): 'all' | 'child' | 'root' { return 'all'; }

  Test(ast: t.File, componentName: string, componentSpec?: ComponentSpec): Violation[] {
    const violations: Violation[] = [];

    // Get the list of available component names from dependencies
    const availableComponents = new Set<string>();
    if (componentSpec?.dependencies) {
      for (const dep of componentSpec.dependencies) {
        if (dep.name) {
          availableComponents.add(dep.name);
        }
      }
    }

    const inspectMember = (path: NodePath<t.MemberExpression | t.OptionalMemberExpression>) => {
      if (path.node.computed || !t.isIdentifier(path.node.property)) return;
      if (!isComponentsObjectExpr(path.node.object)) return;

      const compName = path.node.property.name;
      // Skip built-in methods like components.hasOwnProperty
      const parent = path.parent;
      if ((t.isCallExpression(parent) || t.isOptionalCallExpression(parent)) && parent.callee === path.node) {
        if (!/^[A-Z]/.test(compName)) {
          return;
        }
      }

      if (/^[A-Z]/.test(compName) && !availableComponents.has(compName)) {
        violations.push({
          rule: 'component-not-in-dependencies',
          severity: 'critical',
          line: path.node.loc?.start.line || 0,
          column: path.node.loc?.start.column || 0,
          message: `Component "${compName}" is accessed via components.${compName} but is not defined in the component spec's dependencies array. This will cause a runtime error.`,
          code: `components.${compName}`,
        });
      }
    };

    Traverse(ast, {
      // Check for <components.X> and <props.components.X> usage in JSX
      JSXElement(path: NodePath<t.JSXElement>) {
        const openingElement = path.node.openingElement;

        if (t.isJSXMemberExpression(openingElement.name) && t.isJSXIdentifier(openingElement.name.property)) {
          const obj = openingElement.name.object;
          const isComponentsJsx =
            (t.isJSXIdentifier(obj) && obj.name === 'components') ||
            (t.isJSXMemberExpression(obj) && t.isJSXIdentifier(obj.property) && obj.property.name === 'components');

          if (isComponentsJsx) {
            const compName = openingElement.name.property.name;

            if (!availableComponents.has(compName)) {
              violations.push({
                rule: 'component-not-in-dependencies',
                severity: 'critical',
                line: openingElement.loc?.start.line || 0,
                column: openingElement.loc?.start.column || 0,
                message: `Component "${compName}" is used via components.${compName} but is not defined in the component spec's dependencies array. This will cause a runtime error.`,
                code: `<components.${compName}>`,
              });
            }
          }
        }
      },

      MemberExpression(path: NodePath<t.MemberExpression>) {
        inspectMember(path);
      },
      OptionalMemberExpression(path: NodePath<t.OptionalMemberExpression>) {
        inspectMember(path);
      },
    });

    return violations;
  }
}
