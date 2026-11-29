import { RegisterClass } from '@memberjunction/global';
import * as t from '@babel/types';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import { Traverse, NodePath, CreateViolation, TruncateCode } from '../lint-utils';

const UNSAFE_DOM_WRITE_PROPS = new Set(['innerHTML', 'outerHTML']);
const UNSAFE_STORAGE_GLOBALS = new Set(['localStorage', 'sessionStorage']);
const UNSAFE_DOCUMENT_METHODS = new Set(['write', 'writeln']);
const UNSAFE_TIMER_FUNCTIONS = new Set(['setTimeout', 'setInterval']);

function getUnsafeTimerCallName(callee: t.Expression | t.V8IntrinsicIdentifier): string | null {
  if (t.isIdentifier(callee) && UNSAFE_TIMER_FUNCTIONS.has(callee.name)) {
    return `${callee.name}()`;
  }
  if (
    t.isMemberExpression(callee) &&
    t.isIdentifier(callee.object) &&
    (callee.object.name === 'window' || callee.object.name === 'globalThis') &&
    t.isIdentifier(callee.property) &&
    UNSAFE_TIMER_FUNCTIONS.has(callee.property.name)
  ) {
    return `${callee.object.name}.${callee.property.name}()`;
  }
  return null;
}

/**
 * Rule: no-unsafe-eval-or-dom
 *
 * Security and policy rule enforcing sandbox hygiene across JSX and TSX interactive components:
 * - Blocks `eval(...)`, `window.eval(...)`, `globalThis.eval(...)`, `new Function(...)` / `Function(...)`,
 *   and string/template-literal `setTimeout(...)` / `setInterval(...)` calls
 * - Blocks `dangerouslySetInnerHTML`, `.innerHTML = ...`, `.outerHTML = ...`, `document.write(...)`, `document.cookie`
 * - Blocks direct `localStorage` and `sessionStorage` access (components must use `savedUserSettings` / `onSaveUserSettings`)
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

        if (t.isMemberExpression(callee) && t.isIdentifier(callee.property)) {
          if (callee.property.name === 'eval' && t.isIdentifier(callee.object) && (callee.object.name === 'window' || callee.object.name === 'globalThis')) {
            violations.push(
              CreateViolation(
                'no-unsafe-eval-or-dom',
                'critical',
                path.node,
                `Component "${componentName}" must not call ${callee.object.name}.eval(). Dynamic code execution is prohibited.`,
                TruncateCode(path.toString(), 120),
              ),
            );
            return;
          }

          if (t.isIdentifier(callee.object) && callee.object.name === 'document' && UNSAFE_DOCUMENT_METHODS.has(callee.property.name)) {
            violations.push(
              CreateViolation(
                'no-unsafe-eval-or-dom',
                'critical',
                path.node,
                `Component "${componentName}" must not call document.${callee.property.name}(). Direct DOM injection is prohibited.`,
                TruncateCode(path.toString(), 120),
              ),
            );
          }
        }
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
        if (t.isMemberExpression(left) && t.isIdentifier(left.property) && UNSAFE_DOM_WRITE_PROPS.has(left.property.name)) {
          violations.push(
            CreateViolation(
              'no-unsafe-eval-or-dom',
              'critical',
              path.node,
              `Component "${componentName}" must not assign to .${left.property.name}. Direct HTML injection is prohibited.`,
              TruncateCode(path.toString(), 120),
            ),
          );
        }
      },

      MemberExpression(path: NodePath<t.MemberExpression>) {
        const { object, property } = path.node;
        if (t.isIdentifier(object) && object.name === 'document' && t.isIdentifier(property) && property.name === 'cookie') {
          violations.push(
            CreateViolation(
              'no-unsafe-eval-or-dom',
              'critical',
              path.node,
              `Component "${componentName}" must not access document.cookie.`,
              TruncateCode(path.toString(), 120),
            ),
          );
        }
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
