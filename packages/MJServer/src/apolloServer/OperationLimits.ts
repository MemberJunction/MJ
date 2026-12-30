import { LimitsConfigResolver } from '@memberjunction/core';
import {
    GraphQLError,
    Kind,
    type DocumentNode,
    type FragmentDefinitionNode,
    type SelectionSetNode,
    type ValidationRule,
} from 'graphql';

/** Shared document limits for HTTP operations and WebSocket subscriptions. */
export interface OperationLimits {
    readonly MaxDepth: number;
    readonly MaxAliases: number;
}

// Allow three more field levels beyond the baseline depth to accommodate nested relationship selections.
export const DEFAULT_GRAPHQL_MAX_DEPTH = 15;
// Allow generous alias batching while preventing alias amplification attacks.
export const DEFAULT_GRAPHQL_MAX_ALIASES = 50;

const INTROSPECTION_FIELDS: ReadonlySet<string> = new Set(['__schema', '__type', '__typename']);

function saturatingAdd(a: number, b: number): number {
    const sum = a + b;
    return sum > Number.MAX_SAFE_INTEGER ? Number.MAX_SAFE_INTEGER : sum;
}

function collectFragments(document: DocumentNode): Map<string, FragmentDefinitionNode> {
    const fragments = new Map<string, FragmentDefinitionNode>();
    for (const def of document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) {
            fragments.set(def.name.value, def);
        }
    }
    return fragments;
}

function measureSelectionDepth(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    excludeIntrospection: boolean,
    memo: Map<string, number>,
    visiting: Set<string>
): number {
    if (!selectionSet || selectionSet.selections.length === 0) {
        return 0;
    }
    let maxChildDepth = 0;
    for (const selection of selectionSet.selections) {
        let candidate = 0;
        if (selection.kind === Kind.FIELD) {
            if (excludeIntrospection && INTROSPECTION_FIELDS.has(selection.name.value)) {
                continue;
            }
            candidate = 1 + measureSelectionDepth(selection.selectionSet, fragments, excludeIntrospection, memo, visiting);
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            candidate = measureSelectionDepth(selection.selectionSet, fragments, excludeIntrospection, memo, visiting);
        } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const name = selection.name.value;
            if (visiting.has(name)) {
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                candidate = cached;
            } else {
                const fragment = fragments.get(name);
                if (!fragment) {
                    continue;
                }
                visiting.add(name);
                const fragDepth = measureSelectionDepth(fragment.selectionSet, fragments, excludeIntrospection, memo, visiting);
                visiting.delete(name);
                memo.set(name, fragDepth);
                candidate = fragDepth;
            }
        }
        if (candidate > maxChildDepth) {
            maxChildDepth = candidate;
        }
    }
    return maxChildDepth;
}

/**
 * Recursively computes the maximum selection-set depth across all operations in a document.
 * Memoized and cycle-safe so fragment DAGs and cyclic cliques run in O(V+E) time.
 */
export function MeasureDocumentDepth(
    document: DocumentNode,
    options?: { ExcludeIntrospection?: boolean }
): number {
    const excludeIntrospection = options?.ExcludeIntrospection ?? true;
    const fragments = collectFragments(document);
    const memo = new Map<string, number>();
    let maxDepth = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
            const depth = measureSelectionDepth(def.selectionSet, fragments, excludeIntrospection, memo, new Set<string>());
            if (depth > maxDepth) {
                maxDepth = depth;
            }
        }
    }
    return maxDepth;
}

function countSelectionAliases(
    selectionSet: SelectionSetNode | undefined,
    fragments: Map<string, FragmentDefinitionNode>,
    memo: Map<string, number>,
    visiting: Set<string>
): number {
    if (!selectionSet) {
        return 0;
    }
    let total = 0;
    for (const selection of selectionSet.selections) {
        if (selection.kind === Kind.FIELD) {
            if (selection.alias) {
                total = saturatingAdd(total, 1);
            }
            total = saturatingAdd(total, countSelectionAliases(selection.selectionSet, fragments, memo, visiting));
        } else if (selection.kind === Kind.INLINE_FRAGMENT) {
            total = saturatingAdd(total, countSelectionAliases(selection.selectionSet, fragments, memo, visiting));
        } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
            const name = selection.name.value;
            if (visiting.has(name)) {
                continue;
            }
            const cached = memo.get(name);
            if (cached !== undefined) {
                total = saturatingAdd(total, cached);
                continue;
            }
            const fragment = fragments.get(name);
            if (!fragment) {
                continue;
            }
            visiting.add(name);
            const fragAliases = countSelectionAliases(fragment.selectionSet, fragments, memo, visiting);
            visiting.delete(name);
            memo.set(name, fragAliases);
            total = saturatingAdd(total, fragAliases);
        }
    }
    return total;
}

