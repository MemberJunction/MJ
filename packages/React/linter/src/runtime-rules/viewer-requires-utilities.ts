import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import type { Violation } from '../component-linter';
import { NodePath, Traverse, Unwrap } from '../lint-utils';

const VIEWER_WIDGETS = new Set<string>(['UserViewViewer', 'QueryViewer']);

function isDisplaysRoot(node: t.Node | null | undefined): boolean {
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

function getPropKey(key: t.Node, computed: boolean): string | null {
  if (!computed && t.isIdentifier(key)) return key.name;
  if (t.isStringLiteral(key)) return key.value;
  return null;
}

/**
 * Rule: viewer-requires-utilities
 *
 * Host-injected `<displays.UserViewViewer>` and `<displays.QueryViewer>` render empty
 * error shells unless `Utilities={utilities}` is passed. Flags missing `Utilities` on
 * direct `<displays.UserViewViewer>` / `<displays.QueryViewer>` elements as well as
 * destructured or aliased references sourced from `displays`, skipping elements with
 * JSX spread attributes (`{...props}`).
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'viewer-requires-utilities')
export class ViewerRequiresUtilitiesRule extends BaseLintRule {
  get Name() {
    return 'viewer-requires-utilities';
  }
  get AppliesTo(): 'all' | 'child' | 'root' {
    return 'all';
  }

  Test(ast: t.File, componentName: string): Violation[] {
    const violations: Violation[] = [];
    const viewerBindings = new Map<string, string>();

    const extractBindings = (pattern: t.ObjectPattern) => {
      for (const prop of pattern.properties) {
        if (!t.isObjectProperty(prop)) continue;
        const key = getPropKey(prop.key, prop.computed);
        if (!key || !VIEWER_WIDGETS.has(key)) continue;
        const target = t.isAssignmentPattern(prop.value) ? prop.value.left : prop.value;
        if (t.isIdentifier(target)) {
          viewerBindings.set(target.name, key);
        }
      }
    };

    Traverse(ast, {
      VariableDeclarator(path: NodePath<t.VariableDeclarator>) {
        const init = Unwrap(path.node.init);
        if (!init) return;

        // const { UserViewViewer, QueryViewer } = displays;
        if (t.isObjectPattern(path.node.id) && isDisplaysRoot(init)) {
          extractBindings(path.node.id);
          return;
        }

        // const HostViewer = displays.UserViewViewer; / displays?.UserViewViewer
        if (
          t.isIdentifier(path.node.id) &&
          (t.isMemberExpression(init) || t.isOptionalMemberExpression(init)) &&
          !init.computed &&
          t.isIdentifier(init.property) &&
          VIEWER_WIDGETS.has(init.property.name) &&
          isDisplaysRoot(init.object)
        ) {
          viewerBindings.set(path.node.id.name, init.property.name);
        }
      },
      ObjectProperty(path: NodePath<t.ObjectProperty>) {
        if (!t.isObjectPattern(path.parent)) return;
        const key = getPropKey(path.node.key, path.node.computed);
        if (key !== 'displays') return;
        const val = t.isAssignmentPattern(path.node.value) ? path.node.value.left : path.node.value;
        if (t.isObjectPattern(val)) {
          extractBindings(val);
        }
      },
    });

    Traverse(ast, {
      JSXOpeningElement(path: NodePath<t.JSXOpeningElement>) {
        const nameNode = path.node.name;
        let matchedViewer: string | null = null;

        if (t.isJSXMemberExpression(nameNode) && t.isJSXIdentifier(nameNode.property)) {
          const propName = nameNode.property.name;
          if (VIEWER_WIDGETS.has(propName)) {
            const obj = nameNode.object;
            if (
              (t.isJSXIdentifier(obj) && obj.name === 'displays') ||
              (t.isJSXMemberExpression(obj) && t.isJSXIdentifier(obj.property) && obj.property.name === 'displays')
            ) {
              matchedViewer = propName;
            }
          }
        } else if (t.isJSXIdentifier(nameNode)) {
          matchedViewer = viewerBindings.get(nameNode.name) ?? null;
        }

        if (!matchedViewer) {
          return;
        }

        // Spread attributes could supply Utilities dynamically
        if (path.node.attributes.some((attr) => t.isJSXSpreadAttribute(attr))) {
          return;
        }

        let hasUtilities = false;
        let hasLowercaseUtilities = false;
        for (const attr of path.node.attributes) {
          if (t.isJSXAttribute(attr) && t.isJSXIdentifier(attr.name)) {
            if (attr.name.name === 'Utilities') {
              hasUtilities = true;
            } else if (attr.name.name === 'utilities') {
              hasLowercaseUtilities = true;
            }
          }
        }

        if (!hasUtilities) {
          const typoHint = hasLowercaseUtilities
            ? ' Found lowercase "utilities" prop — display widgets use PascalCase "Utilities={utilities}".'
            : '';
          violations.push({
            rule: 'viewer-requires-utilities',
            severity: 'critical',
            line: path.node.loc?.start.line || 0,
            column: path.node.loc?.start.column || 0,
            message: `Component "${componentName}" renders <displays.${matchedViewer}> without passing the required "Utilities={utilities}" prop.${typoHint}`,
            code: `<${matchedViewer} ... Utilities={utilities} />`,
          });
        }
      },
    });

    return violations;
  }
}
