import type {
    IMetadataProvider,
    IRunQueryProvider,
    IRunViewProvider,
    UserInfo,
} from '@memberjunction/core';
import { LogError, LogStatus, RunView } from '@memberjunction/core';
import { EscapeSQLString, NormalizeUUID, UUIDMap, UUIDSet } from '@memberjunction/global';
import type { MJActionEntityType, MJAIAgentEntityType } from '../generated/entities/__mj';
import type { MJGraphEdgeEntity, MJGraphEntity } from '../generated/entity_subclasses';
import {
    IsCanonStateAdmitted,
    type BaseCanonMemberAdapter,
    type CanonMemberFieldValue,
    type CanonState,
    type StaleMemberPolicy,
} from './canon-members/BaseCanonMemberAdapter';
import { FilterViewableAIAgentIds } from './policies/AIAccessHelpers';

/**
 * Polymorphic reference to any entity record node in a semantic graph (`EntityName` + `RecordID`).
 */
export interface GraphNodeRef {
    EntityName: string;
    RecordID: string;
    EntityID?: string;
}

/**
 * Strongly-typed value union for graph node snapshots and edge attribute bags.
 */
export type GraphSnapshotValue =
    | string
    | number
    | boolean
    | Date
    | null
    | undefined
    | object;

/**
 * Strongly-typed key-value record for graph node snapshots and derived edge attribute bags.
 */
export type GraphSnapshotRecord = Record<string, GraphSnapshotValue>;

/**
 * Resolved view of a semantic graph node with display label, icon, and description.
 *
 * `Hop`, `PathWeight`, `ParentKey` and `ViaEdgeID` are set by {@link GraphEngine.Subgraph}: they
 * record the best path that reached the node, so a caller can explain how it got there.
 */
export interface GraphNodeView {
    /** Canonical node key (`<normalizedEntityID>|<recordID>` or `<normalizedEntityName>|<recordID>`). */
    Key: string;
    EntityName: string;
    RecordID: string;
    Label: string;
    Icon: string | null;
    Description: string | null;
    EntityID?: string;
    /** Hops from the nearest seed (`0` for a seed). */
    Hop?: number;
    /** Best-first path score: product of edge weights, decayed per hop (`1` for a seed). */
    PathWeight?: number;
    /** Key of the node this one was reached from (`null` for a seed). */
    ParentKey?: string | null;
    /** ID of the edge this node was reached through (`null` for a seed). */
    ViaEdgeID?: string | null;
    /** Unified Canon membership state evaluated by the entity's `BaseCanonMemberAdapter`. */
    CanonState?: CanonState;
    /** Warning surfaced when `CanonState === 'Stale'` and effective D20 policy is `'Show With Warning'`. */
    StaleWarning?: string;
    /**
     * Last approved `MJ: Record Changes` snapshot (`FullRecordJSON`, projected for the viewer's FLS)
     * when `CanonState === 'Stale'` and effective D20 policy is `'Show With Warning'`.
     */
    ApprovedSnapshot?: GraphSnapshotRecord | null;
    /** Inclusive effective start timestamp for `MJ: Graph Concepts` when readable under FLS (D16). */
    EffectiveFrom?: Date | null;
    /** Inclusive effective end timestamp for `MJ: Graph Concepts` when readable under FLS (D16). */
    EffectiveTo?: Date | null;
}

/**
 * Resolved view of a stored or derived semantic graph edge.
 */
export interface GraphEdgeView {
    /** Stored edge ID, or `'derived:<provider>:<type>:<sourceKey>:<targetKey>'`. */
    ID: string;
    GraphName: string;
    TypeName: string;
    Source: GraphNodeRef;
    Target: GraphNodeRef;
    IsDirected: boolean;
    Weight: number;
    Description: string | null;
    Attributes: Record<string, unknown> | null;
    Origin: 'Derived' | 'Declared' | 'Inferred';
    Status: MJGraphEdgeEntity['Status'];
    Confidence: number | null;
    InverseTypeName?: string | null;
    /** Optional `MJ: Graph Authority Tiers` ID overriding the source default on this edge (D17). */
    AuthorityTierID?: string | null;
    /** Display name of the active `MJ: Graph Authority Tiers` row referenced by `AuthorityTierID`. */
    AuthorityTier?: string | null;
    /** Numeric evidentiary rank of the active `MJ: Graph Authority Tiers` row referenced by `AuthorityTierID`. */
    AuthorityTierRank?: number | null;
}

/**
 * Alias for {@link GraphEdgeView} used in RAG and provider slice contracts.
 */
export type GraphEdgeSlice = GraphEdgeView;

