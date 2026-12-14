import { RegisterClass } from '@memberjunction/global';
import * as t from '@babel/types';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import {
  Traverse,
  NodePath,
  CreateViolation,
  TruncateCode,
  IsMemberOrOptionalMember,
  GetMemberPropertyName,
} from '../lint-utils';

const UNSAFE_DOM_WRITE_PROPS = new Set(['innerHTML', 'outerHTML']);
const UNSAFE_STORAGE_GLOBALS = new Set(['localStorage', 'sessionStorage']);
const UNSAFE_DOCUMENT_METHODS = new Set(['write', 'writeln']);
const UNSAFE_TIMER_FUNCTIONS = new Set(['setTimeout', 'setInterval']);
const UNSAFE_EXECUTION_PROPS = new Set(['eval', 'Function']);

type MemberLike = t.MemberExpression | t.OptionalMemberExpression;
type CallLike = t.CallExpression | t.OptionalCallExpression;

function getGlobalHostObjectName(node: t.Node): 'window' | 'globalThis' | null {
  if (t.isIdentifier(node) && (node.name === 'window' || node.name === 'globalThis')) {
    return node.name;
  }
  return null;
}

function isDocumentObject(node: t.Node): boolean {
  if (t.isIdentifier(node) && node.name === 'document') {
    return true;
  }
  return (
    IsMemberOrOptionalMember(node) &&
    getGlobalHostObjectName(node.object) !== null &&
    GetMemberPropertyName(node) === 'document'
  );
}

function getUnsafeTimerCallName(callee: t.Expression | t.V8IntrinsicIdentifier): string | null {
  if (t.isIdentifier(callee) && UNSAFE_TIMER_FUNCTIONS.has(callee.name)) {
    return `${callee.name}()`;
  }
  if (IsMemberOrOptionalMember(callee)) {
    const host = getGlobalHostObjectName(callee.object);
    const propName = GetMemberPropertyName(callee);
    if (host && propName && UNSAFE_TIMER_FUNCTIONS.has(propName)) {
      return `${host}.${propName}()`;
    }
  }
  return null;
}

function isInvocationCallee(path: NodePath<MemberLike>): boolean {
  const parent = path.parentPath;
  if (!parent) {
    return false;
  }
  return (
    (parent.isCallExpression() || parent.isOptionalCallExpression() || parent.isNewExpression()) &&
    parent.node.callee === path.node
  );
}

function checkUnsafeCall(
  path: NodePath<CallLike>,
  componentName: string,
  violations: Violation[],
): void {
  const { callee } = path.node;

  if (t.isIdentifier(callee) && callee.name === 'eval') {
    violations.push(
      CreateViolation(
        'no-unsafe-eval-or-dom',
        'critical',
        path.node,
        `Component "${componentName}" must not call eval(). Dynamic code execution is prohibited.`,
        TruncateCode(path.toString(), 120),
      ),
    );
    return;
  }

  if (t.isIdentifier(callee) && callee.name === 'Function') {
    violations.push(
      CreateViolation(
        'no-unsafe-eval-or-dom',
        'critical',
        path.node,
        `Component "${componentName}" must not invoke Function(). Dynamic code execution is prohibited.`,
        TruncateCode(path.toString(), 120),
      ),
    );
    return;
  }

  const timerCallName = getUnsafeTimerCallName(callee);
  if (timerCallName) {
    const firstArg = path.node.arguments[0];
    if (firstArg && (t.isStringLiteral(firstArg) || t.isTemplateLiteral(firstArg))) {
      violations.push(
        CreateViolation(
          'no-unsafe-eval-or-dom',
          'critical',
          path.node,
          `Component "${componentName}" must not pass a string or template literal to ${timerCallName}. Dynamic code execution is prohibited.`,
          TruncateCode(path.toString(), 120),
        ),
      );
      return;
    }
  }

  if (IsMemberOrOptionalMember(callee)) {
    const propName = GetMemberPropertyName(callee);
    if (!propName) {
      return;
    }

    const host = getGlobalHostObjectName(callee.object);
    if (host && UNSAFE_EXECUTION_PROPS.has(propName)) {
      violations.push(
        CreateViolation(
          'no-unsafe-eval-or-dom',
          'critical',
          path.node,
          `Component "${componentName}" must not call ${host}.${propName}(). Dynamic code execution is prohibited.`,
          TruncateCode(path.toString(), 120),
        ),
      );
      return;
    }

    if (isDocumentObject(callee.object) && UNSAFE_DOCUMENT_METHODS.has(propName)) {
      violations.push(
        CreateViolation(
          'no-unsafe-eval-or-dom',
          'critical',
          path.node,
          `Component "${componentName}" must not call document.${propName}(). Direct DOM injection is prohibited.`,
          TruncateCode(path.toString(), 120),
        ),
      );
    }
  }
}

