import type { EntityInfo } from '@memberjunction/core';
import {
    FormatGraphNodeKey,
    NormalizeGraphEdgeTypeName,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphNodeView,
    type GraphPath,
} from './BaseGraphEdgeProvider';
import type { EntityReferenceAccessInfo, EntityReferenceAccessPath } from './providers/EntityMetadataEdgeProvider';

/** Maximum number of alternative paths returned by {@link FindWeightedPaths} (MJ #6956). */
export const MAX_WEIGHTED_PATHS = 5; // Top-k cap keeps prompt rendering compact and Yen's runtime bounded

/** Default per-hop additive physical penalty in weighted path search. */
export const DEFAULT_WEIGHTED_HOP_PENALTY = 0.25; // Balances 2-hop indexed joins against 1-hop table scans

const ACCESS_PATH_BASE_COST: Record<EntityReferenceAccessPath, number> = {
    PrimaryKey: 0.05, // Clustered/PK lookup
    UniqueIndex: 0.08, // Non-PK unique seek
    IndexSeek: 0.2, // Non-unique leading-column seek
    FilteredIndex: 0.45, // Partial/filtered index seek (may miss unfiltered rows)
    TableScan: 1.0, // Full scan baseline before row-count scaling
};

const MIN_EDGE_WEIGHT_FOR_LOG = 1e-6; // Guard against -Math.log(0) = Infinity
const TABLE_SCAN_ROW_SCALE_BASE = 1000; // Log10 row scaling baseline for table scans
const TABLE_SCAN_ROW_SCALE_WEIGHT = 0.5; // Added cost per order of magnitude above 1k rows on a scan
const INDEXED_ROW_TIEBREAK_WEIGHT = 0.01; // Small deterministic tie-break favoring smaller indexed tables
const COST_TIE_EPSILON = 1e-9; // Floating-point equality tolerance for cost comparisons

/** Semantic tier 0: Canon-endorsed meaning path (no disfavored hops). */
export const SEMANTIC_TIER_ENDORSED = 0; // Canon meaning wins over raw schema shortcuts
/** Semantic tier 1: Neutral structural schema path (FK / Is A / Field Of). */
export const SEMANTIC_TIER_SCHEMA = 1; // Neutral FK/schema join tier
/** Semantic tier 2: Superseded, disfavored, or proposed-only path. */
export const SEMANTIC_TIER_DISFAVORED = 2; // Penalized tier for superseded/proposed routes

const ENDORSED_SEMANTIC_EDGE_TYPES = new Set<string>([
    'defines',
    'measures',
    'describes',
    'governs',
    'alternateviewof',
    'subsets',
    'sameas',
    'broaderthan',
    'narrowerthan',
    'partof',
]);

const DISFAVOR_TARGET_EDGE_TYPES = new Set<string>(['preferredover', 'supersedes']);

/**
 * Decision D45: path search NEVER crosses an entity whose `Status` is not `'Active'`
 * (`'Deprecated'` and `'Disabled'` entities are excluded in both `HopFirst` and `Weighted` modes).
 */
export function IsActiveEntityForPathSearch(entity: Pick<EntityInfo, 'Status'> | null | undefined): boolean {
    return entity != null && entity.Status === 'Active';
}

/** Clamp requested `MaxPaths` into `1..MAX_WEIGHTED_PATHS` (default `1`). */
export function ClampMaxPaths(maxPaths?: number): number {
    if (maxPaths == null || !Number.isFinite(maxPaths)) {
        return 1;
    }
    return Math.max(1, Math.min(MAX_WEIGHTED_PATHS, Math.floor(maxPaths)));
}

/** Directional physical access metadata extracted from a `References` edge's `Attributes`. */
export interface ExtractedReferenceAccess {
    Access: EntityReferenceAccessInfo | null;
    ScannedRows: number | null;
    EstimatedCardinality: 'OneToOne' | 'ManyToOne' | null;
    FieldName: string | null;
    TargetFieldName: string | null;
}

/**
 * Safely reads directional physical join metadata from a `References` edge's `Attributes` bag
 * without unsafe casts.
 */