/** Path search ranking strategy for {@link GraphEngine.FindPath} / {@link GraphEngine.FindPaths}. */
export type GraphPathStrategy = 'HopFirst' | 'Weighted';

/**
 * Options controlling bounded graph traversal (`GetEdges`, `Subgraph`, `FindPath`, `FindPaths`).
 */
export interface GraphTraversalOptions {
    /** Traversal direction relative to seed/frontier nodes (`'Both'` by default). */
    Direction?: 'Out' | 'In' | 'Both';
    /** Optional allow-list of edge type names. */
    EdgeTypes?: string[];
    /** Minimum edge weight in `[0, 1]`. */
    MinWeight?: number;
    /** When `true`, include `'Proposed'` stored edges alongside `'Approved'` ones (`false` by default). */
    IncludeProposed?: boolean;
    /** Maximum hop depth (`2` by default, clamped to `1..4`). */
    Depth?: number;
    /** Alias for {@link Depth} used by RAG/pipeline callers. */
    MaxDepth?: number;
    /** Maximum expanded nodes (`50` by default, clamped to `1..200`). */
    MaxNodes?: number;
    /**
     * Everyone besides the caller who will see the result (a run's audience). A node is admitted only
     * when the caller AND every reader may see it, checked during traversal, so a node reachable only
     * through a node some reader cannot see is never reached.
     */
    AudienceReaders?: readonly UserInfo[];
    /**
     * Decision D20 handling of `Stale` fingerprinted Canon members (`'Hide'` or `'Show With Warning'`).
     * The graph's `StaleMemberPolicy` acts as a non-loosening ceiling: callers may tighten
     * `'Show With Warning'` to `'Hide'`, never loosen `'Hide'` to `'Show With Warning'`.
     */
    StaleMemberPolicy?: StaleMemberPolicy;
    /**
     * Point-in-time date for filtering `MJ: Graph Concepts` by their `[EffectiveFrom, EffectiveTo]`
     * window (D16 / MJ #6998). Defaults to the current instant when omitted.
     */
    AsOfDate?: Date | string;
    /**
     * Path search strategy (`'HopFirst'` default BFS, or `'Weighted'` exact additive-cost Dijkstra
     * with lexicographic Canon-first ranking and physical index/row-count tie-breaking, MJ #6956).
     */
    Strategy?: GraphPathStrategy;
    /**
     * Maximum alternative loopless paths returned by {@link GraphEngine.FindPaths} (`1..5`, default `1`).
     */
    MaxPaths?: number;
}

/**
 * Bounded subgraph returned by {@link GraphEngine.Subgraph}.
 */
export interface GraphSubgraph {
    Nodes: GraphNodeView[];
    Edges: GraphEdgeView[];
    /** Why the result is empty or partial: an unknown or inactive graph, or a cap that was reached. */
    Message?: string;
}

/**
 * A path between two nodes returned by {@link GraphEngine.FindPath}. `Nodes` run from the start node
 * to the end node; `Edges[i]` joins `Nodes[i]` and `Nodes[i + 1]`, in either of its directions.
 */
export interface GraphPath {
    /** `true` when a path the caller may see was found within the limits. */
    Found: boolean;
    Nodes: GraphNodeView[];
    Edges: GraphEdgeView[];
    /** Product of the path's edge weights, decayed per hop (`0` when not found; `exp(-TotalCost)` in `Weighted` mode). */
    PathWeight: number;
    /** Why nothing was found: an unknown graph, no connection within the limits, or a cap reached. */
    Message?: string;
    /** Lexicographic semantic tier in `Weighted` mode (`0` = Canon-endorsed, `1` = Schema, `2` = Superseded/Proposed). */
    SemanticTier?: number;
    /** Total additive path cost in `Weighted` mode (lower is better). */
    TotalCost?: number;
    /** Physical access-path cost component in `Weighted` mode (breaks ties within the same semantic tier). */
    PhysicalCost?: number;
    /** `true` when frontier expansion stopped or dropped candidates because `MaxNodes` was reached (Finding 273). */
    LimitReached?: boolean;
    /** `true` when `From` or `To` was unavailable (inactive entity or unreadable to caller/audience, Finding 277). */
    EndpointUnavailable?: boolean;
}

/**
 * Request passed to a {@link BaseGraphEdgeProvider} for one expansion step.
 */
