/**
 * @fileoverview The shape of an `MJ: AI Agent Relationships` row's `SubAgentOutputMapping`, which
 * files a related sub-agent's result back into its parent's payload.
 *
 * Each key is a path in the sub-agent's result (`*` for the whole result). Each value names where
 * it goes in the parent payload (`*` for the payload root), either as a plain path string or as an
 * object that also says how the value is merged:
 *
 * ```json
 * {
 *   "dependencies": { "to": "dependencies", "merge": "replace" },
 *   "technicalDesign": "technicalDesign"
 * }
 * ```
 *
 * @module @memberjunction/ai-core-plus
 */

/**
 * How one mapped value is merged into the parent payload.
 *
 * - `update` (the default): merged into what is there. Objects merge key by key and arrays merge
 *   position by position, so nothing the parent already holds is removed.
 * - `replace`: the value overwrites what is at the target path. An item or key the sub-agent dropped
 *   is gone from the parent afterwards.
 */
export type SubAgentOutputMergeMode = 'update' | 'replace';

/** The object form of an output mapping entry. */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface SubAgentOutputMappingTarget {
    /** Path in the parent payload the value is written to, or `*` for the payload root. */
    to: string;
    /** How the value is merged. Omitted means `update`. */
    merge?: SubAgentOutputMergeMode;
}

/** One output mapping entry: a parent path string (merged as `update`), or the object form. */
export type SubAgentOutputMappingEntry = string | SubAgentOutputMappingTarget;

/** A parsed `SubAgentOutputMapping`: sub-agent result path → where it goes in the parent payload. */
export type SubAgentOutputMapping = Record<string, SubAgentOutputMappingEntry>;

/** An output mapping entry with its defaults applied. */
export interface ResolvedSubAgentOutputTarget {
    To: string;
    Merge: SubAgentOutputMergeMode;
}

/** The outcome of reading one output mapping entry: the resolved target, or why it can't be used. */
export interface SubAgentOutputTargetParseResult {
    /** Set when the entry is usable. */
    Target?: ResolvedSubAgentOutputTarget;
    /** Set when it isn't, saying why. */
    Error?: string;
}

const MERGE_MODES: ReadonlySet<string> = new Set<SubAgentOutputMergeMode>(['update', 'replace']);

/**
 * Reads one output mapping entry, as parsed from the row's JSON, into its target path and merge mode.
 *
 * A string is a target path merged as `update`. An object needs a non-empty string `to`, and its
 * `merge`, when present, must be `update` or `replace`. A `replace` target can't use the `[]` append
 * suffix, because appending one item and replacing the list contradict each other.
 */
export function ParseSubAgentOutputTarget(entry: unknown): SubAgentOutputTargetParseResult {
    if (typeof entry === 'string') {
        return entry.length > 0
            ? { Target: { To: entry, Merge: 'update' } }
            : { Error: 'the target path is empty' };
    }
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
        return { Error: 'an entry must be a path string or an object with a "to" path' };
    }
    const { to, merge } = entry as { to?: unknown; merge?: unknown };
    if (typeof to !== 'string' || to.length === 0) {
        return { Error: 'an object entry needs a non-empty string "to"' };
    }
    if (merge !== undefined && (typeof merge !== 'string' || !MERGE_MODES.has(merge))) {
        return { Error: `"merge" must be "update" or "replace", not ${JSON.stringify(merge)}` };
    }
    const mode: SubAgentOutputMergeMode = merge === 'replace' ? 'replace' : 'update';
    if (mode === 'replace' && to.includes('[]')) {
        return { Error: `"${to}" appends with [], which can't be combined with "merge": "replace"` };
    }
    return { Target: { To: to, Merge: mode } };
}