export function ExtractReferenceAccess(edge: GraphEdgeView, forward: boolean): ExtractedReferenceAccess {
    const attrs = edge.Attributes;
    if (!attrs || typeof attrs !== 'object') {
        return { Access: null, ScannedRows: null, EstimatedCardinality: null, FieldName: null, TargetFieldName: null };
    }
    const rawAccess = forward ? attrs['ForwardAccess'] : attrs['ReverseAccess'];
    const access = parseAccessInfo(rawAccess);
    const rawRows = forward ? attrs['TargetRowCount'] : attrs['SourceRowCount'];
    const scannedRows = typeof rawRows === 'number' && Number.isFinite(rawRows) && rawRows >= 0 ? rawRows : null;
    const rawCard = attrs['EstimatedCardinality'];
    const cardinality = rawCard === 'OneToOne' || rawCard === 'ManyToOne' ? rawCard : null;
    const fieldName = typeof attrs['FieldName'] === 'string' ? attrs['FieldName'] : null;
    const targetFieldName = typeof attrs['TargetFieldName'] === 'string' ? attrs['TargetFieldName'] : null;
    return { Access: access, ScannedRows: scannedRows, EstimatedCardinality: cardinality, FieldName: fieldName, TargetFieldName: targetFieldName };
}

function parseAccessInfo(value: unknown): EntityReferenceAccessInfo | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const obj = value as Record<string, unknown>;
    const ap = obj['AccessPath'];
    if (
        ap !== 'PrimaryKey' &&
        ap !== 'UniqueIndex' &&
        ap !== 'IndexSeek' &&
        ap !== 'FilteredIndex' &&
        ap !== 'TableScan'
    ) {
        return null;
    }
    const includeRaw = obj['IncludeColumns'];
    const includeColumns = Array.isArray(includeRaw)
        ? includeRaw.filter((c): c is string => typeof c === 'string')
        : [];
    return {
        AccessPath: ap,
        IndexName: typeof obj['IndexName'] === 'string' ? obj['IndexName'] : null,
        IndexType: typeof obj['IndexType'] === 'string' ? obj['IndexType'] : null,
        IsUnique: obj['IsUnique'] === true,
        HasFilter: obj['HasFilter'] === true,
        FilterDefinition: typeof obj['FilterDefinition'] === 'string' ? obj['FilterDefinition'] : null,
        IncludeColumns: includeColumns,
    };
}

/**
 * Computes the strictly positive additive physical join cost for traversing `edge` in `forward`
 * (`Source -> Target`) or reverse (`Target -> Source`) direction.
 */
export function ComputeEdgePhysicalCost(edge: GraphEdgeView, forward: boolean): number {
    const info = ExtractReferenceAccess(edge, forward);
    if (!info.Access) {
        return 0;
    }
    const base = ACCESS_PATH_BASE_COST[info.Access.AccessPath];
    const rows = info.ScannedRows ?? TABLE_SCAN_ROW_SCALE_BASE;
    if (info.Access.AccessPath === 'TableScan') {
        const scale = Math.log10(Math.max(1, rows / TABLE_SCAN_ROW_SCALE_BASE));
        return base + TABLE_SCAN_ROW_SCALE_WEIGHT * scale;
    }
    // Tiny deterministic tie-breaker preferring smaller tables when access paths are equal
    return base + INDEXED_ROW_TIEBREAK_WEIGHT * Math.log10(Math.max(1, rows));
}

/** Computes the strictly non-negative additive cost for one hop in weighted path search. */
export function ComputeHopTotalCost(
    edge: GraphEdgeView,
    forward: boolean,
    hopPenalty: number = DEFAULT_WEIGHTED_HOP_PENALTY,
): { TotalStepCost: number; PhysicalStepCost: number } {
    const weight = Math.max(MIN_EDGE_WEIGHT_FOR_LOG, Math.min(1, Number.isFinite(edge.Weight) ? edge.Weight : 0.5));
    const weightCost = -Math.log(weight);
    const physicalCost = ComputeEdgePhysicalCost(edge, forward);
    return {
        TotalStepCost: weightCost + hopPenalty + physicalCost,
        PhysicalStepCost: physicalCost,
    };
}

/** True when `edge` carries Canon semantic meaning rather than a raw derived FK link. */
export function IsEndorsedSemanticEdge(edge: GraphEdgeView): boolean {
    if (edge.Status !== 'Approved') {
        return false;
    }
    const norm = NormalizeGraphEdgeTypeName(edge.TypeName);
    if (ENDORSED_SEMANTIC_EDGE_TYPES.has(norm)) {
        return true;
    }
    return edge.Origin === 'Declared' && norm !== 'references';
}

