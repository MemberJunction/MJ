import { Traverse, NodePath } from '../lint-utils';
import * as t from '@babel/types';
import { RegisterClass } from '@memberjunction/global';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';

/**
 * Rule: no-explicit-any
 *
 * Forbids explicit TypeScript `any` type annotations (`props: any`, `x as any`,
 * `useState<any>()`, `Record<string, any>`, etc.). When Gate G8 (`TypeCheckTsxComponentSpec`)
 * runs on a TSX/TS component, Gate G8 emits `no-explicit-any` directly and `ComponentLinter`
 * skips this Babel pass to avoid duplicate diagnostics; when `skipTsxTypeCheck: true` is used,
 * this rule remains active so `any` escape hatches are still rejected.
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'no-explicit-any')
export class NoExplicitAnyRule extends BaseLintRule {
  get Name() {
    return 'no-explicit-any';
  }
  get AppliesTo(): 'all' | 'child' | 'root' {
    return 'all';
  }

  Test(ast: t.File, componentName: string): Violation[] {
    const violations: Violation[] = [];

    Traverse(ast, {
      TSAnyKeyword(path: NodePath<t.TSAnyKeyword>) {
        const parent = path.parent;
        const snippet = t.isTSAsExpression(parent)
          ? '... as any'
          : t.isTSTypeAssertion(parent)
            ? '<any>...'
            : t.isTSArrayType(parent)
              ? 'any[]'
              : t.isTSTypeAnnotation(parent)
                ? ': any'
                : 'any';
        violations.push({
          rule: 'no-explicit-any',
          severity: 'critical',
          line: path.node.loc?.start.line || 0,
          column: path.node.loc?.start.column || 0,
          message: `Component "${componentName}" uses explicit "any" type at line ${path.node.loc?.start.line || 0}. Use "unknown", "MJJsonValue", "MJRunViewCellValue", or the generated spec row/props type instead.`,
          code: snippet,
        });
      },
    });

    return violations;
  }
}
