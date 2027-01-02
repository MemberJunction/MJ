import { Traverse, NodePath } from '../lint-utils';
import { RegisterClass } from '@memberjunction/global';
import * as t from '@babel/types';
import { BaseLintRule } from '../lint-rule';
import { Violation } from '../component-linter';
import type { ComponentSpec } from '@memberjunction/interactive-component-types';
import type { LinterOptions } from '../linter-options';

/**
 * Rule: utilities-api-validation
 *
 * Validates that components only access valid properties and methods
 * on the utilities object (rv, rq, md, ai) and their sub-objects.
 *
 * Valid API surface:
 * - utilities.rv: RunView(), RunViews()
 * - utilities.rq: RunQuery()
 * - utilities.md: GetEntityObject(), Entities
 * - utilities.ai: ExecutePrompt(), EmbedText(), Decide(), VectorService
 *
 * Severity: critical
 * Applies to: all components
 */
@RegisterClass(BaseLintRule, 'utilities-api-validation')
export class UtilitiesApiValidationRule extends BaseLintRule {
  get Name() { return 'utilities-api-validation'; }
  get AppliesTo(): 'all' | 'child' | 'root' { return 'all'; }

  Test(ast: t.File, _componentName?: string, _componentSpec?: ComponentSpec, options?: LinterOptions): Violation[] {
    const violations: Violation[] = [];
    const isLegacyTarget = options?.Target === 'legacy';

    // Define the utilities API surface for the target contract
    const utilitiesAPI: Record<string, { methods: Set<string>; properties: Set<string> }> = {
      rv: { methods: new Set(['RunView', 'RunViews']), properties: new Set() },
      rq: { methods: new Set(['RunQuery']), properties: new Set() },
      md: { methods: new Set(['GetEntityObject']), properties: new Set(['Entities']) },
      ai: {
        methods: isLegacyTarget ? new Set(['ExecutePrompt', 'EmbedText']) : new Set(['ExecutePrompt', 'EmbedText', 'Decide']),
        properties: new Set(['VectorService']),
      },
      ...(isLegacyTarget
        ? {}
        : {
            views: {
              methods: new Set([
                'GetView',
                'ListViewsForEntity',
                'SearchViews',
                'ExecuteView',
                'BuildFilterPills',
                'RemoveFilterPill',
                'GroupForKanban',
                'ResolveKanbanFields',
                'AggregateForPivot',
                'GenerateCardTemplate',
                'FormatFieldValue',
              ]),
              properties: new Set(),
            },
            queries: {
              methods: new Set(['GetQuery', 'ListQueries', 'SearchQueries', 'ExecuteQuery']),
              properties: new Set(),
            },
            ops: {
              methods: new Set(['Execute']),
              properties: new Set(),
            },
          }),
    };

    const validUtilityProps = new Set(Object.keys(utilitiesAPI));
    // In legacy mode, utilities.views and utilities.queries are reported with explicit target cause
    // by `legacy-target-contract`; skip emitting a duplicate generic error here.
    const deferredToLegacyContract = new Set(['views', 'queries']);

    Traverse(ast, {
      // Check for utilities.* property access
      MemberExpression(path: NodePath<t.MemberExpression>) {
        // Check for direct utilities.* access
        if (t.isIdentifier(path.node.object) && path.node.object.name === 'utilities') {
          if (t.isIdentifier(path.node.property)) {
            const propName = path.node.property.name;

            if (!validUtilityProps.has(propName) && !(isLegacyTarget && deferredToLegacyContract.has(propName))) {
              const validList = isLegacyTarget
                ? 'rv (RunView), rq (RunQuery), md (Metadata), ai (AI Tools)'
                : 'rv (RunView), rq (RunQuery), md (Metadata), ai (AI Tools), views (Viewing), queries (Querying), ops (Operations)';
              violations.push({
                rule: 'utilities-api-validation',
                severity: 'critical',
                line: path.node.loc?.start.line || 0,
                column: path.node.loc?.start.column || 0,
                message: `Invalid utilities property '${propName}'. Valid properties are: ${validList}`,
                code: `utilities.${propName}`,
              });
            }
          }
          return; // Don't check deeper for this node
        }

        // Check for utilities.{rv|rq|md|ai}.property access (non-call)
        if (t.isCallExpression(path.parent) && path.parent.callee === path.node) {
          return; // Skip - this is a method call, handled below
        }

        if (
          t.isMemberExpression(path.node.object) &&
          t.isIdentifier(path.node.object.object) &&
          path.node.object.object.name === 'utilities' &&
          t.isIdentifier(path.node.object.property) &&
          t.isIdentifier(path.node.property)
        ) {
          const utilityName = path.node.object.property.name;
          const propName = path.node.property.name;
          const api = utilitiesAPI[utilityName];

          if (api && !api.properties.has(propName) && !api.methods.has(propName)) {
            const validItems = [
              ...Array.from(api.methods).map((m) => `${m}()`),
              ...Array.from(api.properties),
            ];
            violations.push({
              rule: 'utilities-api-validation',
              severity: 'critical',
              line: path.node.loc?.start.line || 0,
              column: path.node.loc?.start.column || 0,
              message: `Invalid access '${propName}' on utilities.${utilityName}. Valid: ${validItems.join(', ')}`,
              code: `utilities.${utilityName}.${propName}`,
            });
          }
        }
      },

      // Check for utilities.{rv|rq|md|ai}.method() calls
      CallExpression(path: NodePath<t.CallExpression>) {
        if (t.isMemberExpression(path.node.callee)) {
          const callee = path.node.callee;

          if (
            t.isMemberExpression(callee.object) &&
            t.isIdentifier(callee.object.object) &&
            callee.object.object.name === 'utilities' &&
            t.isIdentifier(callee.object.property) &&
            t.isIdentifier(callee.property)
          ) {
            const utilityName = callee.object.property.name;
            const methodName = callee.property.name;
            const api = utilitiesAPI[utilityName];

            if (api && !api.methods.has(methodName)) {
              const validMethods = Array.from(api.methods).join(', ');
              violations.push({
                rule: 'utilities-api-validation',
                severity: 'critical',
                line: path.node.loc?.start.line || 0,
                column: path.node.loc?.start.column || 0,
                message: `Invalid method '${methodName}' on utilities.${utilityName}. Valid methods: ${validMethods}`,
                code: `utilities.${utilityName}.${methodName}()`,
              });
            }
          }
        }
      },
    });

    return violations;
    }
}