/** Input contract for {@link FindWeightedPaths}. */
export interface WeightedPathSearchInput {
    From: GraphNodeRef;
    To: GraphNodeRef;
    MaxDepth: number;
    MaxNodes: number;
    MaxPaths: number;
    MinWeight: number;
    HopPenalty?: number;
    /** Canonical key resolver matching `GraphEngine.nodeKey`. */
    NodeKey: (ref: GraphNodeRef) => string;
    /** Batched edge loader for a frontier of nodes (applies permissions, direction, EdgeTypes, IncludeProposed). */
    GetEdgesForFrontier: (frontier: GraphNodeRef[]) => Promise<GraphEdgeView[]>;
    /** Batched visibility resolver (applies caller + audience permissions, AsOfDate, and D45 active-only entities). */
    ResolveVisibleNodes: (candidates: GraphNodeRef[]) => Promise<Map<string, GraphNodeView>>;
}

interface DirectedStep {
    FromKey: string;
    ToKey: string;
    Edge: GraphEdgeView;
    Forward: boolean;
    TotalStepCost: number;
    PhysicalStepCost: number;
    IsEndorsed: boolean;
    IsProposed: boolean;
}

interface InternalPath {
    NodeKeys: string[];
    Steps: DirectedStep[];
    SemanticTier: number;
    TotalCost: number;
    PhysicalCost: number;
    PathKey: string;
}

/**
 * Exact additive-cost lexicographic weighted path search with Yen's Top-k loopless paths (MJ #6956).
 *
 * Ranking order (lexicographic):
 *   1. `SemanticTier` (0 = Canon-endorsed, 1 = neutral schema FK, 2 = disfavored/superseded/proposed)
 *   2. `TotalCost` (strictly additive `-ln(weight) + hopPenalty + physicalCost`)
 *   3. `HopCount`
 *   4. Deterministic canonical `PathKey`
 *
 * Meaning always wins; physical index/row-count cost only breaks ties within the same semantic tier.
 * All nodes and edges are loaded exclusively through the caller's permission-checked, D45-filtered
 * callbacks in at most `MaxDepth` batched frontier expansions.
 */
