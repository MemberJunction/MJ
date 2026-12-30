import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import { ComponentSpec, ResolveComponentLanguage } from '@memberjunction/interactive-component-types';
import { Traverse, NodePath, CreateViolation, GetJSXElementName, HasJSXAttribute } from '../lint-utils';

function resolveDependencyElementName(
  openingElement: t.JSXOpeningElement,
  ourComponentNames: ReadonlySet<string>,
): string | null {
  const nameNode = openingElement.name;
  // Direct: <ChildDep />
  if (t.isJSXIdentifier(nameNode) && ourComponentNames.has(nameNode.name)) {
    return nameNode.name;
  }
  // Member: <components.ChildDep /> or <props.components.ChildDep />
  if (t.isJSXMemberExpression(nameNode) && t.isJSXIdentifier(nameNode.property)) {
    const depName = nameNode.property.name;
    if (!ourComponentNames.has(depName)) {
      return null;
    }
    const obj = nameNode.object;
    if (
      (t.isJSXIdentifier(obj) && obj.name === 'components') ||
      (t.isJSXMemberExpression(obj) && t.isJSXIdentifier(obj.property) && obj.property.name === 'components')
    ) {
      return depName;
    }
  }
  const fallback = GetJSXElementName(openingElement);
  return fallback && ourComponentNames.has(fallback) ? fallback : null;
}

/**
 * Rule: pass-standard-props
 *
 * Ensures that dependency components in legacy JSX mode explicitly receive
 * `styles`, `utilities`, and `components` props (for 6.2 host back-compat).
 * In TSX mode (MJ 6.3+), `ComponentCompiler.wrapComponentCode()` auto-forwards
 * all 6 standard props (`styles`, `utilities`, `callbacks`, `primitives`, `displays`,
 * `components`) automatically, so omitting them is not a blocking error.
 * Pure-TS utility dependencies and elements with JSX spread attributes are skipped.
 *
 * Severity: critical (JSX)
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'pass-standard-props')
export class PassStandardPropsRule extends BaseLintRule {
  get Name() { return 'pass-standard-props'; }
  get AppliesTo(): 'all' | 'child' | 'root' { return 'all'; }

  Test(ast: t.File, _componentName: string, componentSpec?: ComponentSpec): Violation[] {
    const violations: Violation[] = [];

    // In TSX mode (MJ 6.3+), ComponentCompiler auto-forwards all 6 standard props to
    // components.* children at runtime — skip blocking missing-prop errors.
    if (componentSpec && ResolveComponentLanguage(componentSpec) === 'tsx') {
      return violations;
    }

    const requiredProps = ['styles', 'utilities', 'components'];

    // ONLY check React component dependencies explicitly in componentSpec.dependencies
    // (skip pure-TS utility dependencies, library components, and HTML elements)
    const ourComponentNames = new Set<string>();

    if (componentSpec?.dependencies && Array.isArray(componentSpec.dependencies)) {
      for (const dep of componentSpec.dependencies) {
        if (dep && dep.name && dep.language !== 'ts' && dep.type !== 'utility') {
          ourComponentNames.add(dep.name);
        }
      }
    }

    // If there are no React component dependencies, skip this rule entirely
    if (ourComponentNames.size === 0) {
      return violations;
    }

    Traverse(ast, {
      JSXElement(path: NodePath<t.JSXElement>) {
        const openingElement = path.node.openingElement;
        const elementName = resolveDependencyElementName(openingElement, ourComponentNames);

        // Only check if this is one of our dependency components
        if (elementName) {
          // Spread attributes (e.g. {...props}) may forward standard props dynamically
          if (openingElement.attributes.some((attr) => t.isJSXSpreadAttribute(attr))) {
            return;
          }

          // Check for required props
          const missingProps: string[] = [];

          for (const propName of requiredProps) {
            if (!HasJSXAttribute(openingElement, propName)) {
              missingProps.push(propName);
            }
          }

          if (missingProps.length > 0) {
            violations.push(
              CreateViolation(
                'pass-standard-props',
                'critical',
                openingElement,
                `Dependency component "${elementName}" is missing required props: ${missingProps.join(', ')}. Components from dependencies must receive styles, utilities, and components props.`,
                `<${elementName} ... />`,
                {
                  text: 'Always pass standard props to all components',
                  example: `// Always include these props when calling components:
<ChildComponent
  items={items}  // Data props

  // Settings persistence
  savedUserSettings={savedUserSettings?.childComponent}
  onSaveUserSettings={handleChildSettings}

  // Standard props
  styles={styles}
  utilities={utilities}
  components={components}
  callbacks={callbacks}
/>`,
                }
              )
            );
          }
        }
      },
    });

    return violations;
  }
}