/**
 * Counts explicit field aliases across all operations and referenced fragments.
 * Memoized and cycle-safe so diamond fragment expansions run in linear time.
 */
export function CountDocumentAliases(document: DocumentNode): number {
    const fragments = collectFragments(document);
    const memo = new Map<string, number>();
    let total = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION) {
            total = saturatingAdd(total, countSelectionAliases(def.selectionSet, fragments, memo, new Set<string>()));
        }
    }
    return total;
}

/** Enforce the same fragment-aware measurements on both transports, even when telemetry is disabled. */
export function CreateOperationLimitRules(limits?: Partial<OperationLimits>): ValidationRule[] {
    const maxDepth = limits?.MaxDepth ?? DEFAULT_GRAPHQL_MAX_DEPTH;
    const maxAliases = limits?.MaxAliases ?? DEFAULT_GRAPHQL_MAX_ALIASES;

    return [context => ({
        Document(document) {
            if (MeasureDocumentDepth(document, { ExcludeIntrospection: false }) > maxDepth) {
                context.reportError(limitError(`GraphQL document exceeds maximum depth of ${maxDepth}.`));
            }
            if (CountDocumentAliases(document) > maxAliases) {
                context.reportError(limitError(`GraphQL document exceeds maximum alias count of ${maxAliases}.`));
            }
            const items = maximumReadItems(document);
            if (!items) return;
            const maxItems = LimitsConfigResolver.Instance.ReadPolicy.MaxBatchItems;
            if (items > maxItems) {
                context.reportError(limitError(`GraphQL document exceeds maximum read batch size of ${maxItems}.`));
            }
        },
    })];
}

export const CreateGraphQLOperationLimitRules = CreateOperationLimitRules;

function limitError(message: string): GraphQLError {
    return new GraphQLError(message, { extensions: { code: 'OPERATION_LIMIT_EXCEEDED' } });
}

export const READ_ROOT_FIELDS: ReadonlySet<string> = new Set([
    'RunView', 'RunViewByName', 'RunViewByID', 'RunDynamicView', 'RunDynamicViews', 'RunViews', 'RunViewsWithCacheCheck',
    'RunViewByNameSystemUser', 'RunViewByIDSystemUser', 'RunDynamicViewSystemUser', 'RunViewsSystemUser',
    'GetQueryDataSystemUser', 'GetQueryDataByNameSystemUser', 'RunQueriesSystemUser', 'RunQueriesWithCacheCheckSystemUser',
    'RunQuery', 'RunQueries', 'GetQueryData', 'GetQueryDataByName', 'RunQueriesByName', 'RunQueriesWithCacheCheck',
]);

/** Only root selections count. Memoize fragment weights so repeated references take constant time. */
function maximumReadItems(document: DocumentNode): number {
    const fragments = new Map<string, SelectionSetNode>();
    for (const def of document.definitions) {
        if (def.kind === Kind.FRAGMENT_DEFINITION) fragments.set(def.name.value, def.selectionSet);
    }
    const weights = new Map<SelectionSetNode, number>();
    function weight(set: SelectionSetNode): number {
        const cached = weights.get(set);
        if (cached != null) return cached;
        weights.set(set, 0); // GraphQL validates fragment cycles separately.
        let count = 0;
        for (const selection of set.selections) {
            if (selection.kind === Kind.FIELD) {
                if (!READ_ROOT_FIELDS.has(selection.name.value)) continue;
                let items = 0;
                for (const arg of selection.arguments ?? []) {
                    if (arg.value.kind === Kind.LIST) items += arg.value.values.length;
                }
                count += Math.max(1, items);
            } else {
                const nested = selection.kind === Kind.INLINE_FRAGMENT ? selection.selectionSet : fragments.get(selection.name.value);
                if (nested) count += weight(nested);
            }
        }
        weights.set(set, count);
        return count;
    }
    let maximum = 0;
    for (const def of document.definitions) {
        if (def.kind === Kind.OPERATION_DEFINITION && def.operation === 'query') maximum = Math.max(maximum, weight(def.selectionSet));
    }
    return maximum;
}