export async function FindWeightedPaths(input: WeightedPathSearchInput): Promise<GraphPath[]> {
    const maxDepth = Math.max(1, Math.floor(input.MaxDepth));
    const maxNodes = Math.max(1, Math.floor(input.MaxNodes));
    const maxPaths = ClampMaxPaths(input.MaxPaths);
    const hopPenalty = input.HopPenalty ?? DEFAULT_WEIGHTED_HOP_PENALTY;
    const startKey = input.NodeKey(input.From);
    const targetKey = input.NodeKey(input.To);

    // Admit both endpoints through caller visibility + D45 active-only check up front.
    const endpointVisible = await input.ResolveVisibleNodes([input.From, input.To]);
    const startView = endpointVisible.get(startKey);
    const targetView = endpointVisible.get(targetKey);
    if (!startView || !targetView) {
        return [];
    }
    if (startKey === targetKey) {
        return [
            {
                Found: true,
                Nodes: [{ ...startView, Hop: 0, PathWeight: 1, ParentKey: null, ViaEdgeID: null }],
                Edges: [],
                PathWeight: 1,
                SemanticTier: SEMANTIC_TIER_ENDORSED,
                TotalCost: 0,
                PhysicalCost: 0,
            },
        ];
    }

    // Collect bounded visible subgraph in at most MaxDepth batched frontier steps (zero N+1 queries).
    const visibleByKey = new Map<string, GraphNodeView>([
        [startKey, startView],
        [targetKey, targetView],
    ]);
    const edgesById = new Map<string, GraphEdgeView>();
    const expandedKeys = new Set<string>();
    let frontier: GraphNodeRef[] = [
        { EntityName: startView.EntityName, EntityID: startView.EntityID, RecordID: startView.RecordID },
    ];

    for (let hop = 1; hop <= maxDepth && frontier.length > 0; hop++) {
        for (const f of frontier) {
            expandedKeys.add(input.NodeKey(f));
        }
        const stepEdges = await input.GetEdgesForFrontier(frontier);
        const candidateRefs = new Map<string, { Ref: GraphNodeRef; BestPriority: number }>();

        for (const edge of stepEdges) {
            if (edge.Weight < input.MinWeight) {
                continue;
            }
            edgesById.set(edge.ID, edge);
            const sKey = input.NodeKey(edge.Source);
            const tKey = input.NodeKey(edge.Target);
            for (const [neighborKey, neighborRef, forward] of [
                [tKey, edge.Target, true] as const,
                [sKey, edge.Source, false] as const,
            ]) {
                if (visibleByKey.has(neighborKey) || expandedKeys.has(neighborKey)) {
                    continue;
                }
                const endorsedBonus = IsEndorsedSemanticEdge(edge) ? 0 : 10; // Keep Canon-endorsed neighbors ahead of FK neighbors if capped
                const stepCost = ComputeHopTotalCost(edge, forward, hopPenalty).TotalStepCost;
                const priority = endorsedBonus + stepCost;
                const prev = candidateRefs.get(neighborKey);
                if (!prev || priority < prev.BestPriority) {
                    candidateRefs.set(neighborKey, { Ref: neighborRef, BestPriority: priority });
                }
            }
        }

        if (candidateRefs.size === 0) {
            break;
        }
        const sortedCandidates = Array.from(candidateRefs.entries())
            .sort((a, b) => a[1].BestPriority - b[1].BestPriority || compareOrdinal(a[0], b[0]));

        const remainingBudget = Math.max(0, maxNodes - visibleByKey.size);
        if (remainingBudget === 0) {
            break;
        }
        const toCheck = sortedCandidates.slice(0, remainingBudget).map((c) => c[1].Ref);
        const resolved = await input.ResolveVisibleNodes(toCheck);
        const nextFrontier: GraphNodeRef[] = [];
        for (const [key, view] of resolved) {
            if (!visibleByKey.has(key)) {
                visibleByKey.set(key, view);
            }
            if (!expandedKeys.has(key) && key !== targetKey) {
                nextFrontier.push({ EntityName: view.EntityName, EntityID: view.EntityID, RecordID: view.RecordID });
            }
        }
        frontier = nextFrontier;
    }

    // Identify disfavored/superseded target nodes from approved Preferred Over / Supersedes edges.
    const disfavoredNodeKeys = new Set<string>();
    for (const edge of edgesById.values()) {
        if (edge.Status === 'Approved' && DISFAVOR_TARGET_EDGE_TYPES.has(NormalizeGraphEdgeTypeName(edge.TypeName))) {
            disfavoredNodeKeys.add(input.NodeKey(edge.Target));
        }
    }

    // Build adjacency list over visible nodes only.
    const adjacency = new Map<string, DirectedStep[]>();
    const addStep = (step: DirectedStep): void => {
        const list = adjacency.get(step.FromKey);
        if (list) {
            list.push(step);
        } else {
            adjacency.set(step.FromKey, [step]);
        }
    };

    for (const edge of edgesById.values()) {
        const sKey = input.NodeKey(edge.Source);
        const tKey = input.NodeKey(edge.Target);
        if (sKey === tKey || !visibleByKey.has(sKey) || !visibleByKey.has(tKey)) {
            continue;
        }
        const isEndorsed = IsEndorsedSemanticEdge(edge);
        const isProposed = edge.Status === 'Proposed';
        const fwdCost = ComputeHopTotalCost(edge, true, hopPenalty);
        addStep({
            FromKey: sKey,
            ToKey: tKey,
            Edge: edge,
            Forward: true,
            TotalStepCost: fwdCost.TotalStepCost,
            PhysicalStepCost: fwdCost.PhysicalStepCost,
            IsEndorsed: isEndorsed,
            IsProposed: isProposed,
        });
        const revCost = ComputeHopTotalCost(edge, false, hopPenalty);
        addStep({
            FromKey: tKey,
            ToKey: sKey,
            Edge: edge,
            Forward: false,
            TotalStepCost: revCost.TotalStepCost,
            PhysicalStepCost: revCost.PhysicalStepCost,
            IsEndorsed: isEndorsed,
            IsProposed: isProposed,
        });
    }

    for (const list of adjacency.values()) {
        list.sort((a, b) => compareOrdinal(a.Edge.ID, b.Edge.ID) || (a.Forward === b.Forward ? 0 : a.Forward ? -1 : 1));
    }

    const foundPaths = yenTopKPaths(startKey, targetKey, maxDepth, maxPaths, adjacency, disfavoredNodeKeys);
    return foundPaths.map((p) => materializeGraphPath(p, visibleByKey));
}

