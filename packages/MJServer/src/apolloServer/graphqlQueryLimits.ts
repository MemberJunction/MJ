/**
 * @fileoverview Configurable GraphQL AST validation rules enforcing query depth and alias caps
 * to prevent GraphQL DoS / alias-amplification attacks (SEC-29).
 *
 * Fragment-aware and cycle-safe: handles named fragments, inline fragments, and recursive
 * fragment cycles without infinite recursion.
 *
 * @module @memberjunction/server
 */

import {
    GraphQLError,
    Kind,
    type FragmentDefinitionNode,
    type SelectionSetNode,
    type ValidationContext,
    type ValidationRule,
} from 'graphql';

/** Default hard ceiling on GraphQL query selection-set nesting depth (accommodates deep Explorer/introspection trees while blocking recursive DoS nesting). */
export const DEFAULT_MAX_GRAPHQL_QUERY_DEPTH = 15; // Safe operational ceiling for deep MJ Explorer queries while blocking recursive nesting DoS

/** Default hard ceiling on explicit GraphQL field aliases per operation (allows normal dashboard batching while blocking alias amplification). */
export const DEFAULT_MAX_GRAPHQL_QUERY_ALIASES = 50; // Allows normal batched UI queries while preventing hundreds-of-aliases amplification

const INTROSPECTION_FIELD_NAMES = new Set(['__schema', '__type', '__typename']);

/** Configuration for Apollo Server GraphQL query-limit validation rules. */
export interface GraphQLQueryLimitsConfig {
    /** Master switch; defaults to `true`. */
    Enabled?: boolean;
    /** Maximum allowed selection-set nesting depth (default {@link DEFAULT_MAX_GRAPHQL_QUERY_DEPTH}). Set `0` to disable depth checks. */
    MaxDepth?: number;
    /** Maximum allowed explicit aliases per operation (default {@link DEFAULT_MAX_GRAPHQL_QUERY_ALIASES}). Set `0` to disable alias checks. */
    MaxAliases?: number;
    /** Whether introspection fields (`__schema`, `__type`, `__typename`) are excluded from depth/alias counting (default `true`). */
    ExcludeIntrospection?: boolean;
}

interface DepthEvalResult {
    Depth: number;
    HitCycle: boolean;
}

function measureRelativeMaxDepth(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    excludeIntrospection: boolean,
    visiting: Set<string>,
    memo: Map<string, number>,
    cap: number
): DepthEvalResult {
    if (!selectionSet || selectionSet.selections.length === 0) {
        return { Depth: 0, HitCycle: false };
    }
    const clampLimit = cap + 1;
    let maxDepth = 0;
    let hitCycle = false;
    for (const sel of selectionSet.selections) {
        if (sel.kind === Kind.FIELD) {
            if (excludeIntrospection && INTROSPECTION_FIELD_NAMES.has(sel.name.value)) {
                continue;
            }
            let childDepth = 1;
            if (sel.selectionSet) {
                const sub = measureRelativeMaxDepth(
                    sel.selectionSet,
                    fragments,
                    excludeIntrospection,
                    visiting,
                    memo,
                    cap
                );
                if (sub.HitCycle) {
                    hitCycle = true;
                }
                childDepth = Math.min(clampLimit, 1 + sub.Depth);
            }
            if (childDepth > maxDepth) {
                maxDepth = childDepth;
            }
        } else if (sel.kind === Kind.INLINE_FRAGMENT) {
            const sub = measureRelativeMaxDepth(
                sel.selectionSet,
                fragments,
                excludeIntrospection,
                visiting,
                memo,
                cap
            );
            if (sub.HitCycle) {
                hitCycle = true;
            }
            if (sub.Depth > maxDepth) {
                maxDepth = sub.Depth;
            }
        } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
            const name = sel.name.value;
            if (visiting.has(name)) {
                hitCycle = true;
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                if (cached > maxDepth) {
                    maxDepth = cached;
                }
                continue;
            }
            const frag = fragments.get(name);
            if (!frag) {
                continue;
            }
            visiting.add(name);
            const sub = measureRelativeMaxDepth(
                frag.selectionSet,
                fragments,
                excludeIntrospection,
                visiting,
                memo,
                cap
            );
            visiting.delete(name);
            const clamped = Math.min(clampLimit, sub.Depth);
            if (!sub.HitCycle) {
                memo.set(name, clamped);
            } else {
                hitCycle = true;
            }
            if (clamped > maxDepth) {
                maxDepth = clamped;
            }
        }
        if (maxDepth >= clampLimit) {
            return { Depth: clampLimit, HitCycle: hitCycle };
        }
    }
    return { Depth: maxDepth, HitCycle: hitCycle };
}

interface AliasEvalResult {
    Count: number;
    HitCycle: boolean;
}