export interface GraphEdgeRequest {
    /** Frontier nodes to expand around. Providers return only edges incident to these nodes. */
    Nodes: GraphNodeRef[];
    Direction: 'Out' | 'In' | 'Both';
    EdgeTypes?: string[];
    /**
     * Whether the caller accepts `Proposed` content. A provider that derives edges from stored edges
     * or concepts uses only `Approved` ones unless this is `true`, and never `Rejected` ones.
     */
    IncludeProposed?: boolean;
    /** Effective D20 stale-member policy resolved for this graph and caller (`'Hide'` by default). */
    StaleMemberPolicy?: StaleMemberPolicy;
}

/**
 * A provider that can answer metadata lookups, `RunView` and `RunQuery` — what graph traversal and
 * every edge provider read through. `ProviderBase` implements all three; the interfaces are separate
 * in `@memberjunction/core`, so {@link IsGraphDataProvider} narrows to this without a cast.
 */
export type GraphDataProvider = IMetadataProvider & IRunViewProvider & IRunQueryProvider;

/**
 * True when `candidate` implements {@link GraphDataProvider}. Used instead of an `as unknown as`
 * cast wherever a provider arrives typed as only one of the three interfaces.
 */
export function IsGraphDataProvider(candidate: object | null | undefined): candidate is GraphDataProvider {
    return (
        candidate != null &&
        'Entities' in candidate &&
        'EntityByName' in candidate &&
        typeof candidate.EntityByName === 'function' &&
        'RunView' in candidate &&
        typeof candidate.RunView === 'function' &&
        'RunViews' in candidate &&
        typeof candidate.RunViews === 'function' &&
        'RunQuery' in candidate &&
        typeof candidate.RunQuery === 'function'
    );
}

/**
 * Execution context passed to {@link BaseGraphEdgeProvider.GetEdges}.
 */
export interface GraphProviderContext<TConfig = Record<string, unknown>> {
    Graph: MJGraphEntity;
    Config: TConfig;
    /** The caller. Every data read runs as this user so entity permissions and row-level security apply. */
    User: UserInfo;
    Provider: GraphDataProvider;
    /** Effective D20 stale-member policy resolved for this graph and caller (`'Hide'` by default). */
    StaleMemberPolicy?: StaleMemberPolicy;
}

/** Default per-step row cap for data-scale providers (`MaxRowsPerStep` in their configuration). */
export const DEFAULT_GRAPH_PROVIDER_MAX_ROWS_PER_STEP = 200;

/**
 * Build a canonical, case-normalized key for a `(EntityID/EntityName, RecordID)` pair.
 */
export function FormatGraphNodeKey(entityIdOrName: string, recordId: string): string {
    const normalizedEntity = NormalizeUUID(entityIdOrName.trim());
    const trimmedRecordId = String(recordId).trim();
    // Normalize UUID record IDs so SQL Server upper-case and PostgreSQL lower-case keys match
    const normalizedRecord = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/.test(
        trimmedRecordId,
    )
        ? NormalizeUUID(trimmedRecordId)
        : trimmedRecordId;
    return `${normalizedEntity}|${normalizedRecord}`;
}

/**
 * Edge type a provider or stored edge falls back to when nothing names one: the seeded
 * `MJ: Graph Edge Types` row `RelatedTo`.
 */
export const GRAPH_DEFAULT_EDGE_TYPE = 'RelatedTo';

/**
 * The comparison key for an edge type name: case and whitespace are ignored, so `'Related To'`,
 * `'related to'` and `'RelatedTo'` are one edge type. The content pipeline resolves names to
 * `MJ: Graph Edge Types` rows the same way when it writes edges, so a name may be written with or
 * without spaces and reads back the same.
 */
export function NormalizeGraphEdgeTypeName(typeName: string | null | undefined): string {
    return (typeName ?? '').replace(/\s+/g, '').toLowerCase();
}

/**
 * Check whether an edge type name passes an optional `EdgeTypes` filter, ignoring case and whitespace
 * ({@link NormalizeGraphEdgeTypeName}).
 */
export function MatchesEdgeTypeFilter(typeName: string, allowedTypes?: readonly string[]): boolean {
    if (!allowedTypes || allowedTypes.length === 0) {
        return true;
    }
    const target = NormalizeGraphEdgeTypeName(typeName);
    return allowedTypes.some((t) => NormalizeGraphEdgeTypeName(t) === target);
}

/** Core `MJ: Actions` fields required for D53 Canon admission (typed as a plain bag with zero casts; Findings 236 & 237). */
export type CoreActionProviderField =
    | 'ID'
    | 'Name'
    | 'Status'
    | 'Type'
    | 'Code'
    | 'RuntimeActionConfiguration'
    | 'CodeApprovalStatus'
    | 'CodeApprovedAt'
    | 'CodeApprovedByUserID';