function computeSemanticTier(hasEndorsed: boolean, hasDisfavored: boolean): number {
    if (hasDisfavored) {
        return SEMANTIC_TIER_DISFAVORED;
    }
    return hasEndorsed ? SEMANTIC_TIER_ENDORSED : SEMANTIC_TIER_SCHEMA;
}

function compareTuple(
    tierA: number,
    costA: number,
    hopsA: number,
    keyA: string,
    tierB: number,
    costB: number,
    hopsB: number,
    keyB: string,
): number {
    if (tierA !== tierB) {
        return tierA - tierB;
    }
    if (Math.abs(costA - costB) > COST_TIE_EPSILON) {
        return costA - costB;
    }
    if (hopsA !== hopsB) {
        return hopsA - hopsB;
    }
    return compareOrdinal(keyA, keyB);
}

interface DijkstraState {
    NodeKey: string;
    Hop: number;
    HasEndorsed: boolean;
    HasDisfavored: boolean;
    TotalCost: number;
    PhysicalCost: number;
    PathNodes: string[];
    PathSteps: DirectedStep[];
    PathKey: string;
}

/**
 * Exact additive-cost lexicographic Dijkstra over `(nodeKey, hop, hasEndorsed, hasDisfavored)`
 * returning the best loopless path within `maxDepth` respecting banned nodes/edges (for Yen's algorithm).
 */
function shortestPathDijkstra(
    startKey: string,
    targetKey: string,
    maxDepth: number,
    adjacency: Map<string, DirectedStep[]>,
    disfavoredNodeKeys: Set<string>,
    bannedNodes: Set<string>,
    bannedEdgeKeys: Set<string>,
    initialHasEndorsed = false,
    initialHasDisfavored = false,
): InternalPath | null {
    if (bannedNodes.has(startKey) || bannedNodes.has(targetKey)) {
        return null;
    }
    const startDisfavored = initialHasDisfavored || disfavoredNodeKeys.has(startKey);
    const initial: DijkstraState = {
        NodeKey: startKey,
        Hop: 0,
        HasEndorsed: initialHasEndorsed,
        HasDisfavored: startDisfavored,
        TotalCost: 0,
        PhysicalCost: 0,
        PathNodes: [startKey],
        PathSteps: [],
        PathKey: startKey,
    };

    const queue: DijkstraState[] = [initial];
    const bestByState = new Map<string, number>();
    bestByState.set(stateKey(startKey, 0, initialHasEndorsed, startDisfavored), 0);

    let bestGoal: InternalPath | null = null;

    while (queue.length > 0) {
        // Pick minimum lexicographic state (priority queue extraction over small bounded subgraph)
        let bestIdx = 0;
        for (let i = 1; i < queue.length; i++) {
            const a = queue[i];
            const b = queue[bestIdx];
            if (
                compareTuple(
                    computeSemanticTier(a.HasEndorsed, a.HasDisfavored),
                    a.TotalCost,
                    a.Hop,
                    a.PathKey,
                    computeSemanticTier(b.HasEndorsed, b.HasDisfavored),
                    b.TotalCost,
                    b.Hop,
                    b.PathKey,
                ) < 0
            ) {
                bestIdx = i;
            }
        }
        const cur = queue[bestIdx];
        queue[bestIdx] = queue[queue.length - 1];
        queue.pop();

        const curTier = computeSemanticTier(cur.HasEndorsed, cur.HasDisfavored);
        if (
            bestGoal &&
            compareTuple(
                curTier,
                cur.TotalCost,
                cur.Hop,
                cur.PathKey,
                bestGoal.SemanticTier,
                bestGoal.TotalCost,
                bestGoal.Steps.length,
                bestGoal.PathKey,
            ) >= 0
        ) {
            continue;
        }

        const curStateKey = stateKey(cur.NodeKey, cur.Hop, cur.HasEndorsed, cur.HasDisfavored);
        const recorded = bestByState.get(curStateKey);
        if (recorded !== undefined && cur.TotalCost > recorded + COST_TIE_EPSILON) {
            continue;
        }

        if (cur.NodeKey === targetKey) {
            bestGoal = {
                NodeKeys: cur.PathNodes,
                Steps: cur.PathSteps,
                SemanticTier: curTier,
                TotalCost: cur.TotalCost,
                PhysicalCost: cur.PhysicalCost,
                PathKey: cur.PathKey,
            };
            continue;
        }

        if (cur.Hop >= maxDepth) {
            continue;
        }

        const steps = adjacency.get(cur.NodeKey) ?? [];
        for (const step of steps) {
            if (bannedNodes.has(step.ToKey)) {
                continue;
            }
            if (bannedEdgeKeys.has(directedEdgeKey(step.FromKey, step.ToKey, step.Edge.ID))) {
                continue;
            }
            // Enforce loopless simple paths
            if (cur.PathNodes.includes(step.ToKey)) {
                continue;
            }
            const nextHop = cur.Hop + 1;
            const nextEndorsed = cur.HasEndorsed || step.IsEndorsed;
            const nextDisfavored = cur.HasDisfavored || step.IsProposed || disfavoredNodeKeys.has(step.ToKey);
            const nextCost = cur.TotalCost + step.TotalStepCost;
            const nextPhys = cur.PhysicalCost + step.PhysicalStepCost;
            const nextStateKey = stateKey(step.ToKey, nextHop, nextEndorsed, nextDisfavored);
            const prevBest = bestByState.get(nextStateKey);
            if (prevBest !== undefined && nextCost >= prevBest - COST_TIE_EPSILON) {
                continue;
            }
            bestByState.set(nextStateKey, nextCost);
            queue.push({
                NodeKey: step.ToKey,
                Hop: nextHop,
                HasEndorsed: nextEndorsed,
                HasDisfavored: nextDisfavored,
                TotalCost: nextCost,
                PhysicalCost: nextPhys,
                PathNodes: [...cur.PathNodes, step.ToKey],
                PathSteps: [...cur.PathSteps, step],
                PathKey: `${cur.PathKey}>${step.Edge.ID}>${step.ToKey}`,
            });
        }
    }

    return bestGoal;
}

