import { Traverse, NodePath, IsMemberOrOptionalMember, GetMemberPropertyName } from '../lint-utils';
import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import { ComponentSpec } from '@memberjunction/interactive-component-types';

const RESTRICTED_GLOBAL_OBJECTS = new Set(['window', 'globalThis']);

function checkGlobalMemberAccess(
  path: NodePath<t.MemberExpression | t.OptionalMemberExpression>,
  componentName: string,
  libraryMap: ReadonlyMap<string, string>,
  violations: Violation[],
): void {
  if (!t.isIdentifier(path.node.object) || !RESTRICTED_GLOBAL_OBJECTS.has(path.node.object.name)) {
    return;
  }

  const hostName = path.node.object.name;
  let propertyName = GetMemberPropertyName(path.node) ?? '';
  if (!propertyName && IsMemberOrOptionalMember(path.node.property)) {
    const firstProp = path.node.property;
    if (t.isIdentifier(firstProp.object)) {
      propertyName = firstProp.object.name;
    }
  }

  let isDestructuring = false;
  let currentPath: NodePath<t.Node> | null = path.parentPath;
  while (currentPath) {
    if (t.isVariableDeclarator(currentPath.node) && t.isObjectPattern(currentPath.node.id)) {
      isDestructuring = true;
      break;
    }
    currentPath = currentPath.parentPath;
  }

  const matchedLibrary = libraryMap.get(propertyName.toLowerCase());
  const isExportPattern =
    hostName === 'window' &&
    (propertyName.endsWith('Export') || propertyName.endsWith('Handler') || propertyName.endsWith('Callback'));

  if (isExportPattern) {
    return;
  }

  if (matchedLibrary) {
    violations.push({
      rule: 'no-window-access',
      severity: 'critical',
      line: path.node.loc?.start.line || 0,
      column: path.node.loc?.start.column || 0,
      message: `Component "${componentName}" should not access ${hostName}.${propertyName}. Use "${matchedLibrary}" directly - it's already available in the component's closure scope. Change "${hostName}.${propertyName}" to just "${matchedLibrary}".`,
      code: path.toString().substring(0, 100),
    });
  } else if (isDestructuring) {
    violations.push({
      rule: 'no-window-access',
      severity: 'critical',
      line: path.node.loc?.start.line || 0,
      column: path.node.loc?.start.column || 0,
      message: `Component "${componentName}" is trying to access ${hostName}.${propertyName}. Libraries must be accessed using unwrapComponents, not through the ${hostName} object. If this library is in your spec, use: const { ... } = unwrapComponents(${propertyName}, [...]); If it's not in your spec, you cannot use it.`,
      code: path.toString().substring(0, 100),
    });
  } else {
    violations.push({
      rule: 'no-window-access',
      severity: 'critical',
      line: path.node.loc?.start.line || 0,
      column: path.node.loc?.start.column || 0,
      message: `Component "${componentName}" must not access the ${hostName} object. Interactive components should be self-contained and not rely on global state.`,
      code: path.toString().substring(0, 100),
    });
  }
}

/**
 * Rule: no-window-access
 *
 * Prevents components from accessing the `window` or `globalThis` objects (including
 * bracket access and optional chaining). Libraries should be accessed through
 * unwrapComponents, not through globals. Interactive components must be self-contained
 * and not rely on global state.
 *
 * Allows export handler patterns (window.ComponentNameExport) for intentional
 * component export functionality with proper cleanup.
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'no-window-access')
export class NoWindowAccessRule extends BaseLintRule {
  get Name() { return 'no-window-access'; }
  get AppliesTo(): 'all' | 'child' | 'root' { return 'all'; }

  Test(ast: t.File, componentName: string, componentSpec?: ComponentSpec): Violation[] {
    const violations: Violation[] = [];

    // Build a map of library names to their global variables from the component spec
    const libraryMap = new Map<string, string>();
    if (componentSpec?.libraries) {
      for (const lib of componentSpec.libraries) {
        // Skip empty library objects or those without required fields
        if (lib.globalVariable && lib.name) {
          // Store both the library name and globalVariable for lookup
          libraryMap.set(lib.name.toLowerCase(), lib.globalVariable);
          libraryMap.set(lib.globalVariable.toLowerCase(), lib.globalVariable);
        }
      }
    }

    Traverse(ast, {
      MemberExpression(path: NodePath<t.MemberExpression>) {
        checkGlobalMemberAccess(path, componentName, libraryMap, violations);
      },
      OptionalMemberExpression(path: NodePath<t.OptionalMemberExpression>) {
        checkGlobalMemberAccess(path, componentName, libraryMap, violations);
      },
      Identifier(path: NodePath<t.Identifier>) {
        // Also check for direct window/globalThis references
        if (RESTRICTED_GLOBAL_OBJECTS.has(path.node.name) && path.isReferencedIdentifier()) {
          // Make sure it's not part of a member expression we already caught
          const parent = path.parent;
          if (!IsMemberOrOptionalMember(parent) || parent.object !== path.node) {
            violations.push({
              rule: 'no-window-access',
              severity: 'critical',
              line: path.node.loc?.start.line || 0,
              column: path.node.loc?.start.column || 0,
              message: `Component "${componentName}" must not reference the ${path.node.name} object directly. Interactive components should be self-contained.`,
              code: path.toString().substring(0, 100),
            });
          }
        }
      },
    });

    return violations;
  }
}