function checkUnsafeMemberAccess(
  path: NodePath<MemberLike>,
  componentName: string,
  violations: Violation[],
): void {
  const { object } = path.node;
  const propName = GetMemberPropertyName(path.node);
  if (!propName) {
    return;
  }

  if (isDocumentObject(object) && propName === 'cookie') {
    violations.push(
      CreateViolation(
        'no-unsafe-eval-or-dom',
        'critical',
        path.node,
        `Component "${componentName}" must not access document.cookie.`,
        TruncateCode(path.toString(), 120),
      ),
    );
    return;
  }

  const host = getGlobalHostObjectName(object);
  if (!host) {
    return;
  }

  if (UNSAFE_STORAGE_GLOBALS.has(propName)) {
    violations.push(
      CreateViolation(
        'no-unsafe-eval-or-dom',
        'critical',
        path.node,
        `Component "${componentName}" must not access ${host}.${propName}. Persist preferences via onSaveUserSettings / UserInfoEngine instead.`,
        TruncateCode(path.toString(), 120),
      ),
    );
    return;
  }

  if (UNSAFE_EXECUTION_PROPS.has(propName) && !isInvocationCallee(path)) {
    violations.push(
      CreateViolation(
        'no-unsafe-eval-or-dom',
        'critical',
        path.node,
        `Component "${componentName}" must not access ${host}.${propName}. Dynamic code execution is prohibited.`,
        TruncateCode(path.toString(), 120),
      ),
    );
  }
}

/**
 * Rule: no-unsafe-eval-or-dom
 *
 * Security and policy rule enforcing sandbox hygiene across JSX and TSX interactive components:
 * - Blocks `eval(...)`, `window.eval(...)`, `globalThis.eval(...)`, `new Function(...)` / `Function(...)`,
 *   string/template-literal `setTimeout(...)` / `setInterval(...)` calls, bracket-access equivalents,
 *   and optional-chained invocations (`eval?.()`, `window?.eval?.()`, `setTimeout?.()`, etc.)
 * - Blocks `dangerouslySetInnerHTML`, `.innerHTML = ...`, `.outerHTML = ...`, `document.write(...)`, `document.cookie`
 * - Blocks direct `localStorage` and `sessionStorage` access (including via `window`/`globalThis`)
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'no-unsafe-eval-or-dom')
export class NoUnsafeEvalOrDomRule extends BaseLintRule {
  get Name() {
    return 'no-unsafe-eval-or-dom';
  }
  get AppliesTo(): 'all' | 'child' | 'root' {
    return 'all';
  }

  Test(ast: t.File, componentName: string): Violation[] {
    const violations: Violation[] = [];

    Traverse(ast, {
      CallExpression(path: NodePath<t.CallExpression>) {
        checkUnsafeCall(path, componentName, violations);
      },

      OptionalCallExpression(path: NodePath<t.OptionalCallExpression>) {
        checkUnsafeCall(path, componentName, violations);
      },

      NewExpression(path: NodePath<t.NewExpression>) {
        const { callee } = path.node;
        if (t.isIdentifier(callee) && callee.name === 'Function') {
          violations.push(
            CreateViolation(
              'no-unsafe-eval-or-dom',
              'critical',
              path.node,
              `Component "${componentName}" must not construct new Function(). Dynamic code execution is prohibited.`,
              TruncateCode(path.toString(), 120),
            ),
          );
          return;
        }
        if (IsMemberOrOptionalMember(callee)) {
          const host = getGlobalHostObjectName(callee.object);
          const propName = GetMemberPropertyName(callee);
          if (host && propName === 'Function') {
            violations.push(
              CreateViolation(
                'no-unsafe-eval-or-dom',
                'critical',
                path.node,
                `Component "${componentName}" must not construct new ${host}.Function(). Dynamic code execution is prohibited.`,
                TruncateCode(path.toString(), 120),
              ),
            );
          }
        }
      },

      JSXAttribute(path: NodePath<t.JSXAttribute>) {
        if (t.isJSXIdentifier(path.node.name) && path.node.name.name === 'dangerouslySetInnerHTML') {
          violations.push(
            CreateViolation(
              'no-unsafe-eval-or-dom',
              'critical',
              path.node,
              `Component "${componentName}" must not use dangerouslySetInnerHTML. Render structured JSX elements instead.`,
              TruncateCode(path.toString(), 120),
            ),
          );
        }
      },

      AssignmentExpression(path: NodePath<t.AssignmentExpression>) {
        const { left } = path.node;
        if (IsMemberOrOptionalMember(left)) {
          const propName = GetMemberPropertyName(left);
          if (propName && UNSAFE_DOM_WRITE_PROPS.has(propName)) {
            violations.push(
              CreateViolation(
                'no-unsafe-eval-or-dom',
                'critical',
                path.node,
                `Component "${componentName}" must not assign to .${propName}. Direct HTML injection is prohibited.`,
                TruncateCode(path.toString(), 120),
              ),
            );
          }
        }
      },

      MemberExpression(path: NodePath<t.MemberExpression>) {
        checkUnsafeMemberAccess(path, componentName, violations);
      },

      OptionalMemberExpression(path: NodePath<t.OptionalMemberExpression>) {
        checkUnsafeMemberAccess(path, componentName, violations);
      },

      Identifier(path: NodePath<t.Identifier>) {
        if (!UNSAFE_STORAGE_GLOBALS.has(path.node.name)) {
          return;
        }
        if (path.isReferencedIdentifier()) {
          violations.push(
            CreateViolation(
              'no-unsafe-eval-or-dom',
              'critical',
              path.node,
              `Component "${componentName}" must not access ${path.node.name}. Persist preferences via onSaveUserSettings / UserInfoEngine instead.`,
              TruncateCode(path.parentPath?.toString() ?? path.node.name, 120),
            ),
          );
        }
      },
    });

    return violations;
  }
}
