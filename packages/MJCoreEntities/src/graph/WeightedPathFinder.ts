import type { EntityInfo } from '@memberjunction/core';
import { IsPlainObject } from '@memberjunction/global';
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
export const MAX_WEIGHTED_PATHS = 5; // Top-k cap keeps prompt rendering compact and search bounded

/** Maximum search depth enforced inside {@link FindWeightedPathsDetailed} so direct callers remain bounded (Finding 321). */
export const MAX_WEIGHTED_DEPTH = 4; // Matches GRAPH_MAX_DEPTH to keep exact A* search bounded

/** Default per-hop additive meaning penalty in weighted path search. */
export const DEFAULT_WEIGHTED_HOP_PENALTY = 0.25;

/**
 * Unified message returned when a caller requests `MaxPaths > 1` with `Strategy = 'HopFirst'`
 * (Findings 280, 318).
 */
export const INVALID_HOPFIRST_MAXPATHS_MESSAGE =
    "MaxPaths > 1 is not supported with Strategy 'HopFirst'. Use Strategy 'Weighted' to return multiple ranked paths, or set MaxPaths to 1.";

/**
 * Unified message returned when the start or end of a path search is either an inactive entity
 * (`Deprecated`/`Disabled`) or unreadable by the caller/audience (Finding 277 — worded identically
 * for both causes so nothing leaks).
 */
export const UNAVAILABLE_ENDPOINT_MESSAGE = 'The start or end is not an active entity you can read.';

const MIN_EDGE_WEIGHT_FOR_LOG = 1e-6; // Guard against -Math.log(0) = Infinity
const DEFAULT_ROW_ESTIMATE = 10_000; // Fallback row count when entity RowCount metadata is null
const DEFAULT_DRIVING_SELECTIVITY = 0.05; // Default analytical filter selectivity (5% of driving table)
const MIN_DEFAULT_DRIVING_ROWS = 100; // Floor for inferred analytical driving set size
const HASH_MEMORY_SPILL_THRESHOLD = 100_000; // Build-side rows above which hash join incurs spill penalty
const FANOUT_WARNING_THRESHOLD = 5; // Minimum 1:N expansion ratio to annotate in prompt output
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

/**
 * Decision D45 (Findings 278, 323): returns `true` only when a graph node's owning entity has
 * `Status === 'Active'`. Metadata nodes (`MJ: Entities`, `MJ: Entity Fields`,
 * `MJ: Entity Alternate Base Views`) check their referenced entity directly via
 * {@link IsActiveEntityForPathSearch} inside `GraphEngine.resolveMetadataNode`; `MJ: Graph Concepts`
 * rows have no direct `EntityID` foreign key (they link to entities via `Describes` edges, whose
 * entity endpoints are filtered by `resolveMetadataNode`).
 */
export function IsActiveNodeEntityForPathSearch(
    nodeEntity: Pick<EntityInfo, 'Status'> | null | undefined,
): boolean {
    return IsActiveEntityForPathSearch(nodeEntity);
}

/** Clamp requested `MaxPaths` into `1..MAX_WEIGHTED_PATHS` (default `1`). */
export function ClampMaxPaths(maxPaths?: number): number {
    if (maxPaths == null || !Number.isFinite(maxPaths)) {
        return 1;
    }
    return Math.max(1, Math.min(MAX_WEIGHTED_PATHS, Math.floor(maxPaths)));
}

/** Directed join cardinality along the current traversal direction. */
export type DirectedJoinCardinality = 'OneToOne' | 'ManyToOne' | 'OneToMany';

/** Dominant physical join operator predicted by {@link EstimateJoinStepWork}. */
export type JoinOperatorModel =
    | 'PKSeek'
    | 'UniqueSeek'
    | 'IndexSeek'
    | 'FilteredSeek'
    | 'NonLeadingIndexScan+Hash'
    | 'HashJoin(FullScan)'
    | 'TableScan+HashJoin'
    | 'TableScan+NestedLoop'
    | 'NestedLoop(NonEqui)'
    | 'Unknown';

/** Optional overrides for {@link EstimateJoinStepWork}. */
export interface EstimateJoinStepOptions {
    /** Equi-join (`true`, default) vs. non-equi predicate (`false` -> nested loop). */
    IsEquiJoin?: boolean;
    /** Override covering-index heuristic; defaults to PK or non-empty `IncludeColumns`. */
    IsCovering?: boolean;
    /** Build-side row threshold above which hash join incurs a spill penalty (default 100,000). */
    HashSpillThreshold?: number;
}

/** Analytical physical join-work and cardinality-propagation estimate for one hop. */
export interface JoinStepWorkEstimate {
    StepWork: number;
    NextDrivingRows: number;
    Operator: JoinOperatorModel;
    Fanout: number;
}

/** Directional physical access metadata extracted from a derived `References` edge's `Attributes`. */
export interface ExtractedReferenceAccess {
    Access: EntityReferenceAccessInfo | null;
    ScannedRows: number | null;
    /** Row count of the driving (incoming) side in this traversal direction, or `null` if unknown. */
    DrivingSideRows: number | null;
    /** Row count of the edge's Source entity (`SourceRowCount`), or `null` if unknown. */
    SourceRows: number | null;
    /** Row count of the edge's Target entity (`TargetRowCount`), or `null` if unknown. */
    TargetRows: number | null;
    EstimatedCardinality: 'OneToOne' | 'ManyToOne' | null;
    /** Cardinality oriented along the traversal direction (`ManyToOne` becomes `OneToMany` in reverse). */
    DirectedCardinality: DirectedJoinCardinality | null;
    FieldName: string | null;
    TargetFieldName: string | null;
}

const EMPTY_REFERENCE_ACCESS: ExtractedReferenceAccess = {
    Access: null,
    ScannedRows: null,
    DrivingSideRows: null,
    SourceRows: null,
    TargetRows: null,
    EstimatedCardinality: null,
    DirectedCardinality: null,
    FieldName: null,
    TargetFieldName: null,
};

