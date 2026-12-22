/**
 * @fileoverview Semantic Graph search provider (`GraphSearchProvider`) for the SearchEngine RRF pipeline.
 *
 * Resolves seed nodes for the query, expands their bounded neighborhood through the registered
 * {@link IGraphExpansionService} (`@memberjunction/core-entities`, backed by `GraphEngine`), and returns
 * the reached nodes as a `SemanticGraph` lane ranked by hop-attenuated RRF.
 *
 * @module @memberjunction/search-engine
 */

import { LogError, UserInfo } from '@memberjunction/core';
import {
    ClampGraphDepth,
    ClampGraphMaxNodes,
    ComputeGraphPathWeight,
    ComputeGraphRRFScore,
    FormatGraphNodeBreadcrumb,
    GetRegisteredGraphExpansionService,
    GraphEngine,
    SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY,
    type GraphExpandedNode,
    type IGraphExpansionService,
} from '@memberjunction/core-entities';
import { NormalizeUUID, RegisterClass, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { BaseSearchProvider, SearchProviderConfig } from './ISearchProvider';
import { ScopeConstraints, ScopeGraphConstraint, SearchFilters, SearchResultItem, SearchSource } from './search.types';
import type { LaneKind } from './ScopeExplanation';
import {
    HasDynamicGraphScopingConfig,
    ReadDimensionGraphIds,
    ReadDynamicGraphConfig,
    ResolveTenantGraphIdsFromEngine,
} from './dynamicGraphScoping';

/** Default graph lane knobs (`plans/next-gen-ai-agents-and-durable-graphs.md` WS-4.2). */
const DEFAULT_MAX_DEPTH = 2;
const DEFAULT_MAX_NODES = 25;
const DEFAULT_MIN_WEIGHT = 0.25;

/**
 * Semantic Graph RRF lane in `SearchEngine`.
 *
 * 1. **Seeds**: `IGraphExpansionService.ResolveSeeds` — canon concepts whose name or synonyms match the
 *    query (checked as the caller) and entities named in the query. Content-chunk hits from the other
 *    lanes are not seeds: the engine runs lanes in parallel, so none exist yet when this lane runs.
 * 2. **Expansion**: `Expand` with `MaxDepth 2`, `MaxNodes 25`, `MinWeight 0.25` by default. Visibility is
 *    enforced by the service during traversal for the caller AND every audience reader
 *    (`ScopeConstraints.AudienceReaders`), so this provider does no permission checks of its own; the
 *    engine's permission and audience passes still run on the fused results.
 * 3. **Ranking**: hop-attenuated RRF, `1 / (k + seedRank + 15 × hops) × product(edge.Weight) × seedScore`,
 *    keeping nodes whose path weight (`product(edge.Weight) × seedScore`) is at least `MinWeight`, with a
 *    provenance breadcrumb in the snippet.
 *
 * Available only when a graph expansion service is registered (a server registers one at startup); with
 * no active graph the service returns no seeds, so the lane is a no-op.
 */
@RegisterClass(BaseSearchProvider, 'GraphSearchProvider')
export class GraphSearchProvider extends BaseSearchProvider {
    public readonly SourceType: SearchSource = 'SemanticGraph';
    /** Reads the scope's `Graph` lane (`MJ: Search Scope Graphs`, D8 / U4). */
    public override readonly ConsumesLaneKinds: readonly LaneKind[] = ['Graph'];

    private expansionServiceOverride: IGraphExpansionService | null = null;
    private defaultGraphNames: readonly string[] | undefined;
    private maxDepth = DEFAULT_MAX_DEPTH;
    private maxNodes = DEFAULT_MAX_NODES;
    private minWeight = DEFAULT_MIN_WEIGHT;
    private edgeTypeFilter: readonly string[] | undefined;

    constructor(expansionService?: IGraphExpansionService) {
        super();
        if (expansionService) {
            this.expansionServiceOverride = expansionService;
        }
    }

    /** The service this lane expands through: an explicit override, else the registered one. */
    public get ExpansionService(): IGraphExpansionService | null {
        return this.expansionServiceOverride ?? GetRegisteredGraphExpansionService();
    }

    public set ExpansionService(service: IGraphExpansionService | null) {
        this.expansionServiceOverride = service;
    }

    public override async Initialize(config: SearchProviderConfig, contextUser: UserInfo): Promise<void> {
        await super.Initialize(config, contextUser);
        const providerCfg = config.ProviderConfig;
        if (!providerCfg) {
            return;
        }
        if (Array.isArray(providerCfg['graphNames'])) {
            this.defaultGraphNames = providerCfg['graphNames'].filter((g): g is string => typeof g === 'string');
        }
        if (typeof providerCfg['maxDepth'] === 'number') {
            this.maxDepth = ClampGraphDepth(providerCfg['maxDepth']);
        }
        if (typeof providerCfg['maxNodes'] === 'number') {
            this.maxNodes = ClampGraphMaxNodes(providerCfg['maxNodes']);
        }
        if (typeof providerCfg['minWeight'] === 'number' && providerCfg['minWeight'] >= 0) {
            this.minWeight = Math.min(1, providerCfg['minWeight']);
        }
        if (Array.isArray(providerCfg['edgeTypeFilter'])) {
            this.edgeTypeFilter = providerCfg['edgeTypeFilter'].filter((e): e is string => typeof e === 'string');
        }
    }

    public override IsAvailable(): boolean {
        return this.ExpansionService != null;
    }

    public async Search(
        query: string,
        topK: number,
        filters: SearchFilters | undefined,
        contextUser: UserInfo,
        scopeConstraints?: ScopeConstraints,
    ): Promise<SearchResultItem[]> {
        const service = this.ExpansionService;
        const effectiveQuery = this.resolveEffectiveQuery(query, scopeConstraints);
        if (!service || !contextUser || !effectiveQuery.trim() || this.isScopeExplicitlyEmpty(scopeConstraints)) {
            return [];
        }

        // Finding 433: ensure GraphEngine is configured before GetGraph / ResolveReadableActiveGraphs
        // and before tenantScopedGraphs inspects live active graphs on the very first search.
        if (this.Provider && !GraphEngine.Instance.Loaded) {
            try {
                await GraphEngine.Instance.Config(false, contextUser, this.Provider);
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphSearchProvider.Search: failed configuring GraphEngine: ${msg}`);
            }
        }
        const graphRefs = this.resolveGraphRefs(scopeConstraints);
        if (graphRefs !== undefined && graphRefs.length === 0) {
            return [];
        }
        const minWeight = Math.min(1, this.resolveNumericOption(scopeConstraints, 'minWeight', this.minWeight));
        const effectiveTopK = this.resolveEffectiveTopK(topK, scopeConstraints);
        try {
            const seeds = await service.ResolveSeeds(effectiveQuery, graphRefs, contextUser, this.Provider, scopeConstraints?.AudienceReaders);
            if (seeds.length === 0) {
                return [];
            }
            const expansion = await service.Expand(
                {
                    Seeds: seeds,
                    GraphNames: graphRefs,
                    MaxDepth: ClampGraphDepth(this.resolveNumericOption(scopeConstraints, 'maxDepth', this.maxDepth)),
                    MaxNodes: ClampGraphMaxNodes(this.resolveNumericOption(scopeConstraints, 'maxNodes', Math.max(this.maxNodes, topK))),
                    MinWeight: minWeight,
                    EdgeTypeFilter: this.edgeTypeFilter,
                    AudienceReaders: scopeConstraints?.AudienceReaders,
                },
                contextUser,
                this.Provider,
            );
            return this.buildRankedResults(expansion.Nodes, effectiveTopK, minWeight, filters, scopeConstraints);
        } catch (error: unknown) {
            const msg = error instanceof Error ? error.message : String(error);
            LogError(`GraphSearchProvider.Search failed: ${msg}`);
            return [];
        }
    }

    private resolveEffectiveQuery(query: string, scopeConstraints: ScopeConstraints | undefined): string {
        const transforms = scopeConstraints?.QueryTransforms;
        return transforms?.['GraphSearchProvider'] ?? transforms?.['SemanticGraph'] ?? transforms?.['graph'] ?? query ?? '';
    }

    private hasDynamicGraphScopingConfig(scopeConstraints: ScopeConstraints | undefined): boolean {
        return HasDynamicGraphScopingConfig(scopeConstraints?.ScopeConfig);
    }

    private isScopeExplicitlyEmpty(scopeConstraints: ScopeConstraints | undefined): boolean {
        if (!scopeConstraints) {
            return false;
        }
        // D8 / U4: an explicit empty `Graphs: []` lane means the scope reaches NO graph at all,
        // unless the scope opts into dynamic multi-tenant graph resolution via `ScopeConfig`
        // (`graphIdDimension` or `tenantScopedGraphs`) and has no retired governed rows.
        if (scopeConstraints.Graphs !== undefined) {
            if (scopeConstraints.Graphs.length === 0) {
                return !this.hasDynamicGraphScopingConfig(scopeConstraints);
            }
            return false;
        }
        return false;
    }

    /**
     * Resolves graph references to pass to `ResolveSeeds` / `Expand`.
     * Finding 405: for governed `MJ: Search Scope Graphs` rows, ALWAYS pass `GraphID` (never the
     * cached display name) so renames never lose the graph or cross-bind onto another graph that
     * took the old name. Falls back to `GraphName` only for legacy `ScopeConfig.graphNames` entries.
     *
     * Multi-tenant narrowing:
     * - `ScopeConfig.graphIdDimension` (e.g. `'EntitledGraphIDs'`): reads graph IDs from
     *   `SearchContext.SecondaryScopes[dimension]`. Fails closed (`[]`) when missing/empty; when
     *   governed `Graphs` rows exist, intersects (narrowing only). Note: `SearchEngine` enforces
     *   that the named dimension is declared `trust: 'ServerDerived'` / `restricts: true` in
     *   `SearchContextConfig`; direct in-process callers of `GraphSearchProvider` must supply
     *   trusted context.
     * - `ScopeConfig.tenantScopedGraphs === true`: resolves active graphs whose `ScopeRecordID`
     *   matches `SearchContext.PrimaryScopeRecordID` (and `ScopeEntityID` when `PrimaryScopeEntityID`
     *   is set), optionally including unscoped global graphs when `includeGlobalGraphs === true`.
     *   Fails closed (`[]`) when `PrimaryScopeRecordID` is absent (unless `includeGlobalGraphs`).
     */
    private resolveGraphRefs(scopeConstraints: ScopeConstraints | undefined): readonly string[] | undefined {
        let baseRefs: readonly string[] | undefined;
        // D8 / U4: governed `MJ: Search Scope Graphs` rows take precedence; an empty array means
        // "no graph" (unless opted into dynamic multi-tenant scoping) and MUST NOT fall back to
        // `ScopeConfig.graphNames` or `defaultGraphNames`.
        if (scopeConstraints?.Graphs !== undefined) {
            if (scopeConstraints.Graphs.length > 0) {
                const ordered = [...scopeConstraints.Graphs].sort(
                    (a, b) => (a.Priority - b.Priority) || (a.GraphID < b.GraphID ? -1 : a.GraphID > b.GraphID ? 1 : 0),
                );
                baseRefs = ordered
                    .map((g) => (g.GraphID && g.GraphID.trim().length > 0 ? g.GraphID.trim() : (g.GraphName ?? '').trim()))
                    .filter((idOrName) => idOrName.length > 0);
            } else if (!this.hasDynamicGraphScopingConfig(scopeConstraints)) {
                return [];
            }
        } else if (scopeConstraints?.ScopeConfig?.[SCOPE_CONFIG_HAS_GOVERNED_GRAPH_ROWS_KEY] === true) {
            // Finding 432: once a scope has ever had governed rows, NEVER fall back to legacy graphNames.
            return [];
        } else if (!this.hasDynamicGraphScopingConfig(scopeConstraints)) {
            // Legacy fallback when a caller supplies `ScopeConfig.graphNames` directly without `Graphs`
            // and without dynamic multi-tenant graph scoping (`graphIdDimension` / `tenantScopedGraphs`).
            const scopedGraphs = scopeConstraints?.ScopeConfig?.['graphNames'];
            if (Array.isArray(scopedGraphs)) {
                const names = scopedGraphs.filter((g): g is string => typeof g === 'string' && g.trim().length > 0);
                if (names.length > 0) {
                    baseRefs = names;
                }
            }
            if (baseRefs === undefined) {
                baseRefs = this.defaultGraphNames;
            }
        }

        const cfg = scopeConstraints?.ScopeConfig;
        const { GraphIdDimension: dimName, TenantScopedGraphs: tenantScoped } = ReadDynamicGraphConfig(cfg);
        if (dimName.length > 0) {
            const dimIds = ReadDimensionGraphIds(scopeConstraints?.Context, dimName);
            if (dimIds.length === 0) {
                return [];
            }
            baseRefs = this.intersectGraphRefs(baseRefs, dimIds);
            if (baseRefs.length === 0) {
                return [];
            }
        }

        if (tenantScoped) {
            const tenantIds = ResolveTenantGraphIdsFromEngine(cfg, scopeConstraints?.Context);
            if (tenantIds.length === 0) {
                return [];
            }
            baseRefs = this.intersectGraphRefs(baseRefs, tenantIds);
        }

        return baseRefs;
    }

    private intersectGraphRefs(baseRefs: readonly string[] | undefined, allowedIds: readonly string[]): string[] {
        if (baseRefs === undefined) {
            return [...allowedIds];
        }
        const allowed = new UUIDSet(allowedIds);
        return baseRefs.filter((ref) => allowed.Has(ref));
    }

    private resolveEffectiveTopK(topK: number, scopeConstraints: ScopeConstraints | undefined): number {
        const graphs = scopeConstraints?.Graphs;
        if (!graphs || graphs.length === 0) {
            return topK;
        }
        // When every bound graph specifies a positive per-graph MaxResults, total cannot exceed their sum.
        const allCapped = graphs.every((g) => typeof g.MaxResults === 'number' && Number.isFinite(g.MaxResults) && g.MaxResults > 0);
        if (!allCapped) {
            return topK;
        }
        const sumCap = graphs.reduce((acc, g) => acc + Math.floor(g.MaxResults ?? 0), 0);
        return Math.min(topK, sumCap);
    }

    private resolveNumericOption(scopeConstraints: ScopeConstraints | undefined, key: string, fallback: number): number {
        const candidate = scopeConstraints?.ScopeConfig?.[key];
        return typeof candidate === 'number' && Number.isFinite(candidate) && candidate >= 0 ? candidate : fallback;
    }

    private buildRankedResults(
        nodes: readonly GraphExpandedNode[],
        topK: number,
        minWeight: number,
        filters: SearchFilters | undefined,
        scopeConstraints: ScopeConstraints | undefined,
    ): SearchResultItem[] {
        const allowedEntities = this.buildAllowedEntitySet(filters, scopeConstraints);
        const ranked: Array<{ Item: SearchResultItem; NodeID: string; Node: GraphExpandedNode }> = [];
        for (const node of nodes) {
            if (!node.RecordID || !node.EntityName) {
                continue;
            }
            if (allowedEntities && !allowedEntities.has(node.EntityName.trim().toLowerCase())) {
                continue;
            }
            if (ComputeGraphPathWeight(node) < minWeight) {
                continue;
            }
            ranked.push({ Item: this.toResultItem(node), NodeID: node.NodeID, Node: node });
        }
        ranked.sort((a, b) => b.Item.Score - a.Item.Score || (a.NodeID < b.NodeID ? -1 : a.NodeID > b.NodeID ? 1 : 0));

        // Finding 407 & 434: enforce each bound graph's MaxResults PER GRAPH in ranking, and record a
        // notice using the LIVE graph name whenever a per-graph cap removes hits.
        const capByGraphId = new Map<string, { Cap: number; Label: string; Key: string }>();
        const capByGraphName = new Map<string, { Cap: number; Label: string; Key: string }>();
        for (const g of scopeConstraints?.Graphs ?? []) {
            if (typeof g.MaxResults !== 'number' || !Number.isFinite(g.MaxResults) || g.MaxResults <= 0) {
                continue;
            }
            const cap = Math.floor(g.MaxResults);
            const idKey = g.GraphID?.trim() ? NormalizeUUID(g.GraphID.trim()) : '';
            const label = this.resolveLiveGraphName(g.GraphID ?? '', g.GraphName);
            const liveNameKey = label.trim().toLowerCase();
            const constraintNameKey = g.GraphName?.trim().toLowerCase() ?? '';
            const entry = { Cap: cap, Label: label, Key: idKey || liveNameKey };
            if (idKey) {
                const prev = capByGraphId.get(idKey);
                if (!prev || cap < prev.Cap) {
                    capByGraphId.set(idKey, entry);
                }
            }
            if (liveNameKey) {
                const prev = capByGraphName.get(liveNameKey);
                if (!prev || cap < prev.Cap) {
                    capByGraphName.set(liveNameKey, entry);
                }
            }
            if (constraintNameKey && constraintNameKey !== liveNameKey) {
                const prev = capByGraphName.get(constraintNameKey);
                if (!prev || cap < prev.Cap) {
                    capByGraphName.set(constraintNameKey, entry);
                }
            }
        }

        if (capByGraphId.size === 0 && capByGraphName.size === 0) {
            return ranked.slice(0, topK).map((r) => r.Item);
        }

        const resolveCap = (node: GraphExpandedNode): { Cap: number; Label: string; Key: string } | undefined => {
            if (node.GraphID?.trim()) {
                const byId = capByGraphId.get(NormalizeUUID(node.GraphID.trim()));
                if (byId) return byId;
            }
            if (node.GraphName?.trim()) {
                return capByGraphName.get(node.GraphName.trim().toLowerCase());
            }
            return undefined;
        };

        const acceptedByGraph = new Map<string, number>();
        const droppedByGraph = new Map<string, { Label: string; Cap: number; Dropped: number }>();
        const selected: SearchResultItem[] = [];
        for (const entry of ranked) {
            const graphCap = resolveCap(entry.Node);
            if (graphCap) {
                const used = acceptedByGraph.get(graphCap.Key) ?? 0;
                if (used >= graphCap.Cap) {
                    const existingDrop = droppedByGraph.get(graphCap.Key) ?? { Label: graphCap.Label, Cap: graphCap.Cap, Dropped: 0 };
                    existingDrop.Dropped++;
                    droppedByGraph.set(graphCap.Key, existingDrop);
                    continue;
                }
                if (selected.length < topK) {
                    acceptedByGraph.set(graphCap.Key, used + 1);
                    selected.push(entry.Item);
                }
            } else if (selected.length < topK) {
                selected.push(entry.Item);
            }
        }

        if (droppedByGraph.size > 0 && scopeConstraints?.Notices) {
            for (const info of droppedByGraph.values()) {
                scopeConstraints.Notices.push(
                    `Graph "${info.Label}" results capped at MaxResults=${info.Cap} (${info.Dropped} additional hit${info.Dropped === 1 ? '' : 's'} omitted).`,
                );
            }
        }

        return selected;
    }

    /**
     * Resolves the live display name for a graph ID from `GraphEngine.Instance` (Finding 434),
     * checking active graphs via `GetGraph(graphID)` first, then all cached `Graphs` by ID,
     * falling back to `fallbackName` and finally `graphID`.
     */
    private resolveLiveGraphName(graphID: string, fallbackName?: string): string {
        const trimmedId = graphID.trim();
        if (trimmedId) {
            const active = GraphEngine.Instance.GetGraph(trimmedId);
            if (active?.Name?.trim()) {
                return active.Name.trim();
            }
            const cached = GraphEngine.Instance.Graphs.find((g) => UUIDsEqual(g.ID, trimmedId));
            if (cached?.Name?.trim()) {
                return cached.Name.trim();
            }
        }
        return fallbackName?.trim() || trimmedId;
    }

    private toResultItem(node: GraphExpandedNode): SearchResultItem {
        const score = ComputeGraphRRFScore(node);
        const breadcrumb = FormatGraphNodeBreadcrumb(node);
        return {
            ID: node.RecordID,
            EntityName: node.EntityName,
            RecordID: node.RecordID,
            SourceType: 'SemanticGraph',
            ResultType: 'entity-record',
            Title: node.Title,
            Snippet: node.Snippet ? `${breadcrumb} — ${node.Snippet}` : breadcrumb,
            Score: score,
            ScoreBreakdown: { Graph: score },
            Tags: node.GraphName ? [node.GraphName] : [],
            MatchedAt: new Date(),
            RawMetadata: JSON.stringify({
                NodeID: node.NodeID,
                NodeKind: node.NodeKind ?? 'Record',
                GraphID: node.GraphID,
                GraphName: node.GraphName,
                Breadcrumb: breadcrumb,
                PathWeight: ComputeGraphPathWeight(node),
                PathEdges: node.PathEdges ?? [],
            }),
        };
    }

    private buildAllowedEntitySet(filters: SearchFilters | undefined, scopeConstraints: ScopeConstraints | undefined): Set<string> | null {
        const filterNames = filters?.EntityNames?.map((n) => n.trim().toLowerCase()).filter(Boolean);
        const rawGraphEntityNames = scopeConstraints?.ScopeConfig?.['graphEntityNames'];
        let scopeNames: string[] | undefined;
        if (Array.isArray(rawGraphEntityNames)) {
            // Optional Graph-lane entity allow-list overrides `scopeConstraints.Entities` so hybrid
            // Entity/Vector + Graph scopes do not drop `MJ: Graph Concepts` or linked nodes. An
            // explicit empty or blank array fails closed to an empty set.
            const normalized = rawGraphEntityNames
                .filter((n): n is string => typeof n === 'string')
                .map((n) => n.trim().toLowerCase())
                .filter(Boolean);
            if (normalized.length === 0) {
                return new Set<string>();
            }
            scopeNames = normalized;
        } else {
            scopeNames = scopeConstraints?.Entities?.map((e) => e.EntityName.trim().toLowerCase()).filter(Boolean);
        }
        if (filterNames && filterNames.length > 0 && scopeNames && scopeNames.length > 0) {
            const scopeSet = new Set(scopeNames);
            return new Set(filterNames.filter((n) => scopeSet.has(n)));
        }
        if (filterNames && filterNames.length > 0) {
            return new Set(filterNames);
        }
        if (scopeNames && scopeNames.length > 0) {
            return new Set(scopeNames);
        }
        return null;
    }
}

/**
 * Loader function to ensure {@link GraphSearchProvider} is not tree-shaken out of bundles.
 */
export function LoadGraphSearchProvider(): void {
    void GraphSearchProvider;
}