export const CORE_ACTION_PROVIDER_FIELDS: readonly CoreActionProviderField[] = [
    'ID',
    'Name',
    'Status',
    'Type',
    'Code',
    'RuntimeActionConfiguration',
    'CodeApprovalStatus',
    'CodeApprovedAt',
    'CodeApprovedByUserID',
];

/** Plain-object action row assignable to `CanonMemberFieldBag` without type casts (Finding 236). */
export type ActionProviderRow<TExtra extends keyof MJActionEntityType = never> = {
    [K in CoreActionProviderField | TExtra]: MJActionEntityType[K];
} & { readonly [key: string]: CanonMemberFieldValue };

/** Admitted `MJ: Actions` row paired with its Canon edge status. */
export interface AdmittedActionRow<TExtra extends keyof MJActionEntityType = never> {
    readonly Row: ActionProviderRow<TExtra>;
    readonly Status: 'Approved' | 'Proposed';
}

/** `MJ: AI Agents` columns required by derived providers including `IsRestricted` & RBAC fields (Findings 231 & 237). */
export type AgentProviderRow = { ID: string } & Pick<
    MJAIAgentEntityType,
    'Name' | 'TypeID' | 'Status' | 'IsRestricted' | 'OwnerUserID' | 'BaseAgentID'
>;

/** Admitted `MJ: AI Agents` row paired with its Canon edge status. */
export interface AdmittedAgentRow {
    readonly Row: AgentProviderRow;
    readonly Status: 'Approved' | 'Proposed';
}

/**
 * Format an iterable of IDs as a SQL-escaped, comma-separated single-quoted literal list
 * (e.g. `'id1', 'id2'`) for `[Column] IN (...)` filters (Finding 237).
 */
export function FormatSqlInList(ids: Iterable<string>): string {
    return Array.from(ids)
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(', ');
}

/**
 * Build `[columnName] IN ('id1', 'id2', ...)` from `ids`, or `'1 = 0'` when empty (Finding 237).
 */
export function BuildSqlInClause(columnName: string, ids: Iterable<string>): string {
    const list = FormatSqlInList(ids);
    return list.length > 0 ? `[${columnName}] IN (${list})` : '1 = 0';
}

/**
 * Abstract base class for derived semantic graph edge providers (`@RegisterClass(BaseGraphEdgeProvider, '<DriverClass>')`).
 *
 * Providers are called once per expansion step with the step's frontier and must return only edges
 * incident to it. Metadata-scale providers read loaded metadata and `QueryEngine` caches (no I/O);
 * data-scale providers batch one bounded, ordered read per step.
 */