function parseNonNegativeRowCount(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

function computeInitialDrivingRows(sourceRows: number | null, selectivity: number = DEFAULT_DRIVING_SELECTIVITY): number {
    const src = sourceRows ?? DEFAULT_ROW_ESTIMATE;
    const clampedSel = Number.isFinite(selectivity) ? Math.max(1e-6, Math.min(1, selectivity)) : DEFAULT_DRIVING_SELECTIVITY;
    return Math.max(1, Math.min(src, Math.max(MIN_DEFAULT_DRIVING_ROWS, src * clampedSel)));
}

/**
 * Safely reads directional physical join metadata from a **derived `References` edge's**
 * `Attributes` bag without unsafe casts (Finding 275). Stored edges and non-`References` edges
 * always return empty access facts so free-form stored attributes cannot influence physical
 * ranking or inject text into prompts.
 */
export function ExtractReferenceAccess(edge: GraphEdgeView, forward: boolean): ExtractedReferenceAccess {
    if (edge.Origin !== 'Derived' || NormalizeGraphEdgeTypeName(edge.TypeName) !== 'references') {
        return EMPTY_REFERENCE_ACCESS;
    }
    const attrs = edge.Attributes;
    if (!attrs || !IsPlainObject(attrs)) {
        return EMPTY_REFERENCE_ACCESS;
    }
    const access = parseAccessInfo(attrs, forward ? 'ForwardAccess' : 'ReverseAccess');
    const sourceRows = parseNonNegativeRowCount(attrs['SourceRowCount']);
    const targetRows = parseNonNegativeRowCount(attrs['TargetRowCount']);
    const scannedRows = forward ? targetRows : sourceRows;
    const drivingSideRows = forward ? sourceRows : targetRows;
    const rawCard = attrs['EstimatedCardinality'];
    const cardinality = rawCard === 'OneToOne' || rawCard === 'ManyToOne' ? rawCard : null;
    const directedCardinality: DirectedJoinCardinality | null =
        cardinality === 'OneToOne'
            ? 'OneToOne'
            : cardinality === 'ManyToOne'
              ? forward
                  ? 'ManyToOne'
                  : 'OneToMany'
              : null;
    const fieldName = typeof attrs['FieldName'] === 'string' ? attrs['FieldName'] : null;
    const targetFieldName = typeof attrs['TargetFieldName'] === 'string' ? attrs['TargetFieldName'] : null;
    return {
        Access: access,
        ScannedRows: scannedRows,
        DrivingSideRows: drivingSideRows,
        SourceRows: sourceRows,
        TargetRows: targetRows,
        EstimatedCardinality: cardinality,
        DirectedCardinality: directedCardinality,
        FieldName: fieldName,
        TargetFieldName: targetFieldName,
    };
}

function parseAccessInfo(
    attrs: NonNullable<GraphEdgeView['Attributes']>,
    key: 'ForwardAccess' | 'ReverseAccess',
): EntityReferenceAccessInfo | null {
    const value = attrs[key];
    if (!IsPlainObject(value)) {
        return null;
    }
    const ap = value['AccessPath'];
    if (
        ap !== 'PrimaryKey' &&
        ap !== 'UniqueIndex' &&
        ap !== 'IndexSeek' &&
        ap !== 'FilteredIndex' &&
        ap !== 'NonLeadingIndexKey' &&
        ap !== 'TableScan' &&
        ap !== 'Unknown'
    ) {
        return null;
    }
    const includeRaw = value['IncludeColumns'];
    const includeColumns = Array.isArray(includeRaw)
        ? includeRaw.filter((c): c is string => typeof c === 'string')
        : [];
    return {
        AccessPath: ap,
        IndexName: typeof value['IndexName'] === 'string' ? value['IndexName'] : null,
        IndexType: typeof value['IndexType'] === 'string' ? value['IndexType'] : null,
        IsUnique: value['IsUnique'] === true,
        HasFilter: value['HasFilter'] === true,
        FilterDefinition: typeof value['FilterDefinition'] === 'string' ? value['FilterDefinition'] : null,
        IncludeColumns: includeColumns,
    };
}

/**
 * Analytical relational join-work estimator (MJ #6956 Step 5A).
 *
 * Models operator choice and running cardinality fan-out for joining a driving row set `a`
 * against a target table of `b` rows using the extracted access metadata:
 * - Indexed equi-joins: `min(c * a * log2(b + 1), hashWork)` so selective probes favor B-tree
 *   seeks while unselective full-table joins automatically model the optimizer's Hash Join crossover.
 * - `NonLeadingIndexKey`: narrow index leaf scan + hash join (`1.5 * (a + 0.35 * b) * spill`).
 * - `TableScan`: equi-join Hash Join (`1.5 * (a + b) * spill`) vs. non-equi Nested Loop (`a * b`).
 * - `OneToMany` hops propagate `nextA = min(b, a * max(1, b / srcRows))` so `1:N -> 1:N`
 *   chasm-trap fan-out is penalized even when every FK is indexed.
 * - `Unknown` access path always returns `StepWork = 0` (never fabricates a scan penalty).
 */
export function EstimateJoinStepWork(
    drivingRows: number,
    info: Pick<ExtractedReferenceAccess, 'Access' | 'ScannedRows' | 'DrivingSideRows' | 'DirectedCardinality'>,
    options?: EstimateJoinStepOptions,
): JoinStepWorkEstimate {
    const a = Math.max(1, Number.isFinite(drivingRows) ? drivingRows : MIN_DEFAULT_DRIVING_ROWS);
    const srcRows = info.DrivingSideRows ?? DEFAULT_ROW_ESTIMATE;
    const b = Math.max(1, info.ScannedRows ?? DEFAULT_ROW_ESTIMATE);
    const isEqui = options?.IsEquiJoin !== false;

    let fanout = 1;
    let nextA = a;
    if (info.DirectedCardinality === 'OneToMany') {
        fanout = Math.max(1, b / Math.max(1, srcRows));
        nextA = Math.min(b, a * fanout);
    }

    if (!info.Access || info.Access.AccessPath === 'Unknown') {
        return { StepWork: 0, NextDrivingRows: nextA, Operator: 'Unknown', Fanout: fanout };
    }

    const spillThreshold = options?.HashSpillThreshold ?? HASH_MEMORY_SPILL_THRESHOLD;
    const buildSide = Math.min(a, b);
    const spillFactor =
        buildSide > spillThreshold ? 1 + 0.5 * Math.log10(buildSide / spillThreshold) : 1.0;
    const hashWork = 1.5 * (a + b) * spillFactor;
    const nestedLoopWork = a * b;

    if (!isEqui) {
        return {
            StepWork: nestedLoopWork,
            NextDrivingRows: nextA,
            Operator: 'NestedLoop(NonEqui)',
            Fanout: fanout,
        };
    }

    const isCovering =
        options?.IsCovering ??
        (info.Access.AccessPath === 'PrimaryKey' || info.Access.IncludeColumns.length > 0);

    switch (info.Access.AccessPath) {
        case 'PrimaryKey': {
            const seekWork = 1.0 * a * Math.log2(b + 1);
            const work = Math.min(seekWork, hashWork);
            return {
                StepWork: work,
                NextDrivingRows: nextA,
                Operator: work === seekWork ? 'PKSeek' : 'HashJoin(FullScan)',
                Fanout: fanout,
            };
        }
        case 'UniqueIndex': {
            const c = isCovering ? 1.1 : 1.3;
            const seekWork = c * a * Math.log2(b + 1);
            const work = Math.min(seekWork, hashWork);
            return {
                StepWork: work,
                NextDrivingRows: nextA,
                Operator: work === seekWork ? 'UniqueSeek' : 'HashJoin(FullScan)',
                Fanout: fanout,
            };
        }
        case 'IndexSeek': {
            const c = isCovering ? 1.2 : 2.2;
            const seekWork = c * a * Math.log2(b + 1);
            const work = Math.min(seekWork, hashWork);
            return {
                StepWork: work,
                NextDrivingRows: nextA,
                Operator: work === seekWork ? 'IndexSeek' : 'HashJoin(FullScan)',
                Fanout: fanout,
            };
        }
        case 'FilteredIndex': {
            const c = isCovering ? 1.5 : 2.6;
            const seekWork = c * a * Math.log2(b + 1);
            const work = Math.min(seekWork, hashWork);
            return {
                StepWork: work,
                NextDrivingRows: nextA,
                Operator: work === seekWork ? 'FilteredSeek' : 'HashJoin(FullScan)',
                Fanout: fanout,
            };
        }
        case 'NonLeadingIndexKey': {
            const narrowScanWork = 1.5 * (a + 0.35 * b) * spillFactor;
            return {
                StepWork: Math.min(narrowScanWork, nestedLoopWork),
                NextDrivingRows: nextA,
                Operator: 'NonLeadingIndexScan+Hash',
                Fanout: fanout,
            };
        }
        case 'TableScan': {
            return {
                StepWork: Math.min(hashWork, nestedLoopWork),
                NextDrivingRows: nextA,
                Operator: hashWork <= nestedLoopWork ? 'TableScan+HashJoin' : 'TableScan+NestedLoop',
                Fanout: fanout,
            };
        }
    }
}

/**
 * Computes the non-negative analytical physical join work for traversing `edge` in `forward`
 * (`Source -> Target`) or reverse (`Target -> Source`) direction. Returns `0` when access metadata
 * is absent or `AccessPath === 'Unknown'` (Finding 275).
 */
export function ComputeEdgePhysicalCost(edge: GraphEdgeView, forward: boolean, drivingRows?: number): number {
    const info = ExtractReferenceAccess(edge, forward);
    if (!info.Access || info.Access.AccessPath === 'Unknown') {
        return 0;
    }
    const effectiveDriving =
        drivingRows != null && Number.isFinite(drivingRows) && drivingRows > 0
            ? drivingRows
            : computeInitialDrivingRows(info.DrivingSideRows);
    return EstimateJoinStepWork(effectiveDriving, info).StepWork;
}

/**
 * Computes the separate additive meaning cost (`-ln(weight) + hopPenalty`) and physical access
 * cost for one hop in weighted path search (Finding 272).
 *
 * Physical cost is NEVER added into `MeaningStepCost`; it is kept strictly as a
 * separate lexicographic tie-breaker after `(SemanticTier, MeaningCost)`.
 */
export function ComputeHopTotalCost(
    edge: GraphEdgeView,
    forward: boolean,
    hopPenalty: number = DEFAULT_WEIGHTED_HOP_PENALTY,
): { MeaningStepCost: number; PhysicalStepCost: number } {
    const weight = Math.max(MIN_EDGE_WEIGHT_FOR_LOG, Math.min(1, Number.isFinite(edge.Weight) ? edge.Weight : 0.5));
    const meaningStepCost = -Math.log(weight) + hopPenalty;
    const physicalCost = ComputeEdgePhysicalCost(edge, forward);
    return {
        MeaningStepCost: meaningStepCost,
        PhysicalStepCost: physicalCost,
    };
}

/**
 * True ONLY when `edge` is an **approved stored (`Origin !== 'Derived'`) semantic edge in a Canon
 * graph** (`isCanonGraph === true`) (Finding 275). Derived edges (such as `Subsets` from
 * `AlternateBaseViewEdgeProvider`) and edges in non-Canon graphs (such as `MJ Schema`) are never
 * counted as Canon-endorsed.
 */
export function IsEndorsedSemanticEdge(edge: GraphEdgeView, isCanonGraph: boolean = false): boolean {
    if (!isCanonGraph || edge.Status !== 'Approved' || edge.Origin === 'Derived') {
        return false;
    }
    const norm = NormalizeGraphEdgeTypeName(edge.TypeName);
    if (ENDORSED_SEMANTIC_EDGE_TYPES.has(norm)) {
        return true;
    }
    return edge.Origin === 'Declared' && norm !== 'references';
}

/** Input contract for {@link FindWeightedPathsDetailed} and {@link FindWeightedPaths}. */
export interface WeightedPathSearchInput {
    From: GraphNodeRef;
    To: GraphNodeRef;
    MaxDepth: number;
    MaxNodes: number;
    MaxPaths: number;
    MinWeight: number;
    HopPenalty?: number;
    /** Traversal direction (`'Out' | 'In' | 'Both'`, default `'Both'`; honored with `edge.IsDirected`, Finding 279). */
    Direction?: 'Out' | 'In' | 'Both';
    /** Whether the searched graph is a Canon graph (`GraphType.IsCanon = true`, default `false`, Finding 275). */
    IsCanonGraph?: boolean;
    /** Canonical key resolver matching `GraphEngine.nodeKey`. */
    NodeKey: (ref: GraphNodeRef) => string;
    /** Batched edge loader for a frontier of nodes (applies permissions, direction, EdgeTypes, IncludeProposed). */
    GetEdgesForFrontier: (frontier: GraphNodeRef[]) => Promise<GraphEdgeView[]>;
    /** Batched visibility resolver (applies caller + audience permissions, AsOfDate, and D45 active-only entities). */
    ResolveVisibleNodes: (candidates: GraphNodeRef[]) => Promise<Map<string, GraphNodeView>>;
    /**
     * Optional loader returning approved `Supersedes` / `PreferredOver` edges targeting any of the
     * discovered visible nodes regardless of traversal direction or depth (Finding 319).
     */
    LoadDisfavorEdges?: (nodeRefs: readonly GraphNodeRef[]) => Promise<readonly GraphEdgeView[]>;
    /**
     * Optional initial driving row count for analytical join-cost estimation along candidate paths
     * (e.g. `1` for point-lookup queries; omitted to infer from `DrivingSelectivity * SourceRows`).
     */
    DrivingRows?: number;
    /**
     * Fractional selectivity applied to the first entity's row count when `DrivingRows` is not
     * explicitly supplied (default `0.05`, clamped to `(0, 1]`).
     */
    DrivingSelectivity?: number;
}

/** Detailed outcome of {@link FindWeightedPathsDetailed}, surfacing `MaxNodes` budget truncation (Finding 273). */
export interface WeightedPathSearchResult {
    Paths: GraphPath[];
    /** `true` when frontier expansion stopped or dropped visible candidate nodes because `MaxNodes` was reached. */
    LimitReached: boolean;
    /** Number of visible nodes admitted into the bounded search subgraph. */
    NodesExpanded: number;
    /** `true` when `From` or `To` failed visibility or D45 active-entity admission (Finding 277). */
    EndpointUnavailable: boolean;
    /** `true` when requested `MaxDepth` exceeded {@link MAX_WEIGHTED_DEPTH} and was clamped (Finding 321). */
    DepthClamped?: boolean;
    /** Set when the caller passed an unsupported parameter combination such as `HopFirst` + `MaxPaths > 1` (Finding 318). */
    InvalidParameterMessage?: string;
}

/** SQL table and primary-key metadata resolved for an `MJ: Entities` node during prompt rendering (MJ #6956). */
export interface EntityPromptSqlInfo {
    /** Schema-qualified base table name (e.g. `dbo.Orders`). */
    BaseTable: string;
    /** Primary key column name(s), comma-separated for composite keys, or `null` when unavailable. */
    PrimaryKey: string | null;
}

/** Optional rendering flags for {@link DescribePathWithAnnotations} and {@link DescribePathsWithAnnotations}. */
export interface DescribePathOptions {
    /** When `true`, appends a note warning that the search stopped at the `MaxNodes` limit (Finding 273). */
    LimitReached?: boolean;
    /** Optional `MaxNodes` cap value to include in the truncation warning. */
    MaxNodes?: number;
    /**
     * Optional resolver providing SQL `BaseTable` and `PrimaryKey` for visible `MJ: Entities` nodes
     * so LLM agents can write exact SQL joins without extra `GetEntityDetails` round-trips (MJ #6956).
     */
    ResolveEntitySqlInfo?: (node: GraphNodeView) => EntityPromptSqlInfo | null;
}

interface DirectedStep {
    FromKey: string;
    ToKey: string;
    Edge: GraphEdgeView;
    Forward: boolean;
    MeaningStepCost: number;
    PhysicalStepCost: number;
    RefAccess: ExtractedReferenceAccess;
    IsEndorsed: boolean;
    IsProposed: boolean;
}

interface InternalPath {
    NodeKeys: string[];
    Steps: DirectedStep[];
    SemanticTier: number;
    MeaningCost: number;
    PhysicalCost: number;
    PathKey: string;
}

interface BackwardBounds {
    /** Minimum meaning cost of any walk to target within `r` hops (`[r]` indexed `0..maxDepth`). */
    Any: Map<string, number[]>;
    /** Minimum meaning cost of a non-disfavored walk to target within `r` hops. */
    Clean: Map<string, number[]>;
    /** Minimum meaning cost of a non-disfavored walk with >= 1 endorsed edge to target within `r` hops. */
    Endorsed: Map<string, number[]>;
}

interface SearchState {
    NodeKey: string;
    Hop: number;
    HasEndorsed: boolean;
    HasDisfavored: boolean;
    MeaningCost: number;
    PhysicalCost: number;
    /** Running driving-set cardinality propagated along `References` hops (`null` before first entity hop). */
    DrivingRows: number | null;
    /** Admissible lower bound on final semantic tier (actual tier when `IsGoal`). */
    TierLB: number;
    /** Admissible lower bound on final meaning cost for `TierLB` (actual meaning cost when `IsGoal`). */
    MeaningLB: number;
    /** Admissible lower bound on final physical cost (`PhysicalCost` itself since physical steps >= 0). */
    PhysicalLB: number;
    IsGoal: boolean;
    PathNodes: string[];
    PathSteps: DirectedStep[];
    PathKey: string;
}

function canTraverseEdge(edge: GraphEdgeView, forward: boolean, direction: 'Out' | 'In' | 'Both'): boolean {
    if (!edge.IsDirected) {
        return true;
    }
    return forward ? direction === 'Out' || direction === 'Both' : direction === 'In' || direction === 'Both';
}

/**
 * Exact additive-cost lexicographic top-k simple path search (MJ #6956, Findings 271–279),
 * returning both the ranked paths and `MaxNodes` budget metadata (`LimitReached`, `NodesExpanded`).
 *
 * Exact lexicographic ranking order:
 *   1. `SemanticTier` (0 = Canon-endorsed, 1 = neutral schema FK, 2 = disfavored/superseded/proposed)
 *   2. `MeaningCost` (strictly additive `-ln(weight) + hopPenalty`; NEVER includes `PhysicalCost`)
 *   3. `PhysicalCost` (derived `References` index/row-count cost; strictly a tie-breaker on equal meaning)
 *   4. `HopCount`
 *   5. Deterministic canonical `PathKey`
 *
 * Uses admissible backward DP lower bounds `(TierLB, MeaningLB)` over `(node, remainingHops)` with
 * a binary min-heap and NO unsound node-only dominance pruning, guaranteeing exact top-k loopless
 * paths over the visible bounded subgraph.
 */
export async function FindWeightedPathsDetailed(input: WeightedPathSearchInput): Promise<WeightedPathSearchResult> {
    const requestedDepth = Math.max(1, Math.floor(input.MaxDepth));
    const depthClamped = requestedDepth > MAX_WEIGHTED_DEPTH;
    const maxDepth = Math.min(MAX_WEIGHTED_DEPTH, requestedDepth);
    const maxNodes = Math.max(1, Math.floor(input.MaxNodes));
    const maxPaths = ClampMaxPaths(input.MaxPaths);
    const hopPenalty = input.HopPenalty ?? DEFAULT_WEIGHTED_HOP_PENALTY;
    const direction = input.Direction ?? 'Both';
    const isCanonGraph = input.IsCanonGraph === true;
    const startKey = input.NodeKey(input.From);
    const targetKey = input.NodeKey(input.To);

    // Admit both endpoints through caller visibility + D45 active-only check up front.
    const endpointVisible = await input.ResolveVisibleNodes([input.From, input.To]);
    const startView = endpointVisible.get(startKey);
    const targetView = endpointVisible.get(targetKey);
    if (!startView || !targetView) {
        return { Paths: [], LimitReached: false, NodesExpanded: 0, EndpointUnavailable: true, ...(depthClamped ? { DepthClamped: true } : {}) };
    }
    if (startKey === targetKey) {
        return {
            Paths: [
                {
                    Found: true,
                    Nodes: [{ ...startView, Hop: 0, PathWeight: 1, ParentKey: null, ViaEdgeID: null }],
                    Edges: [],
                    PathWeight: 1,
                    TotalCost: 0,
                    PhysicalCost: 0,
                },
            ],
            LimitReached: false,
            NodesExpanded: 1,
            EndpointUnavailable: false,
            ...(depthClamped ? { DepthClamped: true } : {}),
        };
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
    let limitReached = false;

    for (let hop = 1; hop <= maxDepth && frontier.length > 0; hop++) {
        const frontierKeys = new Set<string>();
        for (const f of frontier) {
            const fKey = input.NodeKey(f);
            frontierKeys.add(fKey);
            expandedKeys.add(fKey);
        }
        const stepEdges = await input.GetEdgesForFrontier(frontier);
        const candidateRefs = new Map<string, { Ref: GraphNodeRef; BestPriority: number }>();

        for (const edge of stepEdges) {
            if (edge.Weight < input.MinWeight) {
                continue;
            }
            edgesById.set(edge.ID, edge);
            // On the final hop we only need edges into already-visible nodes (including targetKey);
            // admitting new intermediate nodes at distance maxDepth cannot shorten or complete a path.
            if (hop === maxDepth) {
                continue;
            }
            const sKey = input.NodeKey(edge.Source);
            const tKey = input.NodeKey(edge.Target);
            const neighborSteps: Array<[string, GraphNodeRef, boolean]> = [];
            if (frontierKeys.has(sKey) && canTraverseEdge(edge, true, direction)) {
                neighborSteps.push([tKey, edge.Target, true]);
            }
            if (frontierKeys.has(tKey) && canTraverseEdge(edge, false, direction)) {
                neighborSteps.push([sKey, edge.Source, false]);
            }
            for (const [neighborKey, neighborRef, forward] of neighborSteps) {
                if (visibleByKey.has(neighborKey) || expandedKeys.has(neighborKey)) {
                    continue;
                }
                const endorsedBonus = IsEndorsedSemanticEdge(edge, isCanonGraph) ? 0 : 10;
                const stepCost = ComputeHopTotalCost(edge, forward, hopPenalty).MeaningStepCost;
                const priority = endorsedBonus + stepCost;
                const prev = candidateRefs.get(neighborKey);
                if (!prev || priority < prev.BestPriority) {
                    candidateRefs.set(neighborKey, { Ref: neighborRef, BestPriority: priority });
                }
            }
        }

        if (hop === maxDepth || candidateRefs.size === 0) {
            break;
        }
        const sortedCandidates = Array.from(candidateRefs.entries())
            .sort((a, b) => a[1].BestPriority - b[1].BestPriority || compareOrdinal(a[0], b[0]));

        // Findings 339 & Review 11: filter candidates through visibility in priority order in bounded
        // batches (never sending unbounded hub neighborhoods in one ResolveVisibleNodes call), stopping
        // as soon as `remainingBudget` visible nodes are admitted AND one extra visible candidate
        // confirms `limitReached`, or all candidates are exhausted.
        const remainingBudget = Math.max(0, maxNodes - visibleByKey.size);
        const visibleNewCandidates: Array<[string, GraphNodeView]> = [];
        const minBatchSize = Math.max(1, Math.min(maxNodes, 25));
        let cursor = 0;
        while (cursor < sortedCandidates.length && visibleNewCandidates.length <= remainingBudget) {
            const needed = remainingBudget + 1 - visibleNewCandidates.length;
            const batchSize = Math.max(needed, minBatchSize);
            const batch = sortedCandidates.slice(cursor, cursor + batchSize);
            cursor += batch.length;
            const resolved = await input.ResolveVisibleNodes(batch.map((c) => c[1].Ref));
            for (const [key] of batch) {
                const view = resolved.get(key);
                if (view && !visibleByKey.has(key)) {
                    visibleNewCandidates.push([key, view]);
                    if (visibleNewCandidates.length > remainingBudget) {
                        break;
                    }
                }
            }
        }
        if (visibleNewCandidates.length > remainingBudget) {
            limitReached = true;
        }
        if (remainingBudget === 0) {
            break;
        }
        const nextFrontier: GraphNodeRef[] = [];
        for (const [key, view] of visibleNewCandidates.slice(0, remainingBudget)) {
            visibleByKey.set(key, view);
            if (!expandedKeys.has(key) && key !== targetKey) {
                nextFrontier.push({ EntityName: view.EntityName, EntityID: view.EntityID, RecordID: view.RecordID });
            }
        }
        frontier = nextFrontier;
    }

    // Identify disfavored/superseded target nodes from approved Preferred Over / Supersedes edges.
    // Finding 319: also pre-load incoming Supersedes/PreferredOver edges for all discovered visible
    // nodes regardless of traversal direction or depth so tier 1 vs tier 2 labelling is deterministic.
    const disfavoredNodeKeys = new Set<string>();
    const recordDisfavorEdge = (edge: GraphEdgeView): void => {
        if (edge.Status === 'Approved' && DISFAVOR_TARGET_EDGE_TYPES.has(NormalizeGraphEdgeTypeName(edge.TypeName))) {
            disfavoredNodeKeys.add(input.NodeKey(edge.Target));
        }
    };
    for (const edge of edgesById.values()) {
        recordDisfavorEdge(edge);
    }
    if (input.LoadDisfavorEdges && visibleByKey.size > 0) {
        const visibleRefs: GraphNodeRef[] = Array.from(visibleByKey.values()).map((v) => ({
            EntityName: v.EntityName,
            EntityID: v.EntityID,
            RecordID: v.RecordID,
        }));
        const extraDisfavorEdges = await input.LoadDisfavorEdges(visibleRefs);
        for (const edge of extraDisfavorEdges) {
            recordDisfavorEdge(edge);
        }
    }

    // Build adjacency list over visible nodes only, honoring Direction and IsDirected (Finding 279).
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
        const isEndorsed = IsEndorsedSemanticEdge(edge, isCanonGraph);
        const isProposed = edge.Status === 'Proposed';
        if (canTraverseEdge(edge, true, direction)) {
            const fwdCost = ComputeHopTotalCost(edge, true, hopPenalty);
            addStep({
                FromKey: sKey,
                ToKey: tKey,
                Edge: edge,
                Forward: true,
                MeaningStepCost: fwdCost.MeaningStepCost,
                PhysicalStepCost: fwdCost.PhysicalStepCost,
                RefAccess: ExtractReferenceAccess(edge, true),
                IsEndorsed: isEndorsed,
                IsProposed: isProposed,
            });
        }
        if (canTraverseEdge(edge, false, direction)) {
            const revCost = ComputeHopTotalCost(edge, false, hopPenalty);
            addStep({
                FromKey: tKey,
                ToKey: sKey,
                Edge: edge,
                Forward: false,
                MeaningStepCost: revCost.MeaningStepCost,
                PhysicalStepCost: revCost.PhysicalStepCost,
                RefAccess: ExtractReferenceAccess(edge, false),
                IsEndorsed: isEndorsed,
                IsProposed: isProposed,
            });
        }
    }

    for (const list of adjacency.values()) {
        list.sort((a, b) => compareOrdinal(a.Edge.ID, b.Edge.ID) || (a.Forward === b.Forward ? 0 : a.Forward ? -1 : 1));
    }

    const initialDrivingRows =
        input.DrivingRows != null && Number.isFinite(input.DrivingRows) && input.DrivingRows > 0
            ? input.DrivingRows
            : null;
    const drivingSelectivity = input.DrivingSelectivity ?? DEFAULT_DRIVING_SELECTIVITY;
    const foundPaths = exactTopKPaths(
        startKey,
        targetKey,
        maxDepth,
        maxPaths,
        adjacency,
        disfavoredNodeKeys,
        initialDrivingRows,
        drivingSelectivity,
    );
    const limitMessage = limitReached
        ? `Search stopped at the ${maxNodes}-node limit; the returned path${foundPaths.length === 1 ? '' : 's'} may not be optimal.`
        : undefined;
    const materialized = foundPaths.map((p) => materializeGraphPath(p, visibleByKey, limitMessage));
    return {
        Paths: materialized,
        LimitReached: limitReached,
        NodesExpanded: visibleByKey.size,
        EndpointUnavailable: false,
        ...(depthClamped ? { DepthClamped: true } : {}),
    };
}

/**
 * Convenience wrapper around {@link FindWeightedPathsDetailed} returning only the ranked paths array.
 */
export async function FindWeightedPaths(input: WeightedPathSearchInput): Promise<GraphPath[]> {
    const detailed = await FindWeightedPathsDetailed(input);
    return detailed.Paths;
}

function computeSemanticTier(hasEndorsed: boolean, hasDisfavored: boolean): number {
    if (hasDisfavored) {
        return SEMANTIC_TIER_DISFAVORED;
    }
    return hasEndorsed ? SEMANTIC_TIER_ENDORSED : SEMANTIC_TIER_SCHEMA;
}

/**
 * Exact 5-tuple lexicographic path comparison (Finding 272):
 * `(SemanticTier, MeaningCost, PhysicalCost, Hops, PathKey)`.
 */
function compareRankTuple(
    tierA: number,
    meaningA: number,
    physicalA: number,
    hopsA: number,
    keyA: string,
    tierB: number,
    meaningB: number,
    physicalB: number,
    hopsB: number,
    keyB: string,
): number {
    if (tierA !== tierB) {
        return tierA - tierB;
    }
    if (Math.abs(meaningA - meaningB) > COST_TIE_EPSILON) {
        return meaningA - meaningB;
    }
    if (Math.abs(physicalA - physicalB) > COST_TIE_EPSILON) {
        return physicalA - physicalB;
    }
    if (hopsA !== hopsB) {
        return hopsA - hopsB;
    }
    return compareOrdinal(keyA, keyB);
}

function compareInternalPaths(a: InternalPath, b: InternalPath): number {
    return compareRankTuple(
        a.SemanticTier,
        a.MeaningCost,
        a.PhysicalCost,
        a.Steps.length,
        a.PathKey,
        b.SemanticTier,
        b.MeaningCost,
        b.PhysicalCost,
        b.Steps.length,
        b.PathKey,
    );
}

/** Strict weak ordering for binary min-heap (no epsilon so heap ordering is strictly transitive). */
function compareSearchStates(a: SearchState, b: SearchState): number {
    if (a.TierLB !== b.TierLB) {
        return a.TierLB - b.TierLB;
    }
    if (a.MeaningLB !== b.MeaningLB) {
        return a.MeaningLB - b.MeaningLB;
    }
    if (a.PhysicalLB !== b.PhysicalLB) {
        return a.PhysicalLB - b.PhysicalLB;
    }
    if (a.Hop !== b.Hop) {
        return a.Hop - b.Hop;
    }
    return compareOrdinal(a.PathKey, b.PathKey);
}

/**
 * Computes exact admissible backward lower bounds from every visible node to `targetKey` for
 * `0..maxDepth` remaining hops via O(maxDepth * |E|) dynamic programming.
 */
function computeBackwardBounds(
    startKey: string,
    targetKey: string,
    maxDepth: number,
    adjacency: Map<string, DirectedStep[]>,
    disfavoredNodeKeys: Set<string>,
): BackwardBounds {
    const nodeKeys = new Set<string>([startKey, targetKey]);
    for (const [u, steps] of adjacency) {
        nodeKeys.add(u);
        for (const s of steps) {
            nodeKeys.add(s.ToKey);
        }
    }

    const any = new Map<string, number[]>();
    const clean = new Map<string, number[]>();
    const endorsed = new Map<string, number[]>();
    for (const key of nodeKeys) {
        any.set(key, new Array<number>(maxDepth + 1).fill(Infinity));
        clean.set(key, new Array<number>(maxDepth + 1).fill(Infinity));
        endorsed.set(key, new Array<number>(maxDepth + 1).fill(Infinity));
    }

    const targetAny = any.get(targetKey);
    const targetClean = clean.get(targetKey);
    if (targetAny) {
        targetAny[0] = 0;
    }
    if (targetClean && !disfavoredNodeKeys.has(targetKey)) {
        targetClean[0] = 0;
    }

    for (let r = 1; r <= maxDepth; r++) {
        for (const key of nodeKeys) {
            const aArr = any.get(key);
            const cArr = clean.get(key);
            const eArr = endorsed.get(key);
            if (aArr) {
                aArr[r] = aArr[r - 1];
            }
            if (cArr) {
                cArr[r] = cArr[r - 1];
            }
            if (eArr) {
                eArr[r] = eArr[r - 1];
            }
        }
        for (const [u, steps] of adjacency) {
            if (u === targetKey) {
                continue;
            }
            const uAny = any.get(u);
            const uClean = clean.get(u);
            const uEndorsed = endorsed.get(u);
            if (!uAny || !uClean || !uEndorsed) {
                continue;
            }
            const uDisfavored = disfavoredNodeKeys.has(u);
            for (const step of steps) {
                // A simple path starting at startKey can never revisit startKey.
                if (step.ToKey === startKey) {
                    continue;
                }
                const vAny = any.get(step.ToKey)?.[r - 1] ?? Infinity;
                if (Number.isFinite(vAny)) {
                    const candAny = step.MeaningStepCost + vAny;
                    if (candAny < uAny[r]) {
                        uAny[r] = candAny;
                    }
                }
                if (!uDisfavored && !step.IsProposed && !disfavoredNodeKeys.has(step.ToKey)) {
                    const vClean = clean.get(step.ToKey)?.[r - 1] ?? Infinity;
                    if (Number.isFinite(vClean)) {
                        const candClean = step.MeaningStepCost + vClean;
                        if (candClean < uClean[r]) {
                            uClean[r] = candClean;
                        }
                        if (step.IsEndorsed && candClean < uEndorsed[r]) {
                            uEndorsed[r] = candClean;
                        }
                    }
                    if (!step.IsEndorsed) {
                        const vEndorsed = endorsed.get(step.ToKey)?.[r - 1] ?? Infinity;
                        if (Number.isFinite(vEndorsed)) {
                            const candEndorsed = step.MeaningStepCost + vEndorsed;
                            if (candEndorsed < uEndorsed[r]) {
                                uEndorsed[r] = candEndorsed;
                            }
                        }
                    }
                }
            }
        }
    }

    return { Any: any, Clean: clean, Endorsed: endorsed };
}

/**
 * Evaluates the exact admissible `(TierLB, hMeaning)` lower bound for reaching `targetKey` from
 * non-goal node `nodeKey` within `remHops` remaining hops given current flags. Returns `null` when
 * `targetKey` is unreachable within `remHops`.
 */
function evalNodeLowerBound(
    nodeKey: string,
    remHops: number,
    hasEndorsed: boolean,
    hasDisfavored: boolean,
    bounds: BackwardBounds,
): { TierLB: number; HMeaning: number } | null {
    if (remHops <= 0) {
        return null;
    }
    if (!hasDisfavored) {
        if (hasEndorsed) {
            const hClean = bounds.Clean.get(nodeKey)?.[remHops] ?? Infinity;
            if (Number.isFinite(hClean)) {
                return { TierLB: SEMANTIC_TIER_ENDORSED, HMeaning: hClean };
            }
        } else {
            const hEndorsed = bounds.Endorsed.get(nodeKey)?.[remHops] ?? Infinity;
            if (Number.isFinite(hEndorsed)) {
                return { TierLB: SEMANTIC_TIER_ENDORSED, HMeaning: hEndorsed };
            }
            const hClean = bounds.Clean.get(nodeKey)?.[remHops] ?? Infinity;
            if (Number.isFinite(hClean)) {
                return { TierLB: SEMANTIC_TIER_SCHEMA, HMeaning: hClean };
            }
        }
    }
    const hAny = bounds.Any.get(nodeKey)?.[remHops] ?? Infinity;
    if (Number.isFinite(hAny)) {
        return { TierLB: SEMANTIC_TIER_DISFAVORED, HMeaning: hAny };
    }
    return null;
}

/**
 * Conservative admissibility check: returns `false` ONLY when no completion of a state with
 * `(tierLB, meaningLB, physicalLB, hop, isGoal)` can possibly beat `worst` under `compareRankTuple`.
 */
function canBeatWorst(
    tierLB: number,
    meaningLB: number,
    physicalLB: number,
    hop: number,
    isGoal: boolean,
    worst: InternalPath,
): boolean {
    if (tierLB > worst.SemanticTier) {
        return false;
    }
    if (tierLB < worst.SemanticTier) {
        return true;
    }
    if (meaningLB > worst.MeaningCost + COST_TIE_EPSILON) {
        return false;
    }
    if (meaningLB < worst.MeaningCost - COST_TIE_EPSILON) {
        return true;
    }
    if (physicalLB > worst.PhysicalCost + COST_TIE_EPSILON) {
        return false;
    }
    if (physicalLB < worst.PhysicalCost - COST_TIE_EPSILON) {
        return true;
    }
    if (!isGoal && hop >= worst.Steps.length) {
        return false;
    }
    if (isGoal && hop > worst.Steps.length) {
        return false;
    }
    return true;
}

class BinaryMinHeap<T> {
    private readonly items: T[] = [];

    constructor(private readonly compare: (a: T, b: T) => number) {}

    public get Size(): number {
        return this.items.length;
    }

    public Push(item: T): void {
        this.items.push(item);
        this.siftUp(this.items.length - 1);
    }

    public Pop(): T | undefined {
        if (this.items.length === 0) {
            return undefined;
        }
        const top = this.items[0];
        const last = this.items.pop();
        if (this.items.length > 0 && last !== undefined) {
            this.items[0] = last;
            this.siftDown(0);
        }
        return top;
    }

    private siftUp(index: number): void {
        let i = index;
        while (i > 0) {
            const parent = (i - 1) >> 1;
            if (this.compare(this.items[i], this.items[parent]) < 0) {
                const tmp = this.items[i];
                this.items[i] = this.items[parent];
                this.items[parent] = tmp;
                i = parent;
            } else {
                break;
            }
        }
    }

    private siftDown(index: number): void {
        let i = index;
        const len = this.items.length;
        while (true) {
            const left = (i << 1) + 1;
            const right = left + 1;
            let smallest = i;
            if (left < len && this.compare(this.items[left], this.items[smallest]) < 0) {
                smallest = left;
            }
            if (right < len && this.compare(this.items[right], this.items[smallest]) < 0) {
                smallest = right;
            }
            if (smallest !== i) {
                const tmp = this.items[i];
                this.items[i] = this.items[smallest];
                this.items[smallest] = tmp;
                i = smallest;
            } else {
                break;
            }
        }
    }
}

/**
 * Exact best-first A* search returning the top-k loopless paths sorted strictly by
 * `(SemanticTier, MeaningCost, PhysicalCost, Hops, PathKey)` (Findings 271 & 272).
 *
 * Uses exact admissible backward lower bounds `(TierLB, MeaningLB)` and performs NO node-only
 * dominance pruning, so:
 * - A worse-tier cheap goal NEVER prunes a partial path that can still reach a better tier ahead.
 * - A cheaper prefix through node X NEVER blocks a loopless continuation through X.
 * - Parallel edges between the same node pair remain distinct and accurately ranked.
 */
function exactTopKPaths(
    startKey: string,
    targetKey: string,
    maxDepth: number,
    k: number,
    adjacency: Map<string, DirectedStep[]>,
    disfavoredNodeKeys: Set<string>,
    initialDrivingRows: number | null = null,
    drivingSelectivity: number = DEFAULT_DRIVING_SELECTIVITY,
): InternalPath[] {
    const bounds = computeBackwardBounds(startKey, targetKey, maxDepth, adjacency, disfavoredNodeKeys);
    const startDisfavored = disfavoredNodeKeys.has(startKey);
    const startLB = evalNodeLowerBound(startKey, maxDepth, false, startDisfavored, bounds);
    if (!startLB) {
        return [];
    }

    const heap = new BinaryMinHeap<SearchState>(compareSearchStates);
    heap.Push({
        NodeKey: startKey,
        Hop: 0,
        HasEndorsed: false,
        HasDisfavored: startDisfavored,
        MeaningCost: 0,
        PhysicalCost: 0,
        DrivingRows: initialDrivingRows,
        TierLB: startLB.TierLB,
        MeaningLB: startLB.HMeaning,
        PhysicalLB: 0,
        IsGoal: false,
        PathNodes: [startKey],
        PathSteps: [],
        PathKey: startKey,
    });

    const acceptedGoals: InternalPath[] = [];
    const acceptedKeys = new Set<string>();

    while (heap.Size > 0) {
        const cur = heap.Pop();
        if (!cur) {
            break;
        }

        if (acceptedGoals.length === k) {
            const worst = acceptedGoals[k - 1];
            // Heap is ordered by (TierLB, MeaningLB, ...), so once the minimum state exceeds
            // worst's tier or worst's meaning cost by more than COST_TIE_EPSILON, no remaining
            // state in the heap can ever beat worst.
            if (
                cur.TierLB > worst.SemanticTier ||
                (cur.TierLB === worst.SemanticTier && cur.MeaningLB > worst.MeaningCost + COST_TIE_EPSILON)
            ) {
                break;
            }
            if (!canBeatWorst(cur.TierLB, cur.MeaningLB, cur.PhysicalLB, cur.Hop, cur.IsGoal, worst)) {
                continue;
            }
        }

        if (cur.IsGoal) {
            if (!acceptedKeys.has(cur.PathKey)) {
                acceptedKeys.add(cur.PathKey);
                acceptedGoals.push({
                    NodeKeys: cur.PathNodes,
                    Steps: cur.PathSteps,
                    SemanticTier: cur.TierLB,
                    MeaningCost: cur.MeaningCost,
                    PhysicalCost: cur.PhysicalCost,
                    PathKey: cur.PathKey,
                });
                acceptedGoals.sort(compareInternalPaths);
                if (acceptedGoals.length > k) {
                    acceptedGoals.pop();
                }
            }
            continue;
        }

        if (cur.Hop >= maxDepth) {
            continue;
        }

        const steps = adjacency.get(cur.NodeKey) ?? [];
        for (const step of steps) {
            // Enforce loopless simple paths
            if (cur.PathNodes.includes(step.ToKey)) {
                continue;
            }
            const nextHop = cur.Hop + 1;
            const nextEndorsed = cur.HasEndorsed || step.IsEndorsed;
            const nextDisfavored = cur.HasDisfavored || step.IsProposed || disfavoredNodeKeys.has(step.ToKey);
            const nextMeaning = cur.MeaningCost + step.MeaningStepCost;
            let stepPhysical = 0;
            let nextDrivingRows = cur.DrivingRows;
            if (step.RefAccess.Access != null) {
                const effectiveDriving =
                    cur.DrivingRows != null
                        ? cur.DrivingRows
                        : computeInitialDrivingRows(step.RefAccess.DrivingSideRows, drivingSelectivity);
                const workEst = EstimateJoinStepWork(effectiveDriving, step.RefAccess);
                stepPhysical = workEst.StepWork;
                nextDrivingRows = workEst.NextDrivingRows;
            }
            const nextPhysical = cur.PhysicalCost + stepPhysical;
            const isGoal = step.ToKey === targetKey;

            let tierLB: number;
            let meaningLB: number;
            if (isGoal) {
                tierLB = computeSemanticTier(nextEndorsed, nextDisfavored);
                meaningLB = nextMeaning;
            } else {
                const remHops = maxDepth - nextHop;
                const lb = evalNodeLowerBound(step.ToKey, remHops, nextEndorsed, nextDisfavored, bounds);
                if (!lb) {
                    continue;
                }
                tierLB = lb.TierLB;
                meaningLB = nextMeaning + lb.HMeaning;
            }

            if (
                acceptedGoals.length === k &&
                !canBeatWorst(tierLB, meaningLB, nextPhysical, nextHop, isGoal, acceptedGoals[k - 1])
            ) {
                continue;
            }

            heap.Push({
                NodeKey: step.ToKey,
                Hop: nextHop,
                HasEndorsed: nextEndorsed,
                HasDisfavored: nextDisfavored,
                MeaningCost: nextMeaning,
                PhysicalCost: nextPhysical,
                DrivingRows: nextDrivingRows,
                TierLB: tierLB,
                MeaningLB: meaningLB,
                PhysicalLB: nextPhysical,
                IsGoal: isGoal,
                PathNodes: [...cur.PathNodes, step.ToKey],
                PathSteps: [...cur.PathSteps, step],
                PathKey: `${cur.PathKey}>${step.Edge.ID}>${step.ToKey}`,
            });
        }
    }

    acceptedGoals.sort(compareInternalPaths);
    return acceptedGoals;
}

function materializeGraphPath(
    internal: InternalPath,
    visibleByKey: Map<string, GraphNodeView>,
    limitMessage?: string,
): GraphPath {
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

    // Map additive meaning cost into a monotonic (0, 1] display weight for backwards compatibility.
    const pathWeight = Math.exp(-internal.MeaningCost);
    return {
        Found: true,
        Nodes: nodes,
        Edges: edges,
        PathWeight: pathWeight,
        SemanticTier: internal.SemanticTier,
        TotalCost: internal.MeaningCost,
        PhysicalCost: internal.PhysicalCost,
        ...(limitMessage ? { Message: limitMessage } : {}),
    };
}

/**
 * Formats a compact physical-access annotation badge for a derived `References` edge hop, if
 * present (Finding 275). Never reads attributes from stored edges, never prints `FilterDefinition`
 * (which can hold literal SQL values), and reports `[Index Unknown]` rather than `[TableScan]` when
 * index metadata is absent.
 */
export function FormatReferenceAccessBadge(edge: GraphEdgeView, forward: boolean): string | null {
    const info = ExtractReferenceAccess(edge, forward);
    if (!info.Access) {
        return null;
    }
    const { AccessPath, IndexName } = info.Access;
    switch (AccessPath) {
        case 'PrimaryKey':
            return IndexName ? `[PK Seek: ${IndexName}]` : '[PK Seek]';
        case 'UniqueIndex':
            return IndexName ? `[UniqueIndex: ${IndexName}]` : '[UniqueIndex]';
        case 'IndexSeek':
            return IndexName ? `[IndexSeek: ${IndexName}]` : '[IndexSeek]';
        case 'FilteredIndex':
            return IndexName ? `[FILTERED: ${IndexName}]` : '[FILTERED]';
        case 'NonLeadingIndexKey':
            return IndexName ? `[NonLeadingIndex: ${IndexName}]` : '[NonLeadingIndex]';
        case 'TableScan': {
            const rowPart = info.ScannedRows != null ? ` ~${formatRowCount(info.ScannedRows)} rows` : '';
            return `[TableScan${rowPart}]`;
        }
        case 'Unknown':
            return '[Index Unknown]';
    }
}

/**
 * Formats an optional `1:N` fan-out warning badge when traversing a `References` edge in the
 * `OneToMany` direction expands row cardinality by at least {@link FANOUT_WARNING_THRESHOLD}x.
 */
export function FormatReferenceFanoutBadge(edge: GraphEdgeView, forward: boolean): string | null {
    const info = ExtractReferenceAccess(edge, forward);
    if (
        info.DirectedCardinality !== 'OneToMany' ||
        info.DrivingSideRows == null ||
        info.DrivingSideRows <= 0 ||
        info.ScannedRows == null
    ) {
        return null;
    }
    const fanout = info.ScannedRows / info.DrivingSideRows;
    if (fanout < FANOUT_WARNING_THRESHOLD) {
        return null;
    }
    return `[1:N ~${Math.round(fanout)}x fan-out]`;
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

function formatNodeLimitNotice(hasPaths: boolean, pathCount: number, maxNodes?: number): string {
    const budgetPart = maxNodes != null ? ` ${maxNodes}-node` : ' node';
    if (hasPaths) {
        return `Note: Search stopped at the${budgetPart} limit; the returned path${pathCount === 1 ? '' : 's'} may not be optimal.`;
    }
    return `Search stopped at the${budgetPart} limit; a path may exist beyond the node budget.`;
}

function formatEntitySqlSuffix(sqlInfo: EntityPromptSqlInfo | null): string {
    if (!sqlInfo || !sqlInfo.BaseTable) {
        return '';
    }
    if (sqlInfo.PrimaryKey) {
        return ` (\`${sqlInfo.BaseTable}\`, PK: \`${sqlInfo.PrimaryKey}\`)`;
    }
    return ` (\`${sqlInfo.BaseTable}\`)`;
}

function formatReferenceJoinClause(
    edge: GraphEdgeView,
    forward: boolean,
    fromNode: GraphNodeView,
    toNode: GraphNodeView,
    fromSql: EntityPromptSqlInfo | null,
    toSql: EntityPromptSqlInfo | null,
): string | null {
    const info = ExtractReferenceAccess(edge, forward);
    if (!info.FieldName || !info.TargetFieldName) {
        return null;
    }
    const fromQual = fromSql?.BaseTable || fromNode.Label;
    const toQual = toSql?.BaseTable || toNode.Label;
    if (forward) {
        return `[ON \`${fromQual}.${info.FieldName} = ${toQual}.${info.TargetFieldName}\`]`;
    }
    return `[ON \`${fromQual}.${info.TargetFieldName} = ${toQual}.${info.FieldName}\`]`;
}

/** Renders a single {@link GraphPath} as compact Markdown with optional semantic & physical access annotations. */
export function DescribePathWithAnnotations(
    path: GraphPath,
    nodeKeyFn: (ref: GraphNodeRef) => string,
    rankIndex?: number,
    options?: DescribePathOptions,
): string {
    const limitReached = options?.LimitReached === true;
    if (!path.Found || path.Nodes.length === 0) {
        if (limitReached) {
            return `No graph path found. ${formatNodeLimitNotice(false, 0, options?.MaxNodes)}`;
        }
        return path.Message ? `No graph path found. ${path.Message}` : 'No graph path found.';
    }
    const resolveSql = options?.ResolveEntitySqlInfo;
    const nodeSqlCache = path.Nodes.map((n) => (resolveSql ? resolveSql(n) : null));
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
    lines.push(`- **[${path.Nodes[0].EntityName}] ${path.Nodes[0].Label}**${formatEntitySqlSuffix(nodeSqlCache[0])}`);
    for (let i = 0; i < path.Edges.length; i++) {
        const edge = path.Edges[i];
        const current = path.Nodes[i];
        const next = path.Nodes[i + 1];
        const forward = nodeKeyFn(edge.Source) === current.Key;
        const arrow = !edge.IsDirected ? '<-->' : forward ? '-->' : '<--';
        const accessBadge = FormatReferenceAccessBadge(edge, forward);
        const badgePart = accessBadge ? ` ${accessBadge}` : '';
        const fanoutBadge = FormatReferenceFanoutBadge(edge, forward);
        const fanoutPart = fanoutBadge ? ` ${fanoutBadge}` : '';
        const joinClause = formatReferenceJoinClause(edge, forward, current, next, nodeSqlCache[i], nodeSqlCache[i + 1]);
        const joinPart = joinClause ? ` ${joinClause}` : '';
        const desc = edge.Description ? ` (${edge.Description})` : '';
        const nextSqlSuffix = formatEntitySqlSuffix(nodeSqlCache[i + 1]);
        lines.push(
            `  ${arrow} [${edge.TypeName} (${edge.Weight.toFixed(2)})]${badgePart}${fanoutPart}${joinPart}${desc} **[${next.EntityName}] ${next.Label}**${nextSqlSuffix}`,
        );
    }
    if (limitReached) {
        lines.push('', `> ${formatNodeLimitNotice(true, 1, options?.MaxNodes)}`);
    }
    return lines.join('\n');
}

/** Renders top-k ranked {@link GraphPath} entries as compact Markdown for LLM prompt injection. */
export function DescribePathsWithAnnotations(
    paths: readonly GraphPath[],
    nodeKeyFn: (ref: GraphNodeRef) => string,
    options?: DescribePathOptions,
): string {
    const limitReached = options?.LimitReached === true;
    const found = paths.filter((p) => p.Found && p.Nodes.length > 0);
    if (found.length === 0) {
        if (limitReached) {
            return `No graph path found. ${formatNodeLimitNotice(false, 0, options?.MaxNodes)}`;
        }
        const msg = paths[0]?.Message;
        return msg ? `No graph path found. ${msg}` : 'No graph path found.';
    }
    if (found.length === 1) {
        return DescribePathWithAnnotations(found[0], nodeKeyFn, undefined, options);
    }
    const perPathOptions: DescribePathOptions | undefined = options?.ResolveEntitySqlInfo
        ? { ResolveEntitySqlInfo: options.ResolveEntitySqlInfo }
        : undefined;
    const sections = found.map((p, idx) => DescribePathWithAnnotations(p, nodeKeyFn, idx, perPathOptions));
    const body = `### Top ${found.length} Graph Paths\n${sections.join('\n\n')}`;
    if (limitReached) {
        return `${body}\n\n> ${formatNodeLimitNotice(true, found.length, options?.MaxNodes)}`;
    }
    return body;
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

function compareOrdinal(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

/** Helper to compute a default canonical node key when callers do not pass a custom resolver. */
export function DefaultGraphNodeKey(ref: GraphNodeRef): string {
    return FormatGraphNodeKey(ref.EntityID ?? ref.EntityName, ref.RecordID);
}