function countAliasesMemoized(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    excludeIntrospection: boolean,
    visiting: Set<string>,
    memo: Map<string, number>,
    cap: number
): AliasEvalResult {
    if (!selectionSet || selectionSet.selections.length === 0) {
        return { Count: 0, HitCycle: false };
    }
    const clampLimit = cap + 1;
    let total = 0;
    let hitCycle = false;
    for (const sel of selectionSet.selections) {
        if (sel.kind === Kind.FIELD) {
            if (excludeIntrospection && INTROSPECTION_FIELD_NAMES.has(sel.name.value)) {
                continue;
            }
            if (sel.alias) {
                total = Math.min(clampLimit, total + 1);
                if (total >= clampLimit) {
                    return { Count: clampLimit, HitCycle: hitCycle };
                }
            }
            if (sel.selectionSet) {
                const sub = countAliasesMemoized(
                    sel.selectionSet,
                    fragments,
                    excludeIntrospection,
                    visiting,
                    memo,
                    cap
                );
                if (sub.HitCycle) {
                    hitCycle = true;
                }
                total = Math.min(clampLimit, total + sub.Count);
                if (total >= clampLimit) {
                    return { Count: clampLimit, HitCycle: hitCycle };
                }
            }
        } else if (sel.kind === Kind.INLINE_FRAGMENT) {
            const sub = countAliasesMemoized(
                sel.selectionSet,
                fragments,
                excludeIntrospection,
                visiting,
                memo,
                cap
            );
            if (sub.HitCycle) {
                hitCycle = true;
            }
            total = Math.min(clampLimit, total + sub.Count);
            if (total >= clampLimit) {
                return { Count: clampLimit, HitCycle: hitCycle };
            }
        } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
            const name = sel.name.value;
            if (visiting.has(name)) {
                hitCycle = true;
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                total = Math.min(clampLimit, total + cached);
                if (total >= clampLimit) {
                    return { Count: clampLimit, HitCycle: hitCycle };
                }
                continue;
            }
            const frag = fragments.get(name);
            if (!frag) {
                continue;
            }
            visiting.add(name);
            const sub = countAliasesMemoized(
                frag.selectionSet,
                fragments,
                excludeIntrospection,
                visiting,
                memo,
                cap
            );
            visiting.delete(name);
            const clamped = Math.min(clampLimit, sub.Count);
            if (!sub.HitCycle) {
                memo.set(name, clamped);
            } else {
                hitCycle = true;
            }
            total = Math.min(clampLimit, total + clamped);
            if (total >= clampLimit) {
                return { Count: clampLimit, HitCycle: hitCycle };
            }
        }
    }
    return { Count: total, HitCycle: hitCycle };
}

function collectFragmentsFromContext(context: ValidationContext): Map<string, FragmentDefinitionNode> {
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const def of context.getDocument().definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
            fragments.set(def.name.value, def);
        }
    }
    return fragments;
}

/**
 * Creates a GraphQL `ValidationRule` that rejects any operation whose selection-set depth
 * exceeds `maxDepth`.
 */
export function CreateMaxDepthValidationRule(maxDepth: number, excludeIntrospection = true): ValidationRule {
    return (context: ValidationContext) => {
        const fragments = collectFragmentsFromContext(context);
        const depthMemo = new Map<string, number>();
        return {
            OperationDefinition(node) {
                const { Depth: depth } = measureRelativeMaxDepth(
                    node.selectionSet,
                    fragments,
                    excludeIntrospection,
                    new Set(),
                    depthMemo,
                    maxDepth
                );
                if (depth > maxDepth) {
                    context.reportError(
                        new GraphQLError(`Query depth ${depth} exceeds maximum allowed depth of ${maxDepth}.`, {
                            nodes: node,
                            extensions: { code: 'GRAPHQL_DEPTH_LIMIT_EXCEEDED', maxDepth, depth },
                        })
                    );
                }
            },
        };
    };
}

/**
 * Creates a GraphQL `ValidationRule` that rejects any operation whose explicit field alias count
 * (including aliases expanded through fragment spreads) exceeds `maxAliases`.
 */
export function CreateMaxAliasesValidationRule(maxAliases: number, excludeIntrospection = true): ValidationRule {
    return (context: ValidationContext) => {
        const fragments = collectFragmentsFromContext(context);
        const aliasMemo = new Map<string, number>();
        return {
            OperationDefinition(node) {
                const { Count: aliasCount } = countAliasesMemoized(
                    node.selectionSet,
                    fragments,
                    excludeIntrospection,
                    new Set(),
                    aliasMemo,
                    maxAliases
                );
                if (aliasCount > maxAliases) {
                    context.reportError(
                        new GraphQLError(`Query alias count exceeds maximum allowed aliases of ${maxAliases}.`, {
                            nodes: node,
                            extensions: { code: 'GRAPHQL_ALIAS_LIMIT_EXCEEDED', maxAliases },
                        })
                    );
                }
            },
        };
    };
}

/**
 * Builds the configured list of GraphQL query-limit `ValidationRule`s for Apollo Server.
 */
export function CreateGraphQLQueryLimitValidationRules(config?: GraphQLQueryLimitsConfig): ValidationRule[] {
    if (config?.Enabled === false) {
        return [];
    }
    const excludeIntrospection = config?.ExcludeIntrospection ?? true;
    const maxDepth = config?.MaxDepth ?? DEFAULT_MAX_GRAPHQL_QUERY_DEPTH;
    const maxAliases = config?.MaxAliases ?? DEFAULT_MAX_GRAPHQL_QUERY_ALIASES;
    const rules: ValidationRule[] = [];
    if (maxDepth > 0) {
        rules.push(CreateMaxDepthValidationRule(maxDepth, excludeIntrospection));
    }
    if (maxAliases > 0) {
        rules.push(CreateMaxAliasesValidationRule(maxAliases, excludeIntrospection));
    }
    return rules;
}
