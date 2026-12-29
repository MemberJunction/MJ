import { GraphEngine, SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY } from '@memberjunction/core-entities';
import { IsValidUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { SearchContext } from './search.types';

/** Parsed dynamic graph scoping knobs from `ScopeConfig`. */
export interface DynamicGraphConfig {
    GraphIdDimension: string;
    TenantScopedGraphs: boolean;
}

/**
 * Extracts `graphIdDimension` and `tenantScopedGraphs` from a parsed `ScopeConfig` bag.
 */
export function ReadDynamicGraphConfig(
    scopeConfig: Record<string, unknown> | null | undefined,
): DynamicGraphConfig {
    const GraphIdDimension =
        typeof scopeConfig?.['graphIdDimension'] === 'string' ? scopeConfig['graphIdDimension'].trim() : '';
    const TenantScopedGraphs = scopeConfig?.['tenantScopedGraphs'] === true;
    return { GraphIdDimension, TenantScopedGraphs };
}

/**
 * True when `scopeConfig` configures dynamic graph scoping (`graphIdDimension` or
 * `tenantScopedGraphs`) and the scope has not retired to governed `MJ: Search Scope Graphs`.
 */
export function HasDynamicGraphScopingConfig(
    scopeConfig: Record<string, unknown> | null | undefined,
): boolean {
    if (!scopeConfig || scopeConfig[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] === true) {
        return false;
    }
    const { GraphIdDimension, TenantScopedGraphs } = ReadDynamicGraphConfig(scopeConfig);
    return GraphIdDimension.length > 0 || TenantScopedGraphs;
}

/**
 * Reads and validates graph UUIDs from `searchContext.SecondaryScopes[dimensionName]`.
 *
 * Accepts a single UUID string or an array of UUID strings. Fails closed (returns `[]`)
 * when the dimension is missing, empty, or contains any non-string or non-UUID value so
 * malformed context entries cannot fall back to name-based lookup or widen access.
 */
export function ReadDimensionGraphIds(
    searchContext: SearchContext | undefined,
    dimensionName: string,
): string[] {
    const dimName = dimensionName.trim();
    if (!dimName) {
        return [];
    }
    const raw = searchContext?.SecondaryScopes?.[dimName];
    if (raw === undefined || raw === null) {
        return [];
    }
    const values = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : null;
    if (values === null || values.length === 0) {
        return [];
    }
    const seen = new UUIDSet();
    const out: string[] = [];
    for (const v of values) {
        if (typeof v !== 'string') {
            return [];
        }
        const trimmed = v.trim();
        if (!trimmed || !IsValidUUID(trimmed)) {
            return [];
        }
        if (!seen.Has(trimmed)) {
            seen.Add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}

/**
 * Resolves active graph IDs from the in-memory `GraphEngine.Instance.Graphs` snapshot matching
 * the caller's `PrimaryScopeRecordID` (and `PrimaryScopeEntityID` when supplied), optionally
 * including truly global graphs (`ScopeRecordID` and `ScopeEntityID` both empty) when
 * `includeGlobalGraphs === true`.
 *
 * Caller notes:
 * - Reads the cached `GraphEngine.Instance.Graphs` snapshot (unlike live `RunViews` queries),
 *   so newly created or updated graphs appear once `GraphEngine` refreshes.
 * - Omitting `PrimaryScopeEntityID` matches *any* `ScopeEntityID` carrying the same
 *   `ScopeRecordID`. For strict multi-tenant isolation, always pass both `PrimaryScopeEntityID`
 *   and `PrimaryScopeRecordID` with `includeGlobalGraphs: false` (the default).
 * - **Not a standalone isolation boundary:** `PrimaryScopeRecordID` / `PrimaryScopeEntityID` come
 *   from `SearchContext` (caller-supplied unless bound server-side). Without governed
 *   `MJ: Search Scope Graphs` rows, `tenantScopedGraphs` is a scoping/relevance filter bounded by
 *   per-graph `Read` permissions; multi-tenant isolation still relies on per-graph `Read`
 *   enforcement and/or tenant-scoped `MJ: Search Scope Permissions` / server-bound primary scope.
 *   `SearchEngine` enforces that `ScopeConfig.graphIdDimension` is declared `trust: 'ServerDerived'`
 *   (or `restricts: true`, non-advisory) in `SearchContextConfig` and fails closed otherwise.
 * - **Non-global scopes only:** Dynamic graph scoping keys have no effect on scopes with
 *   `IsGlobal = true`, which run unconstrained.
 *
 * Fails closed (`[]`) whenever `GraphEngine.Instance.Loaded` is false or neither a
 * `PrimaryScopeRecordID` nor `includeGlobalGraphs === true` is present.
 */
export function ResolveTenantGraphIdsFromEngine(
    scopeConfig: Record<string, unknown> | null | undefined,
    searchContext: SearchContext | undefined,
): string[] {
    if (!GraphEngine.Instance.Loaded) {
        return [];
    }
    const primaryRecordId =
        typeof searchContext?.PrimaryScopeRecordID === 'string'
            ? searchContext.PrimaryScopeRecordID.trim()
            : '';
    const primaryEntityId =
        typeof searchContext?.PrimaryScopeEntityID === 'string'
            ? searchContext.PrimaryScopeEntityID.trim()
            : '';
    const includeGlobal = scopeConfig?.['includeGlobalGraphs'] === true;
    if (!primaryRecordId && !includeGlobal) {
        return [];
    }
    const activeGraphs = GraphEngine.Instance.Graphs ?? [];
    const out: string[] = [];
    const seen = new UUIDSet();
    for (const g of activeGraphs) {
        if (!g?.ID || g.Status !== 'Active') {
            continue;
        }
        const scopeRecord = g.ScopeRecordID?.trim() ?? '';
        const scopeEntity = g.ScopeEntityID?.trim() ?? '';
        const isGlobalMatch = includeGlobal && scopeRecord.length === 0 && scopeEntity.length === 0;
        const isTenantMatch =
            primaryRecordId.length > 0 &&
            scopeRecord.length > 0 &&
            UUIDsEqual(scopeRecord, primaryRecordId) &&
            (primaryEntityId.length === 0 || (scopeEntity.length > 0 && UUIDsEqual(scopeEntity, primaryEntityId)));
        if ((isTenantMatch || isGlobalMatch) && !seen.Has(g.ID)) {
            seen.Add(g.ID);
            out.push(g.ID);
        }
    }
    return out;
}
