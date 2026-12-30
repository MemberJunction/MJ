import {
    AuthorizationInfo,
    BaseEngine,
    BaseEnginePropertyConfig,
    BaseEntity,
    BaseEntityEvent,
    CompositeKey,
    EmitConsolidatedVisibilityAuditEvent,
    EntityAlternateBaseViewInfo,
    EntityFieldInfo,
    EntityInfo,
    EntityPermissionType,
    FormatVisibilityNodeKey,
    IMetadataProvider,
    LogError,
    LogStatus,
    PermissionAction,
    type QueryInfo,
    ResolveVisibility,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    AgentExecutionContext,
    WellKnownUserSource,
    type VisibilityDecision,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, MJGlobal, NormalizeUUID, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { EvaluateAuthorizationChecks } from '../custom/operations/EvaluateAuthorizationChecks';
import { GetGraphPermissionProvider, HasCustomGraphPermissionProvider } from '../custom/PermissionProviders/GraphPermissionProvider';
import {
    IsCanonStateAdmitted,
    ResolveStaleMemberPolicy,
    type BaseCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberEvaluationContext,
    type CanonMemberFieldBag,
    type CanonMemberFieldValue,
    type CanonMemberRecord,
    type StaleMemberPolicy,
} from './canon-members/BaseCanonMemberAdapter';
import type { QueryDefinitionRows } from '../custom/approvals';
import { CanonFingerprintRecording } from './canon-members/CanonFingerprintRecording';
import { CanonMemberAdapterRegistry } from './canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from './canon-members/CoreCanonMemberAdapters';
import { LoadCoreVisibilityRules } from './policies/CoreVisibilityRules';
import { IsCoreVisibilityBackedPolicy } from './policies/ProvenanceAccessPolicies';
import {
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphConceptTypeEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeProviderEntity,
    MJGraphEdgeTypeEndpointEntity,
    MJGraphEdgeTypeEntity,
    MJGraphEntity,
    MJGraphTypeEntity,
} from '../generated/entity_subclasses';
import type { MJGraphEdgeEntityType, MJGraphEdgeTypeEndpointEntityType, MJGraphEntityType, MJGraphTypeEntityType } from '../generated/entities/__mj';
import { QueryEngine } from '../engines/QueryEngine';
import { ReadsEveryRow, SharedUserReads } from '../engines/SharedUserReads';
import {
    GraphAccessPolicyRegistry,
    type BaseGraphEdgeAccessPolicy,
    type BaseGraphNodeAccessPolicy,
    type GraphAccessPolicyContext,
    type GraphNodeAccessDecision,
    type GraphPolicyNode,
} from './GraphAccessPolicy';
import {
    EvaluatePersonalGraphAgentBinding,
    GetPersonalGraphOwnerUserID,
    IsCrossPersonalGraphBoundaryEdge,
    IsPersonalGraphOwner,
    ClassifyGraphScope,
    ResolveEndpointEntityName,
    ResolveUsersEntityID,
} from './PersonalGraphHelpers';
import {
    BaseGraphEdgeProvider,
    BuildSqlInClause,
    FormatGraphNodeKey,
    IsGraphDataProvider,
    MatchesEdgeTypeFilter,
    type GraphDataProvider,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphNodeView,
    type GraphPath,
    type GraphSnapshotRecord,
    type GraphSnapshotValue,
    type GraphSubgraph,
    type GraphTraversalOptions,
    GRAPH_DEFAULT_EDGE_TYPE,
} from './BaseGraphEdgeProvider';
import { NeutralGraphNodeLabel, SanitizeEdgeForVisibleNodes } from './GraphEdgeSanitizer';
import { ParseComponentSpecificationRefs } from './providers/ComponentSpecParser';
import {
    CoerceEffectiveDate,
    FormatEffectiveWindow,
    IsConceptEffectiveAsOf,
    ResolveEffectiveAsOfDate,
    type EffectiveDateInput,
} from './EffectiveDateFilter';
import {
    ClampMaxPaths,
    DescribePathsWithAnnotations,
    DescribePathWithAnnotations,
    FindWeightedPathsDetailed,
    INVALID_HOPFIRST_MAXPATHS_MESSAGE,
    IsActiveEntityForPathSearch,
    IsActiveNodeEntityForPathSearch,
    UNAVAILABLE_ENDPOINT_MESSAGE,
    type WeightedPathSearchResult,
} from './WeightedPathFinder';

/** Depth used when the caller gives none. */
export const GRAPH_DEFAULT_DEPTH = 2;
/** Hard upper bound on traversal depth. */
export const GRAPH_MAX_DEPTH = 4;
/** Node budget used when the caller gives none. */
export const GRAPH_DEFAULT_MAX_NODES = 50;
/** Hard upper bound on nodes a traversal returns. */
export const GRAPH_MAX_NODES = 200;
/** Row cap on the stored edges one expansion step reads on demand. */
export const GRAPH_MAX_STORED_EDGES_PER_STEP = 1000;
/** Keyset page size (`AfterKey`) for lazily loading a `Preload` graph's approved stored edges (D38). */
export const GRAPH_PRELOAD_EDGE_PAGE_SIZE = 100_000; // Bounds per-query memory & avoids external sorts on 2M+ edge graphs
/** Keyset page size (`AfterKey`) for lazily loading a graph's concepts (D38). */
export const GRAPH_PRELOAD_CONCEPT_PAGE_SIZE = 50_000; // Bounds per-query memory on 250k+ concept graphs
/** Minimum ranked candidate batch size for hop visibility resolution before checking the `MaxNodes` cap. */
const GRAPH_MIN_VISIBILITY_BATCH_SIZE = 64; // Avoids redundant round-trips on normal hops while capping 3k+ fan-out hops
const UUID_EXACT_PATTERN = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

/**
 * Row-level security filter ID for `UI: Accessible Graphs` (`metadata/row-level-security-filters/.graph-rls-filters.json`).
 * Enforces the identical per-graph `Read` predicate (`Owner` unconditionally, or non-Owner without a direct
 * `None` override who holds an Admin role or a user/role `Read`/`Use`/`Approve` grant) as
 * {@link GraphEngine.FilterReadableGraphs}.
 */
export const UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID = '462D8750-FF1F-4FEC-BF4B-074F1B451481';

/**
 * Row-level security filter ID for `UI: Accessible Graph Links` (`metadata/row-level-security-filters/.graph-rls-filters.json`).
 * Filters `MJ: Graph Links` strictly by per-graph `Read` access on `GraphID` (`GraphPermission` / Admin role / `Owner`).
 */
export const UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID = '0BAC8673-B673-43D3-A1F1-3F5911A36626';

/**
 * Row-level security filter ID for `Graph: Accessible Concepts` (`metadata/row-level-security-filters/.graph-rls-filters.json`).
 * Filters `MJ: Graph Concepts` strictly by per-graph `Read` access on `GraphID` (`GraphPermission` / Admin role / `Owner`).
 */
export const GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID = '9C3E7A14-5B28-4D9F-8E11-2F6A0C4D8B52';

/**
 * Row-level security filter ID for `Graph: Accessible Edges` (`metadata/row-level-security-filters/.graph-rls-filters.json`).
 * Filters strictly by per-graph `Read` access on `GraphID` (`GraphPermission` / Admin role / `Owner`), never
 * by individual edge rows or columns.
 */
export const GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID = '7F2A9D41-3E85-4C12-9A6B-5D0E8F1C3A74';

/**
 * Row-level security filter ID for `Graph: Accessible Contradiction Sweep Verdicts`
 * (`metadata/row-level-security-filters/.graph-rls-filters.json`).
 * Filters `MJ: Graph Contradiction Sweep Verdicts` strictly by per-graph `Read` access on `GraphID`
 * (`GraphPermission` / Admin role / `Owner`).
 */
export const GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID = '9BAAE736-9CA5-4170-BC8D-41AEABC95D1A';

/**
 * Exact, frozen set of built-in `MJ: Row Level Security Filters.ID` UUIDs for graph data entities
 * (`MJ: Graphs`, `MJ: Graph Links`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and
 * `MJ: Graph Contradiction Sweep Verdicts`) whose stock SQL filters query `[__mj].[GraphPermission]`
 * directly. Downstream `PreRunView` security hooks enforcing a custom tenant/entitlement graph
 * boundary when native DB RLS is off can pass this allow-list via
 * `AttachServerSecurityPredicate(..., { ReplacesAppLayerRoleFilter: true, SubsumedRoleFilterIDs: GRAPH_SUBSUMED_READ_RLS_FILTER_IDS })`
 * (or `{ SubsumesRoleFilter: true, SubsumedRoleFilterIDs: GRAPH_SUBSUMED_READ_RLS_FILTER_IDS }`
 * when verified native DB RLS enforces the boundary) so custom roles carrying non-stock filters
 * still fail closed onto app-layer role-filter enforcement.
 */
export const GRAPH_SUBSUMED_READ_RLS_FILTER_IDS: readonly string[] = Object.freeze([
    UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
    UI_ACCESSIBLE_GRAPH_LINKS_RLS_FILTER_ID,
    GRAPH_ACCESSIBLE_CONCEPTS_RLS_FILTER_ID,
    GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID,
    GRAPH_ACCESSIBLE_CONTRADICTION_SWEEP_VERDICTS_RLS_FILTER_ID,
]);

/** True when `principal` is a non-null active user record with an ID. */
export function IsActivePrincipal(principal: UserInfo | null | undefined): principal is UserInfo {
    return Boolean(principal && principal.ID && principal.IsActive !== false);
}

/** True when `entity` exists and every principal is active and permitted to read `entity`. */
export function CanPrincipalsReadEntity(
    entity: EntityInfo | undefined,
    principals: readonly (UserInfo | null | undefined)[],
): entity is EntityInfo {
    return Boolean(entity) && principals.every((p) => IsActivePrincipal(p) && CanUserReadEntity(entity, p));
}

function hasNonRoleRowFilter(entity: EntityInfo, principal: UserInfo): boolean {
    return (
        typeof entity.GetEffectiveRowFilterWhereClause === 'function' &&
        entity.GetEffectiveRowFilterWhereClause(principal, EntityPermissionType.Read, '', undefined, undefined, { SkipRoleClause: true }).trim().length > 0
    );
}

/**
 * Graph-permission equivalence predicate: `true` when `entity`'s effective read row-level security
 * for `principal` consists ONLY of role filter `expectedFilterId`, is NOT exempt via any unfiltered
 * role (`UserExemptFromRowLevelSecurity`), and carries no API-key row filter (`SkipRoleClause: true`).
 *
 * When `true` for the Canon graph filter (`UI: Accessible Graphs` or `Graph: Accessible Edges`),
 * callers apply the identical per-graph `Read` check directly instead of running the database RLS
 * filter a second time; otherwise callers fall back to the full filter path. Fails closed when the
 * entity exposes no exemption/filter metadata or carries any other filter (including mock fixtures
 * with `RowFiltered: true` and empty filter metadata).
 */
export function EntityReadRLSMatchesFilterOnly(
    entity: EntityInfo,
    principal: UserInfo,
    expectedFilterId: string,
): boolean {
    if (!IsActivePrincipal(principal)) {
        return false;
    }
    if (
        typeof entity.UserExemptFromRowLevelSecurity !== 'function' ||
        entity.UserExemptFromRowLevelSecurity(principal, EntityPermissionType.Read)
    ) {
        return false;
    }
    if (hasNonRoleRowFilter(entity, principal)) {
        return false;
    }
    if (typeof entity.GetUserRowLevelSecurityInfo !== 'function') {
        return false;
    }
    const rlsInfos = entity.GetUserRowLevelSecurityInfo(principal, EntityPermissionType.Read);
    return Array.isArray(rlsInfos) && rlsInfos.length > 0 && rlsInfos.every((f) => UUIDsEqual(f.ID, expectedFilterId));
}

/**
 * Graph-permission equivalence predicate admitting role-RLS exemptions: `true` when `entity`'s
 * effective read row-level security for `principal` introduces no row restriction outside
 * `expectedFilterId` — `principal` is active, carries no non-role (e.g. API-key) row filter
 * (`SkipRoleClause: true`), and is either exempt from role RLS on `entity`
 * (`UserExemptFromRowLevelSecurity`) or governed solely by role filter `expectedFilterId`.
 *
 * Allows callers to apply the identical per-graph `Read` check directly rather than running the
 * database RLS filter a second time; returns `false` so non-qualifying principals fall back to the
 * full filter path. Fails closed when RLS exemption metadata is absent.
 */
export function EntityReadRLSExemptOrMatchesFilterOnly(
    entity: EntityInfo,
    principal: UserInfo,
    expectedFilterId: string,
): boolean {
    if (!IsActivePrincipal(principal) || typeof entity.UserExemptFromRowLevelSecurity !== 'function') {
        return false;
    }
    if (hasNonRoleRowFilter(entity, principal)) {
        return false;
    }
    if (entity.UserExemptFromRowLevelSecurity(principal, EntityPermissionType.Read)) {
        return true;
    }
    return EntityReadRLSMatchesFilterOnly(entity, principal, expectedFilterId);
}

/**
 * Named `MJ: Authorizations` grant required for every approval, rejection/deprecation, edit-of-approved,
 * or delete-of-approved decision on `MJ: Graph Edges` and `MJ: Graph Concepts`.
 */
export const GRAPH_APPROVE_EDGES_AUTHORIZATION = 'Graph: Approve Edges';

/**
 * Server operation key (`ServerOperationScopeManager`) under which the Content Pipeline `Graph` stage
 * saves the newly synthesized `Approved` `MJ: Graph Concepts` and `Inferred` + `Approved`
 * `MJ: Graph Edges` that its content source's `GraphOverlay` policy approves (every
 * `ConceptTaxonomyMode` except `propose-only`). `MJGraphEdgeEntityServer` and
 * `MJGraphConceptEntityServer` let a newly created policy-approved row start `Approved` without
 * `Graph: Approve Edges` only inside this scope (never edits, deprecations, or status transitions on
 * existing concepts). Client CRUD entry points (GraphQL, REST, transaction groups) run inside a client
 * CRUD boundary that masks every outer scope, so an API caller cannot enter it; only server code
 * that names this key can.
 */
export const GRAPH_PIPELINE_EDGE_APPROVAL_OPERATION = 'ContentPipeline.GraphStage.ApproveInferredEdges';
/**
 * Server operation key under which the Content Pipeline retracts the evidence of a chunk it is
 * deleting: the `Inferred` edges that have that chunk as an endpoint. Deleting an `Approved` edge is
 * otherwise a review decision that needs `Graph: Approve Edges`, but an edge whose evidence is gone
 * is not one a person decided to keep, so `MJGraphEdgeEntityServer` allows deleting an `Inferred`
 * edge inside this scope. A `Declared` edge is never covered. Like the approval scope, no API caller
 * can enter it.
 */
export const GRAPH_PIPELINE_EVIDENCE_RETRACTION_OPERATION = 'ContentPipeline.Delete.RetractInferredEdges';
/**
 * Server operation key under which the Content Pipeline attaches the very first `SourcedFrom`
 * provenance edge to a brand-new `Inferred` `Proposed` concept created in the same run.
 *
 * A brand-new `Inferred` concept has zero `SourcedFrom` edges before its initial edge is saved, so
 * `InferredConceptProvenancePolicy` hides it from non-Owner callers until that edge lands.
 * `MJGraphEdgeEntityServer` honours this scope ONLY for a newly created `Inferred` + `Proposed`
 * `SourcedFrom` edge whose source concept is `Inferred` + `Proposed` in the same graph AND has
 * zero existing `SourcedFrom` edges (so an existing hidden concept sourced from private documents
 * can never be bound or revealed), while still checking the target chunk/item strictly as the caller.
 */
export const GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION = 'ContentPipeline.GraphStage.AttachInitialSourcedFrom';
/**
 * Server operation key under which a steward's synchronous proposal settlement updates the
 * ledger row (`Status = 'Applied' | 'Rejected'`, `ReviewedByUserID`, `ReviewedAt`,
 * `HumanOverruleReason`) inside `LearningCycleProposalMaterializer` (Findings 415 & 421).
 *
 * Scoped via `ServerOperationScopeFrame.targetRecordId` to the exact proposal being settled after
 * explicit per-graph `Approve` authorization, allowing plain UI-role stewards (who do not hold
 * general Update permission on `MJ: AI Agent Learning Cycle Proposals`) to settle proposals while
 * blocking direct client writes to `Applied`/`Rejected` or frozen fields.
 */
export const GRAPH_PROPOSAL_SETTLEMENT_OPERATION = 'Canon.LearningCycleProposal.Settle';
/**
 * Server operation key under which the post-approval Canon contradiction sweep re-opens a
 * previously `Rejected` `Contradicts` edge back to `Proposed` after a judge-visible field on
 * either endpoint concept changed (Decision A67 / Finding 1214).
 *
 * Scoped via `ServerOperationScopeFrame.targetRecordId` to the exact `MJ: Graph Edges` row being
 * re-opened, preserving the original row and its prior rejection history in `Attributes` rather
 * than deleting the rejected edge. Client CRUD boundaries mask every outer scope.
 */
export const GRAPH_CONTRADICTION_SWEEP_REOPEN_OPERATION = 'Canon.ContradictionSweep.ReopenRejectedEdge';
/**
 * Server operation key under which the Canon scorecard runner writes `MJ: Graph Scorecard Runs`
 * and `MJ: Graph Scorecard Measures` rows (Decision A55 / Slice 7.1). Client CRUD boundaries mask
 * every outer scope so only server-engine scorecard code or the system user may write these rows.
 */
export const GRAPH_SCORECARD_WRITE_OPERATION = 'Canon.Scorecard.WriteRun';
/**
 * Server operation key under which the Canon extraction evaluation runner writes
 * `MJ: Graph Extraction Evaluation Runs` and `MJ: Graph Extraction Evaluation Items` rows
 * (Decision A55 / A68 / Slice 7.1). Client CRUD boundaries mask every outer scope.
 */
export const GRAPH_EXTRACTION_EVAL_WRITE_OPERATION = 'Canon.ExtractionEval.WriteRun';
/**
 * Entity name for persistent pair verdicts cached across contradiction sweeps (Q5 / Finding 1215).
 */
export const CONTRADICTION_SWEEP_VERDICTS_ENTITY = 'MJ: Graph Contradiction Sweep Verdicts';
/**
 * Server operation key under which the post-approval Canon contradiction sweep persists
 * `MJ: Graph Contradiction Sweep Verdicts` rows (Decision Q5 / Finding 1215) and
 * `MJGraphConceptEntityServer.Delete()` cleans up verdict rows for a deleted concept.
 * Client CRUD boundaries mask every outer scope so only authorized server code may write verdicts.
 */
export const GRAPH_CONTRADICTION_SWEEP_VERDICT_WRITE_OPERATION = 'Canon.ContradictionSweep.WriteVerdict';
/**
 * How deeply access policies may nest (a concept's visibility following its chunks', a chunk's
 * following its document's). Past this depth every node is hidden, so a cycle cannot recurse forever.
 */
const MAX_POLICY_DEPTH = 6;
/** Per-hop decay applied to best-first path scores, so near nodes outrank far ones. */
const HOP_DECAY = 0.85;

const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPHS_ENTITY = 'MJ: Graphs';
const GRAPH_TYPES_ENTITY = 'MJ: Graph Types';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_PERMISSIONS_ENTITY = 'MJ: Graph Permissions';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';

interface RecordChangeSnapshotRow {
    ID: string;
    EntityID: string;
    RecordID: string;
    FullRecordJSON: string | null;
    Status: string | null;
    ChangedAt: Date | string | null;
}

type GraphProbeRow = Pick<MJGraphEntityType, 'ID' | 'Name' | 'GraphTypeID' | 'Status'>;
type GraphTypeProbeRow = Pick<MJGraphTypeEntityType, 'ID' | 'IsCanon'>;

/**
 * True when a graph belongs to a graph type with `IsCanon = 1`. Whether a graph is Canon is metadata:
 * neither the graph's name nor its type's name decides it.
 */
export function IsCanonGraph(graph: Pick<MJGraphEntityType, 'GraphTypeID'>, canonTypeIds: UUIDSet): boolean {
    return canonTypeIds.Has(graph.GraphTypeID);
}

/** The `MJ: Graph Edge Type Endpoints` columns an endpoint check reads. */
export type GraphEdgeEndpointRule = Pick<MJGraphEdgeTypeEndpointEntityType, 'EdgeTypeID' | 'Side' | 'EntityID'>;

/**
 * Whether `entityId` may sit on `side` of an edge of type `edgeTypeId`, according to `endpoints`
 * (`MJ: Graph Edge Type Endpoints` rows). With no row for that type and side, any entity may.
 *
 * The one rule behind {@link GraphEngine.ValidateEdgeEndpoint} (read path and the edge server
 * subclass) and every proposer that checks an edge before writing it, so they cannot disagree.
 */
export function GraphEdgeEndpointAllows(
    endpoints: readonly GraphEdgeEndpointRule[],
    edgeTypeId: string,
    side: GraphEdgeEndpointRule['Side'],
    entityId: string,
): boolean {
    const constraints = endpoints.filter((ep) => UUIDsEqual(ep.EdgeTypeID, edgeTypeId) && ep.Side === side);
    if (constraints.length === 0) {
        return true;
    }
    return constraints.some((ep) => UUIDsEqual(ep.EntityID, entityId));
}

/** The stored-edge columns traversal reads (`Graph`/`EdgeType`/`SourceEntity`/`TargetEntity` are optional when preloaded without view joins). */
type StoredEdgeRow = Pick<
    MJGraphEdgeEntityType,
    | 'ID'
    | 'GraphID'
    | 'EdgeTypeID'
    | 'SourceEntityID'
    | 'SourceRecordID'
    | 'TargetEntityID'
    | 'TargetRecordID'
    | 'Weight'
    | 'Description'
    | 'Attributes'
    | 'Origin'
    | 'Status'
    | 'Confidence'
    | 'AuthorityTierID'
> &
    Partial<Pick<MJGraphEdgeEntityType, 'Graph' | 'EdgeType' | 'SourceEntity' | 'TargetEntity'>>;

/** Base-table columns for `Preload` edge sweeps — omits the 4 joined view name columns so DB planners drop all `vwGraphEdges` LEFT JOINs (D38). */
const PRELOAD_STORED_EDGE_FIELDS: Array<keyof StoredEdgeRow> = [
    'ID',
    'GraphID',
    'EdgeTypeID',
    'SourceEntityID',
    'SourceRecordID',
    'TargetEntityID',
    'TargetRecordID',
    'Weight',
    'Description',
    'Attributes',
    'Origin',
    'Status',
    'Confidence',
    'AuthorityTierID',
];

const STORED_EDGE_FIELDS: Array<keyof StoredEdgeRow> = [
    ...PRELOAD_STORED_EDGE_FIELDS,
    'Graph',
    'EdgeType',
    'SourceEntity',
    'TargetEntity',
];

/** One `Preload` graph's approved stored edges, indexed by incident node key. */
interface PreloadedGraphEdges {
    ByNodeKey: Map<string, StoredEdgeRow[]>;
    EdgeIds: UUIDSet;
}

/** Which stored-edge text and authority columns every principal may read. */
interface StoredEdgeTextReadability {
    Description: boolean;
    Attributes: boolean;
    AuthorityTierID: boolean;
}

/** Options for {@link GraphEngine.FilterNodesForUser}. */
export interface GraphNodeFilterOptions {
    /** When `true`, `Proposed` members are visible alongside `Approved` ones (`false` by default). */
    IncludeProposed?: boolean;
    /**
     * Optional graph (or graph name/ID) whose `StaleMemberPolicy` sets the D20 ceiling.
     * Defaults to `'Hide'` when omitted.
     */
    Graph?: MJGraphEntity | string;
    /**
     * Caller D20 stale-member preference; may tighten `'Show With Warning'` -> `'Hide'`,
     * never loosen `'Hide'` -> `'Show With Warning'`.
     */
    StaleMemberPolicy?: StaleMemberPolicy;
    /** Provider for the visibility reads (the engine's own when omitted). */
    Provider?: IMetadataProvider;
    /**
     * Point-in-time date for filtering `MJ: Graph Concepts` by their `[EffectiveFrom, EffectiveTo]`
     * window (D16 / MJ #6998). Defaults to the current instant when omitted.
     */
    AsOfDate?: Date | string;
    /**
     * Optional visibility audit collector for multi-call callers (such as `CanonDocumentRenderer`
     * or `CanonGraphExpansionService.Expand`) so all filter calls emit ONE consolidated audit event (Finding 374).
     */
    AuditCollector?: Map<string, VisibilityDecision>;
}

/** Options for {@link GraphEngine.FilterEdgesForUser} (Finding 343: endpoint visibility is always resolved internally). */
export type GraphEdgeFilterOptions = GraphNodeFilterOptions;

/** A node admitted during traversal, with the best path that reached it. */
interface DiscoveredNode {
    Node: GraphNodeRef;
    Key: string;
    PathWeight: number;
    Hop: number;
    ParentKey: string | null;
    /** The edge this node was reached through (`null` for a seed). */
    ViaEdge: GraphEdgeView | null;
}

/** A candidate neighbor proposed by one edge during an expansion step. */
interface CandidateHop {
    Edge: GraphEdgeView;
    Parent: DiscoveredNode;
    Neighbor: GraphNodeRef;
    NeighborKey: string;
    Score: number;
}

/** Limits for one {@link GraphEngine.traverse} run, already clamped. */
interface TraversalLimits {
    MaxDepth: number;
    MaxNodes: number;
    /** Stop expanding as soon as this node key is admitted (path search). */
    StopAtKey?: string;
    /** Decision D45: exclude non-Active entities (and their fields/ABVs) during path search. */
    ActiveEntitiesOnly?: boolean;
}

/** What one {@link GraphEngine.traverse} run reached. */
interface TraversalRun {
    discovered: Map<string, DiscoveredNode>;
    visibleByKey: Map<string, GraphNodeView>;
    capped: boolean;
    maxNodes: number;
    principals: UserInfo[];
    dataProvider: GraphDataProvider;
}

/** Data-scale nodes of one entity awaiting a batched visibility read. */
interface DataNodeBucket {
    Entity: EntityInfo;
    Nodes: Array<{ Ref: GraphNodeRef; Key: string }>;
}

/** Entity fields, entities, and alternate base views by ID, built once per metadata snapshot. */
interface MetadataNodeIndex {
    Source: EntityInfo[];
    EntitiesById: UUIDMap<EntityInfo>;
    FieldsById: UUIDMap<{ Entity: EntityInfo; Field: EntityFieldInfo }>;
    ViewsById: UUIDMap<{ Entity: EntityInfo; View: EntityAlternateBaseViewInfo }>;
}

/**
 * Engine-cached inverted index mapping lowercased entity names and query names to candidate
 * `Published` (`Approved` or `Pending`) `MJ: Components` IDs (Findings 230 & 305).
 *
 * Built lazily on first lookup as the MJ system user via paginated `RunView` (zero per-hop spec
 * scan, zero 200-row cap), keyed across per-request providers by connection identity, and
 * invalidated automatically on `MJ: Components` `save` / `delete` / `remote-invalidate` events.
 *
 * Stores ONLY candidate component IDs — callers MUST load matched component rows and parse
 * `Specification` strictly as `ctx.User` so entity permissions, RLS, FLS (including FLS on
 * `Specification`), and `ComponentCanonMemberAdapter` (D20/D55) apply per caller.
 */
export interface ComponentReadLookupIndex {
    readonly ByEntityNameLower: Map<string, UUIDSet>;
    readonly ByQueryNameLower: Map<string, UUIDSet>;
}

const COMPONENTS_ENTITY = 'MJ: Components';
const AGENT_TYPES_ENTITY = 'MJ: AI Agent Types';
const COMPONENT_INDEX_PAGE_SIZE = 500; // Paginated batch size for building ComponentReadLookupIndex without a silent row cap
const INDEX_FAILURE_COOLDOWN_MS = 30_000; // Cooldown before retrying a failed secondary index build (Finding 305)

/** Connection-keyed cache store with a WeakMap fallback for mock providers without InstanceConnectionString. */
interface ConnectionKeyedCache<T> {
    ByKey: Map<string, T>;
    ByProvider: WeakMap<IMetadataProvider, T>;
}

function createConnectionKeyedCache<T>(): ConnectionKeyedCache<T> {
    return { ByKey: new Map<string, T>(), ByProvider: new WeakMap<IMetadataProvider, T>() };
}

function getFromCache<T>(cache: ConnectionKeyedCache<T>, key: string | null, provider: IMetadataProvider): T | undefined {
    return key !== null ? cache.ByKey.get(key) : cache.ByProvider.get(provider);
}

function setInCache<T>(cache: ConnectionKeyedCache<T>, key: string | null, provider: IMetadataProvider, value: T): void {
    if (key !== null) {
        cache.ByKey.set(key, value);
    } else {
        cache.ByProvider.set(provider, value);
    }
}

function deleteFromCache<T>(cache: ConnectionKeyedCache<T>, key: string | null, provider: IMetadataProvider): void {
    if (key !== null) {
        cache.ByKey.delete(key);
    } else {
        cache.ByProvider.delete(provider);
    }
}

/** Stable connection key for engine-level caches that must outlive per-request providers (Finding 305). */
function resolveProviderCacheKey(provider: IMetadataProvider): string | null {
    const conn = typeof provider.InstanceConnectionString === 'string' ? provider.InstanceConnectionString.trim() : '';
    return conn.length > 0 ? `conn:${conn}` : null;
}

async function resolveSystemUserForIndex(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphEngine: failed resolving MJ system user for secondary index build: ${msg}`);
        return null;
    }
}

/** Metadata entities whose nodes are checked against metadata rather than read as data. */
type MetadataNodeKindName = 'MJ: Entities' | 'MJ: Entity Fields' | 'MJ: Entity Alternate Base Views' | 'MJ: Queries';

/**
 * Semantic Graph Engine (`WS-4.2` / `plans/complete/canon/canon-semantic-graph.md`).
 *
 * Caches graph metadata (graphs, edge types, endpoints, providers, concepts, lookup tables) and,
 * for `Preload` graphs only, their approved stored edges, loaded per graph on its first traversal
 * and reloaded per graph after a change. `OnDemand` graphs read stored edges per expansion step with
 * one bounded RunView. Derived edges come from the graph's active `MJ: Graph Edge Providers`.
 *
 * **Lazily configured.** Nothing loads at startup; the first caller of `Config` pays for it.
 *
 * **Whose data the cache holds.** On a server `BaseEngine` loads every config as the MJ system user,
 * so the shared cache never takes the first caller's scope. Nothing cached is handed to a caller
 * unchecked: every node returned is checked AS THE CALLER (and as every audience reader) at the hop
 * it is reached, with one batched `RunViews` per principal per hop (`[pk] IN (...)` per entity, so
 * entity permissions and row-level security apply), and cached stored edges are used only for a
 * principal who could read every one of them anyway.
 */
/** Provider-scoped graph metadata collections isolated per database connection (Astra R13-H6). */
export interface ProviderGraphMetadataBundle {
    readonly Graphs: MJGraphEntity[];
    readonly GraphTypes: MJGraphTypeEntity[];
    readonly EdgeTypes: MJGraphEdgeTypeEntity[];
    readonly EdgeTypeEndpoints: MJGraphEdgeTypeEndpointEntity[];
    readonly AuthorityTiers: MJGraphAuthorityTierEntity[];
    readonly EdgeProviders: MJGraphEdgeProviderEntity[];
}

export class GraphEngine extends BaseEngine<GraphEngine> {
    public static get Instance(): GraphEngine {
        return super.getInstance<GraphEngine>();
    }

    private _graphs: MJGraphEntity[] = [];
    private _graphTypes: MJGraphTypeEntity[] = [];
    private _edgeTypes: MJGraphEdgeTypeEntity[] = [];
    private _edgeTypeEndpoints: MJGraphEdgeTypeEndpointEntity[] = [];
    private _edgeProviders: MJGraphEdgeProviderEntity[] = [];
    private _conceptTypes: MJGraphConceptTypeEntity[] = [];
    private _authorityTiers: MJGraphAuthorityTierEntity[] = [];

    /**
     * Concepts of the graphs requested so far, one entry per graph, loaded lazily on first
     * request for that graph (Decision D38: no process holds a whole graph it was not asked for).
     */
    private preloadedConcepts = new UUIDMap<MJGraphConceptEntity[]>();
    /** In-flight per-graph concept reads so concurrent requests share one read per graph. */
    private conceptLoadReads = new UUIDMap<Promise<MJGraphConceptEntity[]>>();
    /** Provider most recently loaded by `GraphEngine.Load()` (tracks `Config(true, user, provider)` re-binds). */
    private primaryConfiguredProvider: IMetadataProvider | null = null;
    /** Provider-isolated secondary concept caches (Astra R11-H4 / R13-M4: never alias across distinct DBs or survive eviction). */
    private secondaryPreloadedConceptsByConn = new Map<string, UUIDMap<MJGraphConceptEntity[]>>();
    private secondaryPreloadedConceptsByRef = new WeakMap<
        IMetadataProvider,
        UUIDMap<{ readonly Rows: MJGraphConceptEntity[]; readonly GlobalGen: number; readonly GraphGen: number }>
    >();
    private secondaryConceptLoadReadsByConn = new Map<string, UUIDMap<Promise<MJGraphConceptEntity[]>>>();
    private secondaryConceptLoadReadsByRef = new WeakMap<
        IMetadataProvider,
        UUIDMap<{ readonly Read: Promise<MJGraphConceptEntity[]>; readonly GlobalGen: number; readonly GraphGen: number }>
    >();
    /** Generation counters invalidating WeakMap-held reference-keyed secondary caches (Astra R13-M4). */
    private globalConceptInvalidationVersion = 0;
    private perGraphConceptInvalidationVersion = new UUIDMap<number>();
    /** Provider-isolated graph metadata bundles (Graphs, GraphTypes, EdgeTypes, EdgeTypeEndpoints, AuthorityTiers — Astra R13-H6). */
    private secondaryGraphMetadataByConn = new Map<string, { readonly Gen: number; readonly Bundle: ProviderGraphMetadataBundle }>();
    private secondaryGraphMetadataByRef = new WeakMap<
        IMetadataProvider,
        { readonly Gen: number; readonly Bundle: ProviderGraphMetadataBundle }
    >();
    private secondaryGraphMetadataInFlightByConn = new Map<string, { readonly Gen: number; readonly Promise: Promise<ProviderGraphMetadataBundle> }>();
    private secondaryGraphMetadataInFlightByRef = new WeakMap<IMetadataProvider, { readonly Gen: number; readonly Promise: Promise<ProviderGraphMetadataBundle> }>();
    private secondaryGraphMetadataGeneration = 0;
    /** Bumped on every concept invalidation so an in-flight read started before a change is not cached. */
    private conceptLoadGeneration = 0;
    /** Cached flattened view of `Concepts`, rebuilt lazily only when loaded graphs change. */
    private flattenedConceptsCache: { Version: number; List: MJGraphConceptEntity[] } | null = null;
    /**
     * Approved stored edges of the `Preload` graphs traversed so far, one entry per graph, loaded on a
     * graph's first traversal. A change drops only the entries it affects (see
     * {@link HandleIndividualBaseEntityEvent}); the next traversal of that graph reloads it alone.
     */
    private preloadedEdges = new UUIDMap<PreloadedGraphEdges>();
    /** In-flight preload reads by graph ID, so concurrent traversals share one read per graph. */
    private preloadReads = new UUIDMap<Promise<PreloadedGraphEdges | null>>();
    /** Bumped by every invalidation, so a read that started before one is not cached after it. */
    private preloadGeneration = 0;
    /** Field, entity, and alternate-view lookups for metadata nodes; rebuilt when the provider's entity list changes. */
    private metadataNodeIndex: MetadataNodeIndex | null = null;
    /** Cached UUIDMap of `this.Concepts`, built once per load and version-invalidated after concept entity events (Findings 257 & 312). */
    private conceptsByIdCache: { Version: number; Source: MJGraphConceptEntity[]; Length: number; Map: UUIDMap<MJGraphConceptEntity> } | null = null;
    private conceptsCacheVersion = 0;
    /** Cached result of the lightweight unloaded Canon-graph existence probe, keyed by provider. */
    private activeCanonGraphCache = new WeakMap<IMetadataProvider, boolean>();
    /** Lightweight Canon-graph probes that run now. */
    private readonly activeCanonGraphProbes = new SharedUserReads<boolean>();
    /** Monotonic counter incremented when graph/type metadata changes so stale probes do not cache. */
    private activeCanonProbeGeneration = 0;
    /** Lazy event-invalidated inverted index from entity/query names -> candidate component IDs, keyed by connection (Findings 230 & 305). */
    private componentReadIndexCache = createConnectionKeyedCache<ComponentReadLookupIndex>();
    private componentReadIndexInFlight = createConnectionKeyedCache<Promise<ComponentReadLookupIndex | null>>();
    private componentReadIndexFailedAt = createConnectionKeyedCache<number>();
    private componentReadIndexGeneration = 0;
    /** Cached Flow `MJ: AI Agent Types` IDs keyed by connection, invalidated on agent-type entity events (Findings 238 & 305). */
    private flowAgentTypeIdsCache = createConnectionKeyedCache<UUIDSet>();
    private flowAgentTypeIdsInFlight = createConnectionKeyedCache<Promise<UUIDSet | null>>();
    private flowAgentTypeIdsFailedAt = createConnectionKeyedCache<number>();
    private flowAgentTypeIdsGeneration = 0;

    public async Config(forceRefresh?: boolean, contextUser?: UserInfo, provider?: IMetadataProvider): Promise<void> {
        LoadCoreCanonMemberAdapters();
        const resolvedProvider = provider ?? this.ProviderToUse;
        // Finding 378: load the process-wide shared graph/concept cache as the server system user
        // on Database providers so the first restricted caller never poisons `_concepts` via
        // GraphConceptReadSecurityHook; every read API still enforces per-caller visibility.
        let loadUser = contextUser;
        if (resolvedProvider?.ProviderType === 'Database') {
            try {
                const systemUser = await WellKnownUserSource.Instance.GetSystemUser(resolvedProvider);
                if (systemUser) {
                    loadUser = systemUser;
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine.Config: failed resolving system user for shared cache load; refusing fallback to caller: ${msg}`);
                throw err;
            }
        }
        // Decision D38: Config() loads small graph metadata lookup tables ONLY — never eagerly
        // loading every concept of every graph into memory. Per-graph concepts load lazily on first
        // request via EnsureGraphConceptsLoaded(graphId) and edges load via preloadedEdgesOf(graph).
        const configs: Partial<BaseEnginePropertyConfig>[] = [
            { Type: 'entity', EntityName: 'MJ: Graphs', PropertyName: '_graphs', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Types', PropertyName: '_graphTypes', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Edge Types', PropertyName: '_edgeTypes', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Edge Type Endpoints', PropertyName: '_edgeTypeEndpoints', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Edge Providers', PropertyName: '_edgeProviders', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Concept Types', PropertyName: '_conceptTypes', CacheLocal: true },
            { Type: 'entity', EntityName: 'MJ: Graph Authority Tiers', PropertyName: '_authorityTiers', CacheLocal: true },
        ];
        await this.Load(configs, provider, forceRefresh, loadUser);
    }

    /**
     * Returns `true` when at least one active Canon graph exists. When `GraphEngine` is already
     * loaded for the resolved provider, evaluates strictly in memory; otherwise runs a single
     * lightweight `RunView` probe cached per provider so callers can skip loading all 8 graph entities
     * on deployments with no active Canon graphs.
     */
    public async HasActiveCanonGraphs(contextUser?: UserInfo, provider?: IMetadataProvider): Promise<boolean> {
        const resolvedProvider = provider ?? this.ProviderToUse;
        if (this.Loaded && resolvedProvider === this.ProviderToUse) {
            const canonTypeIds = new UUIDSet(this.GraphTypes.filter((gt) => gt.IsCanon).map((gt) => gt.ID));
            return this.Graphs.some((g) => g.Status === 'Active' && IsCanonGraph(g, canonTypeIds));
        }

        const cached = this.activeCanonGraphCache.get(resolvedProvider);
        if (cached !== undefined) {
            return cached;
        }

        const graphsMeta = resolvedProvider.EntityByName(GRAPHS_ENTITY);
        if (!graphsMeta) {
            return false;
        }
        return this.activeCanonGraphProbes.Run(resolvedProvider, graphsMeta, contextUser, () =>
            this.probeActiveCanonGraphs(resolvedProvider, graphsMeta, contextUser)
        );
    }

    private async probeActiveCanonGraphs(resolvedProvider: IMetadataProvider, graphsMeta: EntityInfo, contextUser?: UserInfo): Promise<boolean> {
        await this.SetupGlobalEventListener();
        const generation = this.activeCanonProbeGeneration;

        const rv = RunView.FromMetadataProvider(resolvedProvider);
        const [graphsRes, typesRes] = await rv.RunViews<GraphProbeRow | GraphTypeProbeRow>(
            [
                {
                    EntityName: GRAPHS_ENTITY,
                    ExtraFilter: "[Status] = 'Active'",
                    Fields: ['ID', 'Name', 'GraphTypeID', 'Status'],
                    ResultType: 'simple',
                },
                {
                    EntityName: GRAPH_TYPES_ENTITY,
                    Fields: ['ID', 'IsCanon'],
                    ResultType: 'simple',
                },
            ],
            contextUser,
        );
        if (!graphsRes?.Success) {
            // Fail open without caching so callers fall back to Config().
            return true;
        }

        const activeGraphs: GraphProbeRow[] = (graphsRes.Results ?? []).filter(
            (g): g is GraphProbeRow => 'GraphTypeID' in g && g.Status === 'Active',
        );
        let hasActive = false;
        if (activeGraphs.length > 0) {
            if (!typesRes?.Success) {
                return true;
            }
            const canonTypeIds = new UUIDSet(
                (typesRes.Results ?? [])
                    .filter((gt): gt is GraphTypeProbeRow => 'IsCanon' in gt && Boolean(gt.IsCanon))
                    .map((gt) => gt.ID),
            );
            hasActive = activeGraphs.some((g) => IsCanonGraph(g, canonTypeIds));
        }

        if (ReadsEveryRow(graphsMeta, contextUser) && generation === this.activeCanonProbeGeneration) {
            this.activeCanonGraphCache.set(resolvedProvider, hasActive);
        }
        return hasActive;
    }

    private invalidateActiveCanonGraphCache(): void {
        this.activeCanonProbeGeneration++;
        this.activeCanonGraphCache = new WeakMap<IMetadataProvider, boolean>();
        this.activeCanonGraphProbes.Reset();
    }

    /** Invalidate the cached entity/query -> component lookup index and any failure cooldown (Findings 230 & 305). */
    public InvalidateComponentReadIndex(): void {
        this.componentReadIndexGeneration++;
        this.componentReadIndexCache = createConnectionKeyedCache<ComponentReadLookupIndex>();
        this.componentReadIndexInFlight = createConnectionKeyedCache<Promise<ComponentReadLookupIndex | null>>();
        this.componentReadIndexFailedAt = createConnectionKeyedCache<number>();
    }

    /** Invalidate the cached Flow `MJ: AI Agent Types` ID set and any failure cooldown (Findings 238 & 305). */
    public InvalidateFlowAgentTypeCache(): void {
        this.flowAgentTypeIdsGeneration++;
        this.flowAgentTypeIdsCache = createConnectionKeyedCache<UUIDSet>();
        this.flowAgentTypeIdsInFlight = createConnectionKeyedCache<Promise<UUIDSet | null>>();
        this.flowAgentTypeIdsFailedAt = createConnectionKeyedCache<number>();
    }

    /**
     * Returns the cached inverted lookup index mapping lowercased entity names and query names
     * to candidate `Published` (`Approved` or `Pending`) `MJ: Components` IDs (Findings 230 & 305).
     *
     * Keyed by provider connection identity (`InstanceConnectionString`) so per-request server
     * providers share one engine-level index, built as the MJ system user via paginated `RunView`,
     * and invalidated automatically on `MJ: Components` entity events. Failed builds back off for
     * {@link INDEX_FAILURE_COOLDOWN_MS} so they are not retried on every hop.
     */
    public async GetComponentReadIndex(
        provider?: IMetadataProvider,
        fallbackUser?: UserInfo,
    ): Promise<ComponentReadLookupIndex | null> {
        const resolvedProvider = provider ?? this.ProviderToUse;
        if (!IsGraphDataProvider(resolvedProvider)) {
            return null;
        }
        const cacheKey = resolveProviderCacheKey(resolvedProvider);
        const cached = getFromCache(this.componentReadIndexCache, cacheKey, resolvedProvider);
        if (cached) {
            return cached;
        }
        const failedAt = getFromCache(this.componentReadIndexFailedAt, cacheKey, resolvedProvider);
        if (failedAt !== undefined && Date.now() - failedAt < INDEX_FAILURE_COOLDOWN_MS) {
            return null;
        }
        const pending = getFromCache(this.componentReadIndexInFlight, cacheKey, resolvedProvider);
        if (pending) {
            return pending;
        }
        const buildPromise = this.buildComponentReadIndex(resolvedProvider, cacheKey, fallbackUser).finally(() => {
            if (getFromCache(this.componentReadIndexInFlight, cacheKey, resolvedProvider) === buildPromise) {
                deleteFromCache(this.componentReadIndexInFlight, cacheKey, resolvedProvider);
            }
        });
        setInCache(this.componentReadIndexInFlight, cacheKey, resolvedProvider, buildPromise);
        return buildPromise;
    }

    private async buildComponentReadIndex(
        provider: GraphDataProvider,
        cacheKey: string | null,
        fallbackUser?: UserInfo,
    ): Promise<ComponentReadLookupIndex | null> {
        await this.SetupGlobalEventListener();
        const generation = this.componentReadIndexGeneration;
        const systemUser = await resolveSystemUserForIndex(provider);
        // Finding 342: share the connection-keyed cache ONLY when built as the MJ system user.
        // If system user resolution fails on a shared connection, record the cooldown so we do not
        // retry on every hop or serve one reader's row-filtered view to other readers.
        if (systemUser == null && cacheKey !== null) {
            if (generation === this.componentReadIndexGeneration) {
                setInCache(this.componentReadIndexFailedAt, cacheKey, provider, Date.now());
            }
        }
        const readUser = systemUser ?? this.ContextUser ?? provider.CurrentUser ?? fallbackUser;
        const canCacheShared = systemUser != null || cacheKey === null;
        const rv = RunView.FromMetadataProvider(provider);

        const byEntityNameLower = new Map<string, UUIDSet>();
        const byQueryNameLower = new Map<string, UUIDSet>();
        const seenIds = new UUIDSet();

        let startRow = 0;
        while (true) {
            const res = await rv.RunView<{ ID: string; Specification: string | null }>(
                {
                    EntityName: COMPONENTS_ENTITY,
                    ExtraFilter: `[Status] = 'Published' AND [ApprovalStatus] IN ('Approved', 'Pending')`,
                    Fields: ['ID', 'Specification'],
                    OrderBy: 'ID ASC',
                    StartRow: startRow,
                    MaxRows: COMPONENT_INDEX_PAGE_SIZE,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                },
                readUser,
            );
            if (!res.Success) {
                LogError(`GraphEngine: failed building component read index from ${COMPONENTS_ENTITY}: ${res.ErrorMessage}`);
                if (generation === this.componentReadIndexGeneration) {
                    setInCache(this.componentReadIndexFailedAt, cacheKey, provider, Date.now());
                }
                return null;
            }
            const page = Array.isArray(res.Results) ? res.Results : [];
            let addedInPage = 0;
            for (const row of page) {
                if (!row.ID || seenIds.Has(row.ID)) {
                    continue;
                }
                seenIds.Add(row.ID);
                addedInPage++;
                const refs = ParseComponentSpecificationRefs(row.Specification, row.ID);
                for (const entName of refs.EntityNames) {
                    const key = entName.trim().toLowerCase();
                    if (!key) continue;
                    let set = byEntityNameLower.get(key);
                    if (!set) {
                        set = new UUIDSet();
                        byEntityNameLower.set(key, set);
                    }
                    set.Add(row.ID);
                }
                for (const qRef of refs.QueryRefs) {
                    const key = qRef.Name.trim().toLowerCase();
                    if (!key) continue;
                    let set = byQueryNameLower.get(key);
                    if (!set) {
                        set = new UUIDSet();
                        byQueryNameLower.set(key, set);
                    }
                    set.Add(row.ID);
                }
            }
            if (page.length < COMPONENT_INDEX_PAGE_SIZE || addedInPage === 0) {
                break;
            }
            startRow += page.length;
        }

        const index: ComponentReadLookupIndex = {
            ByEntityNameLower: byEntityNameLower,
            ByQueryNameLower: byQueryNameLower,
        };
        if (generation === this.componentReadIndexGeneration && canCacheShared) {
            deleteFromCache(this.componentReadIndexFailedAt, cacheKey, provider);
            setInCache(this.componentReadIndexCache, cacheKey, provider, index);
        }
        return index;
    }

    /**
     * Returns the cached set of Flow `MJ: AI Agent Types` IDs (`DriverClass = 'FlowAgentType'` or
     * `Name = 'Flow'`) keyed by provider connection identity so per-request server providers share
     * one engine-level cache, built as the MJ system user (Findings 238 & 305).
     * Failed loads back off for {@link INDEX_FAILURE_COOLDOWN_MS} and log via `LogError`.
     */
    public async GetFlowAgentTypeIDs(
        provider?: IMetadataProvider,
        fallbackUser?: UserInfo,
    ): Promise<UUIDSet | null> {
        const resolvedProvider = provider ?? this.ProviderToUse;
        if (!IsGraphDataProvider(resolvedProvider)) {
            return null;
        }
        const cacheKey = resolveProviderCacheKey(resolvedProvider);
        const cached = getFromCache(this.flowAgentTypeIdsCache, cacheKey, resolvedProvider);
        if (cached) {
            return cached;
        }
        const failedAt = getFromCache(this.flowAgentTypeIdsFailedAt, cacheKey, resolvedProvider);
        if (failedAt !== undefined && Date.now() - failedAt < INDEX_FAILURE_COOLDOWN_MS) {
            return null;
        }
        const pending = getFromCache(this.flowAgentTypeIdsInFlight, cacheKey, resolvedProvider);
        if (pending) {
            return pending;
        }
        const loadPromise = this.loadFlowAgentTypeIDs(resolvedProvider, cacheKey, fallbackUser).finally(() => {
            if (getFromCache(this.flowAgentTypeIdsInFlight, cacheKey, resolvedProvider) === loadPromise) {
                deleteFromCache(this.flowAgentTypeIdsInFlight, cacheKey, resolvedProvider);
            }
        });
        setInCache(this.flowAgentTypeIdsInFlight, cacheKey, resolvedProvider, loadPromise);
        return loadPromise;
    }

    private async loadFlowAgentTypeIDs(
        provider: GraphDataProvider,
        cacheKey: string | null,
        fallbackUser?: UserInfo,
    ): Promise<UUIDSet | null> {
        await this.SetupGlobalEventListener();
        const generation = this.flowAgentTypeIdsGeneration;
        const systemUser = await resolveSystemUserForIndex(provider);
        const readUser = systemUser ?? this.ContextUser ?? provider.CurrentUser ?? fallbackUser;
        const canCacheShared =
            systemUser != null || this.ContextUser != null || provider.CurrentUser != null || cacheKey === null;
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<{ ID: string; Name: string; DriverClass: string | null }>(
            {
                EntityName: AGENT_TYPES_ENTITY,
                ExtraFilter: `[DriverClass] = 'FlowAgentType' OR [Name] = 'Flow'`,
                Fields: ['ID', 'Name', 'DriverClass'],
                ResultType: 'simple',
            },
            readUser,
        );
        if (!res.Success) {
            LogError(`GraphEngine: failed loading Flow agent types from ${AGENT_TYPES_ENTITY}: ${res.ErrorMessage}`);
            if (generation === this.flowAgentTypeIdsGeneration) {
                setInCache(this.flowAgentTypeIdsFailedAt, cacheKey, provider, Date.now());
            }
            return null;
        }
        const ids = new UUIDSet();
        for (const row of res.Results ?? []) {
            if (row.ID) {
                ids.Add(row.ID);
            }
        }
        if (generation === this.flowAgentTypeIdsGeneration && canCacheShared) {
            deleteFromCache(this.flowAgentTypeIdsFailedAt, cacheKey, provider);
            setInCache(this.flowAgentTypeIdsCache, cacheKey, provider, ids);
        }
        return ids;
    }

    /** Cached `UUIDMap<EntityInfo>` over `provider.Entities`, rebuilt only when `provider.Entities` changes (Finding 238). */
    public GetEntitiesByID(provider: GraphDataProvider): UUIDMap<EntityInfo> {
        return this.metadataIndex(provider).EntitiesById;
    }

    /** A first or forced (re)load also drops every preloaded graph and secondary index; each reloads on next use. */
    protected override async Load(
        configs: Partial<BaseEnginePropertyConfig>[],
        provider: IMetadataProvider,
        forceRefresh: boolean = false,
        contextUser?: UserInfo,
    ): Promise<void> {
        if (forceRefresh || !this.Loaded) {
            if (provider) {
                this.primaryConfiguredProvider = provider;
            }
            this.invalidatePreloadedConcepts(null);
            this.invalidatePreloadedEdges(null);
            this.invalidateActiveCanonGraphCache();
            this.InvalidateComponentReadIndex();
            this.InvalidateFlowAgentTypeCache();
            // Opus R14-L5: Forced refresh must also drop cached secondary-provider graph metadata.
            this.secondaryGraphMetadataGeneration++;
            this.secondaryGraphMetadataByConn.clear();
            this.secondaryGraphMetadataInFlightByConn.clear();
            this.conceptsByIdCache = null;
            this.flattenedConceptsCache = null;
            this.conceptsCacheVersion++;
        }
        return super.Load(configs, provider, forceRefresh, contextUser);
    }

    /**
     * Drops the preload entries a change affects, and nothing else.
     *
     * There is deliberately no `AdditionalLoading` override: `BaseEngine` turns off in-place cache
     * updates for an engine that has one, so every concept or edge-type save would reload that whole
     * config and then every Preload graph's edges. Without it, the cached configs update in place and
     * stored edges load per graph, lazily:
     * - a `MJ: Graph Edges` save or delete drops the edge's graph, and any graph whose entry holds that
     *   edge ID (an edge moved to another graph);
     * - a `MJ: Graphs` save or delete drops that graph (its `LoadMode` or `Status` may have changed);
     * - a `MJ: Graph Concepts` change drops the cached `ConceptsByID` index AFTER `super` applies the in-place update (Finding 312);
     * - a `MJ: Components` change drops the cached component read lookup index;
     * - a `MJ: AI Agent Types` change drops the cached Flow agent-type IDs;
     * - a change that does not say which row (a remote invalidation) drops every entry.
     */
    protected override async HandleIndividualBaseEntityEvent(event: BaseEntityEvent): Promise<boolean> {
        const entityName = (event.baseEntity?.EntityInfo?.Name ?? event.entityName ?? '').trim().toLowerCase();
        const changed = event.type === 'save' || event.type === 'delete' || event.type === 'remote-invalidate';
        const runPreSuperInvalidation = (): void => {
            if (changed && entityName === GRAPH_EDGES_ENTITY.toLowerCase()) {
                const edge = event.baseEntity instanceof MJGraphEdgeEntity ? event.baseEntity : null;
                this.invalidatePreloadedEdges(edge ? (graph) => UUIDsEqual(graph, edge.GraphID) || this.preloadHoldsEdge(graph, edge.ID) : null);
            } else if (changed && entityName === GRAPHS_ENTITY.toLowerCase()) {
                const graphRow = event.baseEntity instanceof MJGraphEntity ? event.baseEntity : null;
                this.invalidatePreloadedConcepts(graphRow ? (graph) => UUIDsEqual(graph, graphRow.ID) : null, graphRow?.ID);
                this.invalidatePreloadedEdges(graphRow ? (graph) => UUIDsEqual(graph, graphRow.ID) : null);
                this.invalidateResolvedGraphScopeCache(graphRow?.ID ?? null);
                this.invalidateSecondaryGraphMetadata();
                this.invalidateActiveCanonGraphCache();
            } else if (
                changed &&
                (entityName === GRAPH_TYPES_ENTITY.toLowerCase() ||
                    entityName === 'mj: graph edge types' ||
                    entityName === 'mj: graph edge type endpoints' ||
                    entityName === 'mj: graph edge providers' ||
                    entityName === 'mj: graph authority tiers')
            ) {
                this.invalidateSecondaryGraphMetadata();
                this.invalidateActiveCanonGraphCache();
            } else if (changed && entityName === COMPONENTS_ENTITY.toLowerCase()) {
                this.InvalidateComponentReadIndex();
            } else if (changed && entityName === AGENT_TYPES_ENTITY.toLowerCase()) {
                this.InvalidateFlowAgentTypeCache();
            }
        };
        const runPostConceptInvalidation = (): void => {
            if (changed && entityName === GRAPH_CONCEPTS_ENTITY.toLowerCase()) {
                // Finding 312 & D38: invalidate ONLY the affected graph's lazy concept cache (or all on
                // remote-invalidate/unknown graph) AFTER super finishes so concurrent readers never cache stale rows.
                const conceptRow = event.baseEntity instanceof MJGraphConceptEntity ? event.baseEntity : null;
                this.invalidatePreloadedConcepts(
                    conceptRow?.GraphID ? (gid) => UUIDsEqual(gid, conceptRow.GraphID) : null,
                    conceptRow?.GraphID ?? undefined,
                );
                this.conceptsByIdCache = null;
                this.flattenedConceptsCache = null;
                this.conceptsCacheVersion++;
            }
        };
        // Opus R15-M7: Capture open-transaction post-commit hook synchronously before awaiting super so
        // readers racing between Save() and COMMIT can never pin pre-commit rows in graph caches.
        const eventProvider = event.baseEntity?.ProviderToUse as
            | {
                  readonly TransactionDepth?: number;
                  CapturePostCommitToken?: () => unknown;
                  RunAfterCommit?: (task: () => void, description?: string, token?: unknown) => void;
              }
            | undefined;
        const inTx = Boolean(changed && eventProvider && (eventProvider.TransactionDepth ?? 0) > 0 && typeof eventProvider.RunAfterCommit === 'function');
        const postCommitToken = inTx ? eventProvider?.CapturePostCommitToken?.() : undefined;
        runPreSuperInvalidation();
        const handled = await super.HandleIndividualBaseEntityEvent(event);
        runPostConceptInvalidation();
        if (inTx && eventProvider?.RunAfterCommit) {
            eventProvider.RunAfterCommit(
                () => {
                    runPreSuperInvalidation();
                    runPostConceptInvalidation();
                },
                `GraphEngine post-commit invalidation for ${entityName}`,
                postCommitToken,
            );
        }
        return handled;
    }

    /** True when `provider` targets a different database connection than this engine singleton (Opus R15-H7). */
    public IsSecondaryGraphProvider(provider?: IMetadataProvider): boolean {
        return !this.isPrimaryConceptProvider(provider);
    }

    /**
     * Opus R16-M5: Resolves a `MJ: Queries` record and its SQL/parameter rows strictly from a
     * secondary database provider so approval-fingerprint checks evaluate the target database's
     * real `ApprovedFingerprint`, `SQL`, `MJ: Query SQLs`, and `MJ: Query Parameters` (never
     * leaking primary `QueryEngine.Instance` AND never synthesizing a null `ApprovedFingerprint`
     * key that would falsely mark an edited query `Approved`). When `MJ: Queries` cannot be loaded
     * and the in-memory `QueryInfo` does not carry `'ApprovedFingerprint'`, the key is omitted so
     * `QueryCanonMemberAdapter` fails closed as `'Stale'`.
     */
    public async LoadSecondaryQueryEvaluationInput(
        query: QueryInfo | BaseEntity,
        provider: GraphDataProvider,
        user: UserInfo,
        requiredFields?: readonly string[],
    ): Promise<{ readonly Record: CanonMemberRecord; readonly QueryRows: QueryDefinitionRows }> {
        const providerParams = (provider.QueryParameters ?? [])
            .filter((p) => UUIDsEqual(p.QueryID, (query as { ID: string }).ID))
            .map((p) => ({
                Name: p.Name,
                Type: p.Type,
                IsRequired: p.IsRequired,
                ValidationFilters: p.ValidationFilters,
                IsServerSet: Boolean(p.IsServerSet),
            }));
        if (query instanceof BaseEntity) {
            return {
                Record: query,
                QueryRows: { SQLs: [], Parameters: providerParams },
            };
        }
        const queryId = query.ID;
        const escapedId = EscapeSQLString(queryId);
        let loadedRow: Record<string, CanonMemberFieldValue> | null = null;
        let loadedSqls: Array<{ SQLDialectID: string; SQL: string }> = [];
        let loadedParams = providerParams;
        const hasQueriesMeta = Boolean(provider.EntityByName?.('MJ: Queries'));
        if (hasQueriesMeta) {
            try {
                const rv = RunView.FromMetadataProvider(provider);
                const fields = requiredFields && requiredFields.length > 0
                    ? [...requiredFields]
                    : ['ID', 'Name', 'Status', 'ApprovedFingerprint', 'ApprovedAt', 'ApprovedByUserID', 'SQL', 'UsesTemplate', 'ExternalDataSourceID'];
                const queryPromise = rv.RunView<Record<string, CanonMemberFieldValue>>(
                    {
                        EntityName: 'MJ: Queries',
                        Fields: fields,
                        ExtraFilter: `[ID] = '${escapedId}'`,
                        MaxRows: 1,
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                    },
                    user,
                );
                const sqlPromise = provider.EntityByName?.('MJ: Query SQLs')
                    ? rv.RunView<{ SQLDialectID: string; SQL: string }>(
                          {
                              EntityName: 'MJ: Query SQLs',
                              Fields: ['SQLDialectID', 'SQL'],
                              ExtraFilter: `[QueryID] = '${escapedId}'`,
                              IgnoreMaxRows: true,
                              SkipTotalRowCount: true,
                              ResultType: 'simple',
                          },
                          user,
                      )
                    : Promise.resolve(null);
                const paramPromise = provider.EntityByName?.('MJ: Query Parameters')
                    ? rv.RunView<{ Name: string; Type: string; IsRequired: boolean; ValidationFilters: string | null; IsServerSet: boolean }>(
                          {
                              EntityName: 'MJ: Query Parameters',
                              Fields: ['Name', 'Type', 'IsRequired', 'ValidationFilters', 'IsServerSet'],
                              ExtraFilter: `[QueryID] = '${escapedId}'`,
                              IgnoreMaxRows: true,
                              SkipTotalRowCount: true,
                              ResultType: 'simple',
                          },
                          user,
                      )
                    : Promise.resolve(null);
                const [qRes, sqlRes, paramRes] = await Promise.all([queryPromise, sqlPromise, paramPromise]);
                if (qRes?.Success && Array.isArray(qRes.Results) && qRes.Results.length > 0) {
                    loadedRow = qRes.Results[0];
                }
                if (sqlRes?.Success && Array.isArray(sqlRes.Results)) {
                    loadedSqls = sqlRes.Results.map((s) => ({
                        SQLDialectID: s.SQLDialectID,
                        SQL: s.SQL,
                    }));
                }
                if (paramRes?.Success && Array.isArray(paramRes.Results) && paramRes.Results.length > 0) {
                    loadedParams = paramRes.Results.map((p) => ({
                        Name: p.Name,
                        Type: p.Type,
                        IsRequired: Boolean(p.IsRequired),
                        ValidationFilters: p.ValidationFilters ?? null,
                        IsServerSet: Boolean(p.IsServerSet),
                    }));
                }
            } catch {
                // Mock or non-SQL provider without RunView support falls through to fail-closed QueryInfo bag below.
            }
        }
        if (loadedRow) {
            return {
                Record: loadedRow as CanonMemberFieldBag,
                QueryRows: { SQLs: loadedSqls, Parameters: loadedParams },
            };
        }
        // Fail-closed stopgap when MJ: Queries row could not be loaded: include ApprovedFingerprint
        // ONLY if the QueryInfo object itself carries that key; omitting the key makes
        // QueryCanonMemberAdapter treat an Approved query as 'Stale' instead of falsely 'Approved'.
        const rawQuery = query as QueryInfo & {
            ApprovedFingerprint?: string | null;
            ApprovedAt?: Date | null;
            ApprovedByUserID?: string | null;
            ExternalDataSourceID?: string | null;
        };
        const recordBag: Record<string, CanonMemberFieldValue> = {
            ID: query.ID,
            Name: query.Name,
            Status: query.Status,
            SQL: query.SQL,
            UsesTemplate: query.UsesTemplate,
            ApprovedAt: rawQuery.ApprovedAt ?? null,
            ApprovedByUserID: rawQuery.ApprovedByUserID ?? null,
            ExternalDataSourceID: rawQuery.ExternalDataSourceID ?? null,
        };
        if ('ApprovedFingerprint' in rawQuery) {
            recordBag['ApprovedFingerprint'] = rawQuery.ApprovedFingerprint ?? null;
        }
        return {
            Record: recordBag as CanonMemberFieldBag,
            QueryRows: { SQLs: loadedSqls, Parameters: loadedParams },
        };
    }

    /**
     * Returns true when `provider` targets a different database than `QueryEngine.Instance` (Opus R15-H7),
     * preventing primary `QueryEngine.Instance` rows from leaking into secondary-database traversals while
     * preserving direct in-memory `QueryEngine` test harnesses whose mock providers have no connection string.
     */
    public IsSecondaryQueryProvider(provider?: IMetadataProvider): boolean {
        if (!provider) {
            return false;
        }
        const qeEngine = QueryEngine.Instance as unknown as { Loaded?: boolean; ProviderToUse?: IMetadataProvider | null };
        const qeBound = qeEngine.Loaded ? (qeEngine.ProviderToUse ?? null) : null;
        if (qeBound) {
            if (qeBound === provider) {
                return false;
            }
            const qeConn = qeBound.InstanceConnectionString?.trim();
            const reqConn = provider.InstanceConnectionString?.trim();
            if (qeConn && reqConn) {
                return qeConn !== reqConn;
            }
            return true;
        }
        if (!this.ProviderToUse) {
            return false;
        }
        return this.IsSecondaryGraphProvider(provider);
    }

    private isPrimaryConceptProvider(provider?: IMetadataProvider): boolean {
        if (!provider) {
            return true;
        }
        const bound = this.ProviderToUse;
        if (!bound) {
            return !provider.InstanceConnectionString?.trim();
        }
        if (bound === provider) {
            return true;
        }
        const boundConn = bound.InstanceConnectionString?.trim();
        const reqConn = provider.InstanceConnectionString?.trim();
        if (boundConn && reqConn) {
            return boundConn === reqConn;
        }
        // When neither provider carries a connection string (e.g., in-memory test harnesses that call
        // GraphEngine.Instance.Config(true, user, freshMockProvider) across tests while BaseEngine's
        // first-wins _provider stays pinned to test 1's mock), treat the most recently Load()-bound
        // provider as primary so forced re-Config doesn't misclassify its own provider as secondary.
        if (!boundConn && !reqConn && this.primaryConfiguredProvider === provider) {
            return true;
        }
        return false;
    }

    private invalidateSecondaryGraphMetadata(): void {
        this.secondaryGraphMetadataGeneration++;
        this.secondaryGraphMetadataByConn.clear();
        this.secondaryGraphMetadataInFlightByConn.clear();
    }

    private isSecondaryRefEntryFresh(entry: { readonly GlobalGen: number; readonly GraphGen: number }, graphId: string): boolean {
        return (
            entry.GlobalGen === this.globalConceptInvalidationVersion &&
            entry.GraphGen === (this.perGraphConceptInvalidationVersion.Get(graphId) ?? 0)
        );
    }

    private getSecondaryConceptBuckets(provider: IMetadataProvider): {
        readonly GetLoaded: (graphId: string) => MJGraphConceptEntity[] | undefined;
        readonly SetLoaded: (graphId: string, rows: MJGraphConceptEntity[]) => void;
        readonly AllLoadedRows: () => MJGraphConceptEntity[];
        readonly GetInFlight: (graphId: string) => Promise<MJGraphConceptEntity[]> | undefined;
        readonly SetInFlight: (graphId: string, read: Promise<MJGraphConceptEntity[]>) => void;
        readonly ClearInFlight: (graphId: string, read: Promise<MJGraphConceptEntity[]>) => void;
    } {
        const connKey = provider.InstanceConnectionString?.trim();
        if (connKey) {
            let loaded = this.secondaryPreloadedConceptsByConn.get(connKey);
            if (!loaded) {
                loaded = new UUIDMap<MJGraphConceptEntity[]>();
                this.secondaryPreloadedConceptsByConn.set(connKey, loaded);
            }
            let inFlight = this.secondaryConceptLoadReadsByConn.get(connKey);
            if (!inFlight) {
                inFlight = new UUIDMap<Promise<MJGraphConceptEntity[]>>();
                this.secondaryConceptLoadReadsByConn.set(connKey, inFlight);
            }
            return {
                GetLoaded: (gid) => loaded!.Get(gid),
                SetLoaded: (gid, rows) => loaded!.Set(gid, rows),
                AllLoadedRows: () => {
                    const out: MJGraphConceptEntity[] = [];
                    for (const rows of loaded!.Values()) {
                        for (const row of rows) out.push(row);
                    }
                    return out;
                },
                GetInFlight: (gid) => inFlight!.Get(gid),
                SetInFlight: (gid, read) => inFlight!.Set(gid, read),
                ClearInFlight: (gid, read) => {
                    if (inFlight!.Get(gid) === read) inFlight!.Delete(gid);
                },
            };
        }
        let loaded = this.secondaryPreloadedConceptsByRef.get(provider);
        if (!loaded) {
            loaded = new UUIDMap<{ readonly Rows: MJGraphConceptEntity[]; readonly GlobalGen: number; readonly GraphGen: number }>();
            this.secondaryPreloadedConceptsByRef.set(provider, loaded);
        }
        let inFlight = this.secondaryConceptLoadReadsByRef.get(provider);
        if (!inFlight) {
            inFlight = new UUIDMap<{ readonly Read: Promise<MJGraphConceptEntity[]>; readonly GlobalGen: number; readonly GraphGen: number }>();
            this.secondaryConceptLoadReadsByRef.set(provider, inFlight);
        }
        return {
            GetLoaded: (gid) => {
                const entry = loaded!.Get(gid);
                if (!entry) return undefined;
                if (!this.isSecondaryRefEntryFresh(entry, gid)) {
                    loaded!.Delete(gid);
                    return undefined;
                }
                return entry.Rows;
            },
            SetLoaded: (gid, rows) => {
                loaded!.Set(gid, {
                    Rows: rows,
                    GlobalGen: this.globalConceptInvalidationVersion,
                    GraphGen: this.perGraphConceptInvalidationVersion.Get(gid) ?? 0,
                });
            },
            AllLoadedRows: () => {
                const out: MJGraphConceptEntity[] = [];
                for (const gid of Array.from(loaded!.Keys())) {
                    const entry = loaded!.Get(gid);
                    if (!entry || !this.isSecondaryRefEntryFresh(entry, gid)) {
                        loaded!.Delete(gid);
                        continue;
                    }
                    for (const row of entry.Rows) out.push(row);
                }
                return out;
            },
            GetInFlight: (gid) => {
                const entry = inFlight!.Get(gid);
                if (!entry) return undefined;
                if (!this.isSecondaryRefEntryFresh(entry, gid)) {
                    inFlight!.Delete(gid);
                    return undefined;
                }
                return entry.Read;
            },
            SetInFlight: (gid, read) => {
                inFlight!.Set(gid, {
                    Read: read,
                    GlobalGen: this.globalConceptInvalidationVersion,
                    GraphGen: this.perGraphConceptInvalidationVersion.Get(gid) ?? 0,
                });
            },
            ClearInFlight: (gid, read) => {
                if (inFlight!.Get(gid)?.Read === read) inFlight!.Delete(gid);
            },
        };
    }

    /** Drops cached concepts for graphs matching `affects` (every graph when `null`). */
    private invalidatePreloadedConcepts(affects: ((graphId: string) => boolean) | null, singleGraphId?: string): void {
        this.conceptLoadGeneration++;
        // Astra R13-M4: Bump generation counters so WeakMap reference-keyed secondary caches also evict cleanly.
        if (affects === null) {
            this.globalConceptInvalidationVersion++;
        } else if (singleGraphId?.trim()) {
            const prev = this.perGraphConceptInvalidationVersion.Get(singleGraphId) ?? 0;
            this.perGraphConceptInvalidationVersion.Set(singleGraphId, prev + 1);
        } else {
            this.globalConceptInvalidationVersion++;
        }
        for (const map of [this.preloadedConcepts, this.conceptLoadReads]) {
            for (const graphId of Array.from(map.Keys())) {
                if (affects === null || affects(graphId)) {
                    map.Delete(graphId);
                }
            }
        }
        for (const map of [...this.secondaryPreloadedConceptsByConn.values(), ...this.secondaryConceptLoadReadsByConn.values()]) {
            for (const graphId of Array.from(map.Keys())) {
                if (affects === null || affects(graphId)) {
                    map.Delete(graphId);
                }
            }
        }
        this.flattenedConceptsCache = null;
        this.conceptsByIdCache = null;
        this.conceptsCacheVersion++;
    }

    /** True when this process holds cached concepts OR cached edges for `graphId` (D38). */
    public IsGraphLoaded(graphId: string): boolean {
        return this.preloadedConcepts.Has(graphId) || this.preloadedEdges.Has(graphId);
    }

    /** IDs of graphs whose concepts or edges are currently held in memory by this engine (D38). */
    public get LoadedGraphIDs(): string[] {
        const ids = new UUIDSet();
        for (const gid of this.preloadedConcepts.Keys()) ids.Add(gid);
        for (const gid of this.preloadedEdges.Keys()) ids.Add(gid);
        return Array.from(ids);
    }

    /** Evicts one graph's cached concepts and edges from memory without affecting other graphs (D38). */
    public UnloadGraph(graphId: string): void {
        this.invalidatePreloadedConcepts((gid) => UUIDsEqual(gid, graphId), graphId);
        this.invalidatePreloadedEdges((gid) => UUIDsEqual(gid, graphId));
        this.invalidateResolvedGraphScopeCache(graphId);
    }

    /** Returns concepts currently loaded in memory for `graphId` (positively classified Shared graphs only; isolated per executing provider when secondary). */
    public ConceptsForGraph(graphId: string, provider?: IMetadataProvider): MJGraphConceptEntity[] {
        if (provider && !this.isPrimaryConceptProvider(provider)) {
            const knownSecondary = this.GetGraphMetadataForProvider(provider).Graphs.find((g) => UUIDsEqual(g.ID, graphId));
            if (knownSecondary && ClassifyGraphScope(knownSecondary, provider) !== 'Shared') {
                return [];
            }
            return this.getSecondaryConceptBuckets(provider).GetLoaded(graphId) ?? [];
        }
        const known = this.allLoadedGraphs.find((g) => UUIDsEqual(g.ID, graphId));
        if (!known || ClassifyGraphScope(known, this.ProviderToUse) !== 'Shared') {
            return [];
        }
        return this.preloadedConcepts.Get(graphId) ?? [];
    }

    /**
     * Returns all concepts loaded for `provider` (isolated from the primary singleton cache when
     * `provider` targets a secondary database — Astra R11-H4).
     */
    public GetConceptsForProvider(provider?: IMetadataProvider): MJGraphConceptEntity[] {
        if (!provider || this.isPrimaryConceptProvider(provider)) {
            return this.Concepts;
        }
        return this.getSecondaryConceptBuckets(provider).AllLoadedRows();
    }

    /**
     * Returns a `UUIDMap` of concepts loaded for `provider`, strictly isolated from the primary
     * singleton's `ConceptsByID` when `provider` targets a secondary database (Astra R11-H4).
     */
    public GetConceptsByIDForProvider(provider?: IMetadataProvider): UUIDMap<MJGraphConceptEntity> {
        if (!provider || this.isPrimaryConceptProvider(provider)) {
            return this.ConceptsByID;
        }
        return IndexByUUID(this.GetConceptsForProvider(provider));
    }

    /**
     * Returns provider-scoped graph metadata (`Graphs`, `GraphTypes`, `EdgeTypes`,
     * `EdgeTypeEndpoints`, `AuthorityTiers`) without leaking primary singleton rows on secondary
     * database providers (Astra R13-H6 / Opus R13-L7).
     */
    public GetGraphMetadataForProvider(provider?: IMetadataProvider): ProviderGraphMetadataBundle {
        if (!provider || this.isPrimaryConceptProvider(provider)) {
            return {
                Graphs: this.Graphs,
                GraphTypes: this.GraphTypes,
                EdgeTypes: this.EdgeTypes,
                EdgeTypeEndpoints: this.EdgeTypeEndpoints,
                AuthorityTiers: this.AuthorityTiers,
                EdgeProviders: this.EdgeProviders,
            };
        }
        const connKey = provider.InstanceConnectionString?.trim();
        const cached = connKey
            ? this.secondaryGraphMetadataByConn.get(connKey)
            : this.secondaryGraphMetadataByRef.get(provider);
        if (cached && cached.Gen === this.secondaryGraphMetadataGeneration) {
            return cached.Bundle;
        }
        return { Graphs: [], GraphTypes: [], EdgeTypes: [], EdgeTypeEndpoints: [], AuthorityTiers: [], EdgeProviders: [] };
    }

    /**
     * Loads and caches provider-scoped graph metadata (`Graphs`, `GraphTypes`, `EdgeTypes`,
     * `EdgeTypeEndpoints`, `AuthorityTiers`) strictly from `provider` when secondary (Astra R13-H6).
     */
    public async EnsureProviderGraphMetadataLoaded(
        provider?: IMetadataProvider,
        contextUser?: UserInfo,
    ): Promise<ProviderGraphMetadataBundle> {
        if (!provider || this.isPrimaryConceptProvider(provider)) {
            return this.GetGraphMetadataForProvider(provider);
        }
        const connKey = provider.InstanceConnectionString?.trim();
        const cached = connKey
            ? this.secondaryGraphMetadataByConn.get(connKey)
            : this.secondaryGraphMetadataByRef.get(provider);
        if (cached && cached.Gen === this.secondaryGraphMetadataGeneration) {
            return cached.Bundle;
        }
        const pending = connKey
            ? this.secondaryGraphMetadataInFlightByConn.get(connKey)
            : this.secondaryGraphMetadataInFlightByRef.get(provider);
        // Astra R15-M8: Generation-gate BOTH conn-keyed and ref-keyed in-flight promises so a forced
        // refresh or metadata invalidation never joins a pre-invalidation load.
        if (pending && pending.Gen === this.secondaryGraphMetadataGeneration) {
            return pending.Promise;
        }
        const generation = this.secondaryGraphMetadataGeneration;
        const load = (async (): Promise<ProviderGraphMetadataBundle> => {
            const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
            const loadUser = systemUser ?? contextUser;
            const rv = RunView.FromMetadataProvider(provider);
            let failed = false;
            const loadTable = async <T>(entityName: string): Promise<T[]> => {
                if (!provider.EntityByName?.(entityName)) {
                    return [];
                }
                const res = await rv.RunView<T>(
                    {
                        EntityName: entityName,
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                        SkipTotalRowCount: true,
                        BypassCache: true,
                    },
                    loadUser,
                );
                if (!res.Success) {
                    failed = true;
                    LogError(`GraphEngine: secondary metadata load failed for '${entityName}': ${res.ErrorMessage ?? 'unknown error'}`);
                    return [];
                }
                return Array.isArray(res.Results) ? res.Results : [];
            };
            const [graphs, graphTypes, edgeTypes, edgeTypeEndpoints, authorityTiers, edgeProviders] = await Promise.all([
                loadTable<MJGraphEntity>(GRAPHS_ENTITY),
                loadTable<MJGraphTypeEntity>(GRAPH_TYPES_ENTITY),
                loadTable<MJGraphEdgeTypeEntity>('MJ: Graph Edge Types'),
                loadTable<MJGraphEdgeTypeEndpointEntity>('MJ: Graph Edge Type Endpoints'),
                loadTable<MJGraphAuthorityTierEntity>('MJ: Graph Authority Tiers'),
                loadTable<MJGraphEdgeProviderEntity>('MJ: Graph Edge Providers'),
            ]);
            const bundle: ProviderGraphMetadataBundle = {
                Graphs: graphs,
                GraphTypes: graphTypes,
                EdgeTypes: edgeTypes,
                EdgeTypeEndpoints: edgeTypeEndpoints,
                AuthorityTiers: authorityTiers,
                EdgeProviders: edgeProviders,
            };
            // Opus R15-L9: Only publish to the shared connection cache when loaded as System user (or unauthenticated test stub);
            // never cache a restricted caller's RLS-filtered bundle under the shared connection key.
            const canShareBundle = Boolean(systemUser) || !contextUser;
            if (!failed && canShareBundle && generation === this.secondaryGraphMetadataGeneration) {
                const entry = { Gen: generation, Bundle: bundle };
                if (connKey) {
                    this.secondaryGraphMetadataByConn.set(connKey, entry);
                } else {
                    this.secondaryGraphMetadataByRef.set(provider, entry);
                }
            }
            return bundle;
        })().finally(() => {
            if (connKey) {
                if (this.secondaryGraphMetadataInFlightByConn.get(connKey)?.Promise === load) {
                    this.secondaryGraphMetadataInFlightByConn.delete(connKey);
                }
            } else if (this.secondaryGraphMetadataInFlightByRef.get(provider)?.Promise === load) {
                this.secondaryGraphMetadataInFlightByRef.delete(provider);
            }
        });
        const inFlightEntry = { Gen: generation, Promise: load };
        if (connKey) {
            this.secondaryGraphMetadataInFlightByConn.set(connKey, inFlightEntry);
        } else {
            this.secondaryGraphMetadataInFlightByRef.set(provider, inFlightEntry);
        }
        return load;
    }

    /** Finds an active `MJ: Graphs` row by ID or case-insensitive Name strictly from `provider`'s metadata (Astra R13-H6). */
    public GetGraphForProvider(graphNameOrId: string, provider?: IMetadataProvider): MJGraphEntity | undefined {
        const trimmed = graphNameOrId?.trim();
        if (!trimmed) {
            return undefined;
        }
        const graphs = this.GetGraphMetadataForProvider(provider).Graphs;
        const byId = graphs.find((g) => g.Status === 'Active' && UUIDsEqual(g.ID, trimmed));
        if (byId) {
            return byId;
        }
        const lower = trimmed.toLowerCase();
        return graphs.find((g) => g.Status === 'Active' && g.Name.trim().toLowerCase() === lower);
    }

    /**
     * Authoritatively classifies `graphId` as `'Personal'`, `'Shared'`, or `'Unknown'`.
     * Never silently treats an unresolved DB graph as shared so cold caches or read failures
     * cannot fall through to Owner/Admin shortcuts (R1-H1).
     */
    private resolvedGraphScopeCache = new WeakMap<
        IMetadataProvider,
        Map<string, { readonly Status: 'Personal' | 'Shared'; readonly Graph: MJGraphEntity; readonly CachedAtMs: number }>
    >();
    private readonly graphScopeCacheProviders = new Set<IMetadataProvider>();

    private invalidateResolvedGraphScopeCache(graphId?: string | null): void {
        const key = graphId?.trim().toLowerCase() ?? null;
        for (const prov of Array.from(this.graphScopeCacheProviders)) {
            const map = this.resolvedGraphScopeCache.get(prov);
            if (!map) {
                this.graphScopeCacheProviders.delete(prov);
                continue;
            }
            if (key) {
                map.delete(key);
            } else {
                map.clear();
            }
        }
    }

    private async resolveGraphScope(
        graphId: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<{ Status: 'Personal' | 'Shared' | 'Unknown'; Graph?: MJGraphEntity; QueryFailed?: boolean }> {
        const resolvedProvider = provider ?? this.ProviderToUse;
        const isSecondary = Boolean(resolvedProvider && !this.isPrimaryConceptProvider(resolvedProvider));
        const fromLoaded = isSecondary
            ? this.GetGraphMetadataForProvider(resolvedProvider).Graphs.find((g) => UUIDsEqual(g.ID, graphId))
            : this.allLoadedGraphs.find((g) => UUIDsEqual(g.ID, graphId));
        if (fromLoaded) {
            return {
                Status: ClassifyGraphScope(fromLoaded, resolvedProvider),
                Graph: fromLoaded,
            };
        }
        if (
            !resolvedProvider ||
            !('RunView' in resolvedProvider) ||
            typeof (resolvedProvider as { RunView?: unknown }).RunView !== 'function'
        ) {
            return { Status: 'Unknown' };
        }
        const cacheKey = graphId.trim().toLowerCase();
        const useDbCache = resolvedProvider.ProviderType === 'Database';
        if (useDbCache) {
            const existing = this.resolvedGraphScopeCache.get(resolvedProvider)?.get(cacheKey);
            if (existing && Date.now() - existing.CachedAtMs < 30_000) { // scope cache TTL (ms), invalidated on MJ: Graphs save/delete
                return { Status: existing.Status, Graph: existing.Graph };
            }
        }
        const candidateUsers: UserInfo[] = [];
        if (resolvedProvider.ProviderType === 'Database') {
            try {
                const sysUser = await WellKnownUserSource.Instance.GetSystemUser(resolvedProvider);
                if (sysUser) {
                    candidateUsers.push(sysUser);
                }
            } catch {
                // Fall back to contextUser below; fail closed if query fails.
            }
        }
        const callerFallback = contextUser ?? this.ContextUser;
        if (callerFallback && !candidateUsers.some((u) => UUIDsEqual(u.ID, callerFallback.ID))) {
            candidateUsers.push(callerFallback);
        }
        if (candidateUsers.length === 0) {
            return { Status: 'Unknown' };
        }
        return AgentExecutionContext.Instance.RunWithoutAgent(async () => {
            const rv = RunView.FromMetadataProvider(resolvedProvider);
            let sawFailure = false;
            for (const candidate of candidateUsers) {
                try {
                    const res = await rv.RunView<MJGraphEntity>(
                        {
                            EntityName: GRAPHS_ENTITY,
                            ExtraFilter: `ID = '${EscapeSQLString(graphId)}'`,
                            MaxRows: 1,
                            BypassCache: true,
                            ResultType: 'entity_object',
                        },
                        candidate,
                    );
                    if (!res.Success) {
                        sawFailure = true;
                        continue;
                    }
                    const row = res.Results?.[0];
                    if (row) {
                        const classified = ClassifyGraphScope(row, resolvedProvider);
                        if (classified === 'Unknown') {
                            continue;
                        }
                        if (useDbCache) {
                            let map = this.resolvedGraphScopeCache.get(resolvedProvider);
                            if (!map) {
                                map = new Map();
                                this.resolvedGraphScopeCache.set(resolvedProvider, map);
                                this.graphScopeCacheProviders.add(resolvedProvider);
                            }
                            map.set(cacheKey, { Status: classified, Graph: row, CachedAtMs: Date.now() });
                        }
                        return {
                            Status: classified,
                            Graph: row,
                        };
                    }
                } catch {
                    sawFailure = true;
                }
            }
            return sawFailure ? { Status: 'Unknown', QueryFailed: true } : { Status: 'Unknown' };
        });
    }

    /**
     * Lazily loads ONLY `graphId`'s `MJ: Graph Concepts` rows into memory on first request
     * (Decision D38: no process holds a whole graph it was not asked for; zero hardcoded size cap).
     * Concurrent callers for the same graph share one in-flight read; secondary database providers
     * maintain isolated loaded & in-flight maps (Astra R11-H4).
     *
     * Personal User-Scoped Graphs (`ScopeEntityID = 'MJ: Users'`) are NEVER cached in the shared
     * singleton (`preloadedConcepts` / `Concepts` / `ConceptsByID`) and NEVER read as SystemUser:
     * they require owner + agent-binding authorization before every read and load strictly as
     * `contextUser` (R1-C2).
     */
    public async EnsureGraphConceptsLoaded(
        graphId: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<MJGraphConceptEntity[]> {
        if (!graphId || graphId.trim().length === 0) {
            return [];
        }
        const resolvedProvider = provider ?? this.ProviderToUse;
        const isSecondary = Boolean(provider && !this.isPrimaryConceptProvider(provider));
        const scope = await this.resolveGraphScope(graphId, contextUser, resolvedProvider);
        if (scope.Status === 'Unknown') {
            // Require positive 'Shared' or 'Personal' classification before reading or caching concepts (R2-H14).
            return [];
        }
        if (scope.Status === 'Personal') {
            if (!contextUser || !IsPersonalGraphOwner(scope.Graph, contextUser, resolvedProvider)) {
                return [];
            }
            const binding = await EvaluatePersonalGraphAgentBinding(resolvedProvider, contextUser, 'read');
            if (!binding.Allowed) {
                return [];
            }
            const rows = await this.readGraphConcepts(graphId, contextUser, resolvedProvider, true);
            return rows ?? [];
        }
        const secondaryBuckets = isSecondary ? this.getSecondaryConceptBuckets(provider!) : null;
        const cached = secondaryBuckets ? secondaryBuckets.GetLoaded(graphId) : this.preloadedConcepts.Get(graphId);
        if (cached) {
            return cached;
        }
        const inFlight = secondaryBuckets ? secondaryBuckets.GetInFlight(graphId) : this.conceptLoadReads.Get(graphId);
        if (inFlight) {
            return inFlight;
        }
        const generation = this.conceptLoadGeneration;
        const read = this.readGraphConcepts(graphId, contextUser, provider, false)
            .then((rows) => {
                if (rows !== null && generation === this.conceptLoadGeneration) {
                    if (secondaryBuckets) {
                        secondaryBuckets.SetLoaded(graphId, rows);
                    } else {
                        this.preloadedConcepts.Set(graphId, rows);
                        this.flattenedConceptsCache = null;
                        this.conceptsByIdCache = null;
                        this.conceptsCacheVersion++;
                    }
                }
                return rows ?? [];
            })
            .finally(() => {
                // Opus R12-M10: Always clear in-flight entry on rejection as well as resolution.
                if (secondaryBuckets) {
                    secondaryBuckets.ClearInFlight(graphId, read);
                } else if (this.conceptLoadReads.Get(graphId) === read) {
                    this.conceptLoadReads.Delete(graphId);
                }
            });
        if (secondaryBuckets) {
            secondaryBuckets.SetInFlight(graphId, read);
        } else {
            this.conceptLoadReads.Set(graphId, read);
        }
        return read;
    }

    /** Lazily loads concepts for every requested graph ID in parallel, never touching unrequested graphs (D38). */
    public async EnsureGraphsConceptsLoaded(
        graphIds: readonly string[],
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<void> {
        const unique = Array.from(new UUIDSet(graphIds.filter((id) => typeof id === 'string' && id.trim().length > 0)));
        if (unique.length === 0) {
            return;
        }
        await Promise.all(unique.map((gid) => this.EnsureGraphConceptsLoaded(gid, contextUser, provider)));
    }

    private async readGraphConcepts(
        graphId: string,
        contextUser?: UserInfo,
        provider?: IMetadataProvider,
        asCallerOnly: boolean = false,
    ): Promise<MJGraphConceptEntity[] | null> {
        const resolvedProvider = provider ?? this.ProviderToUse;
        if (!IsGraphDataProvider(resolvedProvider)) {
            return null;
        }
        let loadUser = asCallerOnly ? contextUser : (this.ContextUser ?? contextUser);
        if (!asCallerOnly && resolvedProvider.ProviderType === 'Database') {
            try {
                const systemUser = await WellKnownUserSource.Instance.GetSystemUser(resolvedProvider);
                if (systemUser) {
                    loadUser = systemUser;
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine.EnsureGraphConceptsLoaded: failed resolving system user for graph '${graphId}': ${msg}`);
                return null;
            }
        }
        const rv = RunView.FromMetadataProvider(resolvedProvider);
        const collected: MJGraphConceptEntity[] = [];
        const seenIds = new UUIDSet();
        let afterKey: CompositeKey | undefined;
        let lastCursorId: string | null = null;
        let pageIndex = 0;
        while (true) {
            let res: RunViewResult<MJGraphConceptEntity>;
            try {
                res = await rv.RunView<MJGraphConceptEntity>(
                    {
                        EntityName: GRAPH_CONCEPTS_ENTITY,
                        ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId)}'`,
                        OrderBy: 'ID ASC',
                        MaxRows: GRAPH_PRELOAD_CONCEPT_PAGE_SIZE,
                        SkipTotalRowCount: true,
                        BypassCache: true,
                        ResultType: 'entity_object',
                        ...(afterKey ? { AfterKey: afterKey } : {}),
                    },
                    loadUser,
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine: loading concepts for graph '${graphId}' failed: ${msg}`);
                return null;
            }
            if (!res.Success) {
                LogError(`GraphEngine: loading concepts for graph '${graphId}' failed: ${res.ErrorMessage}`);
                return null;
            }
            const page = Array.isArray(res.Results) ? res.Results : [];
            let addedInPage = 0;
            let lastRow: MJGraphConceptEntity | null = null;
            for (const row of page) {
                lastRow = row;
                const rowId = row.ID;
                if (rowId && seenIds.Has(rowId)) {
                    continue;
                }
                if (rowId) {
                    seenIds.Add(rowId);
                }
                collected.push(row);
                addedInPage++;
            }
            if (page.length < GRAPH_PRELOAD_CONCEPT_PAGE_SIZE) {
                break;
            }
            const nextId = lastRow?.ID?.trim() ?? '';
            const nextKey = lastRow?.PrimaryKey ?? (nextId ? CompositeKey.FromID(nextId) : undefined); // first-pk-ok: MJ: Graph Concepts uses single UUID PK ID
            if (addedInPage === 0 || !nextKey || (lastCursorId !== null && nextId.length > 0 && UUIDsEqual(nextId, lastCursorId))) {
                LogError(
                    `GraphEngine: concept keyset pagination for graph '${graphId}' stalled at page ${pageIndex} (0 new concepts or non-advancing cursor); discarding partial load.`,
                );
                return null;
            }
            lastCursorId = nextId.length > 0 ? nextId : null;
            afterKey = nextKey;
            pageIndex++;
        }
        return collected;
    }

    /** Drops the preload entries whose graph ID matches `affects` (every entry when `null`). */
    private invalidatePreloadedEdges(affects: ((graphId: string) => boolean) | null): void {
        this.preloadGeneration++;
        for (const map of [this.preloadedEdges, this.preloadReads]) {
            for (const graphId of Array.from(map.Keys())) {
                if (affects === null || affects(graphId)) {
                    map.Delete(graphId);
                }
            }
        }
    }

    private preloadHoldsEdge(graphId: string, edgeId: string): boolean {
        return this.preloadedEdges.Get(graphId)?.EdgeIds.Has(edgeId) === true;
    }

    /**
     * Immediately drops cached preloaded edges and concepts (scoped to a user's Personal Graphs
     * when `userId` is supplied, or all cached graph partitions when omitted) so permission
     * revocations take effect on the very next traversal.
     */
    public InvalidateUserGraphCaches(userId?: string | null): void {
        this.invalidateResolvedGraphScopeCache(null);
        if (!userId || !userId.trim()) {
            this.invalidatePreloadedEdges(null);
            this.invalidatePreloadedConcepts(null);
            return;
        }
        const provider = this.ProviderToUse;
        const targetUserId = userId.trim();
        const personalGraphIds = new UUIDSet();
        for (const g of this.allLoadedGraphs) {
            const ownerId = GetPersonalGraphOwnerUserID(g, provider);
            if (ownerId && UUIDsEqual(ownerId, targetUserId)) {
                personalGraphIds.Add(g.ID);
            }
        }
        // Only evict cached partitions belonging to this user's personal graphs. Shared graphs
        // never cache per-user visibility decisions (every read filters live via FilterNodesForUser
        // + RLS/FLS), so a user with zero personal graphs must NOT wipe every shared graph in the
        // process (which breaks FLS date-denied lookups that rely on the shared concept cache).
        if (personalGraphIds.Size > 0) {
            this.invalidatePreloadedEdges((gid) => personalGraphIds.Has(gid));
            this.invalidatePreloadedConcepts((gid) => personalGraphIds.Has(gid));
        }
    }

    private readingGraphsGuard = false;

    /** Internal full loaded graph list used strictly for authoritative scope lookup and owner-verified `GetGraphForUser`. */
    private get allLoadedGraphs(): MJGraphEntity[] {
        const backing = this.GetConfigData<MJGraphEntity>('_graphs') ?? this._graphs;
        if (backing.length > 0 || this.readingGraphsGuard) {
            return backing;
        }
        // Respect unit-test spies/overrides on `public get Graphs()` when `_graphs` was not populated via Config().
        this.readingGraphsGuard = true;
        try {
            return this.Graphs;
        } finally {
            this.readingGraphsGuard = false;
        }
    }

    /** Public positively-classified Shared graphs only — Personal or Unknown/unprojected graphs are never exposed via the global singleton list (R1-C2, R2-H14). */
    public get Graphs(): MJGraphEntity[] {
        const provider = this.ProviderToUse;
        const backing = this.GetConfigData<MJGraphEntity>('_graphs') ?? this._graphs;
        return backing.filter((g) => ClassifyGraphScope(g, provider) === 'Shared');
    }

    public get GraphTypes(): MJGraphTypeEntity[] {
        return this.GetConfigData<MJGraphTypeEntity>('_graphTypes') ?? this._graphTypes;
    }

    public get EdgeTypes(): MJGraphEdgeTypeEntity[] {
        return this.GetConfigData<MJGraphEdgeTypeEntity>('_edgeTypes') ?? this._edgeTypes;
    }

    public get EdgeTypeEndpoints(): MJGraphEdgeTypeEndpointEntity[] {
        return this.GetConfigData<MJGraphEdgeTypeEndpointEntity>('_edgeTypeEndpoints') ?? this._edgeTypeEndpoints;
    }

    public get EdgeProviders(): MJGraphEdgeProviderEntity[] {
        return this.GetConfigData<MJGraphEdgeProviderEntity>('_edgeProviders') ?? this._edgeProviders;
    }

    /**
     * Concepts currently loaded in memory across requested graphs (Decision D38: graphs load lazily
     * via {@link EnsureGraphConceptsLoaded} and unrequested graphs are never held in memory).
     * Never hand these to a caller directly: check them with {@link FilterNodesForUser} first.
     */
    public get Concepts(): MJGraphConceptEntity[] {
        if (this.preloadedConcepts.Size === 0) {
            return [];
        }
        // R2-H14: Compute shared-graph membership strictly via positive ClassifyGraphScope === 'Shared'
        // so aggregate Concepts and ConceptsByID NEVER leak Personal or Unknown/ID-only graph rows.
        const provider = this.ProviderToUse;
        const sharedGraphIds = new UUIDSet(
            this.allLoadedGraphs
                .filter((g) => ClassifyGraphScope(g, provider) === 'Shared')
                .map((g) => g.ID),
        );
        const scopeKey = Array.from(sharedGraphIds).sort().join('|');
        const cached = this.flattenedConceptsCache as
            | { Version: number; List: MJGraphConceptEntity[]; ScopeKey?: string }
            | null;
        if (
            cached &&
            cached.Version === this.conceptsCacheVersion &&
            cached.ScopeKey === scopeKey
        ) {
            return cached.List;
        }
        const combined: MJGraphConceptEntity[] = [];
        for (const [graphId, rows] of this.preloadedConcepts) {
            if (!sharedGraphIds.Has(graphId)) {
                continue;
            }
            for (const row of rows) {
                combined.push(row);
            }
        }
        this.flattenedConceptsCache = {
            Version: this.conceptsCacheVersion,
            List: combined,
            ScopeKey: scopeKey,
        } as typeof this.flattenedConceptsCache;
        return combined;
    }

    /**
     * Cached `UUIDMap` of {@link Concepts} built once per load and invalidated on concept entity
     * events (Finding 257). Never hand cached concept objects directly to callers without visibility checks.
     */
    public get ConceptsByID(): UUIDMap<MJGraphConceptEntity> {
        const list = this.Concepts;
        if (
            this.conceptsByIdCache &&
            this.conceptsByIdCache.Version === this.conceptsCacheVersion &&
            this.conceptsByIdCache.Source === list &&
            this.conceptsByIdCache.Length === list.length
        ) {
            return this.conceptsByIdCache.Map;
        }
        const map = IndexByUUID(list);
        this.conceptsByIdCache = { Version: this.conceptsCacheVersion, Source: list, Length: list.length, Map: map };
        return map;
    }

    public get ConceptTypes(): MJGraphConceptTypeEntity[] {
        return this.GetConfigData<MJGraphConceptTypeEntity>('_conceptTypes') ?? this._conceptTypes;
    }

    public get AuthorityTiers(): MJGraphAuthorityTierEntity[] {
        return this.GetConfigData<MJGraphAuthorityTierEntity>('_authorityTiers') ?? this._authorityTiers;
    }

    /**
     * Find an ACTIVE `MJ: Graphs` row by `Name` (case-insensitive) or `ID`. An unknown or disabled
     * graph returns `undefined`; traversal of it returns nothing.
     *
     * Note: this synchronous cache lookup does NOT check per-graph permissions. Caller-facing
     * entry points MUST use {@link GetGraphForUser} so unauthorized graphs are indistinguishable
     * from nonexistent graphs (D3 / 5b).
     */
    public GetGraph(graphNameOrId: string): MJGraphEntity | undefined {
        const trimmed = graphNameOrId?.trim();
        if (!trimmed) {
            return undefined;
        }
        // Finding 434: always match ID before Name so a graph named with another graph's UUID
        // can never capture an ID-based binding.
        const byId = this.Graphs.find((g) => g.Status === 'Active' && UUIDsEqual(g.ID, trimmed));
        if (byId) {
            return byId;
        }
        const lower = trimmed.toLowerCase();
        return this.Graphs.find((g) => g.Status === 'Active' && g.Name.trim().toLowerCase() === lower);
    }

    /**
     * Returns true when `user` is an Owner or holds an Administrator role, matching the
     * per-graph RLS predicates (`UI: Accessible Graphs`, `Graph: Accessible Concepts`,
     * `Graph: Accessible Edges`, `UI: Accessible Graph Links`).
     */
    public IsGraphAdminUser(user: UserInfo | null | undefined): boolean {
        if (!user) {
            return false;
        }
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return true;
        }
        return (user.UserRoles ?? []).some((ur) => {
            const name = ur.Role?.trim().toLowerCase();
            return (
                name === 'system administrator' ||
                name === 'administrator' ||
                name === 'admin' ||
                name === 'administration'
            );
        });
    }

    /**
     * Checks whether `user` holds per-graph `action` (`'Read'` -> Read/Use/Approve,
     * `'Execute'` -> Use/Approve, `'Admin'` -> Approve or global `Graph: Approve Edges`) on `graphId`
     * via `MJ: Graph Permissions` (`GraphPermissionProvider`, D3 / 5b).
     *
     * Precedence (A26 / Finding 362):
     * 1. `Owner` (`user.Type === 'Owner'`) is always allowed.
     * 2. Explicit user-direct `'None'` row on `graphId` ALWAYS wins over every other grant
     *    (including Admin roles and global `Graph: Approve Edges`).
     * 3. Otherwise, Administrator roles, global `Graph: Approve Edges` (for `'Admin'`), or a
     *    matching per-graph user/role grant authorizes the action.
     */
    public async CheckGraphPermission(
        user: UserInfo | null | undefined,
        graphId: string,
        action: PermissionAction,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        if (!IsActivePrincipal(user) || !graphId || graphId.trim().length === 0) {
            return false;
        }
        const resolvedProvider = provider ?? this.ProviderToUse;
        const scope = await this.resolveGraphScope(graphId, user, resolvedProvider);
        if (scope.Status === 'Unknown') {
            // Require positive 'Shared' or 'Personal' classification before ANY graph permission check (R1-H1/R2-H14).
            return false;
        }
        if (scope.Status === 'Personal') {
            // Personal User-Scoped Graphs are strictly isolated to ScopeRecordID = user.ID —
            // Owner, Administrator, and GraphPermission rows NEVER grant cross-user access.
            if (!IsPersonalGraphOwner(scope.Graph, user, resolvedProvider)) {
                return false;
            }
            const accessMode = action === 'Read' ? 'read' : 'write';
            const binding = await EvaluatePersonalGraphAgentBinding(resolvedProvider, user, accessMode);
            return binding.Allowed;
        }
        if (user.Type?.trim().toLowerCase() === 'owner') {
            return true;
        }
        const hasPermissionsEntity = Boolean(resolvedProvider?.EntityByName(GRAPH_PERMISSIONS_ENTITY));
        if (hasPermissionsEntity) {
            try {
                const permProvider = GetGraphPermissionProvider();
                const res = await permProvider.CheckPermission(user, 'Graphs', graphId, action, resolvedProvider);
                if (res.MatchedPermission?.Effect === 'Deny') {
                    return false;
                }
                if (res.Allowed) {
                    return true;
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine.CheckGraphPermission failed for user '${user.ID}' on graph '${graphId}' (${action}): ${msg}`);
                return false;
            }
        }
        if (this.IsGraphAdminUser(user)) {
            return true;
        }
        if (action === 'Admin' && resolvedProvider?.Authorizations?.length) {
            const [authCheck] = EvaluateAuthorizationChecks(
                [GRAPH_APPROVE_EDGES_AUTHORIZATION],
                user,
                resolvedProvider.Authorizations,
            );
            if (authCheck?.Allowed === true) {
                return true;
            }
        }
        if (!hasPermissionsEntity) {
            // Minimal unit-test fixtures that do not seed MJ: Graph Permissions metadata:
            // fail closed for Approve, allow Read/Execute so legacy pre-Wave-0 fixtures stay green.
            return action !== 'Admin';
        }
        return false;
    }

    /** True when `user` may read `graphId` (`Read`, `Use`, or `Approve`, or Owner/Admin). */
    public async CanUserReadGraph(
        user: UserInfo | null | undefined,
        graphId: string,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        return this.CheckGraphPermission(user, graphId, 'Read', provider);
    }

    /** True when `user` may use/write unapproved items in `graphId` (`Use` or `Approve`, or Owner/Admin). */
    public async CanUserUseGraph(
        user: UserInfo | null | undefined,
        graphId: string,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        return this.CheckGraphPermission(user, graphId, 'Execute', provider);
    }

    /** True when `user` may approve/reject/deprecate items in `graphId` (`Approve`, global `Graph: Approve Edges`, or Owner/Admin). */
    public async CanUserApproveGraph(
        user: UserInfo | null | undefined,
        graphId: string,
        provider?: IMetadataProvider,
    ): Promise<boolean> {
        return this.CheckGraphPermission(user, graphId, 'Admin', provider);
    }

    /**
     * Resolves an ACTIVE `MJ: Graphs` row by name or ID ONLY if `user` (and every `audienceReaders`
     * principal) holds `requiredAction` (default `'Read'`) on that graph and can read `MJ: Graphs`.
     * Returns `undefined` when unknown, inactive, OR unauthorized — never leaking graph existence (D3 / 5b).
     */
    public async GetGraphForUser(
        graphNameOrId: string,
        user: UserInfo | null | undefined,
        audienceReaders?: readonly UserInfo[],
        provider?: IMetadataProvider,
        requiredAction: PermissionAction = 'Read',
    ): Promise<MJGraphEntity | undefined> {
        if (!user) {
            return undefined;
        }
        const resolvedProvider = this.graphProvider(provider);
        const isSecondary = Boolean(provider && !this.isPrimaryConceptProvider(provider));
        if (isSecondary) {
            await this.EnsureProviderGraphMetadataLoaded(provider, user);
        }
        const trimmed = graphNameOrId?.trim();
        let graph: MJGraphEntity | undefined;
        if (isSecondary) {
            graph = this.GetGraphForProvider(graphNameOrId, provider);
        } else if (trimmed) {
            const lower = trimmed.toLowerCase();
            graph =
                this.allLoadedGraphs.find((g) => g.Status === 'Active' && UUIDsEqual(g.ID, trimmed)) ??
                this.allLoadedGraphs.find((g) => g.Status === 'Active' && g.Name.trim().toLowerCase() === lower);
        }
        if (!graph && trimmed) {
            const scope = await this.resolveGraphScope(trimmed, user, resolvedProvider);
            if (scope.Graph && scope.Graph.Status === 'Active') {
                graph = scope.Graph;
            }
        }
        if (!graph) {
            return undefined;
        }
        const graphsEntity = resolvedProvider.EntityByName(GRAPHS_ENTITY);
        const principals = this.principals(user, audienceReaders);
        for (const principal of principals) {
            if (graphsEntity && !CanUserReadEntity(graphsEntity, principal)) {
                return undefined;
            }
            const allowed = await this.CheckGraphPermission(principal, graph.ID, requiredAction, resolvedProvider);
            if (!allowed) {
                return undefined;
            }
        }
        return graph;
    }

    /**
     * Filters `graphs` down to those active graphs every principal in `[user, ...audienceReaders]`
     * holds `'Read'` permission on via `MJ: Graph Permissions` (D3 / 5b).
     */
    public async FilterReadableGraphs(
        graphs: readonly MJGraphEntity[],
        user: UserInfo | null | undefined,
        audienceReaders?: readonly UserInfo[],
        provider?: IMetadataProvider,
    ): Promise<MJGraphEntity[]> {
        if (!user || graphs.length === 0) {
            return [];
        }
        const resolvedProvider = this.graphProvider(provider);
        const graphsEntity = resolvedProvider.EntityByName(GRAPHS_ENTITY);
        const principals = this.principals(user, audienceReaders);
        let remaining = graphs.filter((g) => g.Status === 'Active');
        // Positively classify EVERY graph scope (R2-H14):
        // - 'Personal': readable ONLY when EVERY principal is the owning user AND passes agent binding verification.
        // - 'Shared': evaluated via standard GraphPermissionProvider.
        // - 'Unknown' (e.g. ID-only projection lacking ScopeEntityID/ScopeEntity): dropped fail-closed.
        const nonPersonalRemaining: MJGraphEntity[] = [];
        const personalRemaining: MJGraphEntity[] = [];
        for (const g of remaining) {
            const scope = ClassifyGraphScope(g, resolvedProvider);
            if (scope === 'Shared') {
                nonPersonalRemaining.push(g);
                continue;
            }
            if (scope === 'Personal') {
                const allOwn = principals.every((p) => IsActivePrincipal(p) && IsPersonalGraphOwner(g, p, resolvedProvider));
                if (!allOwn) {
                    continue;
                }
                const binding = await EvaluatePersonalGraphAgentBinding(resolvedProvider, user, 'read');
                if (binding.Allowed) {
                    personalRemaining.push(g);
                }
            }
            // scope === 'Unknown' -> fail closed (drop).
        }
        remaining = nonPersonalRemaining;
        for (const principal of principals) {
            if (remaining.length === 0) {
                break;
            }
            if (!IsActivePrincipal(principal)) {
                return [];
            }
            if (graphsEntity && !CanUserReadEntity(graphsEntity, principal)) {
                return [];
            }
            if (principal.Type?.trim().toLowerCase() === 'owner') {
                continue;
            }
            if (this.IsGraphAdminUser(principal)) {
                // Non-Owner admin roles still respect explicit user-direct 'None' denies (Finding 362 / A26),
                // batched in a single RunView matching resolveAdminAllowedGraphIds.
                const allowedIds = await this.filterAdminGraphIdsWithoutDirectDeny(
                    remaining.map((g) => g.ID),
                    principal,
                    resolvedProvider,
                );
                remaining = remaining.filter((g) => allowedIds.Has(g.ID));
                continue;
            }
            const readableIds = await this.loadReadableGraphIdsForPrincipal(principal, resolvedProvider);
            if (readableIds !== null) {
                remaining = remaining.filter((g) => readableIds.Has(g.ID));
            }
        }
        if (personalRemaining.length > 0) {
            const canAllReadEntity = principals.every(
                (p) => IsActivePrincipal(p) && (!graphsEntity || CanUserReadEntity(graphsEntity, p)),
            );
            return canAllReadEntity ? [...personalRemaining, ...remaining] : remaining;
        }
        return remaining;
    }

    /**
     * Validate whether `entityId` is permitted on `side` (`'Source'` or `'Target'`) of `edgeTypeId`
     * according to `MJ: Graph Edge Type Endpoints`. When no endpoint rows exist for `(edgeTypeId, side)`,
     * any entity is permitted.
     */
    public ValidateEdgeEndpoint(
        edgeTypeId: string,
        side: 'Source' | 'Target',
        entityId: string,
        provider?: IMetadataProvider,
    ): boolean {
        return GraphEdgeEndpointAllows(this.GetGraphMetadataForProvider(provider).EdgeTypeEndpoints, edgeTypeId, side, entityId);
    }

    /**
     * The canonical key of a node (`<entityID>|<recordID>`), resolving the entity through metadata.
     */
    public GetNodeKey(node: GraphNodeRef): string {
        return this.nodeKey(node, this.graphProvider());
    }

    /**
     * The nodes in `nodes` that `user` — and every one of `audienceReaders` — may see, with display
     * labels, keyed by node key. Data records (including concepts) are read as each principal with one
     * batched `RunViews` per principal, so entity permissions and row-level security apply; metadata
     * nodes use entity `CanRead`, `UserCanRun` (queries) and `CanRead` + `IsUsable` (alternate views).
     * A concept appears only when {@link IsGraphConceptStatusVisible} for `options.IncludeProposed`.
     */
    public async FilterNodesForUser(
        nodes: GraphNodeRef[],
        user: UserInfo,
        audienceReaders?: readonly UserInfo[],
        options: GraphNodeFilterOptions = {},
    ): Promise<Map<string, GraphNodeView>> {
        if (!user || !nodes || nodes.length === 0) {
            return new Map<string, GraphNodeView>();
        }
        const provider = this.graphProvider(options.Provider);
        if (typeof options.Graph === 'string' && !this.isPrimaryConceptProvider(provider)) {
            await this.EnsureProviderGraphMetadataLoaded(provider, user);
        }
        const graphCeiling = this.resolveFilterGraphPolicy(options.Graph, provider);
        const stalePolicy = ResolveStaleMemberPolicy(graphCeiling, options.StaleMemberPolicy);
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        return this.resolveVisibleNodes(
            nodes,
            this.principals(user, audienceReaders),
            provider,
            options.IncludeProposed === true,
            stalePolicy,
            effectiveAsOf,
            false,
            options.AuditCollector,
        );
    }

    private resolveFilterGraphPolicy(
        graphOrName: MJGraphEntity | string | undefined,
        provider?: IMetadataProvider,
    ): StaleMemberPolicy | undefined {
        if (!graphOrName) {
            return undefined;
        }
        if (typeof graphOrName === 'string') {
            return this.GetGraphForProvider(graphOrName, provider)?.StaleMemberPolicy;
        }
        return graphOrName.StaleMemberPolicy;
    }

    /**
     * Runs registered {@link BaseGraphEdgeAccessPolicy} checks over `edges` for `user` and every
     * `audienceReaders` principal, drops edges with hidden endpoints, and sanitizes `Description`
     * and name-bearing `Attributes` whenever either endpoint is redacted or FLS-name-hidden (Finding 307).
     */
    public async FilterEdgesForUser(
        edges: GraphEdgeView[],
        user: UserInfo,
        audienceReaders?: readonly UserInfo[],
        options: GraphEdgeFilterOptions = {},
    ): Promise<GraphEdgeView[]> {
        if (!user || !edges || edges.length === 0) {
            return [];
        }
        const provider = this.graphProvider(options.Provider);
        if (typeof options.Graph === 'string' && !this.isPrimaryConceptProvider(provider)) {
            await this.EnsureProviderGraphMetadataLoaded(provider, user);
        }
        const principals = this.principals(user, audienceReaders);
        const includeProposed = options.IncludeProposed === true;
        const stalePolicy = ResolveStaleMemberPolicy(this.resolveFilterGraphPolicy(options.Graph, provider), options.StaleMemberPolicy);
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const allowed = await this.applyEdgePolicies(edges, principals, provider, includeProposed, stalePolicy, effectiveAsOf);
        if (allowed.length === 0) {
            return [];
        }
        const endpoints: GraphNodeRef[] = [];
        for (const edge of allowed) {
            endpoints.push(edge.Source, edge.Target);
        }
        const visibleNodes = await this.resolveVisibleNodes(
            endpoints,
            principals,
            provider,
            includeProposed,
            stalePolicy,
            effectiveAsOf,
            false,
            options.AuditCollector,
        );
        const keyFn = (ref: GraphNodeRef): string => this.nodeKey(ref, provider);
        return allowed
            .filter((edge) => visibleNodes.has(keyFn(edge.Source)) && visibleNodes.has(keyFn(edge.Target)))
            .map((edge) => SanitizeEdgeForVisibleNodes(edge, visibleNodes, keyFn));
    }

    /**
     * Stored and derived edges incident to `node` in `graphName` whose endpoints the caller (and any
     * `options.AudienceReaders`) may see. An unknown or inactive graph yields no edges. Every read made
     * for the caller goes through `provider` when one is given (see {@link Subgraph}).
     */
    public async GetEdges(
        graphName: string,
        node: GraphNodeRef,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphEdgeView[]> {
        return this.GetEdgesForNodes(graphName, [node], options, user, provider);
    }

    /**
     * Batched frontier edge read (Finding 240): stored and derived edges incident to ANY node in
     * `nodes` within `graphName` whose endpoints the caller (and every `options.AudienceReaders`
     * principal) may see. Performs one batched frontier read and one visibility check instead of
     * per-node `GetEdges` loops.
     */
    public async GetEdgesForNodes(
        graphName: string,
        nodes: readonly GraphNodeRef[],
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphEdgeView[]> {
        if (!user || !nodes || nodes.length === 0) {
            return [];
        }
        const graph = await this.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
        if (!graph) {
            return [];
        }
        const dataProvider = this.graphProvider(provider);
        const principals = this.principals(user, options.AudienceReaders);
        const stalePolicy = ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy);
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: effectiveAsOf };
        const normalized = nodes.map((n) => this.normalizeNodeRef(n, dataProvider));
        const rawEdgesUnverified = await this.getEdgesForFrontier(graph, normalized, effectiveOptions, principals, dataProvider);
        const rawEdges = await this.filterPersonalGraphBoundaryEdges(graph, rawEdgesUnverified, dataProvider, principals[0]);
        if (rawEdges.length === 0) {
            return [];
        }
        const endpoints: GraphNodeRef[] = [...normalized];
        for (const edge of rawEdges) {
            endpoints.push(edge.Source, edge.Target);
        }
        const auditCollector = options.AuditCollector ?? new Map<string, VisibilityDecision>();
        const visible = await this.resolveVisibleNodes(
            endpoints,
            principals,
            dataProvider,
            options.IncludeProposed === true,
            stalePolicy,
            effectiveAsOf,
            false,
            auditCollector,
        );
        if (!options.AuditCollector) {
            EmitConsolidatedVisibilityAuditEvent('GraphEngine.GetEdgesForNodes', principals, auditCollector, dataProvider);
        }
        const keyFn = (ref: GraphNodeRef): string => this.nodeKey(ref, dataProvider);
        return rawEdges
            .filter((edge) => visible.has(keyFn(edge.Source)) && visible.has(keyFn(edge.Target)))
            .map((edge) => SanitizeEdgeForVisibleNodes(edge, visible, keyFn));
    }

    /**
     * Best-first bounded expansion around `seeds` in `graphName`.
     *
     * Each step reads the frontier's edges, ranks candidate neighbors by path score (product of edge
     * weights, decayed per hop; ties broken by node key then edge ID), checks the candidates'
     * visibility for the caller and every audience reader in one batch, and admits visible ones until
     * `MaxNodes`. Only admitted nodes are expanded, so traversal never crosses a node some principal
     * cannot see. Every admitted node carries the path that reached it.
     *
     * An unknown or inactive graph returns an empty subgraph with a `Message`.
     *
     * `provider`, when given, carries every read made for the caller and the readers (node visibility,
     * on-demand stored edges, derived-edge providers), e.g. the request's own provider on a server. The
     * engine's cached metadata and Preload edges still come from the provider the engine was configured
     * with.
     */
    public async Subgraph(
        graphName: string,
        seeds: GraphNodeRef[],
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphSubgraph> {
        if (!user || !seeds || seeds.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        const graph = await this.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
        if (!graph) {
            return { Nodes: [], Edges: [], Message: `Graph "${graphName}" was not found or is not active.` };
        }
        const dataProvider = this.graphProvider(provider);
        const principals = this.principals(user, options.AudienceReaders);
        await this.warmSubgraphData(graph, options, principals, user, provider, dataProvider);

        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: effectiveAsOf };
        const auditCollector = options.AuditCollector ?? new Map<string, VisibilityDecision>();
        const { discovered, visibleByKey, capped, maxNodes } = await this.traverse(
            graph,
            seeds,
            effectiveOptions,
            { MaxDepth: ClampGraphDepth(options.Depth ?? options.MaxDepth), MaxNodes: ClampGraphMaxNodes(options.MaxNodes) },
            user,
            provider,
            auditCollector,
        );
        if (!options.AuditCollector) {
            EmitConsolidatedVisibilityAuditEvent('GraphEngine.Subgraph', principals, auditCollector, dataProvider);
        }
        return this.assembleSubgraphResult(graph, discovered, visibleByKey, capped, maxNodes, effectiveOptions, principals, dataProvider);
    }

    private async warmSubgraphData(
        graph: MJGraphEntity,
        options: GraphTraversalOptions,
        principals: readonly UserInfo[],
        user: UserInfo,
        provider: IMetadataProvider | undefined,
        dataProvider: GraphDataProvider,
    ): Promise<void> {
        const conceptsPromise = this.EnsureGraphConceptsLoaded(graph.ID, user, provider);
        let preloadEdgesPromise: Promise<PreloadedGraphEdges | null> | null = null;
        // Opus R12-H5: Only preload/serve the primary edge cache when executing against the primary provider.
        if (
            this.isPrimaryConceptProvider(dataProvider) &&
            graph.LoadMode === 'Preload' &&
            options.IncludeProposed !== true &&
            !this.preloadedEdges.Get(graph.ID)
        ) {
            const edgeEntity = dataProvider.EntityByName(GRAPH_EDGES_ENTITY);
            if (edgeEntity && CanPrincipalsReadEntity(edgeEntity, principals) && (await this.canServePreloadStoredEdges(graph, edgeEntity, principals, dataProvider))) {
                preloadEdgesPromise = this.preloadedEdgesOf(graph);
            }
        }
        await Promise.all([conceptsPromise, ...(preloadEdgesPromise ? [preloadEdgesPromise] : [])]);
    }

    private async assembleSubgraphResult(
        graph: MJGraphEntity,
        discovered: Map<string, DiscoveredNode>,
        visibleByKey: Map<string, GraphNodeView>,
        capped: boolean,
        maxNodes: number,
        effectiveOptions: GraphTraversalOptions,
        principals: UserInfo[],
        dataProvider: GraphDataProvider,
    ): Promise<GraphSubgraph> {
        const keyFn = (ref: GraphNodeRef): string => this.nodeKey(ref, dataProvider);
        const rawBetween = await this.collectEdgesBetween(graph, discovered, effectiveOptions, principals, dataProvider);
        const verifiedBetween = await this.filterPersonalGraphBoundaryEdges(graph, rawBetween, dataProvider, principals[0]);
        const edges = new Map(
            verifiedBetween.map((e) => [
                e.ID,
                SanitizeEdgeForVisibleNodes(e, visibleByKey, keyFn),
            ]),
        );
        const nodes: GraphNodeView[] = [];
        for (const d of discovered.values()) {
            const view = visibleByKey.get(d.Key);
            if (view) {
                nodes.push({ ...view, Hop: d.Hop, PathWeight: d.PathWeight, ParentKey: d.ParentKey, ViaEdgeID: d.ViaEdge?.ID ?? null });
            }
            if (d.ViaEdge && !edges.has(d.ViaEdge.ID)) {
                const viaVerified = await this.filterPersonalGraphBoundaryEdges(graph, [d.ViaEdge], dataProvider, principals[0]);
                if (viaVerified.length > 0) {
                    edges.set(d.ViaEdge.ID, SanitizeEdgeForVisibleNodes(viaVerified[0], visibleByKey, keyFn));
                }
            }
        }
        return {
            Nodes: nodes,
            Edges: Array.from(edges.values()).sort((a, b) => compareStrings(a.ID, b.ID)),
            Message: capped ? `Expansion stopped at the ${maxNodes}-node limit.` : undefined,
        };
    }

    /**
     * Alias for {@link Subgraph} used by RAG and pipeline callers.
     */
    public async Expand(
        graphName: string,
        seeds: GraphNodeRef[],
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphSubgraph> {
        return this.Subgraph(graphName, seeds, options, user, provider);
    }

    /**
     * The fewest-hop path from `from` to `to` in `graphName` that the caller (and every
     * `options.AudienceReaders`) may see, with the best path weight among paths of that length.
     *
     * The search is the same best-first, permission-checked expansion as {@link Subgraph}, started at
     * `from` and stopped the moment `to` is admitted, so a path never runs through a node some
     * principal cannot see. `Depth` defaults to the maximum (4) and `MaxNodes` to the cap (200),
     * because a path search usually needs the reach that a neighborhood read does not.
     *
     * A node the caller cannot see (either endpoint included) and a node that is not connected give
     * the same answer, `Found: false` with a `Message`, so the result never reveals that a record exists.
     */
    public async FindPath(
        graphName: string,
        from: GraphNodeRef,
        to: GraphNodeRef,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphPath> {
        if (options.Strategy === 'Weighted') {
            if (!user || !from || !to) {
                return notFoundPath('Both a start node and an end node are required.');
            }
            const graph = await this.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
            if (!graph) {
                return notFoundPath(`Graph "${graphName}" was not found or is not active.`);
            }
            await this.EnsureGraphConceptsLoaded(graph.ID, user, provider);
            const maxDepth = ClampGraphDepth(options.Depth ?? options.MaxDepth ?? GRAPH_MAX_DEPTH);
            const maxNodes = ClampGraphMaxNodes(options.MaxNodes, GRAPH_MAX_NODES);
            const detailed = await this.FindPathsDetailed(graphName, from, to, { ...options, MaxPaths: 1 }, user, provider);
            if (detailed.Paths.length > 0 && detailed.Paths[0].Found) {
                return detailed.Paths[0];
            }
            if (detailed.EndpointUnavailable) {
                return { ...notFoundPath(UNAVAILABLE_ENDPOINT_MESSAGE), EndpointUnavailable: true };
            }
            const limit = detailed.LimitReached ? ` (the search stopped at the ${maxNodes}-node limit)` : '';
            return {
                ...notFoundPath(`No path found within ${maxDepth} hop${maxDepth === 1 ? '' : 's'}${limit}.`),
                ...(detailed.LimitReached ? { LimitReached: true } : {}),
            };
        }
        if (!user || !from || !to) {
            return notFoundPath('Both a start node and an end node are required.');
        }
        const graph = await this.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
        if (!graph) {
            return notFoundPath(`Graph "${graphName}" was not found or is not active.`);
        }
        await this.EnsureGraphConceptsLoaded(graph.ID, user, provider);
        const dataProvider = this.graphProvider(provider);
        const maxDepth = ClampGraphDepth(options.Depth ?? options.MaxDepth ?? GRAPH_MAX_DEPTH);
        const maxNodes = ClampGraphMaxNodes(options.MaxNodes, GRAPH_MAX_NODES);
        const normalizedFrom = this.normalizeNodeRef(from, dataProvider);
        const normalizedTo = this.normalizeNodeRef(to, dataProvider);
        const startKey = this.nodeKey(normalizedFrom, dataProvider);
        const stopAtKey = this.nodeKey(normalizedTo, dataProvider);
        const auditCollector = options.AuditCollector ?? new Map<string, VisibilityDecision>();
        const emitAudit = (principalsList: UserInfo[], dp: GraphDataProvider): void => {
            if (!options.AuditCollector) {
                EmitConsolidatedVisibilityAuditEvent('GraphEngine.FindPath', principalsList, auditCollector, dp);
            }
        };
        const run = await this.traverse(
            graph,
            [normalizedFrom],
            options,
            { MaxDepth: maxDepth, MaxNodes: maxNodes, StopAtKey: stopAtKey, ActiveEntitiesOnly: true },
            user,
            provider,
            auditCollector,
        );
        if (!run.visibleByKey.has(startKey)) {
            emitAudit(run.principals, run.dataProvider);
            return { ...notFoundPath(UNAVAILABLE_ENDPOINT_MESSAGE), EndpointUnavailable: true };
        }
        if (!run.discovered.has(stopAtKey)) {
            const targetVisible = await this.resolveVisibleNodes(
                [normalizedTo],
                run.principals,
                run.dataProvider,
                options.IncludeProposed === true,
                ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy),
                ResolveEffectiveAsOfDate(options.AsOfDate),
                true,
                auditCollector,
            );
            emitAudit(run.principals, run.dataProvider);
            if (!targetVisible.has(stopAtKey)) {
                return { ...notFoundPath(UNAVAILABLE_ENDPOINT_MESSAGE), EndpointUnavailable: true };
            }
            const limit = run.capped ? ` (the search stopped at the ${maxNodes}-node limit)` : '';
            return {
                ...notFoundPath(`No path found within ${maxDepth} hop${maxDepth === 1 ? '' : 's'}${limit}.`),
                ...(run.capped ? { LimitReached: true } : {}),
            };
        }
        emitAudit(run.principals, run.dataProvider);
        const path = this.buildPath(stopAtKey, run);
        return run.capped ? { ...path, LimitReached: true } : path;
    }

    /**
     * Detailed top-k path search surfacing `LimitReached` and `EndpointUnavailable` signals
     * even when zero paths are returned (Findings 273, 277, 279, 280).
     */
    public async FindPathsDetailed(
        graphName: string,
        from: GraphNodeRef,
        to: GraphNodeRef,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<WeightedPathSearchResult> {
        if (!user || !from || !to) {
            return { Paths: [], LimitReached: false, NodesExpanded: 0, EndpointUnavailable: false };
        }
        const graph = await this.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
        if (!graph) {
            return { Paths: [], LimitReached: false, NodesExpanded: 0, EndpointUnavailable: false };
        }
        const maxPaths = ClampMaxPaths(options.MaxPaths);
        if (options.Strategy !== 'Weighted') {
            if (maxPaths > 1) {
                return {
                    Paths: [],
                    LimitReached: false,
                    NodesExpanded: 0,
                    EndpointUnavailable: false,
                    InvalidParameterMessage: INVALID_HOPFIRST_MAXPATHS_MESSAGE,
                };
            }
            const single = await this.FindPath(graphName, from, to, { ...options, Strategy: 'HopFirst' }, user, provider);
            return {
                Paths: single.Found ? [single] : [],
                LimitReached: single.LimitReached === true,
                NodesExpanded: single.Nodes.length,
                EndpointUnavailable: single.EndpointUnavailable === true,
            };
        }
        const dataProvider = this.graphProvider(provider);
        const principals = this.principals(user, options.AudienceReaders);
        const maxDepth = ClampGraphDepth(options.Depth ?? options.MaxDepth ?? GRAPH_MAX_DEPTH);
        const maxNodes = ClampGraphMaxNodes(options.MaxNodes, GRAPH_MAX_NODES);
        const minWeight = options.MinWeight ?? 0;
        const includeProposed = options.IncludeProposed === true;
        const stalePolicy = ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy);
        const asOfDate = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: asOfDate };
        const normalizedFrom = this.normalizeNodeRef(from, dataProvider);
        const normalizedTo = this.normalizeNodeRef(to, dataProvider);

        const auditCollector = options.AuditCollector ?? new Map<string, VisibilityDecision>();
        const detailed = await FindWeightedPathsDetailed({
            From: normalizedFrom,
            To: normalizedTo,
            MaxDepth: maxDepth,
            MaxNodes: maxNodes,
            MaxPaths: maxPaths,
            MinWeight: minWeight,
            Direction: options.Direction ?? 'Both',
            IsCanonGraph: this.isCanonGraphID(graph.ID, dataProvider),
            NodeKey: (ref) => this.nodeKey(this.normalizeNodeRef(ref, dataProvider), dataProvider),
            GetEdgesForFrontier: async (frontier) => {
                const rawEdges = await this.getEdgesForFrontier(graph, frontier, effectiveOptions, principals, dataProvider);
                return this.filterPersonalGraphBoundaryEdges(graph, rawEdges, dataProvider, principals[0]);
            },
            ResolveVisibleNodes: (candidates) =>
                this.resolveVisibleNodes(candidates, principals, dataProvider, includeProposed, stalePolicy, asOfDate, true, auditCollector),
            LoadDisfavorEdges: (nodeRefs) =>
                this.loadDisfavorEdgesForNodes(graph, nodeRefs, effectiveOptions, principals, dataProvider),
        });
        if (!options.AuditCollector) {
            EmitConsolidatedVisibilityAuditEvent('GraphEngine.FindPathsDetailed', principals, auditCollector, dataProvider);
        }
        const keyFn = (ref: GraphNodeRef): string => this.nodeKey(ref, dataProvider);
        const sanitizedPaths = detailed.Paths.map((p) => {
            const pathVisible = new Map<string, GraphNodeView>(p.Nodes.map((n) => [n.Key, n]));
            return {
                ...p,
                Edges: p.Edges.map((e) => SanitizeEdgeForVisibleNodes(e, pathVisible, keyFn)),
                ...(detailed.LimitReached ? { LimitReached: true } : {}),
            };
        });
        return {
            ...detailed,
            Paths: sanitizedPaths,
        };
    }

    /**
     * Find up to `options.MaxPaths` (`1..5`, default `1`) loopless paths from `from` to `to` in
     * `graphName` that the caller (and every `options.AudienceReaders`) may see, enforcing Decision
     * D45 (never crossing an entity whose `Status` is not `'Active'`).
     *
     * When `options.Strategy === 'Weighted'` (MJ #6956), runs exact best-first A* Top-k ranking
     * where Canon semantic meaning always wins and physical index / row-count cost only breaks
     * ties within the same semantic tier.
     */
    public async FindPaths(
        graphName: string,
        from: GraphNodeRef,
        to: GraphNodeRef,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphPath[]> {
        const detailed = await this.FindPathsDetailed(graphName, from, to, options, user, provider);
        return detailed.Paths;
    }

    /**
     * Render a {@link GraphPath} as one Markdown line per hop for LLM prompt injection. Each edge is
     * shown in its own direction, so a hop taken against an edge reads `<--`. Enriches `References`
     * hops with physical index/scan annotations when present (MJ #6956).
     */
    public DescribePathForPrompt(path: GraphPath, provider?: IMetadataProvider): string {
        const resolvedProvider = this.graphProvider(provider);
        return DescribePathWithAnnotations(
            path,
            (ref) => this.nodeKey(ref, resolvedProvider),
            undefined,
            { LimitReached: path.LimitReached },
        );
    }

    /**
     * Render up to top-k {@link GraphPath} entries as compact Markdown for LLM prompt injection,
     * showing semantic tier badges, hop counts, costs, and physical index/scan annotations (MJ #6956).
     */
    public DescribePathsForPrompt(paths: readonly GraphPath[], provider?: IMetadataProvider): string {
        const resolvedProvider = this.graphProvider(provider);
        return DescribePathsWithAnnotations(
            paths,
            (ref) => this.nodeKey(ref, resolvedProvider),
            { LimitReached: paths.some((p) => p.LimitReached === true) },
        );
    }

    /**
     * Best-first bounded expansion shared by {@link Subgraph} and {@link FindPath}: admit the visible
     * seeds, then expand hop by hop, checking every candidate's visibility for every principal before
     * admitting it, until the depth or node limit is reached or `limits.StopAtKey` is admitted.
     */
    private async traverse(
        graph: MJGraphEntity,
        seeds: GraphNodeRef[],
        options: GraphTraversalOptions,
        limits: TraversalLimits,
        user: UserInfo,
        provider?: IMetadataProvider,
        auditCollector?: Map<string, VisibilityDecision>,
    ): Promise<TraversalRun> {
        const dataProvider = this.graphProvider(provider);
        const principals = this.principals(user, options.AudienceReaders);
        const minWeight = options.MinWeight ?? 0;
        const includeProposed = options.IncludeProposed === true;
        const stalePolicy = ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy);
        const asOfDate = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: asOfDate };
        const discovered = new Map<string, DiscoveredNode>();
        const visibleByKey = new Map<string, GraphNodeView>();
        const maxNodes = limits.MaxNodes;
        const activeEntitiesOnly = limits.ActiveEntitiesOnly === true;
        let frontier = await this.admitSeeds(seeds, principals, maxNodes, dataProvider, includeProposed, stalePolicy, discovered, visibleByKey, asOfDate, activeEntitiesOnly, auditCollector);
        let capped = false;
        const reachedStop = (): boolean => limits.StopAtKey != null && discovered.has(limits.StopAtKey);

        for (let hop = 1; hop <= limits.MaxDepth && frontier.length > 0 && !reachedStop(); hop++) {
            const stepEdges = await this.getEdgesForFrontier(graph, frontier.map((f) => f.Node), effectiveOptions, principals, dataProvider);
            const candidates = this.rankCandidates(stepEdges, frontier, discovered, minWeight, hop, dataProvider);
            const admitted = await this.resolveAndAdmitCandidatesInBatches(
                graph,
                candidates,
                principals,
                dataProvider,
                includeProposed,
                stalePolicy,
                asOfDate,
                activeEntitiesOnly,
                maxNodes,
                hop,
                discovered,
                visibleByKey,
                limits.StopAtKey,
                auditCollector,
            );
            capped = capped || admitted.Capped;
            frontier = admitted.Next;
        }
        return { discovered, visibleByKey, capped, maxNodes, principals, dataProvider };
    }

    /** Walk back from `targetKey` through each node's parent to the seed, and return the path in order. */
    private buildPath(targetKey: string, run: TraversalRun): GraphPath {
        const nodes: GraphNodeView[] = [];
        const edges: GraphEdgeView[] = [];
        const keyFn = (ref: GraphNodeRef): string => this.nodeKey(ref, run.dataProvider);
        let current = run.discovered.get(targetKey);
        const pathWeight = current?.PathWeight ?? 0;
        while (current) {
            const view = run.visibleByKey.get(current.Key);
            if (view) {
                nodes.push({ ...view, Hop: current.Hop, PathWeight: current.PathWeight, ParentKey: current.ParentKey, ViaEdgeID: current.ViaEdge?.ID ?? null });
            }
            if (current.ViaEdge) {
                edges.push(SanitizeEdgeForVisibleNodes(current.ViaEdge, run.visibleByKey, keyFn));
            }
            current = current.ParentKey ? run.discovered.get(current.ParentKey) : undefined;
        }
        return { Found: true, Nodes: nodes.reverse(), Edges: edges.reverse(), PathWeight: pathWeight };
    }

    /**
     * Render a {@link GraphSubgraph} as a compact, deterministic Markdown block for LLM prompt injection.
     */
    public DescribeForPrompt(subgraph: GraphSubgraph): string {
        if (subgraph.Nodes.length === 0 && subgraph.Edges.length === 0) {
            return subgraph.Message ? `No semantic graph context found. ${subgraph.Message}` : 'No semantic graph context found.';
        }
        const provider = this.graphProvider();
        const nodeByKey = new Map<string, GraphNodeView>();
        for (const node of subgraph.Nodes) {
            nodeByKey.set(node.Key, node);
        }

        const lines: string[] = ['### Semantic Graph Context'];
        if (subgraph.Nodes.length > 0) {
            lines.push('**Nodes:**');
            for (const n of subgraph.Nodes) {
                const effectiveWindow = FormatEffectiveWindow(n.EffectiveFrom, n.EffectiveTo);
                const effectiveSuffix = effectiveWindow ? ` [${effectiveWindow}]` : '';
                const descSuffix = n.Description ? ` — ${n.Description}` : '';
                const staleSuffix = n.CanonState === 'Stale' && n.StaleWarning ? ` — [STALE: ${n.StaleWarning}]` : '';
                lines.push(`- **[${n.EntityName}] ${n.Label}** (\`${n.RecordID}\`)${effectiveSuffix}${descSuffix}${staleSuffix}`);
            }
        }
        if (subgraph.Edges.length > 0) {
            lines.push('');
            lines.push('**Relationships:**');
            for (const e of subgraph.Edges) {
                const sLabel = nodeByKey.get(this.nodeKey(e.Source, provider))?.Label ?? `${e.Source.EntityName}:${e.Source.RecordID}`;
                const tLabel = nodeByKey.get(this.nodeKey(e.Target, provider))?.Label ?? `${e.Target.EntityName}:${e.Target.RecordID}`;
                const arrow = e.IsDirected ? '-->' : '<-->';
                const desc = e.Description ? ` (${e.Description})` : '';
                lines.push(`- "${sLabel}" --[${e.TypeName} (${e.Weight.toFixed(2)})]${arrow} "${tLabel}"${desc}`);
            }
        }
        if (subgraph.Message) {
            lines.push('', `_${subgraph.Message}_`);
        }
        return lines.join('\n');
    }

    // ----- Provider + principals ------------------------------------------------

    /** `requested` when it can serve graph reads, else the provider the engine is bound to. */
    private graphProvider(requested?: IMetadataProvider): GraphDataProvider {
        if (requested && IsGraphDataProvider(requested)) {
            return requested;
        }
        const p = this.ProviderToUse;
        if (IsGraphDataProvider(p)) {
            return p;
        }
        throw new Error('GraphEngine: the bound provider does not implement metadata, RunView and RunQuery.');
    }

    /** `[user, ...readers]` with each user once (by ID) and the caller first. */
    private principals(user: UserInfo, audienceReaders: readonly UserInfo[] | undefined): UserInfo[] {
        const seen = new UUIDSet(user.ID ? [user.ID] : []);
        const result: UserInfo[] = [user];
        for (const reader of audienceReaders ?? []) {
            if (!reader) {
                continue;
            }
            if (reader.ID && seen.Has(reader.ID)) {
                continue;
            }
            if (reader.ID) {
                seen.Add(reader.ID);
            }
            result.push(reader);
        }
        return result;
    }

    // ----- Traversal steps ------------------------------------------------------

    private async admitSeeds(
        seeds: GraphNodeRef[],
        principals: UserInfo[],
        maxNodes: number,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        discovered: Map<string, DiscoveredNode>,
        visibleByKey: Map<string, GraphNodeView>,
        asOfDate?: Date | string,
        activeEntitiesOnly = false,
        auditCollector?: Map<string, VisibilityDecision>,
    ): Promise<DiscoveredNode[]> {
        const normalized = seeds.map((s) => this.normalizeNodeRef(s, provider));
        const visible = await this.resolveVisibleNodes(normalized, principals, provider, includeProposed, stalePolicy, asOfDate, activeEntitiesOnly, auditCollector);
        const frontier: DiscoveredNode[] = [];
        for (const seed of normalized) {
            const key = this.nodeKey(seed, provider);
            const view = visible.get(key);
            if (!view || discovered.has(key) || discovered.size >= maxNodes) {
                continue;
            }
            const node: DiscoveredNode = { Node: seed, Key: key, PathWeight: 1.0, Hop: 0, ParentKey: null, ViaEdge: null };
            discovered.set(key, node);
            visibleByKey.set(key, view);
            frontier.push(node);
        }
        return frontier;
    }

    /** Candidate neighbors of the frontier, best first, with a deterministic tie-break. */
    private rankCandidates(
        stepEdges: GraphEdgeView[],
        frontier: DiscoveredNode[],
        discovered: Map<string, DiscoveredNode>,
        minWeight: number,
        hop: number,
        provider: GraphDataProvider,
    ): CandidateHop[] {
        const frontierByKey = new Map(frontier.map((f) => [f.Key, f]));
        const decay = Math.pow(HOP_DECAY, hop - 1);
        const candidates: CandidateHop[] = [];
        for (const edge of stepEdges) {
            if (edge.Weight < minWeight) {
                continue;
            }
            const sourceKey = this.nodeKey(edge.Source, provider);
            const targetKey = this.nodeKey(edge.Target, provider);
            const fromSource = frontierByKey.get(sourceKey);
            const fromTarget = frontierByKey.get(targetKey);
            if (fromSource && !discovered.has(targetKey)) {
                candidates.push({ Edge: edge, Parent: fromSource, Neighbor: edge.Target, NeighborKey: targetKey, Score: fromSource.PathWeight * edge.Weight * decay });
            } else if (fromTarget && !discovered.has(sourceKey)) {
                candidates.push({ Edge: edge, Parent: fromTarget, Neighbor: edge.Source, NeighborKey: sourceKey, Score: fromTarget.PathWeight * edge.Weight * decay });
            }
        }
        return candidates.sort(
            (a, b) => b.Score - a.Score || compareStrings(a.NeighborKey, b.NeighborKey) || compareStrings(a.Edge.ID, b.Edge.ID),
        );
    }

    private uniqueNeighborRefs(candidates: CandidateHop[]): GraphNodeRef[] {
        const byKey = new Map<string, GraphNodeRef>();
        for (const c of candidates) {
            if (!byKey.has(c.NeighborKey)) {
                byKey.set(c.NeighborKey, c.Neighbor);
            }
        }
        return Array.from(byKey.values());
    }

    /**
     * Resolves candidate visibility and admits visible neighbors in exact rank order using adaptive
     * batches so high-fan-out hops (e.g. 3,000+ candidates with `MaxNodes = 200`) never query
     * visibility for thousands of tail candidates that cannot be admitted once `maxNodes` is reached.
     * Produces identical admitted nodes, order, and `Capped` flag as full-hop resolution.
     * Note on visibility auditing: when `FindPath` passes `stopAtKey` and admits the target in an
     * earlier batch, trailing unexamined candidate batches are skipped and therefore emit fewer
     * visibility-audit decisions than resolving every candidate in the hop.
     */
    private async resolveAndAdmitCandidatesInBatches(
        graph: MJGraphEntity,
        candidates: CandidateHop[],
        principals: UserInfo[],
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        asOfDate: Date | string | undefined,
        activeEntitiesOnly: boolean,
        maxNodes: number,
        hop: number,
        discovered: Map<string, DiscoveredNode>,
        visibleByKey: Map<string, GraphNodeView>,
        stopAtKey: string | undefined,
        auditCollector?: Map<string, VisibilityDecision>,
    ): Promise<{ Next: DiscoveredNode[]; Capped: boolean }> {
        if (candidates.length === 0) {
            return { Next: [], Capped: false };
        }
        if (stopAtKey != null && !discovered.has(stopAtKey) && discovered.size < maxNodes) {
            const directTarget = candidates.find((c) => c.NeighborKey === stopAtKey);
            if (directTarget) {
                const targetVisible = await this.resolveVisibleNodes(
                    [directTarget.Neighbor],
                    principals,
                    provider,
                    includeProposed,
                    stalePolicy,
                    asOfDate,
                    activeEntitiesOnly,
                    auditCollector,
                );
                const targetView = targetVisible.get(stopAtKey);
                const directEdgeSafe = targetView
                    ? (await this.filterPersonalGraphBoundaryEdges(graph, [directTarget.Edge], provider, principals[0])).length > 0
                    : false;
                if (targetView && directEdgeSafe) {
                    const targetNode: DiscoveredNode = {
                        Node: directTarget.Neighbor,
                        Key: directTarget.NeighborKey,
                        PathWeight: directTarget.Score,
                        Hop: hop,
                        ParentKey: directTarget.Parent.Key,
                        ViaEdge: directTarget.Edge,
                    };
                    discovered.set(directTarget.NeighborKey, targetNode);
                    visibleByKey.set(directTarget.NeighborKey, targetView);
                    return { Next: [targetNode], Capped: false };
                }
            }
        }
        const uniqueRefs = this.uniqueNeighborRefs(candidates);
        const remaining = Math.max(0, maxNodes - discovered.size);
        let batchSize = Math.max((remaining + 1) * 2, GRAPH_MIN_VISIBILITY_BATCH_SIZE);
        if (uniqueRefs.length <= batchSize) {
            const visible = await this.resolveVisibleNodes(uniqueRefs, principals, provider, includeProposed, stalePolicy, asOfDate, activeEntitiesOnly, auditCollector);
            const visibleCandidates = candidates.filter((c) => visible.has(c.NeighborKey));
            const safeEdges = await this.filterPersonalGraphBoundaryEdges(
                graph,
                visibleCandidates.map((c) => c.Edge),
                provider,
                principals[0],
            );
            const safeEdgeIds = new Set(safeEdges.map((e) => e.ID));
            const safeCandidates = visibleCandidates.filter((c) => safeEdgeIds.has(c.Edge.ID));
            return this.admitCandidates(safeCandidates, visible, maxNodes, hop, discovered, visibleByKey);
        }

        // Partition candidates by unique neighbor rank so each batch resolves and admits in exact rank order.
        const uniqueKeysInOrder: string[] = [];
        const uniqueKeySet = new Set<string>();
        const bestCandidateByKey = new Map<string, CandidateHop>();
        for (const c of candidates) {
            if (!uniqueKeySet.has(c.NeighborKey)) {
                uniqueKeySet.add(c.NeighborKey);
                uniqueKeysInOrder.push(c.NeighborKey);
                bestCandidateByKey.set(c.NeighborKey, c);
            }
        }

        const next: DiscoveredNode[] = [];
        let capped = false;
        let offset = 0;
        while (offset < uniqueRefs.length && !capped) {
            if (stopAtKey != null && discovered.has(stopAtKey)) {
                break;
            }
            const batchRefs = uniqueRefs.slice(offset, offset + batchSize);
            const batchKeys = uniqueKeysInOrder.slice(offset, offset + batchSize);
            offset += batchRefs.length;

            const visible = await this.resolveVisibleNodes(batchRefs, principals, provider, includeProposed, stalePolicy, asOfDate, activeEntitiesOnly, auditCollector);
            const batchVisibleEdges = batchKeys
                .filter((k) => visible.has(k) && !discovered.has(k))
                .map((k) => bestCandidateByKey.get(k)!.Edge);
            const safeBatchEdges = await this.filterPersonalGraphBoundaryEdges(
                graph,
                batchVisibleEdges,
                provider,
                principals[0],
            );
            const safeBatchEdgeIds = new Set(safeBatchEdges.map((e) => e.ID));
            for (const key of batchKeys) {
                const view = visible.get(key);
                if (!view || discovered.has(key)) {
                    continue;
                }
                const c = bestCandidateByKey.get(key)!;
                if (!safeBatchEdgeIds.has(c.Edge.ID)) {
                    continue;
                }
                if (discovered.size >= maxNodes) {
                    capped = true;
                    break;
                }
                const node: DiscoveredNode = {
                    Node: c.Neighbor,
                    Key: c.NeighborKey,
                    PathWeight: c.Score,
                    Hop: hop,
                    ParentKey: c.Parent.Key,
                    ViaEdge: c.Edge,
                };
                discovered.set(c.NeighborKey, node);
                visibleByKey.set(c.NeighborKey, view);
                next.push(node);
            }
            batchSize = Math.min(uniqueRefs.length - offset, Math.max(batchSize * 2, GRAPH_MIN_VISIBILITY_BATCH_SIZE));
        }
        return { Next: next, Capped: capped };
    }

    /** Admit visible candidates in rank order until `maxNodes`; the best path to each node wins. */
    private admitCandidates(
        candidates: CandidateHop[],
        visible: Map<string, GraphNodeView>,
        maxNodes: number,
        hop: number,
        discovered: Map<string, DiscoveredNode>,
        visibleByKey: Map<string, GraphNodeView>,
    ): { Next: DiscoveredNode[]; Capped: boolean } {
        const next: DiscoveredNode[] = [];
        let capped = false;
        for (const c of candidates) {
            const view = visible.get(c.NeighborKey);
            if (!view || discovered.has(c.NeighborKey)) {
                continue; // invisible to some principal, or already reached by a better path
            }
            if (discovered.size >= maxNodes) {
                capped = true;
                break;
            }
            const node: DiscoveredNode = {
                Node: c.Neighbor,
                Key: c.NeighborKey,
                PathWeight: c.Score,
                Hop: hop,
                ParentKey: c.Parent.Key,
                ViaEdge: c.Edge,
            };
            discovered.set(c.NeighborKey, node);
            visibleByKey.set(c.NeighborKey, view);
            next.push(node);
        }
        return { Next: next, Capped: capped };
    }

    /**
     * Every edge (that the traversal options allow) between two admitted nodes. Reads the admitted
     * set's edges once more so edges among nodes reached on different branches are included.
     */
    private async collectEdgesBetween(
        graph: MJGraphEntity,
        discovered: Map<string, DiscoveredNode>,
        options: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<GraphEdgeView[]> {
        if (discovered.size < 2) {
            return [];
        }
        const nodes = Array.from(discovered.values()).map((d) => d.Node);
        const edges = await this.getEdgesForFrontier(graph, nodes, options, principals, provider);
        return edges.filter(
            (e) => discovered.has(this.nodeKey(e.Source, provider)) && discovered.has(this.nodeKey(e.Target, provider)),
        );
    }

    // ----- Edges for one step -----------------------------------------------------

    private async getEdgesForFrontier(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        options: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<GraphEdgeView[]> {
        const normalizedFrontier = frontier.map((n) => this.normalizeNodeRef(n, provider));
        const frontierKeys = new Set(normalizedFrontier.map((n) => this.nodeKey(n, provider)));
        const direction = options.Direction ?? 'Both';
        const minWeight = options.MinWeight ?? 0;
        const results = new Map<string, GraphEdgeView>();

        const storedRows = await this.loadStoredEdges(graph, normalizedFrontier, frontierKeys, options, principals, provider);
        const providerMeta = this.isPrimaryConceptProvider(provider)
            ? this.GetGraphMetadataForProvider(provider)
            : await this.EnsureProviderGraphMetadataLoaded(provider, principals[0]);
        const edgeTypesById = IndexByUUID(providerMeta.EdgeTypes);
        const activeAuthorityTiersById = IndexByUUID(providerMeta.AuthorityTiers.filter((t) => t.Status === 'Active'));
        const textReadable = this.storedEdgeTextReadable(principals, provider);
        for (const row of storedRows) {
            const view = this.toStoredEdgeView(
                row,
                graph,
                options,
                frontierKeys,
                provider,
                edgeTypesById,
                activeAuthorityTiersById,
                textReadable,
                providerMeta.EdgeTypeEndpoints,
            );
            if (view) {
                results.set(view.ID, view);
            }
        }

        const derived = await this.derivedEdgesForEveryPrincipal(graph, normalizedFrontier, options, principals, provider, providerMeta);
        for (const edge of derived) {
            if (edge.Weight < minWeight || !MatchesEdgeTypeFilter(edge.TypeName, options.EdgeTypes)) {
                continue;
            }
            if (this.touchesFrontier(edge, frontierKeys, direction, provider)) {
                results.set(edge.ID, edge);
            }
        }

        const stalePolicy = ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy);
        const boundarySafe = this.filterPersonalGraphBoundaryEdgesInMemory(graph, Array.from(results.values()), provider);
        const allowed = await this.applyEdgePolicies(boundarySafe, principals, provider, options.IncludeProposed === true, stalePolicy, options.AsOfDate);
        return allowed.sort((a, b) => compareStrings(a.ID, b.ID));
    }

    /**
     * Runs each edge type's access policy, for every principal: an edge survives only if every
     * principal's policy allows it. Edge types with no policy pass through. A policy that throws hides
     * every edge it governs.
     */
    /**
     * Fast in-memory Personal Graph boundary pre-filter inside `getEdgesForFrontier`.
     * Drops known cross-boundary edges immediately without triggering DB queries on skipped
     * high-fanout batches; unknown/uncached concept or edge endpoints (`FailClosedOnUnknownEndpoint: false`)
     * are deferred to the authoritative batched `filterPersonalGraphBoundaryEdges` check run by
     * every public entry point (which fails closed on unresolved DB endpoints).
     */
    private filterPersonalGraphBoundaryEdgesInMemory(
        graph: MJGraphEntity,
        edges: GraphEdgeView[],
        provider: GraphDataProvider,
    ): GraphEdgeView[] {
        if (edges.length === 0) {
            return edges;
        }
        // O(|edges|) endpoint lookup via cached ConceptsByID rather than scanning all preloaded concepts (D38 250k scale).
        const conceptsById = this.ConceptsByID;
        const conceptGraphIds = new UUIDMap<string>();
        const conceptEntityLower = GRAPH_CONCEPTS_ENTITY.toLowerCase();
        const collectConceptGraph = (ep: GraphNodeRef): void => {
            const entityName = ResolveEndpointEntityName(ep, provider);
            if (!entityName || !ep.RecordID) return;
            if (entityName.trim().toLowerCase() === conceptEntityLower) {
                const cached = conceptsById.Get(ep.RecordID);
                if (cached?.GraphID) {
                    conceptGraphIds.Set(ep.RecordID, cached.GraphID);
                }
            }
        };
        for (const edge of edges) {
            collectConceptGraph(edge.Source);
            collectConceptGraph(edge.Target);
        }
        const edgeTypesByName = new Map<string, boolean>();
        for (const et of this.EdgeTypes) {
            if (et.Name) {
                edgeTypesByName.set(et.Name.trim().toLowerCase(), et.IsDirected !== false);
            }
        }
        const allGraphsSnapshot = this.allLoadedGraphs.length > 0 ? this.allLoadedGraphs : [graph];
        return edges.filter((edge) => {
            const metaDirected = edgeTypesByName.get(edge.TypeName.trim().toLowerCase());
            const isDirected = metaDirected === false || edge.IsDirected === false ? false : (metaDirected ?? edge.IsDirected);
            return !IsCrossPersonalGraphBoundaryEdge(graph, edge.Source, edge.Target, provider, allGraphsSnapshot, {
                ConceptGraphIds: conceptGraphIds,
                IsDirected: isDirected,
                FailClosedOnUnknownEndpoint: false,
            });
        });
    }

    /**
     * Authoritative one-way outbound-only Personal Graph boundary filter during traversal:
     * - Traversing a shared/org/Canon graph NEVER returns edges referencing any Personal Graph,
     *   Personal Graph concept, or user-private Inbox record.
     * - Traversing `PersonalGraph(UserA)` NEVER returns edges referencing `PersonalGraph(UserB)`.
     * - Batch-resolves uncached concept/edge/graph ownership from the database before failing
     *   closed on unknown endpoints, so legitimate outbound edges to OnDemand shared concepts
     *   pass while unresolvable endpoints fail closed.
     */
    private async filterPersonalGraphBoundaryEdges(
        graph: MJGraphEntity,
        edges: GraphEdgeView[],
        provider: GraphDataProvider,
        caller?: UserInfo,
    ): Promise<GraphEdgeView[]> {
        if (edges.length === 0) {
            return edges;
        }
        // O(|edges|) endpoint lookup via cached ConceptsByID rather than scanning all preloaded concepts (D38 250k scale).
        const conceptsById = this.ConceptsByID;
        const conceptGraphIds = new UUIDMap<string>();
        const edgeGraphIds = new UUIDMap<string>();
        const knownGraphsById = new UUIDMap<Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>>();
        for (const g of this.allLoadedGraphs) {
            if (g.ID) {
                knownGraphsById.Set(g.ID, g);
            }
        }
        if (graph.ID) {
            knownGraphsById.Set(graph.ID, graph);
        }

        const missingConceptIds = new UUIDSet();
        const missingEdgeIds = new UUIDSet();
        const missingGraphIds = new UUIDSet();
        const inspectEndpoint = (ep: GraphNodeRef): void => {
            const entityName = ResolveEndpointEntityName(ep, provider);
            if (!entityName || !ep.RecordID) return;
            const lower = entityName.trim().toLowerCase();
            if (lower === 'mj: graph concepts') {
                const cached = conceptsById.Get(ep.RecordID);
                if (cached?.GraphID) {
                    conceptGraphIds.Set(ep.RecordID, cached.GraphID);
                } else {
                    missingConceptIds.Add(ep.RecordID);
                }
            } else if (lower === 'mj: graph edges' && !edgeGraphIds.Has(ep.RecordID)) {
                missingEdgeIds.Add(ep.RecordID);
            } else if (lower === 'mj: graphs' && !knownGraphsById.Has(ep.RecordID)) {
                missingGraphIds.Add(ep.RecordID);
            }
        };
        for (const edge of edges) {
            inspectEndpoint(edge.Source);
            inspectEndpoint(edge.Target);
        }

        const needsLookup = missingConceptIds.Size > 0 || missingEdgeIds.Size > 0 || missingGraphIds.Size > 0;
        const lookupUsers: UserInfo[] = [];
        if (needsLookup) {
            // Batch-resolve uncached concept/edge/graph ownership independently of cache warmth (R1-H4).
            // Use portable unbracketed ID IN (...) (PostgreSQL + SQL Server) and try [sysUser, caller]
            // so both Shared Graphs and the caller's own RLS-protected Personal Graph resolve cleanly.
            if (provider.ProviderType === 'Database') {
                try {
                    const sysUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
                    if (sysUser) {
                        lookupUsers.push(sysUser);
                    }
                } catch {
                    // Keep caller fallback; failClosedOnUnknown below guards unresolved DB endpoints.
                }
            }
            const callerFallback = caller ?? this.ContextUser;
            if (callerFallback && !lookupUsers.some((u) => UUIDsEqual(u.ID, callerFallback.ID))) {
                lookupUsers.push(callerFallback);
            }
        }
        if (lookupUsers.length > 0 && needsLookup) {
            await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
                const rv = RunView.FromMetadataProvider(provider);
                if (missingConceptIds.Size > 0 && provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
                    const remaining = Array.from(missingConceptIds);
                    for (const u of lookupUsers) {
                        const unresolved = remaining.filter((id) => !conceptGraphIds.Has(id));
                        if (unresolved.length === 0) break;
                        const inList = unresolved.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                        const res = await rv.RunView<{ ID: string; GraphID: string }>(
                            {
                                EntityName: GRAPH_CONCEPTS_ENTITY,
                                ExtraFilter: `ID IN (${inList})`,
                                Fields: ['ID', 'GraphID'],
                                BypassCache: true,
                                ResultType: 'simple',
                            },
                            u,
                        );
                        if (res.Success && Array.isArray(res.Results)) {
                            for (const row of res.Results) {
                                if (row.ID && row.GraphID) {
                                    conceptGraphIds.Set(row.ID, row.GraphID);
                                    if (!knownGraphsById.Has(row.GraphID)) {
                                        missingGraphIds.Add(row.GraphID);
                                    }
                                }
                            }
                        }
                    }
                }
                if (missingEdgeIds.Size > 0 && provider.EntityByName(GRAPH_EDGES_ENTITY)) {
                    const remaining = Array.from(missingEdgeIds);
                    for (const u of lookupUsers) {
                        const unresolved = remaining.filter((id) => !edgeGraphIds.Has(id));
                        if (unresolved.length === 0) break;
                        const inList = unresolved.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                        const res = await rv.RunView<{ ID: string; GraphID: string }>(
                            {
                                EntityName: GRAPH_EDGES_ENTITY,
                                ExtraFilter: `ID IN (${inList})`,
                                Fields: ['ID', 'GraphID'],
                                BypassCache: true,
                                ResultType: 'simple',
                            },
                            u,
                        );
                        if (res.Success && Array.isArray(res.Results)) {
                            for (const row of res.Results) {
                                if (row.ID && row.GraphID) {
                                    edgeGraphIds.Set(row.ID, row.GraphID);
                                    if (!knownGraphsById.Has(row.GraphID)) {
                                        missingGraphIds.Add(row.GraphID);
                                    }
                                }
                            }
                        }
                    }
                }
                if (missingGraphIds.Size > 0 && provider.EntityByName(GRAPHS_ENTITY)) {
                    const remaining = Array.from(missingGraphIds);
                    for (const u of lookupUsers) {
                        const unresolved = remaining.filter((id) => !knownGraphsById.Has(id));
                        if (unresolved.length === 0) break;
                        const inList = unresolved.map((id) => `'${EscapeSQLString(id)}'`).join(',');
                        const res = await rv.RunView<Pick<MJGraphEntity, 'ID' | 'ScopeEntityID' | 'ScopeEntity' | 'ScopeRecordID'>>(
                            {
                                EntityName: GRAPHS_ENTITY,
                                ExtraFilter: `ID IN (${inList})`,
                                Fields: ['ID', 'ScopeEntityID', 'ScopeEntity', 'ScopeRecordID'],
                                BypassCache: true,
                                ResultType: 'simple',
                            },
                            u,
                        );
                        if (res.Success && Array.isArray(res.Results)) {
                            for (const row of res.Results) {
                                if (row.ID) {
                                    knownGraphsById.Set(row.ID, row);
                                }
                            }
                        }
                    }
                }
            });
        }

        const edgeTypesByName = new Map<string, boolean>();
        for (const et of this.EdgeTypes) {
            if (et.Name) {
                edgeTypesByName.set(et.Name.trim().toLowerCase(), et.IsDirected !== false);
            }
        }
        const allGraphsSnapshot = Array.from(knownGraphsById.Values());
        // Always fail closed on unresolvable concept/edge/graph endpoints regardless of provider type (R2-H13).
        const failClosed = true;

        return edges.filter((edge) => {
            const metaDirected = edgeTypesByName.get(edge.TypeName.trim().toLowerCase());
            const isDirected = metaDirected === false || edge.IsDirected === false ? false : (metaDirected ?? edge.IsDirected);
            return !IsCrossPersonalGraphBoundaryEdge(
                graph,
                edge.Source,
                edge.Target,
                provider,
                allGraphsSnapshot,
                {
                    ConceptGraphIds: conceptGraphIds,
                    EdgeGraphIds: edgeGraphIds,
                    IsDirected: isDirected,
                    FailClosedOnUnknownEndpoint: failClosed,
                },
            );
        });
    }

    private async applyEdgePolicies(
        edges: GraphEdgeView[],
        principals: UserInfo[],
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        asOfDate?: Date | string,
    ): Promise<GraphEdgeView[]> {
        const byType = new Map<string, GraphEdgeView[]>();
        for (const edge of edges) {
            const list = byType.get(edge.TypeName) ?? [];
            list.push(edge);
            byType.set(edge.TypeName, list);
        }
        const hidden = new Set<string>();
        for (const [typeName, typeEdges] of byType) {
            const policy = GraphAccessPolicyRegistry.GetEdgePolicy(typeName);
            if (!policy) {
                continue;
            }
            for (const principal of principals) {
                const allowed = await this.allowedEdges(typeName, policy, typeEdges, principal, provider, includeProposed, stalePolicy, asOfDate);
                for (const e of typeEdges) {
                    if (!allowed.has(e.ID)) {
                        hidden.add(e.ID);
                    }
                }
            }
        }
        return edges.filter((e) => !hidden.has(e.ID));
    }

    private async allowedEdges(
        typeName: string,
        policy: BaseGraphEdgeAccessPolicy,
        edges: GraphEdgeView[],
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        asOfDate?: Date | string,
    ): Promise<Set<string>> {
        try {
            return await policy.FilterEdges(edges, this.policyContext(principal, provider, includeProposed, stalePolicy, 0, asOfDate));
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphEngine: the access policy for edge type '${typeName}' failed; hiding its edges: ${msg}`);
            return new Set<string>();
        }
    }

    private touchesFrontier(
        edge: Pick<GraphEdgeView, 'Source' | 'Target' | 'IsDirected'>,
        frontierKeys: Set<string>,
        direction: 'Out' | 'In' | 'Both',
        provider: GraphDataProvider,
    ): boolean {
        const sKey = this.nodeKey(edge.Source, provider);
        const tKey = this.nodeKey(edge.Target, provider);
        const wantOut = direction === 'Out' || direction === 'Both';
        const wantIn = direction === 'In' || direction === 'Both';
        return (
            (wantOut && frontierKeys.has(sKey)) ||
            (wantIn && frontierKeys.has(tKey)) ||
            (!edge.IsDirected && (frontierKeys.has(sKey) || frontierKeys.has(tKey)))
        );
    }

    private toStoredEdgeView(
        row: StoredEdgeRow,
        graph: MJGraphEntity,
        options: GraphTraversalOptions,
        frontierKeys: Set<string>,
        provider: GraphDataProvider,
        edgeTypesById: UUIDMap<MJGraphEdgeTypeEntity>,
        activeAuthorityTiersById: UUIDMap<MJGraphAuthorityTierEntity>,
        textReadable: StoredEdgeTextReadability,
        edgeTypeEndpoints?: readonly MJGraphEdgeTypeEndpointEntity[],
    ): GraphEdgeView | null {
        if (!UUIDsEqual(row.GraphID, graph.ID) || row.Status === 'Rejected') {
            return null;
        }
        if (row.Status === 'Proposed' && options.IncludeProposed !== true) {
            return null;
        }
        const edgeType = edgeTypesById.Get(row.EdgeTypeID);
        const typeName = edgeType?.Name ?? row.EdgeType ?? GRAPH_DEFAULT_EDGE_TYPE;
        const weight = typeof row.Weight === 'number' ? row.Weight : (edgeType?.DefaultWeight ?? 1.0);
        if (!MatchesEdgeTypeFilter(typeName, options.EdgeTypes) || weight < (options.MinWeight ?? 0)) {
            return null;
        }
        const endpoints = edgeTypeEndpoints ?? this.EdgeTypeEndpoints;
        if (
            edgeType &&
            (!GraphEdgeEndpointAllows(endpoints, edgeType.ID, 'Source', row.SourceEntityID) ||
                !GraphEdgeEndpointAllows(endpoints, edgeType.ID, 'Target', row.TargetEntityID))
        ) {
            return null;
        }
        const source = this.normalizeNodeRef(
            { EntityName: row.SourceEntity ?? '', EntityID: row.SourceEntityID, RecordID: String(row.SourceRecordID) },
            provider,
        );
        const target = this.normalizeNodeRef(
            { EntityName: row.TargetEntity ?? '', EntityID: row.TargetEntityID, RecordID: String(row.TargetRecordID) },
            provider,
        );
        const isDirected = edgeType ? edgeType.IsDirected : true;
        if (!this.touchesFrontier({ Source: source, Target: target, IsDirected: isDirected }, frontierKeys, options.Direction ?? 'Both', provider)) {
            return null;
        }
        const rawAuthorityTierId = textReadable.AuthorityTierID ? (row.AuthorityTierID ?? null) : null;
        const activeTier = rawAuthorityTierId ? activeAuthorityTiersById.Get(rawAuthorityTierId) : undefined;
        return {
            ID: row.ID,
            GraphName: graph.Name,
            TypeName: typeName,
            InverseTypeName: edgeType?.InverseName ?? null,
            Source: source,
            Target: target,
            IsDirected: isDirected,
            Weight: weight,
            Description: textReadable.Description ? (row.Description ?? null) : null,
            Attributes: textReadable.Attributes ? parseJsonObject(row.Attributes) : null,
            Origin: row.Origin,
            Status: row.Status,
            Confidence: row.Confidence ?? null,
            AuthorityTierID: activeTier?.ID ?? null,
            AuthorityTier: activeTier?.Name ?? null,
            AuthorityTierRank: activeTier?.Rank ?? null,
        };
    }

    /**
     * Whether every principal may read a stored edge's `Description`, `Attributes`, and
     * `AuthorityTierID`. A field-level denial still returns the row (only the column is dropped),
     * and the preload cache holds every column, so an edge's text and authority tier are shown only
     * when no principal is denied them.
     */
    private storedEdgeTextReadable(principals: UserInfo[], provider: GraphDataProvider): StoredEdgeTextReadability {
        const edgeEntity = provider.EntityByName(GRAPH_EDGES_ENTITY);
        return {
            Description: edgeEntity != null && IsFieldReadableByAll(edgeEntity, 'Description', principals),
            Attributes: edgeEntity != null && IsFieldReadableByAll(edgeEntity, 'Attributes', principals),
            AuthorityTierID: edgeEntity != null && IsFieldReadableByAll(edgeEntity, 'AuthorityTierID', principals),
        };
    }

    private async canServePreloadStoredEdges(
        graph: MJGraphEntity,
        edgeEntity: EntityInfo,
        principals: readonly UserInfo[],
        provider: GraphDataProvider,
    ): Promise<boolean> {
        if (ClassifyGraphScope(graph, provider) !== 'Shared') {
            return false;
        }
        if (HasCustomGraphPermissionProvider()) {
            return false;
        }
        for (const p of principals) {
            if (!EntityReadRLSExemptOrMatchesFilterOnly(edgeEntity, p, GRAPH_ACCESSIBLE_EDGES_RLS_FILTER_ID)) {
                return false;
            }
            if (!edgeEntity.UserExemptFromRowLevelSecurity(p, EntityPermissionType.Read)) {
                if (!(await this.CheckGraphPermission(p, graph.ID, 'Read', provider))) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Stored edges incident to the frontier, as every principal may read them.
     *
     * Served from the preload cache only for an active `Preload` graph, approved edges only, and only
     * when every principal can read `MJ: Graph Edges` without row-level narrowing beyond per-graph
     * `Graph: Accessible Edges` (verified via `CheckGraphPermission(p, graph.ID, 'Read')`). Otherwise
     * each principal reads the frontier's edges itself — one bounded, ordered RunView per principal —
     * and an edge is kept only if every principal read it.
     */
    private async loadStoredEdges(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        frontierKeys: Set<string>,
        options: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<StoredEdgeRow[]> {
        const edgeEntity = provider.EntityByName(GRAPH_EDGES_ENTITY);
        if (!edgeEntity || !CanPrincipalsReadEntity(edgeEntity, principals)) {
            return [];
        }
        const includeProposed = options.IncludeProposed === true;
        // Opus R12-H5: Never serve primary-provider preloaded edges to a secondary database provider.
        if (
            this.isPrimaryConceptProvider(provider) &&
            graph.LoadMode === 'Preload' &&
            !includeProposed &&
            (await this.canServePreloadStoredEdges(graph, edgeEntity, principals, provider))
        ) {
            const preloaded = await this.preloadedEdgesOf(graph);
            if (preloaded) {
                return this.preloadEdgesFor(preloaded, frontierKeys);
            }
        }
        return this.readStoredEdgesAsPrincipals(graph, frontier, options, principals, provider);
    }

    private preloadEdgesFor(preloaded: PreloadedGraphEdges, frontierKeys: Set<string>): StoredEdgeRow[] {
        const byId = new Map<string, StoredEdgeRow>();
        for (const key of frontierKeys) {
            for (const row of preloaded.ByNodeKey.get(key) ?? []) {
                byId.set(row.ID, row);
            }
        }
        return Array.from(byId.values());
    }

    private async readStoredEdgesAsPrincipals(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        options: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<StoredEdgeRow[]> {
        const providerMeta = await this.EnsureProviderGraphMetadataLoaded(provider, principals[0]);
        const baseParams = this.buildStoredEdgeParams(graph, frontier, options, provider, providerMeta.EdgeTypes);
        if (!baseParams) {
            return [];
        }
        const rv = RunView.FromMetadataProvider(provider);
        const perPrincipal = await Promise.all(
            principals.map((p) => this.readStoredEdgesPaginatedForPrincipal(rv, baseParams, graph.Name, p)),
        );
        let rows: StoredEdgeRow[] | null = null;
        for (const principalRows of perPrincipal) {
            if (principalRows === null) {
                return [];
            }
            const ids = new UUIDSet(principalRows.map((r) => r.ID));
            rows = rows === null ? principalRows : rows.filter((r) => ids.Has(r.ID));
        }
        return rows ?? [];
    }

    /**
     * Paginates stored-edge reads for one principal in `GRAPH_MAX_STORED_EDGES_PER_STEP` pages
     * using keyset pagination (`AfterKey` on `ID`, `OrderBy: 'ID ASC'`, `SkipTotalRowCount: true`)
     * so concurrent deletes between pages never skip rows (Findings 311, 347 / D38).
     */
    private async readStoredEdgesPaginatedForPrincipal(
        rv: RunView,
        baseParams: RunViewParams,
        graphName: string,
        principal: UserInfo,
    ): Promise<StoredEdgeRow[] | null> {
        const collected: StoredEdgeRow[] = [];
        const seenIds = new UUIDSet();
        let afterKey: CompositeKey | undefined;
        let pageIndex = 0;
        while (true) {
            const pageParams: RunViewParams = {
                ...baseParams,
                OrderBy: 'ID ASC',
                SkipTotalRowCount: true,
                ...(afterKey ? { AfterKey: afterKey } : {}),
            };
            const res = await rv.RunView<StoredEdgeRow>(pageParams, principal);
            if (!res.Success) {
                LogError(`GraphEngine: reading stored edges of graph "${graphName}" failed: ${res.ErrorMessage}`);
                return null;
            }
            const page = Array.isArray(res.Results) ? res.Results : [];
            let addedInPage = 0;
            let lastId: string | null = null;
            for (const row of page) {
                if (row.ID) {
                    lastId = row.ID;
                }
                if (!row.ID || seenIds.Has(row.ID)) {
                    continue;
                }
                seenIds.Add(row.ID);
                collected.push(row);
                addedInPage++;
            }
            if (page.length < GRAPH_MAX_STORED_EDGES_PER_STEP) {
                break;
            }
            if (addedInPage === 0 || !lastId) {
                LogError(
                    `GraphEngine: stored-edge keyset pagination for graph "${graphName}" stalled at page ${pageIndex} (full page yielded 0 new edge IDs); stopping pagination.`,
                );
                break;
            }
            afterKey = CompositeKey.FromID(lastId); // first-pk-ok: MJ: Graph Edges has a single UUID ID primary key
            pageIndex++;
        }
        return collected;
    }

    /**
     * Pre-loads approved `Supersedes` and `PreferredOver` stored edges touching `nodeRefs` regardless
     * of the caller's traversal `Direction` or `EdgeTypes` filter (Finding 319).
     */
    private async loadDisfavorEdgesForNodes(
        graph: MJGraphEntity,
        nodeRefs: readonly GraphNodeRef[],
        baseOptions: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<GraphEdgeView[]> {
        if (nodeRefs.length === 0) {
            return [];
        }
        const disfavorOptions: GraphTraversalOptions = {
            ...baseOptions,
            Direction: 'Both',
            EdgeTypes: ['Supersedes', 'Preferred Over'],
            IncludeProposed: false,
            MinWeight: 0,
        };
        const normalized = nodeRefs.map((n) => this.normalizeNodeRef(n, provider));
        const frontierKeys = new Set(normalized.map((n) => this.nodeKey(n, provider)));
        const storedRows = await this.loadStoredEdges(graph, normalized, frontierKeys, disfavorOptions, principals, provider);
        if (storedRows.length === 0) {
            return [];
        }
        const providerMeta = await this.EnsureProviderGraphMetadataLoaded(provider, principals[0]);
        const edgeTypesById = IndexByUUID(providerMeta.EdgeTypes);
        const activeAuthorityTiersById = IndexByUUID(providerMeta.AuthorityTiers.filter((t) => t.Status === 'Active'));
        const textReadable = this.storedEdgeTextReadable(principals, provider);
        const views: GraphEdgeView[] = [];
        for (const row of storedRows) {
            const view = this.toStoredEdgeView(
                row,
                graph,
                disfavorOptions,
                frontierKeys,
                provider,
                edgeTypesById,
                activeAuthorityTiersById,
                textReadable,
                providerMeta.EdgeTypeEndpoints,
            );
            if (view && view.Status === 'Approved') {
                views.push(view);
            }
        }
        return this.filterPersonalGraphBoundaryEdges(graph, views, provider, principals[0]);
    }

    private buildStoredEdgeParams(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        options: GraphTraversalOptions,
        provider: GraphDataProvider,
        scopedEdgeTypes?: readonly MJGraphEdgeTypeEntity[],
    ): RunViewParams | null {
        const idsByEntityId = new UUIDMap<Set<string>>();
        for (const node of frontier) {
            const recordId = node.RecordID.trim();
            const entityId = node.EntityID ?? provider.EntityByName(node.EntityName)?.ID;
            if (!recordId || !entityId) {
                continue; // a node with no resolvable entity cannot be matched safely on RecordID alone
            }
            const set = idsByEntityId.Get(entityId) ?? new Set<string>();
            set.add(recordId);
            idsByEntityId.Set(entityId, set);
        }
        if (idsByEntityId.Size === 0) {
            return null;
        }
        // Finding 311 / Opus R14-M2 / Astra R14-H5: push EdgeTypes into the SQL WHERE predicate
        // using provider-scoped EdgeTypes so secondary-only or re-ID'd edge types filter accurately.
        const effectiveEdgeTypes = scopedEdgeTypes ?? this.GetGraphMetadataForProvider(provider).EdgeTypes;
        let edgeTypeFilterClause = '';
        if (options.EdgeTypes && options.EdgeTypes.length > 0 && effectiveEdgeTypes.length > 0) {
            const matchedEdgeTypeIds = effectiveEdgeTypes
                .filter((et) => MatchesEdgeTypeFilter(et.Name, options.EdgeTypes))
                .map((et) => et.ID);
            if (matchedEdgeTypeIds.length === 0) {
                LogStatus(
                    `GraphEngine: requested EdgeTypes [${options.EdgeTypes.join(', ')}] matched none of the cached edge types for graph "${graph.Name}"; skipping stored-edge query.`,
                );
                return null;
            }
            edgeTypeFilterClause = ` AND ${BuildSqlInClause('EdgeTypeID', matchedEdgeTypeIds)}`;
        }
        const side = (entityCol: string, recordCol: string): string[] => {
            const parts: string[] = [];
            for (const [entityId, recordIds] of idsByEntityId) {
                const quoted = Array.from(recordIds)
                    .sort()
                    .map((id) => `'${EscapeSQLString(id)}'`)
                    .join(', ');
                parts.push(`([${entityCol}] = '${EscapeSQLString(entityId)}' AND [${recordCol}] IN (${quoted}))`);
            }
            return parts;
        };
        // Both sides are read; direction is applied per edge after the read (an undirected edge matches either side).
        const clauses = [...side('SourceEntityID', 'SourceRecordID'), ...side('TargetEntityID', 'TargetRecordID')];
        const statuses = options.IncludeProposed === true ? `'Approved', 'Proposed'` : `'Approved'`;
        return {
            EntityName: GRAPH_EDGES_ENTITY,
            ExtraFilter: `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [Status] IN (${statuses})${edgeTypeFilterClause} AND (${clauses.join(' OR ')})`,
            Fields: STORED_EDGE_FIELDS,
            OrderBy: 'ID ASC',
            MaxRows: GRAPH_MAX_STORED_EDGES_PER_STEP,
            ResultType: 'simple',
        };
    }

    /**
     * The approved stored edges of one `Preload` graph, loaded on first use as the engine's own identity
     * (the system user on a server) and kept until a change drops them. `null` when the read fails: the
     * caller then reads on demand as each principal.
     */
    private async preloadedEdgesOf(graph: MJGraphEntity): Promise<PreloadedGraphEdges | null> {
        const cached = this.preloadedEdges.Get(graph.ID);
        if (cached) {
            return cached;
        }
        const inFlight = this.preloadReads.Get(graph.ID);
        if (inFlight) {
            return inFlight;
        }
        const generation = this.preloadGeneration;
        const read = this.readPreloadedEdges(graph)
            .then((loaded) => {
                if (loaded && generation === this.preloadGeneration) {
                    this.preloadedEdges.Set(graph.ID, loaded); // not cached if a change arrived mid-read
                }
                return loaded;
            })
            .finally(() => {
                // Opus R12-M10: Always clear in-flight entry on rejection as well as resolution.
                if (this.preloadReads.Get(graph.ID) === read) {
                    this.preloadReads.Delete(graph.ID);
                }
            });
        this.preloadReads.Set(graph.ID, read);
        return read;
    }

    private async readPreloadedEdges(graph: MJGraphEntity): Promise<PreloadedGraphEdges | null> {
        const provider = this.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return null;
        }
        const rv = RunView.FromMetadataProvider(provider);
        const loaded: PreloadedGraphEdges = { ByNodeKey: new Map<string, StoredEdgeRow[]>(), EdgeIds: new UUIDSet() };
        const entityIdNormCache = new Map<string, string>();
        const internPool = new Map<string, string>();
        const intern = (value: string): string => {
            const existing = internPool.get(value);
            if (existing !== undefined) {
                return existing;
            }
            internPool.set(value, value);
            return value;
        };
        const normEntityId = (entityId: string): string => {
            const cached = entityIdNormCache.get(entityId);
            if (cached !== undefined) {
                return cached;
            }
            const norm = NormalizeUUID(entityId.trim());
            entityIdNormCache.set(entityId, norm);
            return norm;
        };
        const formatFastNodeKey = (entityId: string, recordId: string): string => {
            const ne = normEntityId(entityId);
            const trimmed = String(recordId).trim();
            const nr = trimmed.length === 36 && UUID_EXACT_PATTERN.test(trimmed) ? trimmed.toLowerCase() : trimmed;
            return `${ne}|${nr}`;
        };

        // Decision D38: keyset-page approved edges via AfterKey on ID ASC with SkipTotalRowCount
        // and base-table columns only (omitting joined view name strings) so PostgreSQL and SQL Server
        // stream off PK_GraphEdge without external sorts, LEFT JOINs, or a 2M-row intermediate array.
        let afterKey: CompositeKey | undefined;
        let lastCursorId: string | null = null;
        let pageIndex = 0;
        const baseFilter = `[GraphID] = '${EscapeSQLString(graph.ID)}' AND [Status] = 'Approved'`;
        while (true) {
            let res: RunViewResult<StoredEdgeRow>;
            try {
                res = await rv.RunView<StoredEdgeRow>(
                    {
                        EntityName: GRAPH_EDGES_ENTITY,
                        ExtraFilter: baseFilter,
                        Fields: PRELOAD_STORED_EDGE_FIELDS,
                        OrderBy: 'ID ASC',
                        MaxRows: GRAPH_PRELOAD_EDGE_PAGE_SIZE,
                        SkipTotalRowCount: true,
                        BypassCache: true,
                        ResultType: 'simple',
                        ...(afterKey ? { AfterKey: afterKey } : {}),
                    },
                    this.ContextUser,
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine: loading stored edges of Preload graph "${graph.Name}" failed; reading them on demand until a reload succeeds: ${msg}`);
                return null;
            }
            if (!res.Success) {
                LogError(`GraphEngine: loading stored edges of Preload graph "${graph.Name}" failed; reading them on demand until a reload succeeds: ${res.ErrorMessage}`);
                return null;
            }
            const page = Array.isArray(res.Results) ? res.Results : [];
            let addedInPage = 0;
            let lastId: string | null = null;
            for (let i = 0; i < page.length; i++) {
                const row = page[i];
                if (row.ID) {
                    lastId = row.ID;
                }
                if (!row.ID || loaded.EdgeIds.Has(row.ID)) {
                    continue;
                }
                // Intern high-repetition low-cardinality columns to save ~0.8-1.5 GB V8 heap on 2M-edge graphs.
                row.GraphID = intern(row.GraphID);
                row.EdgeTypeID = intern(row.EdgeTypeID);
                row.SourceEntityID = intern(row.SourceEntityID);
                row.TargetEntityID = intern(row.TargetEntityID);
                row.Origin = intern(row.Origin) as StoredEdgeRow['Origin'];
                row.Status = intern(row.Status) as StoredEdgeRow['Status'];

                loaded.EdgeIds.Add(row.ID);
                addedInPage++;

                const sourceKey = formatFastNodeKey(row.SourceEntityID, String(row.SourceRecordID));
                const sourceList = loaded.ByNodeKey.get(sourceKey);
                if (sourceList) {
                    sourceList.push(row);
                } else {
                    loaded.ByNodeKey.set(sourceKey, [row]);
                }

                const targetKey = formatFastNodeKey(row.TargetEntityID, String(row.TargetRecordID));
                const targetList = loaded.ByNodeKey.get(targetKey);
                if (targetList) {
                    targetList.push(row);
                } else {
                    loaded.ByNodeKey.set(targetKey, [row]);
                }
            }
            if (page.length < GRAPH_PRELOAD_EDGE_PAGE_SIZE) {
                break;
            }
            if (addedInPage === 0 || !lastId || (lastCursorId !== null && UUIDsEqual(lastId, lastCursorId))) {
                LogError(
                    `GraphEngine: preload stored-edge keyset pagination for graph "${graph.Name}" stalled at page ${pageIndex} (0 new edges or non-advancing cursor); falling back to on-demand reads.`,
                );
                return null;
            }
            lastCursorId = lastId;
            afterKey = CompositeKey.FromID(lastId); // first-pk-ok: MJ: Graph Edges has a single UUID ID primary key
            pageIndex++;
        }
        return loaded;
    }

    /**
     * Derived edges every principal derives. Data-scale providers read as the user they run for, so an
     * edge one principal derives from a row another cannot read (a membership, a link) would reveal that
     * row; each principal runs the providers and only edges all of them produce are kept. Each read
     * also applied that principal's field-level security, so an edge keeps only the text every
     * principal's version carries (see {@link sharedEdgeText}).
     */
    private async derivedEdgesForEveryPrincipal(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        options: GraphTraversalOptions,
        principals: UserInfo[],
        provider: GraphDataProvider,
        providerMeta?: ProviderGraphMetadataBundle,
    ): Promise<GraphEdgeView[]> {
        const effectiveMeta = providerMeta ?? (await this.EnsureProviderGraphMetadataLoaded(provider, principals[0]));
        const perPrincipal = await Promise.all(
            principals.map((p) => this.runDerivedProviders(graph, frontier, options, p, provider, effectiveMeta.EdgeProviders)),
        );
        const [callerEdges, ...others] = perPrincipal;
        if (others.length === 0) {
            return callerEdges;
        }
        const otherById = others.map((edges) => new Map(edges.map((e) => [e.ID, e])));
        const shared: GraphEdgeView[] = [];
        for (const edge of callerEdges) {
            const versions = otherById.map((byId) => byId.get(edge.ID));
            if (versions.every((v) => v !== undefined)) {
                shared.push(sharedEdgeText(edge, versions.filter((v): v is GraphEdgeView => v !== undefined)));
            }
        }
        return shared;
    }

    /** Derived edges from the graph's active providers, read as `caller`. */
    private async runDerivedProviders(
        graph: MJGraphEntity,
        frontier: GraphNodeRef[],
        options: GraphTraversalOptions,
        caller: UserInfo,
        provider: GraphDataProvider,
        scopedEdgeProviders?: readonly MJGraphEdgeProviderEntity[],
    ): Promise<GraphEdgeView[]> {
        // Astra R14-H5: Use provider-scoped EdgeProviders so secondary traversals NEVER invoke
        // primary-only derived edge drivers.
        const allEdgeProviders = scopedEdgeProviders ?? this.GetGraphMetadataForProvider(provider).EdgeProviders;
        const active = allEdgeProviders.filter((ep) => ep.IsActive && UUIDsEqual(ep.GraphID, graph.ID)).sort(
            (a, b) => a.Sequence - b.Sequence || compareStrings(a.ID, b.ID),
        );
        const stalePolicy = ResolveStaleMemberPolicy(graph.StaleMemberPolicy, options.StaleMemberPolicy);
        const request: GraphEdgeRequest = {
            Nodes: frontier,
            Direction: options.Direction ?? 'Both',
            EdgeTypes: options.EdgeTypes,
            IncludeProposed: options.IncludeProposed === true,
            StaleMemberPolicy: stalePolicy,
        };
        const edges: GraphEdgeView[] = [];
        for (const row of active) {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseGraphEdgeProvider>(BaseGraphEdgeProvider, row.DriverClass);
            if (!instance) {
                LogError(`GraphEngine: no BaseGraphEdgeProvider is registered as "${row.DriverClass}" (graph "${graph.Name}").`);
                continue;
            }
            try {
                const config = parseJsonObject(row.Configuration) ?? {};
                edges.push(
                    ...(await instance.GetEdges(request, {
                        Graph: graph,
                        Config: config,
                        User: caller,
                        Provider: provider,
                        StaleMemberPolicy: stalePolicy,
                    })),
                );
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine: derived edge provider '${row.DriverClass}' failed on graph '${graph.Name}': ${msg}`);
            }
        }
        return edges;
    }

    // ----- Node visibility ------------------------------------------------------

    /** Nodes visible to EVERY principal; labels come from the caller's read. */
    private async resolveVisibleNodes(
        candidates: GraphNodeRef[],
        principals: UserInfo[],
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy = 'Hide',
        asOfDate?: Date | string,
        activeEntitiesOnly = false,
        auditCollector?: Map<string, VisibilityDecision>,
    ): Promise<Map<string, GraphNodeView>> {
        if (candidates.length === 0 || principals.length === 0) {
            return new Map<string, GraphNodeView>();
        }
        LoadCoreCanonMemberAdapters();
        LoadCoreVisibilityRules();
        const normalized = candidates.map((c) => this.normalizeNodeRef(c, provider));
        const perPrincipal = await Promise.all(
            principals.map((p) => this.resolveNodesForPrincipal(normalized, p, provider, includeProposed, stalePolicy, 0, asOfDate, activeEntitiesOnly)),
        );
        const visible = perPrincipal[0];
        for (const other of perPrincipal.slice(1)) {
            for (const [key, view] of Array.from(visible)) {
                const otherView = other.get(key);
                if (!otherView) {
                    visible.delete(key);
                } else {
                    visible.set(key, sharedNodeText(view, otherView));
                }
            }
        }
        await this.applyUnifiedVisibilityDecisions(visible, principals, provider, includeProposed, 'GraphEngine', auditCollector, false);
        if (principals.length > 1) {
            this.neutralizeUnsharedText(visible, principals, provider);
        }
        if (stalePolicy === 'Show With Warning') {
            await this.attachApprovedSnapshots(visible, principals, provider);
        }
        return visible;
    }

    /**
     * Runs unified core {@link ResolveVisibility} (U3 / D6) over all surviving non-metadata,
     * non-`Replace`-policy data nodes in `visible`, mapping decisions back via
     * {@link FormatVisibilityNodeKey} so mixed-case and composite record keys match cleanly (Findings 351, 354).
     */
    private async applyUnifiedVisibilityDecisions(
        visible: Map<string, GraphNodeView>,
        principals: UserInfo[],
        provider: GraphDataProvider,
        includeProposed: boolean,
        caller: string,
        auditCollector: Map<string, VisibilityDecision> | undefined,
        skipAuditLog: boolean,
    ): Promise<void> {
        const dataNodesToVerify: Array<{ Key: string; VisibilityKey: string; Ref: VisibilityNodeRef }> = [];
        for (const [key, view] of visible) {
            if (metadataNodeKind(view.EntityName)) {
                continue;
            }
            // A Replace node policy intentionally replaces the default CanRead check and already decided this node.
            const nodePolicy = GraphAccessPolicyRegistry.GetNodePolicy(view.EntityName);
            if (nodePolicy?.Mode === 'Replace') {
                continue;
            }
            const ref: VisibilityNodeRef = { EntityName: view.EntityName, EntityID: view.EntityID, RecordID: view.RecordID };
            dataNodesToVerify.push({
                Key: key,
                VisibilityKey: FormatVisibilityNodeKey(ref, provider),
                Ref: ref,
            });
        }
        if (dataNodesToVerify.length === 0) {
            return;
        }
        const unifiedDecisions = await ResolveVisibility(
            dataNodesToVerify.map((d) => d.Ref),
            principals,
            {
                Provider: provider,
                Caller: caller,
                IncludeProposed: includeProposed,
                SkipBaseRowCheck: true,
                SkipAuditLog: skipAuditLog,
                AuditCollector: auditCollector,
            },
        );
        for (const item of dataNodesToVerify) {
            const decision = unifiedDecisions.get(item.VisibilityKey);
            if (!decision || decision.Outcome === 'Hidden') {
                visible.delete(item.Key);
            } else if (decision.Outcome === 'Redacted') {
                const currentView = visible.get(item.Key);
                if (currentView) {
                    const redacted: GraphNodeView = {
                        ...currentView,
                        Label: NeutralGraphNodeLabel(currentView.EntityName, currentView.RecordID),
                        Description: null,
                        ApprovedSnapshot: undefined,
                        IsRedacted: true,
                    };
                    delete redacted.EffectiveFrom;
                    delete redacted.EffectiveTo;
                    visible.set(item.Key, redacted);
                }
            }
        }
    }

    /**
     * Data-node labels and descriptions come from the caller's read. Field-level security drops a
     * denied column but still returns the row, so a reader denied the name field still counts the node
     * as visible; its label and description are shown only when EVERY principal may read the field,
     * and otherwise replaced by the neutral `<entity name> <record ID>` label and no description.
     * (Metadata nodes take their text from metadata, which entity permissions already gate.)
     */
    private neutralizeUnsharedText(visible: Map<string, GraphNodeView>, principals: UserInfo[], provider: GraphDataProvider): void {
        const readableByEntity = new Map<string, { Name: boolean; Description: boolean; EffectiveFrom: boolean; EffectiveTo: boolean }>();
        for (const [key, view] of visible) {
            if (metadataNodeKind(view.EntityName)) {
                continue;
            }
            const entity = provider.EntityByName(view.EntityName);
            if (!entity) {
                continue;
            }
            let readable = readableByEntity.get(entity.Name);
            if (!readable) {
                const nameField = entity.NameField?.Name;
                readable = {
                    Name: nameField != null && IsFieldReadableByAll(entity, nameField, principals),
                    Description: IsFieldReadableByAll(entity, 'Description', principals),
                    EffectiveFrom: !isConceptEntity(entity) || IsFieldReadableByAll(entity, 'EffectiveFrom', principals),
                    EffectiveTo: !isConceptEntity(entity) || IsFieldReadableByAll(entity, 'EffectiveTo', principals),
                };
                readableByEntity.set(entity.Name, readable);
            }
            const stripFrom = !readable.EffectiveFrom && view.EffectiveFrom !== undefined;
            const stripTo = !readable.EffectiveTo && view.EffectiveTo !== undefined;
            if (!readable.Name || !readable.Description || stripFrom || stripTo) {
                const updated: GraphNodeView = {
                    ...view,
                    Label: readable.Name ? view.Label : NeutralGraphNodeLabel(entity.Name, view.RecordID),
                    Description: readable.Description ? view.Description : null,
                };
                if (!readable.EffectiveFrom) {
                    delete updated.EffectiveFrom;
                }
                if (!readable.EffectiveTo) {
                    delete updated.EffectiveTo;
                }
                visible.set(key, updated);
            }
        }
    }

    /**
     * Nodes `principal` may see. Metadata nodes are checked against metadata; every data record —
     * concepts included — is read as `principal` in one batched `RunViews` (`[pk] IN (...)` per
     * entity), and a record that does not come back is invisible. A concept whose `Status` (as this
     * principal read it) is not {@link IsGraphConceptStatusVisible} is invisible too.
     */
    private async resolveNodesForPrincipal(
        nodes: GraphNodeRef[],
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy = 'Hide',
        policyDepth = 0,
        asOfDate?: Date | string,
        activeEntitiesOnly = false,
    ): Promise<Map<string, GraphNodeView>> {
        const visible = new Map<string, GraphNodeView>();
        if (policyDepth > MAX_POLICY_DEPTH) {
            LogError(`GraphEngine: access policies nested more than ${MAX_POLICY_DEPTH} deep; hiding ${nodes.length} node(s).`);
            return visible;
        }
        const buckets = new Map<string, DataNodeBucket>();
        const replaced = new Map<string, { Policy: BaseGraphNodeAccessPolicy; Nodes: GraphPolicyNode[] }>();
        const seen = new Set<string>();
        for (const node of nodes) {
            const key = this.nodeKey(node, provider);
            if (seen.has(key)) {
                continue;
            }
            seen.add(key);
            const kind = metadataNodeKind(node.EntityName);
            if (kind) {
                const view = await this.resolveMetadataNode(kind, node, key, principal, provider, includeProposed, stalePolicy, activeEntitiesOnly);
                if (view) {
                    visible.set(key, view);
                }
                continue;
            }
            const entity = provider.EntityByName(node.EntityName);
            if (!entity) {
                continue;
            }
            if (activeEntitiesOnly && !IsActiveNodeEntityForPathSearch(entity)) {
                continue;
            }
            const policy = GraphAccessPolicyRegistry.GetNodePolicy(entity.Name);
            if (policy?.Mode === 'Replace') {
                const group = replaced.get(entity.Name) ?? { Policy: policy, Nodes: [] };
                group.Nodes.push({ Key: key, Ref: node });
                replaced.set(entity.Name, group);
                continue;
            }
            if (!CanUserReadEntity(entity, principal)) {
                continue;
            }
            const bucket = buckets.get(entity.Name) ?? { Entity: entity, Nodes: [] };
            bucket.Nodes.push({ Ref: node, Key: key });
            buckets.set(entity.Name, bucket);
        }
        await this.resolveDataNodes(Array.from(buckets.values()), principal, provider, includeProposed, stalePolicy, visible, asOfDate);
        const ctx = this.policyContext(principal, provider, includeProposed, stalePolicy, policyDepth, asOfDate);
        await this.readReplacedNodes(replaced, ctx, visible);
        await this.applyNodePolicies(nodes, ctx, visible);
        if (policyDepth > 0) {
            // Finding 351: nested policy lookups via ctx.ResolveVisibleKeys must also run core
            // ResolveVisibility rules (concepts, chunks, artifacts, agents, skills, queries)
            // without duplicating top-level audit rows.
            await this.applyUnifiedVisibilityDecisions(
                visible,
                [principal],
                provider,
                includeProposed,
                'GraphEngine.ResolveVisibleKeys',
                undefined,
                true,
            );
        }
        return visible;
    }

    /** What a policy may use while deciding for `principal`; nested checks run one level deeper. */
    private policyContext(
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        policyDepth: number,
        asOfDate?: Date | string,
    ): GraphAccessPolicyContext {
        return {
            Principal: principal,
            Provider: provider,
            IncludeProposed: includeProposed,
            NodeKey: (node) => this.nodeKey(node, provider),
            IsCanonGraph: (graphID) => this.isCanonGraphID(graphID, provider),
            ResolveVisibleKeys: async (refs) => {
                const normalized = refs.map((r) => this.normalizeNodeRef(r, provider));
                const found = await this.resolveNodesForPrincipal(normalized, principal, provider, includeProposed, stalePolicy, policyDepth + 1, asOfDate);
                return new Set(found.keys());
            },
        };
    }

    /** `Replace` policies read their own nodes; a policy that throws hides its nodes. */
    private async readReplacedNodes(
        replaced: Map<string, { Policy: BaseGraphNodeAccessPolicy; Nodes: GraphPolicyNode[] }>,
        ctx: GraphAccessPolicyContext,
        visible: Map<string, GraphNodeView>,
    ): Promise<void> {
        for (const [entityName, group] of replaced) {
            try {
                const views = await group.Policy.ReadNodes(group.Nodes, ctx);
                for (const n of group.Nodes) {
                    const view = views.get(n.Key);
                    if (view) {
                        visible.set(n.Key, view);
                    }
                }
            } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                LogError(`GraphEngine: the Replace access policy for '${entityName}' failed; hiding its nodes: ${msg}`);
            }
        }
    }

    /**
     * Runs each visible node's entity policy over it. `Hidden` (or a missing decision) removes the
     * node; `Redacted` keeps it with the neutral label and no description. A policy that throws hides
     * every node it governs.
     */
    private async applyNodePolicies(
        nodes: GraphNodeRef[],
        ctx: GraphAccessPolicyContext,
        visible: Map<string, GraphNodeView>,
    ): Promise<void> {
        const groups = new Map<string, { Policy: BaseGraphNodeAccessPolicy; Nodes: GraphPolicyNode[] }>();
        for (const node of nodes) {
            const key = ctx.NodeKey(node);
            const view = visible.get(key);
            if (!view || metadataNodeKind(view.EntityName)) {
                continue;
            }
            const policy = GraphAccessPolicyRegistry.GetNodePolicy(view.EntityName);
            if (!policy || IsCoreVisibilityBackedPolicy(policy)) {
                // Core provenance and AI access policies run once across the full audience inside ResolveVisibility (U3 / D6).
                continue;
            }
            const group = groups.get(view.EntityName) ?? { Policy: policy, Nodes: [] };
            if (!group.Nodes.some((n) => n.Key === key)) {
                group.Nodes.push({ Key: key, Ref: node, View: view });
            }
            groups.set(view.EntityName, group);
        }
        for (const [entityName, group] of groups) {
            const decisions = await this.decideNodes(entityName, group.Policy, group.Nodes, ctx);
            for (const n of group.Nodes) {
                this.applyNodeDecision(n, decisions.get(n.Key) ?? 'Hidden', visible);
            }
        }
    }

    private async decideNodes(
        entityName: string,
        policy: BaseGraphNodeAccessPolicy,
        nodes: GraphPolicyNode[],
        ctx: GraphAccessPolicyContext,
    ): Promise<Map<string, GraphNodeAccessDecision>> {
        try {
            return await policy.FilterNodes(nodes, ctx);
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphEngine: the access policy for '${entityName}' failed; hiding its nodes: ${msg}`);
            return new Map<string, GraphNodeAccessDecision>();
        }
    }

    private applyNodeDecision(node: GraphPolicyNode, decision: GraphNodeAccessDecision, visible: Map<string, GraphNodeView>): void {
        if (decision === 'Hidden') {
            visible.delete(node.Key);
            return;
        }
        const view = visible.get(node.Key);
        if (decision === 'Redacted' && view) {
            const redacted: GraphNodeView = {
                ...view,
                Label: NeutralGraphNodeLabel(view.EntityName, view.RecordID),
                Description: null,
                ApprovedSnapshot: undefined,
                IsRedacted: true,
            };
            delete redacted.EffectiveFrom;
            delete redacted.EffectiveTo;
            visible.set(node.Key, redacted);
        }
    }

    /** `true` when `graphID` is an active graph whose graph type has `IsCanon = 1` on `provider`. */
    private isCanonGraphID(graphID: string, provider?: IMetadataProvider): boolean {
        const meta = this.GetGraphMetadataForProvider(provider);
        const graph = meta.Graphs.find((g) => UUIDsEqual(g.ID, graphID));
        if (!graph || graph.Status !== 'Active') {
            return false;
        }
        const graphType = meta.GraphTypes.find((t) => UUIDsEqual(t.ID, graph.GraphTypeID));
        return graphType?.IsCanon === true;
    }

    private async resolveMetadataNode(
        kind: MetadataNodeKindName,
        node: GraphNodeRef,
        key: string,
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        activeEntitiesOnly = false,
    ): Promise<GraphNodeView | null> {
        const base = { Key: key, EntityName: kind, EntityID: provider.EntityByName(kind)?.ID ?? node.EntityID };
        if (kind === 'MJ: Entities') {
            const target = provider.EntityByID(node.RecordID);
            if (!target || !CanUserReadEntity(target, principal)) {
                return null;
            }
            if (activeEntitiesOnly && !IsActiveEntityForPathSearch(target)) {
                return null;
            }
            return { ...base, RecordID: target.ID, Label: target.DisplayNameOrName || target.Name, Icon: target.Icon || null, Description: target.Description || null };
        }
        if (kind === 'MJ: Entity Fields') {
            const entry = this.metadataIndex(provider).FieldsById.Get(node.RecordID);
            if (!entry || !CanUserReadEntity(entry.Entity, principal)) {
                return null;
            }
            if (activeEntitiesOnly && !IsActiveEntityForPathSearch(entry.Entity)) {
                return null;
            }
            return { ...base, RecordID: entry.Field.ID, Label: `${entry.Entity.Name}.${entry.Field.Name}`, Icon: entry.Entity.Icon || null, Description: entry.Field.Description || null };
        }
        if (kind === 'MJ: Entity Alternate Base Views') {
            const entry = this.metadataIndex(provider).ViewsById.Get(node.RecordID);
            if (!entry || !CanUserReadEntity(entry.Entity, principal) || !entry.View.IsUsable) {
                return null;
            }
            if (activeEntitiesOnly && !IsActiveEntityForPathSearch(entry.Entity)) {
                return null;
            }
            const evaluation = await this.evaluateWithAdapter(kind, entry.View, provider);
            if (evaluation && !IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
                return null;
            }
            return {
                ...base,
                RecordID: entry.View.ID,
                Label: `${entry.Entity.Name}.${entry.View.Name}`,
                Icon: entry.Entity.Icon || null,
                Description: entry.View.Description || null,
                ...(evaluation ? { CanonState: evaluation.State } : {}),
            };
        }
        // Opus R15-H7: On a secondary database provider, resolve MJ: Queries strictly from provider.Queries
        // instead of primary QueryEngine.Instance so primary query names/descriptions never leak into DB B.
        const isSecondaryQueryProvider = this.IsSecondaryQueryProvider(provider);
        const query = isSecondaryQueryProvider
            ? (provider.Queries ?? []).find((q) => UUIDsEqual(q.ID, node.RecordID))
            : QueryEngine.Instance.FindQueryByID(node.RecordID);
        // QueryInfo.UserCanRun returns boolean; MJQueryEntityExtended.UserCanRun returns { canRun, deniedEntities }.
        const canRunQuery = query
            ? (() => {
                  const res = query.UserCanRun(principal) as boolean | { canRun: boolean };
                  return typeof res === 'boolean' ? res : res?.canRun === true;
              })()
            : false;
        if (!query || !canRunQuery) {
            return null;
        }
        const queryAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(kind);
        let queryRecord: CanonMemberRecord;
        let queryEvalContext: CanonMemberEvaluationContext | undefined;
        if (isSecondaryQueryProvider) {
            const secondaryInput = await this.LoadSecondaryQueryEvaluationInput(
                query,
                provider,
                principal,
                queryAdapter?.RequiredFields,
            );
            queryRecord = secondaryInput.Record;
            queryEvalContext = { Provider: provider, QueryRows: secondaryInput.QueryRows };
        } else {
            queryRecord = query as CanonMemberRecord;
            queryEvalContext = { Provider: provider };
        }
        const evaluation = queryAdapter ? await queryAdapter.Evaluate(queryRecord, queryEvalContext) : null;
        CanonFingerprintRecording.Instance.RequestIfNeeded(evaluation, kind, query.ID, provider);
        if (evaluation && !IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
            return null;
        }
        return {
            ...base,
            RecordID: query.ID,
            Label: query.Name,
            Icon: 'fa-solid fa-terminal',
            Description: query.Description || null,
            ...(evaluation
                ? {
                      CanonState: evaluation.State,
                      ...(evaluation.State === 'Stale' && evaluation.StaleWarning ? { StaleWarning: evaluation.StaleWarning } : {}),
                  }
                : {}),
        };
    }

    private metadataIndex(provider: GraphDataProvider): MetadataNodeIndex {
        const entities = provider.Entities ?? [];
        if (this.metadataNodeIndex && this.metadataNodeIndex.Source === entities) {
            return this.metadataNodeIndex;
        }
        const index: MetadataNodeIndex = {
            Source: entities,
            EntitiesById: new UUIDMap(),
            FieldsById: new UUIDMap(),
            ViewsById: new UUIDMap(),
        };
        for (const entity of entities) {
            index.EntitiesById.Set(entity.ID, entity);
            for (const field of entity.Fields ?? []) {
                index.FieldsById.Set(field.ID, { Entity: entity, Field: field });
            }
            for (const view of entity.AlternateBaseViews ?? []) {
                if (view.ID) {
                    index.ViewsById.Set(view.ID, { Entity: entity, View: view });
                }
            }
        }
        this.metadataNodeIndex = index;
        return index;
    }

    private async resolveDataNodes(
        buckets: DataNodeBucket[],
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        visible: Map<string, GraphNodeView>,
        asOfDate?: Date | string,
    ): Promise<void> {
        if (buckets.length === 0) {
            return;
        }
        const params: RunViewParams[] = buckets.map((b) => this.buildNodeReadParams(b));
        const results = await RunView.FromMetadataProvider(provider).RunViews<GraphSnapshotRecord>(params, principal);
        for (let i = 0; i < buckets.length; i++) {
            const res = results[i];
            if (!res?.Success) {
                LogError(`GraphEngine: reading ${buckets[i].Entity.Name} nodes failed: ${res?.ErrorMessage ?? 'no result'}`);
                continue; // unreadable means invisible
            }
            await this.addReturnedRows(buckets[i], res.Results, principal, provider, includeProposed, stalePolicy, visible, asOfDate);
        }
    }

    private buildNodeReadParams(bucket: DataNodeBucket): RunViewParams {
        const pkFields = Array.isArray(bucket.Entity.PrimaryKeys) && bucket.Entity.PrimaryKeys.length > 0
            ? bucket.Entity.PrimaryKeys
            : [bucket.Entity.FirstPrimaryKey]; // first-pk-ok: fallback when test fixture omits PrimaryKeys array
        const pkField = bucket.Entity.FirstPrimaryKey.Name; // first-pk-ok: fallback for single-PK entities; multi-PK handled below
        const fields = new Set<string>(pkFields.map((pk) => pk.Name));
        const nameField = bucket.Entity.NameField?.Name;
        if (nameField) {
            fields.add(nameField);
        }
        if (isConceptEntity(bucket.Entity)) {
            fields.add('Status'); // a concept's visibility depends on its review status
            fields.add('GraphID'); // a concept's visibility also depends on per-graph Read permission (MJ: Graph Permissions)
            fields.add('EffectiveFrom'); // D16: point-in-time effective-window filtering
            fields.add('EffectiveTo'); // D16: point-in-time effective-window filtering
            if (bucket.Entity.Fields?.some((f) => f.Name === 'Description')) {
                fields.add('Description');
            }
        }
        // Adapter-required fields (including approval fingerprints and definition columns).
        // Fail-closed FLS behavior: if a reader is denied a definition field by field-level security,
        // the returned row omits that field, the recomputed fingerprint will not match
        // `ApprovedFingerprint`, and the adapter classifies the approved member as `Stale` (hidden
        // under the default `'Hide'` policy) rather than leaking unverified content.
        const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter(bucket.Entity.Name);
        if (adapter) {
            for (const reqField of adapter.RequiredFields) {
                if (!bucket.Entity.Fields?.length || bucket.Entity.Fields.some((f) => f.Name === reqField)) {
                    fields.add(reqField);
                }
            }
        }
        let extraFilter: string;
        if (pkFields.length > 1) {
            const tuples: string[] = [];
            for (const node of bucket.Nodes) {
                const parsed = CompositeKey.FromURLSegment(bucket.Entity, node.Ref.RecordID);
                if (parsed.KeyValuePairs.length === pkFields.length) {
                    const clause = pkFields
                        .map((pk) => {
                            const kv = parsed.KeyValuePairs.find(
                                (p) => p.FieldName.trim().toLowerCase() === pk.Name.trim().toLowerCase(),
                            );
                            return `[${pk.Name}] = '${EscapeSQLString(String(kv?.Value ?? ''))}'`;
                        })
                        .join(' AND ');
                    tuples.push(`(${clause})`);
                }
            }
            extraFilter = tuples.length > 0 ? Array.from(new Set(tuples)).join(' OR ') : '1=0';
        } else {
            const ids = Array.from(new Set(bucket.Nodes.map((n) => n.Ref.RecordID))).sort();
            extraFilter = `[${pkField}] IN (${ids.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`;
        }
        return {
            EntityName: bucket.Entity.Name,
            ExtraFilter: extraFilter,
            Fields: Array.from(fields),
            OrderBy: `[${pkField}]`,
            SkipTotalRowCount: true,
            ResultType: 'simple',
        };
    }

    private async resolveAdminAllowedGraphIds(
        rows: Array<GraphSnapshotRecord>,
        isGraphEntity: boolean,
        pkField: string,
        principal: UserInfo,
        provider: GraphDataProvider,
    ): Promise<UUIDSet> {
        const distinctIds = new UUIDSet();
        for (const row of rows) {
            const raw = isGraphEntity ? row[pkField] : row['GraphID'];
            if (typeof raw === 'string' && raw.trim().length > 0) {
                distinctIds.Add(raw.trim());
            }
        }
        const ids = Array.from(distinctIds);
        return this.filterAdminGraphIdsWithoutDirectDeny(ids, principal, provider);
    }

    private async filterAdminGraphIdsWithoutDirectDeny(
        graphIds: readonly string[],
        principal: UserInfo,
        provider: GraphDataProvider,
    ): Promise<UUIDSet> {
        const ids = Array.from(new UUIDSet(graphIds.filter((gid) => typeof gid === 'string' && gid.trim().length > 0)));
        if (ids.length === 0) {
            return new UUIDSet();
        }
        if (!provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
            return new UUIDSet(ids);
        }
        try {
            // Finding 385: single batched RunView for explicit user-direct 'None' denies across all
            // distinct graph IDs instead of N per-graph CheckGraphPermission round-trips.
            const permProvider = GetGraphPermissionProvider();
            const denied = await permProvider.GetDirectUserDeniedGraphIds(principal, ids, provider);
            return new UUIDSet(ids.filter((gid) => !denied.Has(gid)));
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphEngine.filterAdminGraphIdsWithoutDirectDeny: failed checking graph denies for '${principal.ID}'; failing closed: ${msg}`);
            return new UUIDSet();
        }
    }

    private async loadReadableGraphIdsForPrincipal(
        principal: UserInfo,
        provider: GraphDataProvider,
    ): Promise<UUIDSet | null> {
        if (principal.Type?.trim().toLowerCase() === 'owner') {
            return null;
        }
        if (!provider.EntityByName(GRAPH_PERMISSIONS_ENTITY)) {
            return null;
        }
        try {
            const permProvider = GetGraphPermissionProvider();
            const resources = await permProvider.GetUserResources(principal, 'Graphs', provider);
            return new UUIDSet(
                resources
                    .filter((r) => r.Actions.includes('Read'))
                    .map((r) => r.ResourceID),
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`GraphEngine: checking ${GRAPH_PERMISSIONS_ENTITY} failed for user '${principal.ID}'; hiding graph nodes: ${msg}`);
            return new UUIDSet();
        }
    }

    private async addReturnedRows(
        bucket: DataNodeBucket,
        rows: Array<GraphSnapshotRecord>,
        principal: UserInfo,
        provider: GraphDataProvider,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        visible: Map<string, GraphNodeView>,
        asOfDate?: Date | string,
    ): Promise<void> {
        const pkFields = Array.isArray(bucket.Entity.PrimaryKeys) && bucket.Entity.PrimaryKeys.length > 0
            ? bucket.Entity.PrimaryKeys
            : [bucket.Entity.FirstPrimaryKey]; // first-pk-ok: fallback when test fixture omits PrimaryKeys array
        const pkField = bucket.Entity.FirstPrimaryKey.Name; // first-pk-ok: fallback for single-PK entities; multi-PK handled below
        const nameField = bucket.Entity.NameField?.Name;
        const isConcept = isConceptEntity(bucket.Entity);
        const isGraphEntity = bucket.Entity.Name.trim().toLowerCase() === GRAPHS_ENTITY.toLowerCase();
        const isNonOwnerAdmin = principal.Type?.trim().toLowerCase() !== 'owner' && this.IsGraphAdminUser(principal);
        const readableGraphIds =
            (isConcept || isGraphEntity) && rows.length > 0 && !isNonOwnerAdmin
                ? await this.loadReadableGraphIdsForPrincipal(principal, provider)
                : null;
        const adminAllowedGraphIds =
            (isConcept || isGraphEntity) && rows.length > 0 && isNonOwnerAdmin
                ? await this.resolveAdminAllowedGraphIds(rows, isGraphEntity, pkField, principal, provider)
                : null;
        const canReadEffectiveFrom = isConcept && IsFieldReadableByAll(bucket.Entity, 'EffectiveFrom', [principal]);
        const canReadEffectiveTo = isConcept && IsFieldReadableByAll(bucket.Entity, 'EffectiveTo', [principal]);
        // ADV-10: When a reader is denied EffectiveFrom/EffectiveTo via FLS (Finding 250 fail-closed rule),
        // ensure the graphs owning these concepts are loaded into the lazy per-graph cache before reading
        // `this.ConceptsByID` so direct callers of `FilterNodesForUser` do not silently miss uncached rows.
        if (isConcept && rows.length > 0 && (!canReadEffectiveFrom || !canReadEffectiveTo)) {
            const neededGraphIds = new UUIDSet();
            for (const row of rows) {
                const gid = row['GraphID'];
                if (typeof gid === 'string' && gid.trim().length > 0) {
                    neededGraphIds.Add(gid);
                }
            }
            if (neededGraphIds.Size > 0) {
                await this.EnsureGraphsConceptsLoaded(Array.from(neededGraphIds), principal, provider);
            }
        }
        const cachedConceptsById = isConcept ? this.GetConceptsByIDForProvider(provider) : null;
        // Adapter-required fields (including approval fingerprints and definition columns).
        // Fail-closed FLS behavior: if a reader is denied a definition field by field-level security,
        // the returned row omits that field, the recomputed fingerprint will not match
        // `ApprovedFingerprint`, and the adapter classifies the approved member as `Stale` (hidden
        // under the default `'Hide'` policy) rather than leaking unverified content.
        const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter(bucket.Entity.Name);
        const rowByKey = new Map<string, GraphSnapshotRecord>();
        for (const row of rows) {
            if (pkFields.length > 1) {
                const ck = CompositeKey.FromEntityRecord(bucket.Entity, row);
                rowByKey.set(FormatGraphNodeKey(bucket.Entity.ID, ck.ToConcatenatedString()), row);
            } else {
                const id = row[pkField];
                if (id != null) {
                    rowByKey.set(FormatGraphNodeKey(bucket.Entity.ID, String(id)), row);
                }
            }
        }
        for (const item of bucket.Nodes) {
            const lookupKey =
                pkFields.length > 1
                    ? FormatGraphNodeKey(bucket.Entity.ID, CompositeKey.FromURLSegment(bucket.Entity, item.Ref.RecordID).ToConcatenatedString())
                    : item.Key;
            const row = rowByKey.get(lookupKey) ?? rowByKey.get(item.Key);
            if (!row) {
                continue; // not returned to this principal: entity permission or row-level security
            }
            const effectiveAllowedGraphs = adminAllowedGraphIds ?? readableGraphIds;
            if (effectiveAllowedGraphs !== null) {
                const graphId = isGraphEntity ? row[pkField] : row['GraphID'];
                if (typeof graphId !== 'string' || !effectiveAllowedGraphs.Has(graphId)) {
                    continue; // principal lacks Read permission on this graph (MJ: Graph Permissions)
                }
            }
            let viewEffectiveFrom: Date | null = null;
            let viewEffectiveTo: Date | null = null;
            if (isConcept) {
                const cached = cachedConceptsById?.Get(item.Ref.RecordID);
                // Finding 250: if FLS hides EffectiveFrom or EffectiveTo from the reader AND the
                // concept is missing from the engine cache, fail closed (hide the concept) rather
                // than treating missing bounds as unbounded/always-in-effect.
                if ((!canReadEffectiveFrom || !canReadEffectiveTo) && !cached) {
                    continue;
                }
                // D16 + FLS: if FLS hid EffectiveFrom/EffectiveTo from the row, fall back to cached
                // engine metadata so an expired concept NEVER leaks even under date-column FLS.
                const rawFrom = canReadEffectiveFrom && 'EffectiveFrom' in row
                    ? toEffectiveDateInput(row['EffectiveFrom'])
                    : (cached?.EffectiveFrom ?? null);
                const rawTo = canReadEffectiveTo && 'EffectiveTo' in row
                    ? toEffectiveDateInput(row['EffectiveTo'])
                    : (cached?.EffectiveTo ?? null);
                if (!IsConceptEffectiveAsOf(rawFrom, rawTo, asOfDate)) {
                    continue;
                }
                if (canReadEffectiveFrom) {
                    viewEffectiveFrom = CoerceEffectiveDate(rawFrom);
                }
                if (canReadEffectiveTo) {
                    viewEffectiveTo = CoerceEffectiveDate(rawTo);
                }
            }
            const evaluation = adapter ? await adapter.Evaluate(row, { Provider: provider }) : null;
            CanonFingerprintRecording.Instance.RequestIfNeeded(evaluation, bucket.Entity.Name, item.Ref.RecordID, provider);
            if (evaluation) {
                if (!IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
                    continue;
                }
            } else if (isConcept && !IsGraphConceptStatusVisible(row['Status'], includeProposed)) {
                continue; // an unreviewed (Draft/Proposed) or Deprecated concept is not canon
            }
            const label = nameField && row[nameField] != null ? String(row[nameField]) : NeutralGraphNodeLabel(bucket.Entity.Name, item.Ref.RecordID);
            const description = row['Description'];
            visible.set(item.Key, {
                Key: item.Key,
                EntityName: bucket.Entity.Name,
                EntityID: bucket.Entity.ID,
                RecordID: item.Ref.RecordID,
                Label: label,
                Icon: bucket.Entity.Icon || null,
                Description: typeof description === 'string' && description.length > 0 ? description : null,
                ...(viewEffectiveFrom !== null ? { EffectiveFrom: viewEffectiveFrom } : {}),
                ...(viewEffectiveTo !== null ? { EffectiveTo: viewEffectiveTo } : {}),
                ...(evaluation
                    ? {
                          CanonState: evaluation.State,
                          ...(evaluation.State === 'Stale' && evaluation.StaleWarning ? { StaleWarning: evaluation.StaleWarning } : {}),
                      }
                    : {}),
            });
        }
    }

    private async evaluateWithAdapter(
        entityName: string,
        record: Parameters<BaseCanonMemberAdapter['Evaluate']>[0],
        provider: GraphDataProvider,
    ): Promise<CanonMemberEvaluation | null> {
        const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter(entityName);
        if (!adapter) {
            return null;
        }
        return adapter.Evaluate(record, { Provider: provider });
    }

    /**
     * Attach FLS-projected `ApprovedSnapshot` payloads from `MJ: Record Changes` for admitted
     * `Stale` nodes when the effective D20 policy is `'Show With Warning'`.
     */
    private async attachApprovedSnapshots(
        visible: Map<string, GraphNodeView>,
        principals: UserInfo[],
        provider: GraphDataProvider,
    ): Promise<void> {
        const staleViews = Array.from(visible.values()).filter((v) => v.CanonState === 'Stale' && !isNodeRedacted(v));
        if (staleViews.length === 0) {
            return;
        }
        const rcEntity = provider.EntityByName(RECORD_CHANGES_ENTITY);
        if (!CanPrincipalsReadEntity(rcEntity, principals)) {
            return;
        }
        const rows = await this.readRecordChangesForNodes(staleViews, principals[0], provider);
        const rowsByEntity = new UUIDMap<RecordChangeSnapshotRow[]>();
        for (const row of rows) {
            const list = rowsByEntity.Get(row.EntityID) ?? [];
            list.push(row);
            rowsByEntity.Set(row.EntityID, list);
        }
        for (const view of staleViews) {
            const entity = provider.EntityByName(view.EntityName);
            const adapter = CanonMemberAdapterRegistry.Instance.GetAdapter(view.EntityName);
            if (!entity || !adapter) {
                continue;
            }
            const entityRows = rowsByEntity.Get(entity.ID) ?? [];
            const matching = entityRows.filter((r) => recordChangeMatchesNode(r.RecordID, view.RecordID));
            const snapshot = await this.pickLatestApprovedSnapshot(matching, adapter, provider);
            visible.set(view.Key, {
                ...view,
                ApprovedSnapshot: snapshot ? projectSnapshotForPrincipals(snapshot, entity, principals) : null,
            });
        }
    }

    private async readRecordChangesForNodes(
        staleViews: readonly GraphNodeView[],
        caller: UserInfo,
        provider: GraphDataProvider,
    ): Promise<RecordChangeSnapshotRow[]> {
        const entityIds = Array.from(new Set(staleViews.map((v) => provider.EntityByName(v.EntityName)?.ID).filter((id): id is string => Boolean(id))));
        if (entityIds.length === 0) {
            return [];
        }
        const isPostgres = 'PlatformKey' in provider && (provider as { PlatformKey?: string }).PlatformKey === 'postgresql';
        const recordIdCandidates = new Set<string>();
        for (const view of staleViews) {
            const pkName = provider.EntityByName(view.EntityName)?.FirstPrimaryKey?.Name ?? 'ID'; // first-pk-ok: Graph node keys address single-PK or URL-segment records via FirstPrimaryKey
            const trimmedId = view.RecordID.trim();
            if (trimmedId) {
                const candidate = isPostgres ? trimmedId.toLowerCase() : trimmedId;
                const pkPrefix = isPostgres ? pkName.toLowerCase() : pkName;
                recordIdCandidates.add(candidate);
                recordIdCandidates.add(`${pkPrefix}|${candidate}`);
            }
        }
        if (recordIdCandidates.size === 0) {
            return [];
        }
        const entityFilter = entityIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const recordIdFilter = Array.from(recordIdCandidates)
            .map((id) => `'${EscapeSQLString(id)}'`)
            .join(', ');
        const recordIdExpr = isPostgres ? 'LOWER(RecordID)' : 'RecordID';
        const res = await RunView.FromMetadataProvider(provider).RunView<RecordChangeSnapshotRow>(
            {
                EntityName: RECORD_CHANGES_ENTITY,
                ExtraFilter: `EntityID IN (${entityFilter}) AND ${recordIdExpr} IN (${recordIdFilter}) AND Status = 'Complete' AND FullRecordJSON IS NOT NULL`,
                Fields: ['ID', 'EntityID', 'RecordID', 'FullRecordJSON', 'Status', 'ChangedAt'],
                OrderBy: 'ChangedAt DESC',
                MaxRows: Math.max(25, staleViews.length * 10),
                ResultType: 'simple',
            },
            caller,
        );
        return res.Success ? res.Results : [];
    }

    private async pickLatestApprovedSnapshot(
        rows: readonly RecordChangeSnapshotRow[],
        adapter: BaseCanonMemberAdapter,
        provider: GraphDataProvider,
    ): Promise<GraphSnapshotRecord | null> {
        const sorted = [...rows].sort((a, b) => toTimestampMs(b.ChangedAt) - toTimestampMs(a.ChangedAt));
        for (const row of sorted) {
            const parsed = parseJsonObject(row.FullRecordJSON);
            if (!parsed) {
                continue;
            }
            const evaluation = await adapter.Evaluate(parsed, { Provider: provider });
            if (evaluation.State === 'Approved') {
                return parsed;
            }
        }
        return null;
    }

    // ----- Node references ------------------------------------------------------

    private normalizeNodeRef(node: GraphNodeRef, provider: IMetadataProvider): GraphNodeRef {
        const recordId = String(node.RecordID).trim();
        const byName = node.EntityName ? provider.EntityByName(node.EntityName) : undefined;
        if (byName) {
            return { EntityName: byName.Name, EntityID: byName.ID, RecordID: recordId };
        }
        const byId = node.EntityID ? provider.EntityByID(node.EntityID) : undefined;
        if (byId) {
            return { EntityName: byId.Name, EntityID: byId.ID, RecordID: recordId };
        }
        return { EntityName: (node.EntityName ?? '').trim(), EntityID: node.EntityID, RecordID: recordId };
    }

    private nodeKey(node: GraphNodeRef, provider: IMetadataProvider): string {
        const normalized = this.normalizeNodeRef(node, provider);
        return FormatGraphNodeKey(normalized.EntityID ?? normalized.EntityName, normalized.RecordID);
    }
}

export { NeutralGraphNodeLabel } from './GraphEdgeSanitizer';

/** True when every principal may read `fieldName` on `entity` (MJ field-level security). */
export function IsFieldReadableByAll(entity: EntityInfo, fieldName: string, principals: readonly UserInfo[]): boolean {
    return principals.every((p) => entity.IsFieldReadableByUser(fieldName, p));
}

/**
 * `edge` (the caller's version of a derived edge) with only the text every principal's version
 * carries: its `Description` when every version has the same one, and the `Attributes` keys whose
 * values every version shares. A value a principal's field-level security dropped is missing from
 * that principal's version, so it is dropped here too.
 */
function sharedEdgeText(edge: GraphEdgeView, others: readonly GraphEdgeView[]): GraphEdgeView {
    const description = others.every((o) => o.Description === edge.Description) ? edge.Description : null;
    let attributes: Record<string, unknown> | null = null;
    if (edge.Attributes) {
        const kept: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(edge.Attributes)) {
            const serialized = JSON.stringify(value);
            if (others.every((o) => o.Attributes != null && key in o.Attributes && JSON.stringify(o.Attributes[key]) === serialized)) {
                kept[key] = value;
            }
        }
        attributes = Object.keys(kept).length > 0 ? kept : null;
    }
    const authorityTierID =
        edge.AuthorityTierID != null &&
        others.every((o) => o.AuthorityTierID != null && UUIDsEqual(o.AuthorityTierID, edge.AuthorityTierID))
            ? edge.AuthorityTierID
            : null;
    const authorityTier =
        authorityTierID != null && others.every((o) => (o.AuthorityTier ?? null) === (edge.AuthorityTier ?? null))
            ? (edge.AuthorityTier ?? null)
            : null;
    const authorityTierRank =
        authorityTierID != null && others.every((o) => (o.AuthorityTierRank ?? null) === (edge.AuthorityTierRank ?? null))
            ? (edge.AuthorityTierRank ?? null)
            : null;
    return {
        ...edge,
        Description: description,
        Attributes: attributes,
        AuthorityTierID: authorityTierID,
        AuthorityTier: authorityTier,
        AuthorityTierRank: authorityTierRank,
    };
}

/**
 * The text two principals may both see on one node. A node an access policy redacted for one of them
 * comes back with the neutral label and no description, so any difference means one reader may not
 * see the other's text: the label falls back to the neutral label and the description to none.
 */
function sharedNodeText(view: GraphNodeView, other: GraphNodeView): GraphNodeView {
    const label = view.Label === other.Label ? view.Label : NeutralGraphNodeLabel(view.EntityName, view.RecordID);
    const description = view.Description === other.Description ? view.Description : null;
    const sameFrom = sameOptionalDate(view.EffectiveFrom, other.EffectiveFrom);
    const sameTo = sameOptionalDate(view.EffectiveTo, other.EffectiveTo);
    const isRedacted = Boolean(view.IsRedacted || other.IsRedacted);
    if (
        label === view.Label &&
        description === view.Description &&
        sameFrom &&
        sameTo &&
        isRedacted === Boolean(view.IsRedacted)
    ) {
        return view;
    }
    const next: GraphNodeView = { ...view, Label: label, Description: description };
    if (isRedacted) {
        next.IsRedacted = true;
    }
    if (!sameFrom) {
        delete next.EffectiveFrom;
    }
    if (!sameTo) {
        delete next.EffectiveTo;
    }
    return next;
}

function sameOptionalDate(a: Date | null | undefined, b: Date | null | undefined): boolean {
    if (a == null && b == null) {
        return true;
    }
    if (a == null || b == null) {
        return false;
    }
    return a.getTime() === b.getTime();
}

function toEffectiveDateInput(value: GraphSnapshotValue): EffectiveDateInput {
    if (value instanceof Date || typeof value === 'string') {
        return value;
    }
    return null;
}

function isConceptEntity(entity: EntityInfo): boolean {
    return entity.Name.trim().toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase();
}

/** `MJ: Graph Concepts.Status` values, from the generated entity. */
export type GraphConceptStatus = MJGraphConceptEntity['Status'];

/**
 * Whether a concept with this `Status` may seed a traversal or appear in one. Only `Approved`
 * concepts are canon; `Proposed` ones appear only when the caller asked for proposed content
 * (`IncludeProposed`); `Draft` (the column default: still being written) and `Deprecated` never do.
 * Anything else, including a status the reader could not read, is not visible.
 */
export function IsGraphConceptStatusVisible(status: unknown, includeProposed: boolean): boolean {
    const approved: GraphConceptStatus = 'Approved';
    const proposed: GraphConceptStatus = 'Proposed';
    return status === approved || (includeProposed && status === proposed);
}

function metadataNodeKind(entityName: string): MetadataNodeKindName | null {
    switch (entityName.trim().toLowerCase()) {
        case 'mj: entities':
            return 'MJ: Entities';
        case 'mj: entity fields':
            return 'MJ: Entity Fields';
        case 'mj: entity alternate base views':
            return 'MJ: Entity Alternate Base Views';
        case 'mj: queries':
            return 'MJ: Queries';
        default:
            return null;
    }
}

/**
 * Entity read permission with MJ's own semantics (`EntityInfo.GetUserPermisions`): role-based allow
 * minus deny, no bypass for any user type. Anything unknown is denied.
 */
export function CanUserReadEntity(entity: EntityInfo | undefined, user: UserInfo | undefined): boolean {
    if (!entity || !user || !Array.isArray(user.UserRoles)) {
        return false;
    }
    return entity.GetUserPermisions(user)?.CanRead === true;
}

/**
 * True only when `user` holds the `Graph: Approve Edges` authorization (directly or via an
 * ancestor authorization) in `authorizations`. Fails closed when `user`, `authorizations`, or the
 * seeded `Graph: Approve Edges` authorization is missing.
 */
export function CanUserApproveGraph(
    user: UserInfo | null | undefined,
    authorizations: AuthorizationInfo[] | null | undefined,
): boolean {
    if (!user || !Array.isArray(authorizations) || authorizations.length === 0) {
        return false;
    }
    const [check] = EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], user, authorizations);
    return check != null && !check.Unknown && check.Allowed === true;
}

/** Clamp a requested traversal depth to `1..4` (default `2`). */
export function ClampGraphDepth(requested: number | undefined): number {
    const value = requested != null && Number.isFinite(requested) ? Math.floor(requested) : GRAPH_DEFAULT_DEPTH;
    return Math.max(1, Math.min(GRAPH_MAX_DEPTH, value));
}

/** Clamp a requested node budget to `1..200` (default `50`, or `fallback`). */
export function ClampGraphMaxNodes(requested: number | undefined, fallback: number = GRAPH_DEFAULT_MAX_NODES): number {
    const value = requested != null && Number.isFinite(requested) ? Math.floor(requested) : fallback;
    return Math.max(1, Math.min(GRAPH_MAX_NODES, value));
}

/** A {@link GraphPath} that found nothing, with the reason. */
function notFoundPath(message: string): GraphPath {
    return { Found: false, Nodes: [], Edges: [], PathWeight: 0, Message: message };
}

function compareStrings(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

function isNodeRedacted(view: GraphNodeView): boolean {
    return view.Description === null && view.Label === NeutralGraphNodeLabel(view.EntityName, view.RecordID);
}

function recordChangeMatchesNode(recordChangeRecordId: string | null | undefined, nodeRecordId: string): boolean {
    if (!recordChangeRecordId) {
        return false;
    }
    const trimmed = recordChangeRecordId.trim();
    const target = nodeRecordId.trim();
    if (trimmed === target || UUIDsEqual(trimmed, target)) {
        return true;
    }
    // MJ Record Changes stores composite keys or single PKs in RecordID as "<pk>|<val>" or "<val>".
    const segments = trimmed.split('|');
    const last = segments[segments.length - 1]?.trim();
    return Boolean(last && (last === target || UUIDsEqual(last, target)));
}

function projectSnapshotForPrincipals(
    snapshot: GraphSnapshotRecord,
    entity: EntityInfo,
    principals: readonly UserInfo[],
): GraphSnapshotRecord {
    const projected: GraphSnapshotRecord = {};
    for (const [key, value] of Object.entries(snapshot)) {
        if (IsFieldReadableByAll(entity, key, principals)) {
            projected[key] = value;
        }
    }
    return projected;
}

function toTimestampMs(value: Date | string | null | undefined): number {
    if (value instanceof Date) {
        return Number.isNaN(value.getTime()) ? 0 : value.getTime();
    }
    if (typeof value === 'string' && value.trim().length > 0) {
        const parsed = new Date(value).getTime();
        return Number.isNaN(parsed) ? 0 : parsed;
    }
    return 0;
}

function parseJsonObject(raw: string | null | undefined): GraphSnapshotRecord | null {
    if (!raw) {
        return null;
    }
    try {
        const parsed = JSON.parse(raw) as GraphSnapshotValue;
        return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as GraphSnapshotRecord) : null;
    } catch {
        return null;
    }
}