/** Yen's Top-k loopless shortest paths using exact lexicographic Dijkstra. */
function yenTopKPaths(
    startKey: string,
    targetKey: string,
    maxDepth: number,
    k: number,
    adjacency: Map<string, DirectedStep[]>,
    disfavoredNodeKeys: Set<string>,
): InternalPath[] {
    const first = shortestPathDijkstra(startKey, targetKey, maxDepth, adjacency, disfavoredNodeKeys, new Set(), new Set());
    if (!first) {
        return [];
    }
    const accepted: InternalPath[] = [first];
    if (k <= 1) {
        return accepted;
    }

    const acceptedKeys = new Set<string>([first.PathKey]);
    const candidates = new Map<string, InternalPath>();

    for (let pathIdx = 1; pathIdx < k; pathIdx++) {
        const prevPath = accepted[pathIdx - 1];
        for (let spurIdx = 0; spurIdx < prevPath.Steps.length; spurIdx++) {
            const spurNode = prevPath.NodeKeys[spurIdx];
            const rootNodes = prevPath.NodeKeys.slice(0, spurIdx + 1);
            const rootSteps = prevPath.Steps.slice(0, spurIdx);
            const remainingDepth = maxDepth - rootSteps.length;
            if (remainingDepth <= 0) {
                continue;
            }

            const bannedNodes = new Set<string>(rootNodes.slice(0, -1));
            const bannedEdges = new Set<string>();
            for (const existing of accepted) {
                if (existing.Steps.length > spurIdx && prefixMatches(existing.NodeKeys, rootNodes)) {
                    const edgeStep = existing.Steps[spurIdx];
                    bannedEdges.add(directedEdgeKey(edgeStep.FromKey, edgeStep.ToKey, edgeStep.Edge.ID));
                }
            }

            let rootEndorsed = false;
            let rootDisfavored = disfavoredNodeKeys.has(rootNodes[0]);
            let rootTotalCost = 0;
            let rootPhysicalCost = 0;
            for (let i = 0; i < rootSteps.length; i++) {
                const s = rootSteps[i];
                rootEndorsed = rootEndorsed || s.IsEndorsed;
                rootDisfavored = rootDisfavored || s.IsProposed || disfavoredNodeKeys.has(s.ToKey);
                rootTotalCost += s.TotalStepCost;
                rootPhysicalCost += s.PhysicalStepCost;
            }

            const spurPath = shortestPathDijkstra(
                spurNode,
                targetKey,
                remainingDepth,
                adjacency,
                disfavoredNodeKeys,
                bannedNodes,
                bannedEdges,
                rootEndorsed,
                rootDisfavored,
            );
            if (!spurPath) {
                continue;
            }

            const combinedNodes = [...rootNodes.slice(0, -1), ...spurPath.NodeKeys];
            const combinedSteps = [...rootSteps, ...spurPath.Steps];
            const combinedTotalCost = rootTotalCost + spurPath.TotalCost;
            const combinedPhysicalCost = rootPhysicalCost + spurPath.PhysicalCost;
            const combinedKey = buildPathKey(combinedNodes, combinedSteps);
            if (acceptedKeys.has(combinedKey) || candidates.has(combinedKey)) {
                continue;
            }
            candidates.set(combinedKey, {
                NodeKeys: combinedNodes,
                Steps: combinedSteps,
                SemanticTier: spurPath.SemanticTier,
                TotalCost: combinedTotalCost,
                PhysicalCost: combinedPhysicalCost,
                PathKey: combinedKey,
            });
        }

        if (candidates.size === 0) {
            break;
        }
        const sorted = Array.from(candidates.values()).sort((a, b) =>
            compareTuple(
                a.SemanticTier,
                a.TotalCost,
                a.Steps.length,
                a.PathKey,
                b.SemanticTier,
                b.TotalCost,
                b.Steps.length,
                b.PathKey,
            ),
        );
        const nextBest = sorted[0];
        candidates.delete(nextBest.PathKey);
        accepted.push(nextBest);
        acceptedKeys.add(nextBest.PathKey);
    }

    return accepted;
}