export abstract class BaseGraphEdgeProvider<TConfig = Record<string, unknown>> {
    /**
     * Project derived edges for `request`. Every data read must go through `RunView` or `RunQuery`
     * with `ctx.User` so entity permissions and row-level security apply.
     */
    public abstract GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<TConfig>,
    ): Promise<GraphEdgeView[]>;

    /**
     * Log that a per-step read hit its row cap, so a truncated neighborhood is visible rather than
     * silently partial.
     */
    protected LogTruncation(providerName: string, source: string, maxRows: number, graphName: string): void {
        LogStatus(
            `${providerName}: the per-step read of "${source}" in graph "${graphName}" reached its ${maxRows}-row cap; ` +
                'this expansion step may be missing edges. Raise MaxRowsPerStep or narrow the frontier.',
        );
    }

    /** Format IDs as an escaped SQL `IN (...)` literal list (Finding 237). */
    protected FormatIdList(ids: Iterable<string>): string {
        return FormatSqlInList(ids);
    }

    /**
     * Evaluate one loaded `MJ: Actions` row through `ActionCanonMemberAdapter` (D53) and cache the
     * admission result (`AdmittedActionRow` or `null`) without any type casts (Findings 236 & 237).
     */
    protected async AdmitActionRow<TExtra extends keyof MJActionEntityType = never>(
        row: ActionProviderRow<TExtra>,
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        cache: UUIDMap<AdmittedActionRow<TExtra> | null>,
    ): Promise<void> {
        if (cache.Has(row.ID)) {
            return;
        }
        const evaluation = await adapter.Evaluate(row);
        if (!IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed })) {
            cache.Set(row.ID, null);
            return;
        }
        cache.Set(row.ID, {
            Row: row,
            Status: evaluation.State === 'Proposed' ? 'Proposed' : 'Approved',
        });
    }

    /**
     * Shared `MJ: Actions` loader & D53 admission helper used across U2 derived providers
     * (Findings 235, 236, 237). Logs errors on failed `RunView` and marks unreadable/rejected IDs `null`.
     */
    protected async LoadAndAdmitActions<TExtra extends keyof MJActionEntityType = never>(
        ids: UUIDSet,
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedActionRow<TExtra> | null>,
        ctx: GraphProviderContext<TConfig>,
        providerName: string,
        extraFields?: readonly TExtra[],
    ): Promise<void> {
        if (ids.Size === 0) {
            return;
        }
        const fields: string[] = [...CORE_ACTION_PROVIDER_FIELDS, ...(extraFields ?? []).map((f) => String(f))];
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<ActionProviderRow<TExtra>>(
            {
                EntityName: 'MJ: Actions',
                ExtraFilter: BuildSqlInClause('ID', ids),
                Fields: fields,
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success) {
            LogError(`${providerName}: failed loading MJ: Actions in graph "${ctx.Graph.Name}": ${res.ErrorMessage}`);
        } else if (Array.isArray(res.Results)) {
            if (res.Results.length >= maxRows) {
                this.LogTruncation(providerName, 'MJ: Actions', maxRows, ctx.Graph.Name);
            }
            for (const row of res.Results) {
                await this.AdmitActionRow(row, adapter, includeProposed, cache);
            }
        }
        for (const id of ids) {
            if (!cache.Has(id)) {
                cache.Set(id, null);
            }
        }
    }

    /**
     * Shared `MJ: AI Agents` loader enforcing `IsRestricted`, `MJ: AI Agent Permissions` (`CanView`),
     * optional `restrictTypeIds` (e.g. Flow agent types), and `Status` (`Active` / `Pending`)
     * (Findings 231, 235, 237).
     */
    protected async LoadAndAdmitAgents(
        ids: UUIDSet,
        restrictTypeIds: UUIDSet | null,
        includeProposed: boolean,
        maxRows: number,
        cache: UUIDMap<AdmittedAgentRow | null>,
        ctx: GraphProviderContext<TConfig>,
        providerName: string,
    ): Promise<void> {
        if (ids.Size === 0) {
            return;
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<AgentProviderRow>(
            {
                EntityName: 'MJ: AI Agents',
                ExtraFilter: BuildSqlInClause('ID', ids),
                Fields: ['ID', 'Name', 'TypeID', 'Status', 'IsRestricted', 'OwnerUserID', 'BaseAgentID'],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success) {
            LogError(`${providerName}: failed loading MJ: AI Agents in graph "${ctx.Graph.Name}": ${res.ErrorMessage}`);
        } else if (Array.isArray(res.Results)) {
            if (res.Results.length >= maxRows) {
                this.LogTruncation(providerName, 'MJ: AI Agents', maxRows, ctx.Graph.Name);
            }
            const viewableIds = await FilterViewableAIAgentIds(res.Results, ctx.User, ctx.Provider);
            if (!viewableIds) {
                LogError(`${providerName}: failed checking MJ: AI Agent Permissions in graph "${ctx.Graph.Name}"; hiding affected agents.`);
            } else {
                for (const row of res.Results) {
                    if (!viewableIds.Has(row.ID)) {
                        cache.Set(row.ID, null);
                        continue;
                    }
                    const matchesType = !restrictTypeIds || (Boolean(row.TypeID) && restrictTypeIds.Has(row.TypeID!));
                    if (!matchesType) {
                        cache.Set(row.ID, null);
                    } else if (row.Status === 'Active') {
                        cache.Set(row.ID, { Row: row, Status: 'Approved' });
                    } else if (includeProposed && row.Status === 'Pending') {
                        cache.Set(row.ID, { Row: row, Status: 'Proposed' });
                    } else {
                        cache.Set(row.ID, null);
                    }
                }
            }
        }
        for (const id of ids) {
            if (!cache.Has(id)) {
                cache.Set(id, null);
            }
        }
    }
}

/** Hard ceiling on any provider's per-step row cap. */
export const MAX_GRAPH_PROVIDER_ROWS_PER_STEP = 1000;

/**
 * A provider's per-step row cap from its configuration: `DEFAULT_GRAPH_PROVIDER_MAX_ROWS_PER_STEP`
 * when unset, clamped to `1..MAX_GRAPH_PROVIDER_ROWS_PER_STEP`.
 */
export function ResolveMaxRowsPerStep(configured: number | undefined): number {
    const value = configured != null && Number.isFinite(configured) ? Math.floor(configured) : DEFAULT_GRAPH_PROVIDER_MAX_ROWS_PER_STEP;
    return Math.max(1, Math.min(MAX_GRAPH_PROVIDER_ROWS_PER_STEP, value));
}