function materializeGraphPath(internal: InternalPath, visibleByKey: Map<string, GraphNodeView>): GraphPath {
    const nodes: GraphNodeView[] = [];
    const edges: GraphEdgeView[] = [];
    let runningWeight = 1;

    for (let i = 0; i < internal.NodeKeys.length; i++) {
        const key = internal.NodeKeys[i];
        const view = visibleByKey.get(key);
        if (!view) {
            continue;
        }
        const viaStep = i > 0 ? internal.Steps[i - 1] : null;
        if (viaStep) {
            runningWeight *= Math.max(0, Math.min(1, viaStep.Edge.Weight));
            edges.push(viaStep.Edge);
        }
        nodes.push({
            ...view,
            Hop: i,
            PathWeight: runningWeight,
            ParentKey: i > 0 ? internal.NodeKeys[i - 1] : null,
            ViaEdgeID: viaStep ? viaStep.Edge.ID : null,
        });
    }

    // Map additive total cost into a monotonic (0, 1] display weight for backwards compatibility.
    const pathWeight = Math.exp(-internal.TotalCost);
    return {
        Found: true,
        Nodes: nodes,
        Edges: edges,
        PathWeight: pathWeight,
        SemanticTier: internal.SemanticTier,
        TotalCost: internal.TotalCost,
        PhysicalCost: internal.PhysicalCost,
    };
}

/** Formats a compact physical-access annotation badge for a `References` edge hop, if present. */
export function FormatReferenceAccessBadge(edge: GraphEdgeView, forward: boolean): string | null {
    const info = ExtractReferenceAccess(edge, forward);
    if (!info.Access) {
        return null;
    }
    const { AccessPath, IndexName, FilterDefinition } = info.Access;
    switch (AccessPath) {
        case 'PrimaryKey':
            return IndexName ? `[PK Seek: ${IndexName}]` : '[PK Seek]';
        case 'UniqueIndex':
            return IndexName ? `[UniqueIndex: ${IndexName}]` : '[UniqueIndex]';
        case 'IndexSeek':
            return IndexName ? `[IndexSeek: ${IndexName}]` : '[IndexSeek]';
        case 'FilteredIndex': {
            const filterPart = FilterDefinition ? ` ${FilterDefinition}` : '';
            return IndexName ? `[FILTERED: ${IndexName}${filterPart}]` : `[FILTERED${filterPart}]`;
        }
        case 'TableScan': {
            const rowPart = info.ScannedRows != null ? ` ~${formatRowCount(info.ScannedRows)} rows` : '';
            return `[TableScan${rowPart}]`;
        }
    }
}

/** Formats semantic tier label for prompt rendering. */
export function FormatSemanticTierBadge(tier: number | undefined): string {
    if (tier === SEMANTIC_TIER_ENDORSED) {
        return 'Canon-Endorsed';
    }
    if (tier === SEMANTIC_TIER_DISFAVORED) {
        return 'Superseded/Proposed';
    }
    return 'Schema Path';
}

/** Renders a single {@link GraphPath} as compact Markdown with optional semantic & physical access annotations. */
export function DescribePathWithAnnotations(
    path: GraphPath,
    nodeKeyFn: (ref: GraphNodeRef) => string,
    rankIndex?: number,
): string {
    if (!path.Found || path.Nodes.length === 0) {
        return path.Message ? `No graph path found. ${path.Message}` : 'No graph path found.';
    }
    const hopLabel = `${path.Edges.length} hop${path.Edges.length === 1 ? '' : 's'}`;
    const headerPrefix = rankIndex != null ? `#### Path #${rankIndex + 1}` : '### Graph Path';
    const metaParts: string[] = [hopLabel];
    if (path.SemanticTier !== undefined) {
        metaParts.push(FormatSemanticTierBadge(path.SemanticTier));
    }
    if (path.TotalCost !== undefined) {
        metaParts.push(`cost ${path.TotalCost.toFixed(2)}`);
    } else {
        metaParts.push(`weight ${path.PathWeight.toFixed(2)}`);
    }
    const lines: string[] = [`${headerPrefix} (${metaParts.join(', ')})`];
    lines.push(`- **[${path.Nodes[0].EntityName}] ${path.Nodes[0].Label}**`);
    for (let i = 0; i < path.Edges.length; i++) {
        const edge = path.Edges[i];
        const next = path.Nodes[i + 1];
        const forward = nodeKeyFn(edge.Source) === path.Nodes[i].Key;
        const arrow = !edge.IsDirected ? '<-->' : forward ? '-->' : '<--';
        const accessBadge = FormatReferenceAccessBadge(edge, forward);
        const badgePart = accessBadge ? ` ${accessBadge}` : '';
        const desc = edge.Description ? ` (${edge.Description})` : '';
        lines.push(`  ${arrow} [${edge.TypeName} (${edge.Weight.toFixed(2)})]${badgePart}${desc} **[${next.EntityName}] ${next.Label}**`);
    }
    return lines.join('\n');
}

/** Renders top-k ranked {@link GraphPath} entries as compact Markdown for LLM prompt injection. */
export function DescribePathsWithAnnotations(
    paths: readonly GraphPath[],
    nodeKeyFn: (ref: GraphNodeRef) => string,
): string {
    const found = paths.filter((p) => p.Found && p.Nodes.length > 0);
    if (found.length === 0) {
        const msg = paths[0]?.Message;
        return msg ? `No graph path found. ${msg}` : 'No graph path found.';
    }
    if (found.length === 1) {
        return DescribePathWithAnnotations(found[0], nodeKeyFn);
    }
    const sections = found.map((p, idx) => DescribePathWithAnnotations(p, nodeKeyFn, idx));
    return `### Top ${found.length} Graph Paths\n${sections.join('\n\n')}`;
}

function formatRowCount(rows: number): string {
    if (rows >= 1_000_000) {
        return `${(rows / 1_000_000).toFixed(1)}M`;
    }
    if (rows >= 1_000) {
        return `${(rows / 1_000).toFixed(1)}k`;
    }
    return String(Math.round(rows));
}

function stateKey(nodeKey: string, hop: number, hasEndorsed: boolean, hasDisfavored: boolean): string {
    return `${nodeKey}|${hop}|${hasEndorsed ? 1 : 0}|${hasDisfavored ? 1 : 0}`;
}

function directedEdgeKey(fromKey: string, toKey: string, edgeId: string): string {
    return `${fromKey}|${toKey}|${edgeId}`;
}

function prefixMatches(fullNodes: readonly string[], prefix: readonly string[]): boolean {
    if (fullNodes.length < prefix.length) {
        return false;
    }
    for (let i = 0; i < prefix.length; i++) {
        if (fullNodes[i] !== prefix[i]) {
            return false;
        }
    }
    return true;
}

function buildPathKey(nodeKeys: readonly string[], steps: readonly DirectedStep[]): string {
    let key = nodeKeys[0] ?? '';
    for (let i = 0; i < steps.length; i++) {
        key += `>${steps[i].Edge.ID}>${nodeKeys[i + 1] ?? ''}`;
    }
    return key;
}

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Helper to compute a default canonical node key when callers do not pass a custom resolver. */
export function DefaultGraphNodeKey(ref: GraphNodeRef): string {
    return FormatGraphNodeKey(ref.EntityID ?? ref.EntityName, ref.RecordID);
}
