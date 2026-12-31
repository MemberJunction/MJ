import { EmitConsolidatedVisibilityAuditEvent, EntityInfo, HasRegisteredVisibilityRule, IMetadataProvider, LogError, RunView, RunViewParams, UserInfo, type VisibilityDecision } from '@memberjunction/core';
import { BaseSingleton, EscapeSQLString, IndexByUUID, IsValidUUID, NormalizeUUID, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type { MJGraphConceptEntity, MJGraphEntity } from '../generated/entity_subclasses';
import type { MJGraphConceptEntityType } from '../generated/entities/__mj';
import { BrandKitEngine } from './BrandKitEngine';
import {
    FormatGraphNodeKey,
    IsGraphDataProvider,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphNodeView,
    type GraphPath,
    type GraphSubgraph,
    type GraphTraversalOptions,
} from '../graph/BaseGraphEdgeProvider';
import {
    CanPrincipalsReadEntity,
    CanUserReadEntity,
    ClampGraphDepth,
    ClampGraphMaxNodes,
    EntityReadRLSExemptOrMatchesFilterOnly,
    GraphEngine,
    IsActivePrincipal,
    IsCanonGraph,
    IsFieldReadableByAll,
    IsGraphConceptStatusVisible,
    UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID,
} from '../graph/GraphEngine';
import { GraphAccessPolicyRegistry } from '../graph/GraphAccessPolicy';
import { HasCustomGraphPermissionProvider } from '../custom/PermissionProviders/GraphPermissionProvider';
import { CoerceEffectiveDate, IsConceptEffectiveAsOf, ResolveEffectiveAsOfDate } from '../graph/EffectiveDateFilter';
import { RenderCanonDocumentMarkdown, type CanonDocumentOptions } from '../graph/CanonDocumentRenderer';
import {
    ExecuteSemanticConceptResolution,
    GetCanonSemanticSearchProvider,
    RegisterCanonSemanticSearchProvider,
    type ISemanticConceptSearchProvider,
    type ResolveConceptsSemanticOptions,
} from '../graph/CanonSemanticSearch';
import {
    RankSourcesForConcepts as rankSourcesForConceptsInGraph,
    ResolveSourceAuthorityForConcept as resolveSourceAuthorityForConceptInGraph,
    type ConceptSourceRanking,
    type RankSourcesForConceptsParams,
    type ResolvedConceptAuthority,
    type ResolveSourceAuthorityParams,
} from '../graph/ConceptAuthorityResolver';
import { ProposeEntityDomains, type DomainProposal, type ProposeEntityDomainsOptions } from '../graph/DomainClustering';
import { ClampMaxPaths, INVALID_HOPFIRST_MAXPATHS_MESSAGE, UNAVAILABLE_ENDPOINT_MESSAGE } from '../graph/WeightedPathFinder';
import type {
    GraphExpandedEdge,
    GraphExpandedNode,
    GraphExpansionParams,
    GraphExpansionResult,
    GraphNodeKind,
    GraphSeedNode,
    IGraphExpansionService,
} from '../graph/GraphExpansion';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const BRANDS_ENTITY = 'MJ: Brands';
const GRAPHS_ENTITY = 'MJ: Graphs';
const SCOPE_BATCH_CHUNK_SIZE = 200;
const PRIMARY_CANON_GRAPH_NAME = 'MJ Canon';
/** Concept matches used as seeds for one question. */
const MAX_CONCEPT_SEEDS = 5;

/** Score gap within which two non-exact concept matches count as tied (see {@link ClassifyConceptMatches}). */
export const CONCEPT_AMBIGUITY_MARGIN = 0.05;
/** Most tied candidates an ambiguous resolution reports. */
const MAX_AMBIGUOUS_CANDIDATES = 5;

/**
 * How a concept matched the text:
 * - `Exact`: the whole text is the concept's name or one of its synonyms.
 * - `Mention`: the text contains the name or a synonym (a question that names the concept).
 * - `Partial`: the text is a fragment of the name or a synonym ("AR" for "Open AR").
 * - `Token`: only some words overlap.
 * - `Semantic`: matched by vector similarity in Canon's configured embedding space (D64/D65).
 */
export type ConceptMatchKind = 'Exact' | 'Mention' | 'Partial' | 'Token' | 'Semantic';

/** One concept that matched the text, with how, how well, and which graph owns it (D52). */
export interface ConceptMatch {
    Node: GraphNodeView;
    Score: number;
    Kind: ConceptMatchKind;
    /** Name of the owning active graph for this concept (D52). */
    GraphName?: string;
    /** ID of the owning active graph for this concept (D52). */
    GraphID?: string;
    /** The concept's status when known, so a caller choosing between graphs sees each match's standing (D52 / Finding 56). */
    Status?: MJGraphConceptEntity['Status'];
}

/**
 * The outcome of resolving text to concepts:
 * - `Matched`: use `Matches` (best first). Several `Mention` matches mean the text names several
 *   concepts, which is not ambiguity.
 * - `Ambiguous`: the text is a fragment or a shared name that fits `Candidates` about equally well;
 *   the caller should ask which one is meant, or pass the concept explicitly.
 * - `NoMatch`: no concept the caller may see matched.
 */
export interface ConceptResolution {
    Status: 'Matched' | 'Ambiguous' | 'NoMatch';
    Matches: ConceptMatch[];
    /** The tied best matches when `Status` is `Ambiguous`; empty otherwise. */
    Candidates: ConceptMatch[];
    /** Semantic coverage score in `[0, 1]` (D44) when resolved semantically; `undefined` on lexical resolution. */
    CoverageScore?: number;
    /** Non-empty explanation when semantic search failed closed (e.g., Canon embedding unconfigured). */
    UnavailableReason?: string;
    /** True when vector candidate widening hit the safety ceiling with fewer than TopK visible hits (Finding 346 / D38). */
    CeilingReached?: boolean;
}

/**
 * Classify visible concept matches (best first) into a {@link ConceptResolution}. Pure.
 *
 * Ambiguous when two or more concepts match the whole text exactly (a name or synonym shared by
 * several concepts — returning every exact match per D52), or when the best match is only `Partial`,
 * `Token`, or `Semantic` and another concept scores within {@link CONCEPT_AMBIGUITY_MARGIN} of it.
 * A `Mention` is never ambiguous: a question that names two concepts is asking about both.
 */
export function ClassifyConceptMatches(matches: readonly ConceptMatch[]): ConceptResolution {
    if (matches.length === 0) {
        return { Status: 'NoMatch', Matches: [], Candidates: [] };
    }
    const top = matches[0];
    let tied: ConceptMatch[] = [];
    if (top.Kind === 'Exact') {
        tied = matches.filter((m) => m.Kind === 'Exact' && m.Score === top.Score);
    } else if (top.Kind === 'Partial' || top.Kind === 'Token' || top.Kind === 'Semantic') {
        tied = matches.filter((m) => m.Score >= top.Score - CONCEPT_AMBIGUITY_MARGIN);
    }
    if (tied.length >= 2) {
        const candidates = top.Kind === 'Exact' ? tied : tied.slice(0, MAX_AMBIGUOUS_CANDIDATES);
        return { Status: 'Ambiguous', Matches: [...matches], Candidates: candidates };
    }
    return { Status: 'Matched', Matches: [...matches], Candidates: [] };
}

/**
 * One end of a path request: a record (`EntityName` + `RecordID`), or a concept (`Concept` = its name,
 * a synonym, or its ID). A record reference wins when both are given.
 */
export interface GraphEndpointInput {
    EntityName?: string;
    RecordID?: string;
    Concept?: string;
}

/**
 * How a {@link GraphEndpointInput} resolved. A record reference always resolves; whether the caller
 * may see it is decided during traversal, so an unknown record and a hidden one look the same.
 */
export interface GraphEndpointResolution {
    Status: 'Resolved' | 'Ambiguous' | 'NotFound';
    Node?: GraphNodeRef;
    /** The tied concepts when `Status` is `Ambiguous`; empty otherwise. */
    Candidates: ConceptMatch[];
    /** The resolved concept (with its graph) when a concept name, synonym or ID resolved; absent for record endpoints. */
    Match?: ConceptMatch;
}

/**
 * The outcome of {@link CanonGraphEngine.FindPathBetween}:
 * - `Found` / `NoPath`: both endpoints resolved; `Path` is the search result.
 * - `AmbiguousEndpoint` / `EndpointNotFound`: `Endpoint` says which side; `Candidates` lists the
 *   concepts an ambiguous one fits. No search ran.
 * - `GraphNotFound`: the graph is unknown or not active.
 */
export interface GraphPathRequestResult {
    Status:
        | 'Found'
        | 'NoPath'
        | 'NodeLimitReached'
        | 'EndpointUnavailable'
        | 'InvalidParameter'
        | 'AmbiguousEndpoint'
        | 'EndpointNotFound'
        | 'GraphNotFound';
    Path: GraphPath;
    Endpoint?: 'From' | 'To';
    /** `true` when frontier expansion stopped at `MaxNodes` (Finding 273). */
    LimitReached?: boolean;
    Candidates: ConceptMatch[];
    /** The graph the path was searched in, when a search ran (set by {@link CanonGraphEngine.FindPathAcrossGraphs}). */
    GraphName?: string;
    /** Alternative ranked paths beyond the top `Path` when `MaxPaths > 1` (MJ #6956). */
    AlternativePaths?: GraphPath[];
}

/**
 * Structured Canon explanation for an `MJ: Entities` record (`Get Entity Details` canon section).
 */
export interface CanonEntityExplanation {
    EntityName: string;
    /** Concepts this entity `Describes` (Entity --Describes--> Concept). */
    DescribedConcepts: GraphNodeView[];
    /** Alternate base views that `Subsets` this entity. */
    AlternateBaseViews: GraphNodeView[];
    /** Queries with a `Reads` edge to this entity. */
    ReadingQueries: GraphNodeView[];
    /** Queries that `Measures` a concept this entity describes. */
    MeasuringQueries: GraphNodeView[];
    Edges: GraphEdgeView[];
}

/**
 * Structured Canon explanation for an `MJ: Graph Concepts` record.
 */
export interface CanonConceptExplanation {
    Concept: GraphNodeView;
    /** Owning active graph name for this concept (D52). */
    GraphName: string;
    /** Owning active graph ID for this concept (D52). */
    GraphID: string;
    Specification: string | null;
    Synonyms: string[];
    AuthorityTier: string | null;
    ConceptType: string;
    /** Inclusive effective start timestamp when readable under FLS (D16). */
    EffectiveFrom?: Date | null;
    /** Inclusive effective end timestamp when readable under FLS (D16). */
    EffectiveTo?: Date | null;
    Subgraph: GraphSubgraph;
}

/**
 * Structured result of {@link CanonGraphEngine.ExplainConcept} (Decision D52).
 *
 * Reuses {@link ConceptResolution} (`Status: 'Matched' | 'Ambiguous' | 'NoMatch'`, `Matches`,
 * `Candidates` — each carrying its owning `GraphName` and `GraphID`) and attaches `Explanation`
 * when `Status === 'Matched'`. Never silently picks one concept when multiple visible concepts
 * share the same name across graphs.
 */
export interface ExplainConceptResult extends ConceptResolution {
    /** Detailed concept explanation when `Status === 'Matched'`; `null` when `'Ambiguous'` or `'NoMatch'`. */
    Explanation: CanonConceptExplanation | null;
}

/** Options for {@link CanonGraphEngine.FindConcepts}. */
export interface FindConceptsOptions {
    /** Optional single graph name or ID to search; combined with `GraphNames` when both are given. */
    GraphName?: string;
    /** Graphs to search; the active canon graphs when omitted. */
    GraphNames?: readonly string[];
    /** Readers besides the caller who must also be able to see each concept. */
    AudienceReaders?: readonly UserInfo[];
    /** When `true`, `Proposed` concepts match alongside `Approved` ones (`false` by default). */
    IncludeProposed?: boolean;
    /** Point-in-time date for filtering concepts by `[EffectiveFrom, EffectiveTo]` (D16; default today). */
    AsOfDate?: Date | string;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
    /** @deprecated Use {@link Provider}. */
    provider?: IMetadataProvider;
}

/** Options for {@link CanonGraphEngine.CanonContext}. */
export interface CanonContextOptions extends GraphTraversalOptions {
    /** Optional single graph name or ID to scope concept matching and expansion to. */
    GraphName?: string;
    /** Optional list of graph names or IDs to scope concept matching and expansion to. */
    GraphNames?: readonly string[];
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
}

/** Options for {@link CanonGraphEngine.ExplainEntity}. */
export interface ExplainEntityOptions {
    /** Optional single graph name or ID to scope the explanation to. */
    GraphName?: string;
    /** Optional list of graph names or IDs to scope the explanation to. */
    GraphNames?: readonly string[];
    /** Readers besides the caller who must also be able to see returned nodes and edges. */
    AudienceReaders?: readonly UserInfo[];
    /** When `true`, include `Proposed` concepts and edges alongside `Approved` ones (`false` by default). */
    IncludeProposed?: boolean;
    /** Point-in-time date for filtering concepts by `[EffectiveFrom, EffectiveTo]` (D16; default today). */
    AsOfDate?: Date | string;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
}

/** Options for {@link CanonGraphEngine.ExplainConcept}. */
export interface ExplainConceptOptions {
    /** Optional single graph name or ID to scope the concept lookup to. */
    GraphName?: string;
    /** Optional list of graph names or IDs to scope the concept lookup to. */
    GraphNames?: readonly string[];
    /** Readers besides the caller who must also be able to see the concept and its subgraph. */
    AudienceReaders?: readonly UserInfo[];
    /** When `true`, `Proposed` concepts match alongside `Approved` ones (`false` by default). */
    IncludeProposed?: boolean;
    /** Point-in-time date for filtering concepts by `[EffectiveFrom, EffectiveTo]` (D16; default today). */
    AsOfDate?: Date | string;
    /** Optional metadata provider override. */
    Provider?: IMetadataProvider;
}

/** A polymorphic `(EntityName, RecordID)` target used by {@link CanonGraphEngine.GetGraphsForScope} and {@link CanonGraphEngine.GetGraphsForScopes}. */
export interface GraphScopeRef {
    EntityName: string;
    RecordID: string;
}

/** Options controlling polymorphic scope graph lookups on {@link CanonGraphEngine}. */
export interface GetGraphsForScopeOptions {
    /** Optional caller user context for RLS and per-graph `Read` permission filtering. */
    User?: UserInfo;
    /** Optional audience readers whose `Read` permissions must also hold when `User` is supplied. */
    AudienceReaders?: readonly UserInfo[];
    /** Optional metadata/RunView provider override (defaults to `GraphEngine.Instance.ProviderToUse`). */
    Provider?: IMetadataProvider;
    /** When `true`, also returns organization-wide graphs (`ScopeEntityID IS NULL AND ScopeRecordID IS NULL`). Default `false`. */
    IncludeOrgWide?: boolean;
    /** When `true`, includes `Disabled` graphs alongside `Active` graphs. Default `false`. */
    IncludeDisabled?: boolean;
}

/** Options for {@link CanonGraphEngine.GetGraphsForBrand}. */
export interface GetGraphsForBrandOptions extends GetGraphsForScopeOptions {
    /**
     * When `true`, walks `Brand.ParentBrandID` ancestors cached in `BrandKitEngine.Instance.Brands`
     * and resolves graphs scoped to the brand or any ancestor brand in a single batched lookup.
     * Default `false`.
     */
    IncludeParentBrands?: boolean;
}

/** The concept columns a caller reads when a concept is explained. */
type ConceptDetailRow = Pick<
    MJGraphConceptEntityType,
    'ID' | 'Name' | 'Description' | 'Specification' | 'Synonyms' | 'AuthorityTier' | 'ConceptType' | 'Graph' | 'Status' | 'EffectiveFrom' | 'EffectiveTo'
>;

/**
 * Canon conveniences over {@link GraphEngine} (`GraphType.IsCanon`, searching every active Canon
 * graph the caller can read with no graph preferred over another per D52).
 *
 * Every method that returns concepts, graphs, or nodes to a caller checks them AS THE CALLER through
 * `GraphEngine.FilterNodesForUser` (row-level security applies); the engine's cached concepts are
 * used only to find candidates.
 */
export class CanonGraphEngine extends BaseSingleton<CanonGraphEngine> {
    protected constructor() {
        super();
    }

    public static get Instance(): CanonGraphEngine {
        return super.getInstance<CanonGraphEngine>();
    }

    /** Register (or clear with `null`) the semantic concept search provider for this process. */
    public static RegisterSemanticSearchProvider(provider: ISemanticConceptSearchProvider | null): void {
        RegisterCanonSemanticSearchProvider(provider);
    }

    /** Retrieve the registered semantic concept search provider, or `null` if unconfigured. */
    public static GetSemanticSearchProvider(): ISemanticConceptSearchProvider | null {
        return GetCanonSemanticSearchProvider();
    }

    /** Register (or clear with `null`) the semantic concept search provider for this process. */
    public RegisterSemanticSearchProvider(provider: ISemanticConceptSearchProvider | null): void {
        RegisterCanonSemanticSearchProvider(provider);
    }

    /** Retrieve the registered semantic concept search provider, or `null` if unconfigured. */
    public GetSemanticSearchProvider(): ISemanticConceptSearchProvider | null {
        return GetCanonSemanticSearchProvider();
    }

    /** Make sure the lazily configured {@link GraphEngine} (and secondary-provider metadata bundle) is loaded. */
    public async EnsureConfigured(user: UserInfo, provider?: IMetadataProvider): Promise<void> {
        await GraphEngine.Instance.Config(false, user, provider);
        if (provider) {
            await GraphEngine.Instance.EnsureProviderGraphMetadataLoaded(provider, user);
        }
    }

    /**
     * Returns `MJ: Graphs` scoped to the polymorphic target `(entityName, recordId)` via
     * `Graph.ScopeEntityID` and `Graph.ScopeRecordID` using a batched `RunViews` lookup.
     *
     * Requires an authenticated caller (`UserInfo` positional argument or `options.User` /
     * `options.AudienceReaders`), enforcing entity read access, row-level security, and per-graph
     * `Read` permissions. Fails closed (`[]`) before querying when no active principal is supplied.
     */
    public async GetGraphsForScope(
        entityName: string,
        recordId: string,
        userOrOptions?: UserInfo | GetGraphsForScopeOptions,
        maybeOptions?: GetGraphsForScopeOptions,
    ): Promise<MJGraphEntity[]> {
        const parsed = parseScopeLookupArgs(userOrOptions, maybeOptions);
        if (parsed.PrincipalRejected) {
            return [];
        }
        const options = parsed.Options;
        const trimmedEntity = entityName?.trim() ?? '';
        const trimmedRecord = recordId?.trim() ?? '';
        if (!trimmedEntity || !trimmedRecord) {
            return options.IncludeOrgWide
                ? this.GetGraphsForScopes([], options)
                : [];
        }
        return this.GetGraphsForScopes([{ EntityName: trimmedEntity, RecordID: trimmedRecord }], options);
    }

    /**
     * Batched polymorphic scope lookup: resolves `MJ: Graphs` matching any `(EntityName, RecordID)`
     * pair in `scopes` (plus org-wide graphs when `IncludeOrgWide` is true) in a single `RunViews` batch.
     * Fails closed (`[]`) before querying when no active caller or `AudienceReaders` principal can be established.
     */
    public async GetGraphsForScopes(
        scopes: readonly GraphScopeRef[],
        userOrOptions?: UserInfo | GetGraphsForScopeOptions,
        maybeOptions?: GetGraphsForScopeOptions,
    ): Promise<MJGraphEntity[]> {
        const parsed = parseScopeLookupArgs(userOrOptions, maybeOptions);
        if (parsed.PrincipalRejected) {
            return [];
        }
        const options = parsed.Options;
        const principals = resolveScopeLookupPrincipals(options);
        if (principals.length === 0) {
            LogError('CanonGraphEngine: refusing scope graph lookup without an established principal.');
            return [];
        }
        const provider = options.Provider ?? GraphEngine.Instance.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return [];
        }

        const graphsEntity = provider.EntityByName(GRAPHS_ENTITY);
        if (!graphsEntity || !CanPrincipalsReadEntity(graphsEntity, principals)) {
            return [];
        }

        const recordIdsByEntityId = new Map<string, { EntityInfo: EntityInfo; RecordIds: string[] }>();
        const seenScopeKeys = new Set<string>();

        for (const scope of scopes) {
            const name = scope.EntityName?.trim() ?? '';
            const recId = scope.RecordID?.trim() ?? '';
            if (!name || !recId) {
                continue;
            }
            const entityInfo = provider.EntityByName(name);
            if (!entityInfo) {
                continue;
            }
            const scopeKey = `${entityInfo.ID.toLowerCase()}|${IsValidUUID(recId) ? recId.toLowerCase() : recId}`;
            if (seenScopeKeys.has(scopeKey)) {
                continue;
            }
            seenScopeKeys.add(scopeKey);
            let bucket = recordIdsByEntityId.get(entityInfo.ID.toLowerCase());
            if (!bucket) {
                bucket = { EntityInfo: entityInfo, RecordIds: [] };
                recordIdsByEntityId.set(entityInfo.ID.toLowerCase(), bucket);
            }
            bucket.RecordIds.push(recId);
        }

        if (recordIdsByEntityId.size === 0 && !options.IncludeOrgWide) {
            return [];
        }

        const statusClause = options.IncludeDisabled ? '' : ` AND [Status] = 'Active'`;
        const runViewBatch: RunViewParams[] = [];

        for (const bucket of recordIdsByEntityId.values()) {
            const { uuidIds, exactIds } = partitionScopeRecordIds(bucket.RecordIds);
            for (let i = 0; i < uuidIds.length; i += SCOPE_BATCH_CHUNK_SIZE) {
                const chunk = uuidIds.slice(i, i + SCOPE_BATCH_CHUNK_SIZE);
                const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                runViewBatch.push({
                    EntityName: GRAPHS_ENTITY,
                    ExtraFilter: `[ScopeEntityID] = '${EscapeSQLString(bucket.EntityInfo.ID)}' AND LOWER([ScopeRecordID]) IN (${inList})${statusClause}`,
                    ResultType: 'entity_object',
                });
            }
            for (let i = 0; i < exactIds.length; i += SCOPE_BATCH_CHUNK_SIZE) {
                const chunk = exactIds.slice(i, i + SCOPE_BATCH_CHUNK_SIZE);
                const inList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
                runViewBatch.push({
                    EntityName: GRAPHS_ENTITY,
                    ExtraFilter: `[ScopeEntityID] = '${EscapeSQLString(bucket.EntityInfo.ID)}' AND [ScopeRecordID] IN (${inList})${statusClause}`,
                    ResultType: 'entity_object',
                });
            }
        }

        if (options.IncludeOrgWide) {
            const orgFilter = `[ScopeEntityID] IS NULL AND [ScopeRecordID] IS NULL${statusClause}`;
            runViewBatch.push({
                EntityName: GRAPHS_ENTITY,
                ExtraFilter: orgFilter,
                ResultType: 'entity_object',
            });
        }

        if (runViewBatch.length === 0) {
            return [];
        }

        const primaryPrincipal = principals[0];
        const results = await RunView.FromMetadataProvider(provider).RunViews<MJGraphEntity>(
            runViewBatch,
            primaryPrincipal,
        );

        const candidatesById = new Map<string, MJGraphEntity>();
        const seenIds = new UUIDSet();

        for (const res of results) {
            if (!res.Success || !res.Results) {
                continue;
            }
            for (const graph of res.Results) {
                if (!options.IncludeDisabled && graph.Status !== 'Active') {
                    continue;
                }
                if (!matchesScopeTargets(graph, recordIdsByEntityId, options.IncludeOrgWide === true)) {
                    continue;
                }
                if (!seenIds.Has(graph.ID)) {
                    seenIds.Add(graph.ID);
                    candidatesById.set(graph.ID.toLowerCase(), graph);
                }
            }
        }

        const matched = Array.from(candidatesById.values()).sort((a, b) => compareText(a.Name ?? '', b.Name ?? ''));
        if (principals.length === 0 || matched.length === 0) {
            return [];
        }
        return this.filterReadableGraphsAllowingStatus(matched, principals[0], {
            ...options,
            AudienceReaders: principals.slice(1),
        });
    }

    /**
     * Convenience helper returning `MJ: Graphs` scoped to an `MJ: Brands` record (`brandId`).
     * Delegates to {@link GetGraphsForScopes} (batched `RunViews` lookup). When `IncludeParentBrands`
     * is enabled, also includes graphs scoped to `ParentBrandID` ancestors cached in `BrandKitEngine`.
     */
    public async GetGraphsForBrand(
        brandId: string,
        userOrOptions?: UserInfo | GetGraphsForBrandOptions,
        maybeOptions?: GetGraphsForBrandOptions,
    ): Promise<MJGraphEntity[]> {
        const parsed = parseScopeLookupArgs<GetGraphsForBrandOptions>(userOrOptions, maybeOptions);
        if (parsed.PrincipalRejected) {
            return [];
        }
        const options = parsed.Options;
        const trimmedBrandId = brandId?.trim() ?? '';
        if (!trimmedBrandId) {
            return options.IncludeOrgWide
                ? this.GetGraphsForScopes([], options)
                : [];
        }

        const scopes: GraphScopeRef[] = [{ EntityName: BRANDS_ENTITY, RecordID: trimmedBrandId }];
        if (options.IncludeParentBrands) {
            const visited = new UUIDSet([trimmedBrandId]);
            let parentId = BrandKitEngine.Instance.GetBrand(trimmedBrandId)?.ParentBrandID ?? null;
            while (parentId && !visited.Has(parentId)) {
                visited.Add(parentId);
                scopes.push({ EntityName: BRANDS_ENTITY, RecordID: parentId });
                parentId = BrandKitEngine.Instance.GetBrand(parentId)?.ParentBrandID ?? null;
            }
        }

        return this.GetGraphsForScopes(scopes, options);
    }

    private async filterReadableGraphsAllowingStatus(
        graphs: readonly MJGraphEntity[],
        user: UserInfo,
        options: GetGraphsForScopeOptions,
    ): Promise<MJGraphEntity[]> {
        if (graphs.length === 0) {
            return [];
        }
        const provider = options.Provider ?? GraphEngine.Instance.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return [];
        }
        const graphsEntity = provider.EntityByName(GRAPHS_ENTITY);
        if (!graphsEntity) {
            return [];
        }
        const principals = [user, ...(options.AudienceReaders ?? [])];
        if (!CanPrincipalsReadEntity(graphsEntity, principals)) {
            return [];
        }

        const rlsCoveredByGraphPermissions =
            !HasCustomGraphPermissionProvider() &&
            !graphsEntity.EffectiveReadFieldSecurityApplies &&
            GraphAccessPolicyRegistry.GetNodePolicy(GRAPHS_ENTITY) == null &&
            !HasRegisteredVisibilityRule(graphsEntity, provider) &&
            principals.every((p) => EntityReadRLSExemptOrMatchesFilterOnly(graphsEntity, p, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID));

        const statusScoped = options.IncludeDisabled ? [...graphs] : graphs.filter((g) => g.Status === 'Active');
        let candidateGraphs: MJGraphEntity[];
        if (rlsCoveredByGraphPermissions) {
            candidateGraphs = statusScoped;
        } else {
            const refs: GraphNodeRef[] = statusScoped.map((g) => ({ EntityName: GRAPHS_ENTITY, RecordID: g.ID }));
            const visible = await GraphEngine.Instance.FilterNodesForUser(refs, user, options.AudienceReaders, {
                Provider: provider,
            });
            const visibleGraphIds = new UUIDSet(Array.from(visible.values()).map((v) => v.RecordID));
            candidateGraphs = statusScoped.filter((g) => visibleGraphIds.Has(g.ID));
        }

        if (!options.IncludeDisabled) {
            return GraphEngine.Instance.FilterReadableGraphs(candidateGraphs, user, options.AudienceReaders, provider);
        }

        const activeCandidates = candidateGraphs.filter((g) => g.Status === 'Active');
        const disabledCandidates = candidateGraphs.filter((g) => g.Status !== 'Active');
        const readableActive = await GraphEngine.Instance.FilterReadableGraphs(
            activeCandidates,
            user,
            options.AudienceReaders,
            provider,
        );
        const readableDisabled: MJGraphEntity[] = [];
        for (const g of disabledCandidates) {
            let allowed = true;
            for (const p of principals) {
                if (!(await GraphEngine.Instance.CheckGraphPermission(p, g.ID, 'Read', provider))) {
                    allowed = false;
                    break;
                }
            }
            if (allowed) {
                readableDisabled.push(g);
            }
        }
        return [...readableActive, ...readableDisabled].sort((a, b) => compareText(a.Name ?? '', b.Name ?? ''));
    }

    /**
     * `MJ: Graph Concepts` matching `text` by `Name` and `Synonyms` (v1 lexical matching), best match
     * first, limited to concepts the caller — and every audience reader — may see, and to `Approved`
     * concepts (plus `Proposed` ones when `options.IncludeProposed`; see `IsGraphConceptStatusVisible`).
     * Use {@link ResolveConcepts} to also learn whether the text is ambiguous.
     */
    public async FindConcepts(text: string, user: UserInfo, options: FindConceptsOptions = {}): Promise<GraphNodeView[]> {
        const resolution = await this.ResolveConcepts(text, user, options);
        return resolution.Matches.map((m) => m.Node);
    }

    /**
     * {@link FindConcepts} with the score and kind of every match, classified by
     * {@link ClassifyConceptMatches} into `Matched`, `Ambiguous` or `NoMatch`. Only concepts the
     * caller and every audience reader may see are scored as candidates, so a hidden concept can
     * never make visible ones look ambiguous.
     */
    public async ResolveConcepts(text: string, user: UserInfo, options: FindConceptsOptions = {}): Promise<ConceptResolution> {
        const scored = await this.scoreVisibleConcepts(text, user, options);
        return ClassifyConceptMatches(scored);
    }

    /**
     * Resolve concepts semantically using the registered {@link ISemanticConceptSearchProvider} (D44 / D64).
     * Never falls back to lexical word matching: when no provider is registered or the provider returns
     * `Ok: false`, returns `NoMatch` with `CoverageScore: 0` and propagates `UnavailableReason`.
     * All hits pass through `GraphEngine.Instance.FilterNodesForUser` (caller + `AudienceReaders`)
     * BEFORE classification and BEFORE computing `CoverageScore` (D44 / D52 zero-leak).
     */
    public async ResolveConceptsSemantic(
        text: string,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        options: ResolveConceptsSemanticOptions = {},
    ): Promise<ConceptResolution> {
        const searchProvider = this.GetSemanticSearchProvider();
        const effectiveProvider = provider ?? GraphEngine.Instance.ProviderToUse;
        const scope = resolveRequestedGraphScope(options.GraphName, options.GraphNames);
        const readableGraphs =
            !contextUser || !text?.trim() || !searchProvider || (scope.Explicit && scope.Names.length === 0)
                ? []
                : await this.ResolveReadableActiveGraphs(
                      scope.Explicit ? scope.Names : undefined,
                      contextUser,
                      { AudienceReaders: options.AudienceReaders, Provider: effectiveProvider },
                  );
        return ExecuteSemanticConceptResolution({
            Text: text,
            ContextUser: contextUser,
            Provider: effectiveProvider,
            ReadableGraphs: readableGraphs,
            SearchProvider: searchProvider,
            Options: options,
            ClassifyMatches: ClassifyConceptMatches,
        });
    }

    private async scoreVisibleConcepts(text: string, user: UserInfo, options: FindConceptsOptions): Promise<ConceptMatch[]> {
        const query = text?.trim().toLowerCase();
        if (!query || !user) {
            return [];
        }
        const effectiveProvider = options.Provider ?? options.provider;
        const scope = resolveRequestedGraphScope(options.GraphName, options.GraphNames);
        if (scope.Explicit && scope.Names.length === 0) {
            return [];
        }
        const readableGraphs = await this.ResolveReadableActiveGraphs(
            scope.Explicit ? scope.Names : undefined,
            user,
            { AudienceReaders: options.AudienceReaders, Provider: effectiveProvider },
        );
        if (readableGraphs.length === 0) {
            return [];
        }
        const graphIDs = new UUIDSet(readableGraphs.map((g) => g.ID));
        await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
            readableGraphs.map((g) => g.ID),
            user,
            effectiveProvider,
        );

        const includeProposed = options.IncludeProposed === true;
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        // The cache holds every column (it loads as the engine's identity). Match only on fields the
        // caller and every reader may read, or a match on a denied synonym would reveal it.
        const conceptEntity = (effectiveProvider ?? GraphEngine.Instance.ProviderToUse).EntityByName(CONCEPT_ENTITY);
        if (!conceptEntity) {
            return [];
        }
        const principals = [user, ...(options.AudienceReaders ?? [])];
        const matchable: MatchableConceptFields = {
            Name: IsFieldReadableByAll(conceptEntity, 'Name', principals),
            Synonyms: IsFieldReadableByAll(conceptEntity, 'Synonyms', principals),
        };
        const scored = this.scoreConcepts(query, graphIDs, includeProposed, matchable, effectiveAsOf, effectiveProvider);
        if (scored.length === 0) {
            return [];
        }
        const refs = scored.map((s) => ({ EntityName: CONCEPT_ENTITY, RecordID: s.Concept.ID }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(refs, user, options.AudienceReaders, {
            IncludeProposed: includeProposed,
            Provider: effectiveProvider,
            AsOfDate: effectiveAsOf,
        });
        const activeGraphsById = IndexByUUID(readableGraphs);
        const result: ConceptMatch[] = [];
        for (const s of scored) {
            const view = visible.get(FormatGraphNodeKey(conceptEntity.ID, s.Concept.ID));
            // Finding 392: drop Redacted concepts matched via text fields (name/synonyms) so querying a hidden
            // name never confirms it by returning a neutralized hit; ID lookup and traversal still keep it.
            if (view && !view.IsRedacted) {
                const owningGraph = activeGraphsById.Get(s.Concept.GraphID);
                result.push({
                    Node: view,
                    Score: s.Score,
                    Kind: s.Kind,
                    Status: s.Concept.Status,
                    ...(owningGraph ? { GraphName: owningGraph.Name, GraphID: owningGraph.ID } : { GraphID: s.Concept.GraphID }),
                });
            }
        }
        return result;
    }

    /**
     * Resolve one end of a path request in `graphName`. A concept given by ID resolves directly; a
     * concept given by name or synonym goes through {@link ResolveConcepts}, so text that fits several
     * concepts comes back `Ambiguous` with the candidates rather than as a guess.
     */
    public async ResolveGraphEndpoint(
        endpoint: GraphEndpointInput,
        graphName: string,
        user: UserInfo,
        options: Omit<FindConceptsOptions, 'GraphNames' | 'GraphName'> = {},
    ): Promise<GraphEndpointResolution> {
        if (!user) {
            return { Status: 'NotFound', Candidates: [] };
        }
        const effectiveProvider = options.Provider ?? options.provider;
        await this.EnsureConfigured(user, effectiveProvider);
        const graph = GraphEngine.Instance.GetGraphForProvider(graphName, effectiveProvider);
        if (!graph) {
            return { Status: 'NotFound', Candidates: [] };
        }
        const readable = await this.filterReadableGraphs([graph], user, {
            AudienceReaders: options.AudienceReaders,
            Provider: effectiveProvider,
        });
        if (readable.length === 0) {
            return { Status: 'NotFound', Candidates: [] };
        }
        await GraphEngine.Instance.EnsureGraphConceptsLoaded(graph.ID, user, effectiveProvider);
        const entityName = endpoint.EntityName?.trim();
        const recordId = endpoint.RecordID?.trim();
        if (entityName && recordId) {
            if (entityName.toLowerCase() === CONCEPT_ENTITY.toLowerCase()) {
                const conceptRow = GraphEngine.Instance.GetConceptsByIDForProvider(effectiveProvider).Get(recordId);
                if (conceptRow && !UUIDsEqual(conceptRow.GraphID, graph.ID)) {
                    return { Status: 'NotFound', Candidates: [] };
                }
            }
            return { Status: 'Resolved', Node: { EntityName: entityName, RecordID: recordId }, Candidates: [] };
        }
        const concept = endpoint.Concept?.trim();
        if (!concept) {
            return { Status: 'NotFound', Candidates: [] };
        }
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const candidateById = GraphEngine.Instance.GetConceptsByIDForProvider(effectiveProvider).Get(concept);
        const byId = candidateById && UUIDsEqual(candidateById.GraphID, graph.ID) ? candidateById : undefined;
        if (byId) {
            if (
                !IsGraphConceptStatusVisible(byId.Status, options.IncludeProposed === true) ||
                !IsConceptEffectiveAsOf(byId.EffectiveFrom, byId.EffectiveTo, effectiveAsOf)
            ) {
                return { Status: 'NotFound', Candidates: [] };
            }
            const ref: GraphNodeRef = { EntityName: CONCEPT_ENTITY, RecordID: byId.ID };
            const visible = await GraphEngine.Instance.FilterNodesForUser([ref], user, options.AudienceReaders, {
                IncludeProposed: options.IncludeProposed === true,
                Provider: effectiveProvider,
                AsOfDate: effectiveAsOf,
            });
            const conceptEntityId = (effectiveProvider ?? GraphEngine.Instance.ProviderToUse).EntityByName(CONCEPT_ENTITY)?.ID;
            const nodeKey = conceptEntityId ? FormatGraphNodeKey(conceptEntityId, byId.ID) : GraphEngine.Instance.GetNodeKey(ref);
            const view = visible.get(nodeKey);
            if (!view) {
                return { Status: 'NotFound', Candidates: [] };
            }
            return {
                Status: 'Resolved',
                Node: { EntityName: view.EntityName, EntityID: view.EntityID, RecordID: view.RecordID },
                Candidates: [],
                Match: { Node: view, Score: 1.0, Kind: 'Exact', GraphName: graph.Name, GraphID: graph.ID, Status: byId.Status },
            };
        }
        const resolution = await this.ResolveConcepts(concept, user, { ...options, AsOfDate: effectiveAsOf, GraphNames: [graph.Name], Provider: effectiveProvider });
        if (resolution.Status === 'Ambiguous') {
            return { Status: 'Ambiguous', Candidates: resolution.Candidates };
        }
        const top = resolution.Matches[0];
        if (!top) {
            return { Status: 'NotFound', Candidates: [] };
        }
        return {
            Status: 'Resolved',
            Node: { EntityName: top.Node.EntityName, EntityID: top.Node.EntityID, RecordID: top.Node.RecordID },
            Candidates: [],
            Match: { ...top, GraphName: top.GraphName ?? graph.Name, GraphID: top.GraphID ?? graph.ID },
        };
    }

    /**
     * Resolve both ends of a path request with {@link ResolveGraphEndpoint}, then run
     * {@link GraphEngine.FindPath} between them. An ambiguous or unknown endpoint stops before the
     * search and says which side it was, so a caller can ask instead of guessing.
     */
    public async FindPathBetween(
        graphName: string,
        from: GraphEndpointInput,
        to: GraphEndpointInput,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphPathRequestResult> {
        if (options.Strategy !== 'Weighted' && ClampMaxPaths(options.MaxPaths) > 1) {
            return { Status: 'InvalidParameter', Path: emptyPath(INVALID_HOPFIRST_MAXPATHS_MESSAGE), Candidates: [] };
        }
        await this.EnsureConfigured(user, provider);
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, options.AudienceReaders, provider, 'Read');
        if (!graph) {
            return { Status: 'GraphNotFound', Path: emptyPath(`Graph "${graphName}" was not found or is not active.`), Candidates: [] };
        }
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: effectiveAsOf };
        const endpointOptions = {
            IncludeProposed: options.IncludeProposed === true,
            AudienceReaders: options.AudienceReaders,
            AsOfDate: effectiveAsOf,
            provider,
        };
        const [start, end] = await Promise.all([
            this.ResolveGraphEndpoint(from, graph.Name, user, endpointOptions),
            this.ResolveGraphEndpoint(to, graph.Name, user, endpointOptions),
        ]);
        for (const [side, resolution] of [['From', start], ['To', end]] as const) {
            if (resolution.Status !== 'Resolved' || !resolution.Node) {
                const status = resolution.Status === 'Ambiguous' ? 'AmbiguousEndpoint' : 'EndpointNotFound';
                return { Status: status, Path: emptyPath(undefined), Endpoint: side, Candidates: resolution.Candidates };
            }
        }
        if (!start.Node || !end.Node) {
            return { Status: 'EndpointNotFound', Path: emptyPath(undefined), Candidates: [] };
        }
        if (options.Strategy === 'Weighted') {
            const detailed = await GraphEngine.Instance.FindPathsDetailed(
                graph.Name,
                start.Node,
                end.Node,
                effectiveOptions,
                user,
                provider,
            );
            if (detailed.InvalidParameterMessage) {
                return {
                    Status: 'InvalidParameter',
                    Path: emptyPath(detailed.InvalidParameterMessage),
                    AlternativePaths: [],
                    Candidates: [],
                };
            }
            if (detailed.Paths.length > 0 && detailed.Paths[0].Found) {
                return {
                    Status: 'Found',
                    Path: detailed.Paths[0],
                    AlternativePaths: detailed.Paths.slice(1),
                    LimitReached: detailed.LimitReached || undefined,
                    Candidates: [],
                };
            }
            if (detailed.EndpointUnavailable) {
                return {
                    Status: 'EndpointUnavailable',
                    Path: { ...emptyPath(UNAVAILABLE_ENDPOINT_MESSAGE), EndpointUnavailable: true },
                    AlternativePaths: [],
                    Candidates: [],
                };
            }
            if (detailed.LimitReached) {
                return {
                    Status: 'NodeLimitReached',
                    Path: { ...emptyPath('No path found (the search stopped at the node limit).'), LimitReached: true },
                    AlternativePaths: [],
                    LimitReached: true,
                    Candidates: [],
                };
            }
            return { Status: 'NoPath', Path: emptyPath(undefined), AlternativePaths: [], Candidates: [] };
        }
        const path = await GraphEngine.Instance.FindPath(graph.Name, start.Node, end.Node, effectiveOptions, user, provider);
        if (path.Found) {
            return { Status: 'Found', Path: path, LimitReached: path.LimitReached || undefined, Candidates: [] };
        }
        if (path.EndpointUnavailable) {
            return { Status: 'EndpointUnavailable', Path: path, Candidates: [] };
        }
        if (path.LimitReached) {
            return { Status: 'NodeLimitReached', Path: path, LimitReached: true, Candidates: [] };
        }
        return { Status: 'NoPath', Path: path, Candidates: [] };
    }

    /**
     * Path search over several graphs (D52 / Findings 54, 66, 67). `graphNames` lists the graphs to
     * search; when it is omitted every active Canon graph the caller can read is searched, with no
     * preference for one graph over another.
     *
     * Each named endpoint is resolved once across all readable graphs in scope and classified once:
     * an exact match in one graph beats a partial match in another, while a tie returns `AmbiguousEndpoint`
     * with every candidate and its graph. Only when both endpoints resolve to a single node does the
     * search run, in each graph that holds both endpoints; `GraphName` reports where the search ran.
     */
    public async FindPathAcrossGraphs(
        graphNames: readonly string[] | undefined,
        from: GraphEndpointInput,
        to: GraphEndpointInput,
        options: GraphTraversalOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphPathRequestResult> {
        if (options.Strategy !== 'Weighted' && ClampMaxPaths(options.MaxPaths) > 1) {
            return { Status: 'InvalidParameter', Path: emptyPath(INVALID_HOPFIRST_MAXPATHS_MESSAGE), Candidates: [] };
        }
        await this.EnsureConfigured(user, provider);
        if (graphNames !== undefined) {
            if (graphNames.length === 0) {
                return { Status: 'GraphNotFound', Path: emptyPath('No active graph names were provided.'), Candidates: [] };
            }
            for (const name of graphNames) {
                const graph = await GraphEngine.Instance.GetGraphForUser(name, user, options.AudienceReaders, provider, 'Read');
                if (!graph || graph.Status !== 'Active') {
                    return { Status: 'GraphNotFound', Path: emptyPath(`Graph "${name}" was not found or is not active.`), Candidates: [] };
                }
            }
        }
        const graphs = await this.ResolveReadableActiveGraphs(graphNames, user, {
            AudienceReaders: options.AudienceReaders,
            Provider: provider,
        });
        if (graphs.length === 0) {
            return { Status: 'NoPath', Path: emptyPath(undefined), Candidates: [] };
        }
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: GraphTraversalOptions = { ...options, AsOfDate: effectiveAsOf };
        const endpointOptions = {
            IncludeProposed: options.IncludeProposed === true,
            AudienceReaders: options.AudienceReaders,
            AsOfDate: effectiveAsOf,
            Provider: provider,
        };
        const [start, end] = await Promise.all([
            this.resolveEndpointAcrossGraphs(from, graphs, user, endpointOptions),
            this.resolveEndpointAcrossGraphs(to, graphs, user, endpointOptions),
        ]);
        for (const [side, resolution] of [['From', start], ['To', end]] as const) {
            if (resolution.Status !== 'Resolved' || !resolution.Node) {
                const status = resolution.Status === 'Ambiguous' ? 'AmbiguousEndpoint' : 'EndpointNotFound';
                return { Status: status, Path: emptyPath(undefined), Endpoint: side, Candidates: resolution.Candidates };
            }
        }
        if (!start.Node || !end.Node) {
            return { Status: 'EndpointNotFound', Path: emptyPath(undefined), Candidates: [] };
        }
        const shared = graphs.filter((g) => start.GraphIDs.Has(g.ID) && end.GraphIDs.Has(g.ID));
        if (shared.length === 0) {
            return { Status: 'NoPath', Path: emptyPath('The two endpoints are not in a common graph.'), Candidates: [] };
        }
        const useMultiPath = options.Strategy === 'Weighted';
        let firstNoPath: { GraphName: string; Path: GraphPath; Status: 'NoPath' | 'NodeLimitReached' | 'EndpointUnavailable' } | null = null;
        for (const graph of shared) {
            if (useMultiPath) {
                const detailed = await GraphEngine.Instance.FindPathsDetailed(
                    graph.Name,
                    start.Node,
                    end.Node,
                    effectiveOptions,
                    user,
                    provider,
                );
                if (detailed.InvalidParameterMessage) {
                    return {
                        Status: 'InvalidParameter',
                        Path: emptyPath(detailed.InvalidParameterMessage),
                        AlternativePaths: [],
                        Candidates: [],
                        GraphName: graph.Name,
                    };
                }
                if (detailed.Paths.length > 0 && detailed.Paths[0].Found) {
                    return {
                        Status: 'Found',
                        Path: detailed.Paths[0],
                        AlternativePaths: detailed.Paths.slice(1),
                        LimitReached: detailed.LimitReached || undefined,
                        Candidates: [],
                        GraphName: graph.Name,
                    };
                }
                const missStatus = detailed.EndpointUnavailable
                    ? 'EndpointUnavailable'
                    : detailed.LimitReached
                      ? 'NodeLimitReached'
                      : 'NoPath';
                const missPath: GraphPath = detailed.EndpointUnavailable
                    ? { ...emptyPath(UNAVAILABLE_ENDPOINT_MESSAGE), EndpointUnavailable: true }
                    : detailed.LimitReached
                      ? { ...emptyPath('No path found (the search stopped at the node limit).'), LimitReached: true }
                      : emptyPath(undefined);
                if (!firstNoPath || (firstNoPath.Status === 'NoPath' && missStatus !== 'NoPath')) {
                    firstNoPath = { GraphName: graph.Name, Path: missPath, Status: missStatus };
                }
                continue;
            }
            const path = await GraphEngine.Instance.FindPath(graph.Name, start.Node, end.Node, effectiveOptions, user, provider);
            if (path.Found) {
                return {
                    Status: 'Found',
                    Path: path,
                    LimitReached: path.LimitReached || undefined,
                    Candidates: [],
                    GraphName: graph.Name,
                };
            }
            const missStatus = path.EndpointUnavailable
                ? 'EndpointUnavailable'
                : path.LimitReached
                  ? 'NodeLimitReached'
                  : 'NoPath';
            if (!firstNoPath || (firstNoPath.Status === 'NoPath' && missStatus !== 'NoPath')) {
                firstNoPath = { GraphName: graph.Name, Path: path, Status: missStatus };
            }
        }
        if (firstNoPath) {
            return {
                Status: firstNoPath.Status,
                Path: firstNoPath.Path,
                LimitReached: firstNoPath.Status === 'NodeLimitReached' ? true : undefined,
                Candidates: [],
                GraphName: firstNoPath.GraphName,
            };
        }
        return { Status: 'NoPath', Path: emptyPath(undefined), Candidates: [] };
    }

    /**
     * Resolve the active graphs a request covers that `user` (and every `options.AudienceReaders`
     * principal, when provided) may read:
     * - When `graphNames` is omitted (`undefined`), returns the active Canon graphs the caller (and
     *   audience) can read.
     * - When `graphNames` is provided, returns those active graphs in requested order that the
     *   caller (and audience) can read.
     */
    public async ResolveReadableActiveGraphs(
        graphNames: readonly string[] | undefined,
        user: UserInfo,
        options: {
            AudienceReaders?: readonly UserInfo[];
            Provider?: IMetadataProvider;
            AuditCollector?: Map<string, VisibilityDecision>;
        } = {},
    ): Promise<MJGraphEntity[]> {
        if (!user) {
            return [];
        }
        if (graphNames !== undefined) {
            if (graphNames.length === 0) {
                return [];
            }
            await this.EnsureConfigured(user, options.Provider);
            const active = this.resolveSearchGraphs(graphNames, options.Provider);
            return this.filterReadableGraphs(active, user, options);
        }
        if (!(await GraphEngine.Instance.HasActiveCanonGraphs(user, options.Provider))) {
            return [];
        }
        await this.EnsureConfigured(user, options.Provider);
        const activeCanon = this.resolveSearchGraphs(undefined, options.Provider);
        return this.filterReadableGraphs(activeCanon, user, options);
    }

    /**
     * @deprecated Unauthenticated helper (Finding 388). Use {@link ResolveReadableActiveGraphs} with
     * an explicit `UserInfo` so per-graph `Read` permissions and RLS are always enforced.
     */
    public ResolveActiveGraphNames(graphNames?: readonly string[]): string[] {
        return this.resolveSearchGraphs(graphNames).map((g) => g.Name);
    }

    private async filterReadableGraphs(
        graphs: readonly MJGraphEntity[],
        user: UserInfo,
        options: {
            AudienceReaders?: readonly UserInfo[];
            Provider?: IMetadataProvider;
            AuditCollector?: Map<string, VisibilityDecision>;
        },
    ): Promise<MJGraphEntity[]> {
        if (graphs.length === 0) {
            return [];
        }
        // Fail closed: this is the one readability gate for every lookup by name, so a provider that
        // cannot run the row-level check, or metadata without `MJ: Graphs`, yields no graphs rather
        // than every graph (Finding 71).
        const provider = options.Provider ?? GraphEngine.Instance.ProviderToUse;
        if (!IsGraphDataProvider(provider)) {
            return [];
        }
        const graphsEntity = provider.EntityByName('MJ: Graphs');
        if (!graphsEntity) {
            return [];
        }
        const principals = [user, ...(options.AudienceReaders ?? [])];
        if (!CanPrincipalsReadEntity(graphsEntity, principals)) {
            return [];
        }
        // Graph-permission equivalence: when the stock GraphPermissionProvider is active and every
        // principal is exempt from RLS on MJ: Graphs or governed solely by `UI: Accessible Graphs`
        // RLS — and no FLS, node policy, visibility rule, API-key filter, or AuditCollector
        // applies — FilterReadableGraphs below enforces the identical per-graph Read predicate once
        // instead of running the database RLS filter again; non-qualifying requests (including any
        // host with a custom GraphPermissionProvider subclass) fall back to FilterNodesForUser so
        // PreRunView security hooks always run.
        const rlsCoveredByGraphPermissions =
            !HasCustomGraphPermissionProvider() &&
            !options.AuditCollector &&
            !graphsEntity.EffectiveReadFieldSecurityApplies &&
            GraphAccessPolicyRegistry.GetNodePolicy('MJ: Graphs') == null &&
            !HasRegisteredVisibilityRule(graphsEntity, provider) &&
            principals.every((p) => EntityReadRLSExemptOrMatchesFilterOnly(graphsEntity, p, UI_ACCESSIBLE_GRAPHS_RLS_FILTER_ID));
        let candidateGraphs: MJGraphEntity[];
        if (rlsCoveredByGraphPermissions) {
            candidateGraphs = graphs.filter((g) => g.Status === 'Active');
        } else {
            const refs: GraphNodeRef[] = graphs.map((g) => ({ EntityName: 'MJ: Graphs', RecordID: g.ID }));
            const visible = await GraphEngine.Instance.FilterNodesForUser(refs, user, options.AudienceReaders, {
                Provider: provider,
                AuditCollector: options.AuditCollector,
            });
            const visibleGraphIds = new UUIDSet(Array.from(visible.values()).map((v) => v.RecordID));
            candidateGraphs = graphs.filter((g) => visibleGraphIds.Has(g.ID));
        }
        return GraphEngine.Instance.FilterReadableGraphs(candidateGraphs, user, options.AudienceReaders, provider);
    }

    private resolveSearchGraphs(graphNames: readonly string[] | undefined, provider?: IMetadataProvider): MJGraphEntity[] {
        const result: MJGraphEntity[] = [];
        const seen = new UUIDSet();
        const meta = GraphEngine.Instance.GetGraphMetadataForProvider(provider);
        if (graphNames !== undefined) {
            for (const name of graphNames) {
                const graph = GraphEngine.Instance.GetGraphForProvider(name, provider);
                if (graph && graph.Status === 'Active' && !seen.Has(graph.ID)) {
                    seen.Add(graph.ID);
                    result.push(graph);
                }
            }
            return result;
        }
        const canonIDs = this.ResolveGraphIDs(undefined, provider);
        for (const graph of meta.Graphs) {
            if (canonIDs.Has(graph.ID) && !seen.Has(graph.ID)) {
                seen.Add(graph.ID);
                result.push(graph);
            }
        }
        return result;
    }

    /**
     * Resolve one endpoint ONCE across `graphs` and classify once (D52 / Finding 67): an exact match
     * in one graph beats a partial match in another, matching `ResolveConcepts`, while ties across
     * graphs return `Ambiguous` with every candidate and its graph.
     */
    private async resolveEndpointAcrossGraphs(
        endpoint: GraphEndpointInput,
        graphs: readonly MJGraphEntity[],
        user: UserInfo,
        options: Omit<FindConceptsOptions, 'GraphNames' | 'GraphName'>,
    ): Promise<{ Status: 'Resolved' | 'Ambiguous' | 'NotFound'; Node?: GraphNodeRef; GraphIDs: UUIDSet; Candidates: ConceptMatch[] }> {
        const effectiveProvider = options.Provider ?? options.provider;
        const graphIdSet = new UUIDSet(graphs.map((g) => g.ID));
        await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
            graphs.map((g) => g.ID),
            user,
            effectiveProvider,
        );
        const entityName = endpoint.EntityName?.trim();
        const recordId = endpoint.RecordID?.trim();
        const conceptsByIdForProvider = GraphEngine.Instance.GetConceptsByIDForProvider(effectiveProvider);
        if (entityName && recordId) {
            if (entityName.toLowerCase() === CONCEPT_ENTITY.toLowerCase()) {
                const conceptRow = conceptsByIdForProvider.Get(recordId);
                if (conceptRow) {
                    if (!graphIdSet.Has(conceptRow.GraphID)) {
                        return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
                    }
                    return {
                        Status: 'Resolved',
                        Node: { EntityName: entityName, RecordID: recordId },
                        GraphIDs: new UUIDSet([conceptRow.GraphID]),
                        Candidates: [],
                    };
                }
            }
            return {
                Status: 'Resolved',
                Node: { EntityName: entityName, RecordID: recordId },
                GraphIDs: graphIdSet,
                Candidates: [],
            };
        }

        const concept = endpoint.Concept?.trim();
        if (!concept) {
            return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
        }

        const candidateById = conceptsByIdForProvider.Get(concept);
        const byId = candidateById && graphIdSet.Has(candidateById.GraphID) ? candidateById : undefined;
        if (byId) {
            return this.resolveConceptIdAcrossGraphs(byId, user, effectiveProvider, options);
        }

        const resolution = await this.ResolveConcepts(concept, user, {
            ...options,
            GraphNames: graphs.map((g) => g.Name),
            Provider: effectiveProvider,
        });
        if (resolution.Status === 'Ambiguous') {
            return { Status: 'Ambiguous', GraphIDs: new UUIDSet(), Candidates: resolution.Candidates };
        }
        const top = resolution.Matches[0];
        if (resolution.Status !== 'Matched' || !top) {
            return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
        }
        const matchedGraphIds = new UUIDSet();
        if (top.GraphID && graphIdSet.Has(top.GraphID)) {
            matchedGraphIds.Add(top.GraphID);
        } else {
            const conceptRow = conceptsByIdForProvider.Get(top.Node.RecordID);
            if (conceptRow && graphIdSet.Has(conceptRow.GraphID)) {
                matchedGraphIds.Add(conceptRow.GraphID);
            }
        }
        if (matchedGraphIds.Size === 0) {
            return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
        }
        return {
            Status: 'Resolved',
            Node: { EntityName: top.Node.EntityName, EntityID: top.Node.EntityID, RecordID: top.Node.RecordID },
            GraphIDs: matchedGraphIds,
            Candidates: [],
        };
    }

    private async resolveConceptIdAcrossGraphs(
        conceptRow: MJGraphConceptEntity,
        user: UserInfo,
        effectiveProvider: IMetadataProvider | undefined,
        options: Omit<FindConceptsOptions, 'GraphNames' | 'GraphName'>,
    ): Promise<{ Status: 'Resolved' | 'Ambiguous' | 'NotFound'; Node?: GraphNodeRef; GraphIDs: UUIDSet; Candidates: ConceptMatch[] }> {
        if (
            !IsGraphConceptStatusVisible(conceptRow.Status, options.IncludeProposed === true) ||
            !IsConceptEffectiveAsOf(conceptRow.EffectiveFrom, conceptRow.EffectiveTo, options.AsOfDate)
        ) {
            return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
        }
        const ref: GraphNodeRef = { EntityName: CONCEPT_ENTITY, RecordID: conceptRow.ID };
        const visible = await GraphEngine.Instance.FilterNodesForUser([ref], user, options.AudienceReaders, {
            IncludeProposed: options.IncludeProposed === true,
            Provider: effectiveProvider,
            ...(options.AsOfDate !== undefined ? { AsOfDate: options.AsOfDate } : {}),
        });
        const conceptEntityId = (effectiveProvider ?? GraphEngine.Instance.ProviderToUse).EntityByName(CONCEPT_ENTITY)?.ID;
        const nodeKey = conceptEntityId ? FormatGraphNodeKey(conceptEntityId, conceptRow.ID) : GraphEngine.Instance.GetNodeKey(ref);
        const view = visible.get(nodeKey);
        if (!view) {
            return { Status: 'NotFound', GraphIDs: new UUIDSet(), Candidates: [] };
        }
        return {
            Status: 'Resolved',
            Node: { EntityName: view.EntityName, EntityID: view.EntityID, RecordID: view.RecordID },
            GraphIDs: new UUIDSet([conceptRow.GraphID]),
            Candidates: [],
        };
    }

    /**
     * Proposed `Domain` concepts for `graphName`, from deterministic community detection over the
     * entity foreign-key and IS-A links (see {@link ProposeEntityDomains}). Only entities `user` may
     * read take part, and a proposal whose name is already a concept in the graph (in any status,
     * so a rejected or renamed one is not proposed again) is left out. Read-only: persisting the
     * proposals is the caller's job.
     */
    public async ProposeDomainConcepts(
        graphName: string,
        user: UserInfo,
        options: ProposeEntityDomainsOptions = {},
        provider?: IMetadataProvider,
    ): Promise<DomainProposal[]> {
        await this.EnsureConfigured(user, provider);
        const graph = await GraphEngine.Instance.GetGraphForUser(graphName, user, undefined, provider, 'Read');
        if (!graph) {
            return [];
        }
        const md = provider ?? GraphEngine.Instance.ProviderToUse;
        const readable = md.Entities.filter((e) => CanUserReadEntity(e, user));
        const conceptProvider = md.EntityByName('MJ: Graph Concepts') ? md : GraphEngine.Instance.ProviderToUse;
        await GraphEngine.Instance.EnsureGraphConceptsLoaded(graph.ID, user, conceptProvider);
        const graphConcepts = GraphEngine.Instance.ConceptsForGraph(graph.ID, conceptProvider);
        // Review 3 non-blocking: only exclude names of concepts the caller can actually see so a
        // hidden concept's name never suppresses a domain proposal and reveals its existence.
        const existing = new Set<string>();
        if (graphConcepts.length > 0) {
            const conceptProvider = md.EntityByName('MJ: Graph Concepts') ? md : GraphEngine.Instance.ProviderToUse;
            const visibleConcepts = await GraphEngine.Instance.FilterNodesForUser(
                graphConcepts.map((c) => ({ EntityName: 'MJ: Graph Concepts', RecordID: c.ID })),
                user,
                undefined,
                { Provider: conceptProvider, IncludeProposed: true },
            );
            for (const view of visibleConcepts.values()) {
                if (!view.IsRedacted && view.Label.trim().length > 0) {
                    existing.add(view.Label.trim().toLowerCase());
                }
            }
        }
        return ProposeEntityDomains(readable, options).filter((p) => !existing.has(p.Name.trim().toLowerCase()));
    }

    /**
     * Resolve `MJ: Graph Concepts` matching `question` and expand their bounded Canon neighborhood
     * grouped by each matched concept's owning graph (`GraphID` -> `Graph.Name`).
     */
    public async CanonContext(
        question: string,
        options: CanonContextOptions,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<GraphSubgraph> {
        if (!question?.trim() || !user) {
            return { Nodes: [], Edges: [] };
        }
        const effectiveProvider = provider ?? options.Provider;
        const scope = resolveRequestedGraphScope(options.GraphName, options.GraphNames);
        if (scope.Explicit && scope.Names.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        const readableGraphs = await this.ResolveReadableActiveGraphs(
            scope.Explicit ? scope.Names : undefined,
            user,
            { AudienceReaders: options.AudienceReaders, Provider: effectiveProvider },
        );
        if (readableGraphs.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        const graphIDs = new UUIDSet(readableGraphs.map((g) => g.ID));

        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: CanonContextOptions = { ...options, AsOfDate: effectiveAsOf };
        const matched = await this.FindConcepts(question, user, {
            GraphNames: readableGraphs.map((g) => g.Name),
            AudienceReaders: options.AudienceReaders,
            IncludeProposed: options.IncludeProposed,
            AsOfDate: effectiveAsOf,
            Provider: effectiveProvider,
        });
        if (matched.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        const groups = this.groupSeedsByOwningGraph(matched.slice(0, MAX_CONCEPT_SEEDS), graphIDs, effectiveProvider);
        if (groups.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        if (groups.length === 1) {
            return GraphEngine.Instance.Subgraph(groups[0].GraphName, groups[0].Seeds, effectiveOptions, user, effectiveProvider);
        }
        const subgraphs = await Promise.all(
            groups.map((g) => GraphEngine.Instance.Subgraph(g.GraphName, g.Seeds, effectiveOptions, user, effectiveProvider)),
        );
        return mergeSubgraphs(subgraphs);
    }

    /**
     * Canon summary for `entityName`: the concepts it `Describes`, the alternate views that `Subset`
     * it, the queries that `Read` it, and the queries that `Measure` a concept it describes — each
     * classified by the edge that links it, from a traversal the caller may see.
     */
    public async ExplainEntity(
        entityName: string,
        user: UserInfo,
        optionsOrProvider?: ExplainEntityOptions | IMetadataProvider,
    ): Promise<CanonEntityExplanation> {
        const empty: CanonEntityExplanation = { EntityName: entityName, DescribedConcepts: [], AlternateBaseViews: [], ReadingQueries: [], MeasuringQueries: [], Edges: [] };
        const parsed = parseExplainEntityArgs(optionsOrProvider);
        const md = parsed.Provider ?? GraphEngine.Instance.ProviderToUse;
        const entityInfo = md.EntityByName(entityName);
        if (!entityInfo || !CanUserReadEntity(entityInfo, user)) {
            return empty;
        }
        const scope = resolveRequestedGraphScope(parsed.Options.GraphName, parsed.Options.GraphNames);
        if (scope.Explicit && scope.Names.length === 0) {
            return { ...empty, EntityName: entityInfo.Name };
        }
        const readableGraphs = await this.ResolveReadableActiveGraphs(
            scope.Explicit ? scope.Names : undefined,
            user,
            { AudienceReaders: parsed.Options.AudienceReaders, Provider: parsed.Provider },
        );
        if (readableGraphs.length === 0) {
            return { ...empty, EntityName: entityInfo.Name };
        }

        const targetGraphs = readableGraphs.map((g) => g.Name);
        const seed: GraphNodeRef = { EntityName: 'MJ: Entities', RecordID: entityInfo.ID };
        const effectiveAsOf = ResolveEffectiveAsOfDate(parsed.Options.AsOfDate);
        const traversalOptions: GraphTraversalOptions = {
            Depth: 2,
            MaxNodes: 50,
            Direction: 'Both',
            EdgeTypes: ['Describes', 'Subsets', 'Reads', 'Measures'],
            AudienceReaders: parsed.Options.AudienceReaders,
            IncludeProposed: parsed.Options.IncludeProposed,
            AsOfDate: effectiveAsOf,
        };
        const subgraphs = await Promise.all(
            targetGraphs.map((gName) => GraphEngine.Instance.Subgraph(gName, [seed], traversalOptions, user, parsed.Provider)),
        );
        const merged = subgraphs.length === 1 ? subgraphs[0] : mergeSubgraphs(subgraphs);
        const entitiesMetaId = md.EntityByName('MJ: Entities')?.ID;
        const seedKey = entitiesMetaId ? FormatGraphNodeKey(entitiesMetaId, entityInfo.ID) : GraphEngine.Instance.GetNodeKey(seed);
        return { ...this.classifyEntityNeighborhood(seedKey, merged), EntityName: entityInfo.Name };
    }

    /**
     * Explain an `MJ: Graph Concepts` record by `Name` or `ID` with its 2-hop Canon neighborhood.
     *
     * Per Decision D52:
     * - Returns a structured {@link ExplainConceptResult} (`Status: 'Matched' | 'Ambiguous' | 'NoMatch'`).
     * - An exact concept `ID` match wins and resolves directly to that concept.
     * - Otherwise every visible matching concept across the caller-readable active graphs in scope
     *   is kept regardless of status tier (`Draft` is never visible; `Proposed` is visible only when
     *   `IncludeProposed` is `true`, and an `Approved` match in one graph plus a `Proposed` match in
     *   another graph return `Status: 'Ambiguous'` with every visible match and its owning
     *   `GraphName` / `GraphID`, never silently picking by status tier or preferring `'MJ Canon'`).
     * - Every candidate is checked AS THE CALLER and every `AudienceReaders` principal before
     *   ambiguity is decided, so a hidden concept neither appears in `Candidates` nor makes a
     *   single visible match look ambiguous (D44 / D52).
     */
    public async ExplainConcept(
        conceptNameOrId: string,
        user: UserInfo,
        optionsOrProvider?: ExplainConceptOptions | IMetadataProvider,
        includeProposed: boolean = false,
    ): Promise<ExplainConceptResult> {
        const noMatch: ExplainConceptResult = { Status: 'NoMatch', Explanation: null, Matches: [], Candidates: [] };
        const trimmed = conceptNameOrId?.trim();
        if (!trimmed || !user) {
            return noMatch;
        }
        const parsed = parseExplainConceptArgs(optionsOrProvider, includeProposed);
        const scope = resolveRequestedGraphScope(parsed.Options.GraphName, parsed.Options.GraphNames);
        if (scope.Explicit && scope.Names.length === 0) {
            return noMatch;
        }
        const readableGraphs = await this.ResolveReadableActiveGraphs(
            scope.Explicit ? scope.Names : undefined,
            user,
            { AudienceReaders: parsed.Options.AudienceReaders, Provider: parsed.Provider },
        );
        if (readableGraphs.length === 0) {
            return noMatch;
        }
        const graphIDs = new UUIDSet(readableGraphs.map((g) => g.ID));
        await GraphEngine.Instance.EnsureGraphsConceptsLoaded(
            readableGraphs.map((g) => g.ID),
            user,
            parsed.Provider,
        );
        return this.explainVisibleConcept(trimmed, user, graphIDs, parsed);
    }

    private async explainVisibleConcept(
        trimmed: string,
        user: UserInfo,
        graphIDs: UUIDSet,
        parsed: ParsedExplainConceptArgs,
    ): Promise<ExplainConceptResult> {
        const noMatch: ExplainConceptResult = { Status: 'NoMatch', Explanation: null, Matches: [], Candidates: [] };
        const md = parsed.Provider ?? GraphEngine.Instance.ProviderToUse;
        const conceptEntity = md.EntityByName(CONCEPT_ENTITY);
        const principals = [user, ...(parsed.Options.AudienceReaders ?? [])];
        const canReadName = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'Name', principals);
        const effectiveAsOf = ResolveEffectiveAsOfDate(parsed.Options.AsOfDate);
        const resolvedParsed: ParsedExplainConceptArgs = {
            ...parsed,
            Options: { ...parsed.Options, AsOfDate: effectiveAsOf },
        };
        const candidates = this.findMatchingConceptCandidates(
            trimmed,
            graphIDs,
            resolvedParsed.IncludeProposed,
            canReadName,
            effectiveAsOf,
            resolvedParsed.Provider,
        );
        if (candidates.length === 0) {
            return noMatch;
        }

        const refs: GraphNodeRef[] = candidates.map((c) => ({ EntityName: CONCEPT_ENTITY, RecordID: c.ID }));
        const visible = await GraphEngine.Instance.FilterNodesForUser(refs, user, resolvedParsed.Options.AudienceReaders, {
            IncludeProposed: resolvedParsed.IncludeProposed,
            Provider: resolvedParsed.Provider,
            AsOfDate: effectiveAsOf,
        });
        const activeGraphsById = IndexByUUID(
            GraphEngine.Instance.GetGraphMetadataForProvider(resolvedParsed.Provider).Graphs.filter((g) => g.Status === 'Active'),
        );
        const visibleCandidates: Array<{
            Concept: MJGraphConceptEntity;
            Detail: ConceptDetailRow;
            View: GraphNodeView;
            Graph: MJGraphEntity;
        }> = [];
        for (const candidate of candidates) {
            const nodeKey = conceptEntity
                ? FormatGraphNodeKey(conceptEntity.ID, candidate.ID)
                : GraphEngine.Instance.GetNodeKey({ EntityName: CONCEPT_ENTITY, RecordID: candidate.ID });
            const view = visible.get(nodeKey);
            const owningGraph = activeGraphsById.Get(candidate.GraphID);
            const matchedById = UUIDsEqual(candidate.ID, trimmed);
            // Finding 392: drop Redacted concepts matched via text name (keep when reached by ID).
            if (!view || !owningGraph || (!matchedById && view.IsRedacted)) {
                continue;
            }
            const detail = await this.readConceptAsUser(candidate.ID, user, parsed.Provider);
            if (!detail || !IsGraphConceptStatusVisible(detail.Status, parsed.IncludeProposed)) {
                continue;
            }
            visibleCandidates.push({ Concept: candidate, Detail: detail, View: view, Graph: owningGraph });
        }
        if (visibleCandidates.length === 0) {
            return noMatch;
        }

        // An exact ID match wins over name matches. Otherwise every visible match is kept, whatever its status:
        // one graph holds a name once, so differing statuses only ever choose between graphs, and D52 has no
        // status exception (Finding 56). A Draft row never appears because it is not visible.
        const exactIdMatches = visibleCandidates.filter((c) => UUIDsEqual(c.Concept.ID, trimmed));
        const topTier = exactIdMatches.length > 0 ? exactIdMatches : visibleCandidates;

        const conceptMatches: ConceptMatch[] = topTier.map((entry) => ({
            Node: entry.View,
            Score: 1.0,
            Kind: 'Exact',
            GraphName: entry.Graph.Name,
            GraphID: entry.Graph.ID,
            Status: entry.Concept.Status,
        }));

        if (topTier.length >= 2) {
            return {
                Status: 'Ambiguous',
                Explanation: null,
                Matches: conceptMatches,
                Candidates: conceptMatches,
            };
        }

        const single = topTier[0];
        const explanation = await this.buildConceptExplanation(
            single.Detail,
            single.View,
            single.Graph,
            conceptEntity?.ID,
            conceptEntity?.Icon,
            principals,
            user,
            resolvedParsed,
        );
        return {
            Status: 'Matched',
            Explanation: explanation,
            Matches: conceptMatches,
            Candidates: [],
        };
    }

    private async buildConceptExplanation(
        detail: ConceptDetailRow,
        view: GraphNodeView,
        owningGraph: MJGraphEntity,
        conceptEntityId: string | undefined,
        conceptIcon: string | null | undefined,
        principals: readonly UserInfo[],
        user: UserInfo,
        parsed: ParsedExplainConceptArgs,
    ): Promise<CanonConceptExplanation> {
        const seed: GraphNodeRef = { EntityName: CONCEPT_ENTITY, RecordID: detail.ID };
        const subgraph = await GraphEngine.Instance.Subgraph(
            owningGraph.Name,
            [seed],
            {
                Depth: 2,
                MaxNodes: 50,
                Direction: 'Both',
                IncludeProposed: parsed.IncludeProposed,
                AudienceReaders: parsed.Options.AudienceReaders,
                ...(parsed.Options.AsOfDate !== undefined ? { AsOfDate: parsed.Options.AsOfDate } : {}),
            },
            user,
            parsed.Provider,
        );
        const conceptEntity = (parsed.Provider ?? GraphEngine.Instance.ProviderToUse).EntityByName(CONCEPT_ENTITY);
        const canReadSpec = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'Specification', principals);
        const canReadSynonyms = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'Synonyms', principals);
        const canReadTier = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'AuthorityTier', principals);
        const canReadFrom = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'EffectiveFrom', principals);
        const canReadTo = !conceptEntity || IsFieldReadableByAll(conceptEntity, 'EffectiveTo', principals);
        const effectiveFrom = canReadFrom ? CoerceEffectiveDate(detail.EffectiveFrom) : null;
        const effectiveTo = canReadTo ? CoerceEffectiveDate(detail.EffectiveTo) : null;
        return {
            Concept: {
                Key: conceptEntityId ? FormatGraphNodeKey(conceptEntityId, detail.ID) : GraphEngine.Instance.GetNodeKey(seed),
                EntityName: CONCEPT_ENTITY,
                EntityID: conceptEntityId,
                RecordID: detail.ID,
                Label: view.Label,
                Icon: conceptIcon ?? 'fa-solid fa-lightbulb',
                Description: view.Description,
                ...(view.EffectiveFrom !== undefined ? { EffectiveFrom: view.EffectiveFrom } : {}),
                ...(view.EffectiveTo !== undefined ? { EffectiveTo: view.EffectiveTo } : {}),
            },
            GraphName: owningGraph.Name,
            GraphID: owningGraph.ID,
            Specification: canReadSpec ? (detail.Specification ?? null) : null,
            Synonyms: canReadSynonyms ? parseSynonyms(detail.Synonyms) : [],
            AuthorityTier: canReadTier ? (detail.AuthorityTier ?? null) : null,
            ConceptType: detail.ConceptType,
            EffectiveFrom: effectiveFrom,
            EffectiveTo: effectiveTo,
            Subgraph: subgraph,
        };
    }

    /**
     * Collapse a governed Canon graph (or a question / pre-expanded subgraph slice of it) into a
     * flat, deterministic Markdown domain-knowledge document suitable for DBAutoDoc, Skip Brain,
     * QueryGen, and agent prompts.
     *
     * Every concept, edge, entity, alternate base view, and query is checked as `user` and every
     * principal in `options.AudienceReaders` (row-level and field-level security apply). Artifact
     * edges (`Defines`, `Measures`, `Describes`, `Implements`) follow the canonical
     * artifact → concept direction.
     */
    public async RenderCanonDocument(
        user: UserInfo,
        options: CanonDocumentOptions = {},
    ): Promise<string> {
        if (!user) {
            return '';
        }
        if (options.GraphName !== undefined && options.GraphName.trim().length === 0) {
            return '';
        }
        const auditCollector = options.AuditCollector ?? new Map<string, VisibilityDecision>();
        const readableGraphs = await this.ResolveReadableActiveGraphs(
            options.GraphName ? [options.GraphName.trim()] : undefined,
            user,
            { AudienceReaders: options.AudienceReaders, Provider: options.Provider, AuditCollector: auditCollector },
        );
        if (readableGraphs.length === 0) {
            const effectiveProvider = options.Provider ?? GraphEngine.Instance.ProviderToUse;
            if (!options.AuditCollector && effectiveProvider) {
                const principals = [user, ...(options.AudienceReaders ?? [])];
                EmitConsolidatedVisibilityAuditEvent('CanonDocumentRenderer', principals, auditCollector, effectiveProvider);
            }
            return '';
        }
        const graph = options.GraphName
            ? readableGraphs[0]
            : (readableGraphs.find((g) => g.Name.trim().toLowerCase() === PRIMARY_CANON_GRAPH_NAME.toLowerCase()) ?? readableGraphs[0]);
        const effectiveAsOf = ResolveEffectiveAsOfDate(options.AsOfDate);
        const effectiveOptions: CanonDocumentOptions = { ...options, AsOfDate: effectiveAsOf, AuditCollector: auditCollector };
        const rendered = await RenderCanonDocumentMarkdown(
            graph.Name,
            user,
            effectiveOptions,
            async (question, resolvedGraphName) => {
                const matched = await this.FindConcepts(question, user, {
                    GraphNames: [resolvedGraphName],
                    AudienceReaders: options.AudienceReaders,
                    IncludeProposed: options.IncludeProposed,
                    AsOfDate: effectiveAsOf,
                    Provider: options.Provider,
                });
                if (matched.length === 0) {
                    return { Nodes: [], Edges: [] };
                }
                const seeds: GraphNodeRef[] = matched.slice(0, MAX_CONCEPT_SEEDS).map((c) => ({
                    EntityName: c.EntityName,
                    EntityID: c.EntityID,
                    RecordID: c.RecordID,
                }));
                return GraphEngine.Instance.Subgraph(
                    resolvedGraphName,
                    seeds,
                    {
                        Depth: 2,
                        MaxNodes: 50,
                        IncludeProposed: options.IncludeProposed,
                        StaleMemberPolicy: options.StaleMemberPolicy,
                        AudienceReaders: options.AudienceReaders,
                        AsOfDate: effectiveAsOf,
                        AuditCollector: auditCollector,
                    },
                    user,
                    options.Provider,
                );
            },
        );
        if (!options.AuditCollector) {
            const effectiveProvider = options.Provider ?? GraphEngine.Instance.ProviderToUse;
            if (effectiveProvider) {
                const principals = [user, ...(options.AudienceReaders ?? [])];
                EmitConsolidatedVisibilityAuditEvent('CanonDocumentRenderer', principals, auditCollector, effectiveProvider);
            }
        }
        return rendered;
    }

    /**
     * Resolve one source/item's evidentiary authority tier for a specific concept (MJ #6757, D17).
     * When a source's default tier and an `AuthoritativeFor` edge's tier disagree, the edge tier wins.
     */
    public async ResolveAuthorityForConcept(
        params: ResolveSourceAuthorityParams,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ResolvedConceptAuthority> {
        return resolveSourceAuthorityForConceptInGraph(params, user, provider);
    }

    /**
     * Rank candidate sources independently for each concept (MJ #6757, D17), returning per-concept
     * rankings with concept-qualified labels and no query-wide `max(rank)` flattening.
     */
    public async RankSourcesForConcepts(
        params: RankSourcesForConceptsParams,
        user: UserInfo,
        provider?: IMetadataProvider,
    ): Promise<ConceptSourceRanking[]> {
        return rankSourcesForConceptsInGraph(params, user, provider);
    }

    /**
     * Delegate endpoint constraint check to {@link GraphEngine.ValidateEdgeEndpoint}.
     */
    public ValidateEdgeEndpoint(edgeTypeId: string, side: 'Source' | 'Target', entityId: string): boolean {
        return GraphEngine.Instance.ValidateEdgeEndpoint(edgeTypeId, side, entityId);
    }

    /**
     * The engine-backed {@link IGraphExpansionService}: seeds from {@link FindConcepts} and entity
     * names, expansion through `GraphEngine.Subgraph` with the audience applied during traversal.
     */
    public AsExpansionService(): IGraphExpansionService {
        return new CanonGraphExpansionService(this);
    }

    /** The name of the primary canon graph: `"MJ Canon"` when active, else the first active canon graph. */
    public ResolvePrimaryCanonGraphName(provider?: IMetadataProvider): string {
        const graphs = GraphEngine.Instance.GetGraphMetadataForProvider(provider).Graphs;
        const mjCanon = graphs.find((g) => g.Status === 'Active' && g.Name.trim().toLowerCase() === PRIMARY_CANON_GRAPH_NAME.toLowerCase());
        if (mjCanon) {
            return mjCanon.Name;
        }
        const canonIDs = this.ResolveGraphIDs(undefined, provider);
        return graphs.find((g) => canonIDs.Has(g.ID))?.Name ?? PRIMARY_CANON_GRAPH_NAME;
    }

    /** Active graph IDs named in `graphNames`, or the active canon graphs when `graphNames` is omitted. */
    public ResolveGraphIDs(graphNames: readonly string[] | undefined, provider?: IMetadataProvider): UUIDSet {
        const ids = new UUIDSet();
        const engine = GraphEngine.Instance;
        const meta = engine.GetGraphMetadataForProvider(provider);
        if (graphNames !== undefined) {
            for (const name of graphNames) {
                const graph = engine.GetGraphForProvider(name, provider);
                if (graph) {
                    ids.Add(graph.ID);
                }
            }
            return ids;
        }
        const canonTypeIds = new UUIDSet(meta.GraphTypes.filter((gt) => gt.IsCanon).map((gt) => gt.ID));
        for (const g of meta.Graphs) {
            if (g.Status === 'Active' && IsCanonGraph(g, canonTypeIds)) {
                ids.Add(g.ID);
            }
        }
        return ids;
    }

    private findMatchingConceptCandidates(
        trimmed: string,
        graphIDs: UUIDSet,
        includeProposed: boolean,
        canReadName: boolean,
        asOfDate?: Date | string,
        provider?: IMetadataProvider,
    ): MJGraphConceptEntity[] {
        const lower = trimmed.toLowerCase();
        const candidates = GraphEngine.Instance.GetConceptsForProvider(provider).filter(
            (c) =>
                graphIDs.Has(c.GraphID) &&
                IsGraphConceptStatusVisible(c.Status, includeProposed) &&
                IsConceptEffectiveAsOf(c.EffectiveFrom, c.EffectiveTo, asOfDate) &&
                (UUIDsEqual(c.ID, trimmed) || (canReadName && c.Name.trim().toLowerCase() === lower)),
        );
        if (candidates.length <= 1) {
            return candidates;
        }
        // Deterministic ordering with no graph-preference bias (D52).
        return [...candidates].sort((a, b) => {
            const aIdMatch = UUIDsEqual(a.ID, trimmed) ? 0 : 1;
            const bIdMatch = UUIDsEqual(b.ID, trimmed) ? 0 : 1;
            return (
                aIdMatch - bIdMatch ||
                conceptStatusPriority(a.Status) - conceptStatusPriority(b.Status) ||
                a.Name.localeCompare(b.Name) ||
                compareText(a.ID, b.ID)
            );
        });
    }

    private resolveActiveGraphNamesInOrder(
        requestedGraphNames: readonly string[],
        graphIDs: UUIDSet,
        provider?: IMetadataProvider,
    ): string[] {
        const seen = new UUIDSet();
        const names: string[] = [];
        for (const req of requestedGraphNames) {
            const graph = GraphEngine.Instance.GetGraphForProvider(req, provider);
            if (graph && graphIDs.Has(graph.ID) && !seen.Has(graph.ID)) {
                seen.Add(graph.ID);
                names.push(graph.Name);
            }
        }
        return names;
    }

    private groupSeedsByOwningGraph(
        matched: readonly GraphNodeView[],
        allowedGraphIDs: UUIDSet,
        provider?: IMetadataProvider,
    ): Array<{ GraphName: string; Seeds: GraphNodeRef[] }> {
        const conceptById = GraphEngine.Instance.GetConceptsByIDForProvider(provider);
        const activeGraphsById = IndexByUUID(
            GraphEngine.Instance.GetGraphMetadataForProvider(provider).Graphs.filter((g) => g.Status === 'Active' && allowedGraphIDs.Has(g.ID)),
        );
        const groups = new Map<string, { GraphName: string; Seeds: GraphNodeRef[] }>();
        for (const item of matched) {
            const concept = conceptById.Get(item.RecordID);
            const owningGraph = concept ? activeGraphsById.Get(concept.GraphID) : undefined;
            if (!owningGraph) {
                continue;
            }
            const key = owningGraph.ID.toLowerCase();
            let entry = groups.get(key);
            if (!entry) {
                entry = { GraphName: owningGraph.Name, Seeds: [] };
                groups.set(key, entry);
            }
            entry.Seeds.push({ EntityName: item.EntityName, EntityID: item.EntityID, RecordID: item.RecordID });
        }
        return Array.from(groups.values());
    }

    /**
     * Candidate concepts scored against the query. Only concepts whose cached `Status` is visible are
     * candidates; each principal's own read of `Status` decides again in `FilterNodesForUser`.
     */
    private scoreConcepts(
        query: string,
        graphIds: UUIDSet,
        includeProposed: boolean,
        matchable: MatchableConceptFields,
        asOfDate?: Date | string,
        provider?: IMetadataProvider,
    ): Array<{ Concept: MJGraphConceptEntity; Score: number; Kind: ConceptMatchKind }> {
        const queryTokens = tokenizeAlphanumeric(query);
        const queryWords = tokenizeAlphanumeric(query, 1);
        const scored: Array<{ Concept: MJGraphConceptEntity; Score: number; Kind: ConceptMatchKind }> = [];
        for (const concept of GraphEngine.Instance.GetConceptsForProvider(provider)) {
            if (
                !IsGraphConceptStatusVisible(concept.Status, includeProposed) ||
                !graphIds.Has(concept.GraphID) ||
                !IsConceptEffectiveAsOf(concept.EffectiveFrom, concept.EffectiveTo, asOfDate)
            ) {
                continue;
            }
            const match = scoreConceptMatch(concept, query, queryWords, queryTokens, matchable);
            if (match.Score > 0) {
                scored.push({ Concept: concept, Score: match.Score, Kind: match.Kind });
            }
        }
        return scored.sort(
            (a, b) =>
                b.Score - a.Score ||
                conceptStatusPriority(a.Concept.Status) - conceptStatusPriority(b.Concept.Status) ||
                a.Concept.Name.localeCompare(b.Concept.Name) ||
                compareText(a.Concept.ID, b.Concept.ID),
        );
    }

    private classifyEntityNeighborhood(entityKey: string, subgraph: GraphSubgraph): Omit<CanonEntityExplanation, 'EntityName'> {
        const engine = GraphEngine.Instance;
        const nodeByKey = new Map(subgraph.Nodes.map((n) => [n.Key, n]));
        const described = new Map<string, GraphNodeView>();
        const views = new Map<string, GraphNodeView>();
        const readers = new Map<string, GraphNodeView>();
        const add = (target: Map<string, GraphNodeView>, key: string): void => {
            const node = nodeByKey.get(key);
            if (node) {
                target.set(key, node);
            }
        };
        for (const edge of subgraph.Edges) {
            const sKey = engine.GetNodeKey(edge.Source);
            const tKey = engine.GetNodeKey(edge.Target);
            if (edge.TypeName === 'Describes' && sKey === entityKey && edge.Target.EntityName === CONCEPT_ENTITY) {
                add(described, tKey);
            } else if (edge.TypeName === 'Subsets' && tKey === entityKey) {
                add(views, sKey);
            } else if (edge.TypeName === 'Reads' && tKey === entityKey && edge.Source.EntityName === 'MJ: Queries') {
                add(readers, sKey);
            }
        }
        const measuring = new Map<string, GraphNodeView>();
        for (const edge of subgraph.Edges) {
            if (edge.TypeName === 'Measures' && edge.Source.EntityName === 'MJ: Queries' && described.has(engine.GetNodeKey(edge.Target))) {
                add(measuring, engine.GetNodeKey(edge.Source));
            }
        }
        return {
            DescribedConcepts: Array.from(described.values()),
            AlternateBaseViews: Array.from(views.values()),
            ReadingQueries: Array.from(readers.values()),
            MeasuringQueries: Array.from(measuring.values()),
            Edges: subgraph.Edges,
        };
    }

    private async readConceptAsUser(conceptId: string, user: UserInfo, provider?: IMetadataProvider): Promise<ConceptDetailRow | null> {
        const md = provider ?? GraphEngine.Instance.ProviderToUse;
        if (!IsGraphDataProvider(md)) {
            return null;
        }
        const res = await RunView.FromMetadataProvider(md).RunView<ConceptDetailRow>(
            {
                EntityName: CONCEPT_ENTITY,
                ExtraFilter: `[ID] = '${EscapeSQLString(conceptId)}'`,
                Fields: ['ID', 'Name', 'Description', 'Specification', 'Synonyms', 'AuthorityTier', 'ConceptType', 'Graph', 'Status', 'EffectiveFrom', 'EffectiveTo'],
                ResultType: 'simple',
                MaxRows: 1,
            },
            user,
        );
        return res.Success && res.Results.length > 0 ? res.Results[0] : null;
    }
}

/**
 * {@link IGraphExpansionService} over {@link CanonGraphEngine} and {@link GraphEngine}.
 *
 * Seeds: canon concepts whose `Name`/`Synonyms` match the query text (checked as the caller), then
 * entities whose name appears in the query and the caller may read. Content-chunk hits from other
 * search lanes are NOT used as seeds: `SearchEngine` runs its lanes in parallel, so no chunk hits
 * exist when this runs.
 *
 * Expansion: one `Subgraph` per requested graph with `AudienceReaders`, so a node is admitted only
 * when the caller and every reader may see it at the hop it is reached. Each node carries the path
 * that reached it and the rank of its seed.
 */
export class CanonGraphExpansionService implements IGraphExpansionService {
    public constructor(private readonly canon: CanonGraphEngine) {}

    public async ResolveSeeds(
        queryText: string,
        graphNames: readonly string[] | undefined,
        contextUser: UserInfo,
        provider?: IMetadataProvider,
        audienceReaders?: readonly UserInfo[],
    ): Promise<readonly GraphSeedNode[]> {
        if (!contextUser || !queryText?.trim()) {
            return [];
        }
        const readableGraphs = await this.canon.ResolveReadableActiveGraphs(graphNames, contextUser, {
            AudienceReaders: audienceReaders,
            Provider: provider,
        });
        if (readableGraphs.length === 0) {
            return []; // no active readable graph to search: the lane is a no-op
        }
        const graphIDs = new UUIDSet(readableGraphs.map((g) => g.ID));
        const activeGraphsById = IndexByUUID(readableGraphs);
        const fallbackGraph = this.resolveEntitySeedGraph(graphNames, graphIDs, readableGraphs, provider);
        const seeds: GraphSeedNode[] = [];
        const seen = new Set<string>();
        const push = (seed: GraphSeedNode): void => {
            const key = GraphEngine.Instance.GetNodeKey(seed);
            if (!seen.has(key)) {
                seen.add(key);
                seeds.push(seed);
            }
        };
        const concepts = await this.canon.FindConcepts(queryText, contextUser, {
            GraphNames: readableGraphs.map((g) => g.ID),
            AudienceReaders: audienceReaders,
            Provider: provider,
        });
        const conceptById = GraphEngine.Instance.GetConceptsByIDForProvider(provider);
        for (const c of concepts) {
            const concept = conceptById.Get(c.RecordID);
            const owningGraph = concept ? activeGraphsById.Get(concept.GraphID) : undefined;
            if (!owningGraph) {
                continue;
            }
            push({
                EntityName: c.EntityName,
                RecordID: c.RecordID,
                Title: c.Label,
                SeedScore: 1.0,
                GraphID: owningGraph.ID,
                GraphName: owningGraph.Name,
            });
        }
        if (fallbackGraph) {
            for (const seed of this.entityNameSeeds(queryText, [contextUser, ...(audienceReaders ?? [])], fallbackGraph.ID, fallbackGraph.Name, provider)) {
                push(seed);
            }
        }
        return seeds;
    }

    public async Expand(params: GraphExpansionParams, contextUser: UserInfo, provider?: IMetadataProvider): Promise<GraphExpansionResult> {
        if (!contextUser || params.Seeds.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        if (params.GraphNames !== undefined && params.GraphNames.length === 0) {
            return { Nodes: [], Edges: [] };
        }
        await this.canon.EnsureConfigured(contextUser, provider);
        const conceptById = GraphEngine.Instance.GetConceptsByIDForProvider(provider);
        const activeGraphsById = IndexByUUID(
            GraphEngine.Instance.GetGraphMetadataForProvider(provider).Graphs.filter((g) => g.Status === 'Active'),
        );
        const graphRefs =
            params.GraphNames && params.GraphNames.length > 0
                ? params.GraphNames
                : this.resolveDefaultExpansionGraphs(params.Seeds, conceptById, activeGraphsById, provider);
        const auditCollector = new Map<string, VisibilityDecision>();
        const options: GraphTraversalOptions = {
            Depth: ClampGraphDepth(params.MaxDepth),
            MaxNodes: ClampGraphMaxNodes(params.MaxNodes, 25),
            MinWeight: params.MinWeight ?? 0.25,
            EdgeTypes: params.EdgeTypeFilter ? [...params.EdgeTypeFilter] : undefined,
            Direction: 'Both',
            AudienceReaders: params.AudienceReaders,
            AuditCollector: auditCollector,
        };
        const seedIndex = new Map(params.Seeds.map((s, i) => [GraphEngine.Instance.GetNodeKey(s), { Seed: s, Rank: i + 1 }]));
        const nodes = new Map<string, GraphExpandedNode>();
        const edges = new Map<string, GraphExpandedEdge>();
        const admittedSeeds = new Map<string, GraphSeedNode>();
        const messages: string[] = [];
        for (const graphRef of graphRefs) {
            const graph = await GraphEngine.Instance.GetGraphForUser(graphRef, contextUser, params.AudienceReaders, provider, 'Read');
            if (!graph) {
                messages.push(`Graph "${graphRef}" was not found or is not active.`);
                continue;
            }
            const graphSeeds = filterSeedsForGraph(params.Seeds, graph, conceptById);
            if (graphSeeds.length === 0) {
                continue;
            }
            const subgraph = await GraphEngine.Instance.Subgraph(graph.ID, graphSeeds, options, contextUser, provider);
            if (subgraph.Message) {
                messages.push(subgraph.Message);
            }
            this.addSubgraph(subgraph, graph.ID, graph.Name, seedIndex, nodes, edges, admittedSeeds);
        }
        const effectiveProvider = provider ?? GraphEngine.Instance.ProviderToUse;
        if (effectiveProvider) {
            const principals = [contextUser, ...(params.AudienceReaders ?? [])];
            EmitConsolidatedVisibilityAuditEvent('CanonGraphExpansionService.Expand', principals, auditCollector, effectiveProvider);
        }
        return {
            Nodes: Array.from(nodes.values()),
            Edges: Array.from(edges.values()),
            Seeds: Array.from(admittedSeeds.values()),
            Messages: messages.length > 0 ? messages : undefined,
        };
    }

    private resolveEntitySeedGraph(
        graphRefs: readonly string[] | undefined,
        graphIDs: UUIDSet,
        readableGraphs: readonly MJGraphEntity[],
        provider?: IMetadataProvider,
    ): MJGraphEntity | undefined {
        if (graphRefs && graphRefs.length > 0) {
            for (const ref of graphRefs) {
                const graph = GraphEngine.Instance.GetGraphForProvider(ref, provider);
                if (graph && graphIDs.Has(graph.ID)) {
                    return graph;
                }
            }
            return undefined;
        }
        return readableGraphs.find((g) => g.Name.trim().toLowerCase() === PRIMARY_CANON_GRAPH_NAME.toLowerCase()) ?? readableGraphs[0];
    }

    private resolveDefaultExpansionGraphs(
        seeds: readonly GraphSeedNode[],
        conceptById: ReturnType<typeof IndexByUUID<MJGraphConceptEntity>>,
        activeGraphsById: ReturnType<typeof IndexByUUID<MJGraphEntity>>,
        provider?: IMetadataProvider,
    ): string[] {
        const refs: string[] = [];
        const seen = new Set<string>();
        const pushRef = (ref: string): void => {
            const key = ref.trim().toLowerCase();
            if (key && !seen.has(key)) {
                seen.add(key);
                refs.push(ref);
            }
        };
        let needsPrimaryFallback = false;
        for (const seed of seeds) {
            if (seed.GraphID?.trim()) {
                pushRef(seed.GraphID.trim());
            } else if (seed.GraphName?.trim()) {
                pushRef(seed.GraphName.trim());
            } else if (seed.EntityName.trim().toLowerCase() === CONCEPT_ENTITY.toLowerCase()) {
                const concept = conceptById.Get(seed.RecordID);
                const owningGraph = concept ? activeGraphsById.Get(concept.GraphID) : undefined;
                if (owningGraph) {
                    pushRef(owningGraph.ID);
                } else {
                    needsPrimaryFallback = true;
                }
            } else {
                needsPrimaryFallback = true;
            }
        }
        if (needsPrimaryFallback || refs.length === 0) {
            pushRef(this.canon.ResolvePrimaryCanonGraphName(provider));
        }
        return refs;
    }

    private addSubgraph(
        subgraph: GraphSubgraph,
        graphId: string,
        graphName: string,
        seedIndex: Map<string, { Seed: GraphSeedNode; Rank: number }>,
        nodes: Map<string, GraphExpandedNode>,
        edges: Map<string, GraphExpandedEdge>,
        admittedSeeds: Map<string, GraphSeedNode>,
    ): void {
        const nodeByKey = new Map(subgraph.Nodes.map((n) => [n.Key, n]));
        for (const node of subgraph.Nodes) {
            const seed = seedIndex.get(node.Key);
            if (seed && !node.ParentKey && !admittedSeeds.has(node.Key)) {
                // Admitted at hop 0, so the caller and every reader may see it; the title is the checked label.
                admittedSeeds.set(node.Key, {
                    EntityName: node.EntityName,
                    RecordID: node.RecordID,
                    Title: node.Label,
                    SeedScore: seed.Seed.SeedScore ?? 1.0,
                    GraphID: graphId,
                    GraphName: graphName,
                });
            }
        }
        const edgeById = new Map(subgraph.Edges.map((e) => [e.ID, e]));
        for (const edge of subgraph.Edges) {
            edges.set(edge.ID, {
                EdgeID: edge.ID,
                FromNodeID: GraphEngine.Instance.GetNodeKey(edge.Source),
                ToNodeID: GraphEngine.Instance.GetNodeKey(edge.Target),
                EdgeType: edge.TypeName,
                Weight: edge.Weight,
                Label: edge.TypeName,
            });
        }
        for (const node of subgraph.Nodes) {
            const path = this.pathTo(node, nodeByKey, edgeById);
            const seed = seedIndex.get(path.RootKey);
            const expanded: GraphExpandedNode = {
                NodeID: node.Key,
                EntityName: node.EntityName,
                RecordID: node.RecordID,
                Title: node.Label,
                Snippet: node.Description ?? undefined,
                GraphID: graphId,
                GraphName: graphName,
                NodeKind: classifyNodeKind(node.EntityName),
                SeedScore: seed?.Seed.SeedScore ?? 1.0,
                SeedRank: seed?.Rank ?? 1,
                // The admitted root's label, never the requested seed's title: that was not checked for every reader.
                SeedTitle: nodeByKey.get(path.RootKey)?.Label ?? node.Label,
                PathEdges: path.Edges,
            };
            const existing = nodes.get(node.Key);
            if (!existing || (existing.PathEdges?.length ?? 0) > path.Edges.length) {
                nodes.set(node.Key, expanded);
            }
        }
    }

    /** The edges from the node's seed to the node, walked through the traversal's parent pointers. */
    private pathTo(
        node: GraphNodeView,
        nodeByKey: Map<string, GraphNodeView>,
        edgeById: Map<string, GraphEdgeView>,
    ): { RootKey: string; Edges: GraphExpandedEdge[] } {
        const reversed: GraphExpandedEdge[] = [];
        let current: GraphNodeView | undefined = node;
        const visited = new Set<string>();
        while (current && current.ParentKey && current.ViaEdgeID && !visited.has(current.Key)) {
            visited.add(current.Key);
            const edge = edgeById.get(current.ViaEdgeID);
            if (!edge) {
                break;
            }
            const walkedForward = GraphEngine.Instance.GetNodeKey(edge.Source) === current.ParentKey;
            const label = walkedForward ? edge.TypeName : (edge.InverseTypeName?.trim() || edge.TypeName);
            reversed.push({ EdgeID: edge.ID, FromNodeID: current.ParentKey, ToNodeID: current.Key, EdgeType: label, Weight: edge.Weight, Label: label });
            current = nodeByKey.get(current.ParentKey);
        }
        return { RootKey: current?.Key ?? node.Key, Edges: reversed.reverse() };
    }

    /** `MJ: Entities` nodes named in the query that every one of `principals` may read. */
    private entityNameSeeds(queryText: string, principals: readonly UserInfo[], graphId: string, graphName: string, provider?: IMetadataProvider): GraphSeedNode[] {
        const queryLower = queryText.trim().toLowerCase();
        if (queryLower.length < 3) {
            return [];
        }
        const md = provider ?? GraphEngine.Instance.ProviderToUse;
        const seeds: GraphSeedNode[] = [];
        for (const entity of md.Entities ?? []) {
            const nameLower = entity.Name?.trim().toLowerCase() ?? '';
            if (nameLower.length >= 3 && queryLower.includes(nameLower) && principals.every((p) => CanUserReadEntity(entity, p))) {
                seeds.push({ EntityName: 'MJ: Entities', RecordID: entity.ID, Title: entity.Name, SeedScore: 0.9, GraphID: graphId, GraphName: graphName });
            }
        }
        return seeds.sort((a, b) => compareText(a.Title ?? '', b.Title ?? ''));
    }
}

function classifyNodeKind(entityName: string): GraphNodeKind {
    const lower = entityName.trim().toLowerCase();
    if (lower === 'mj: graph concepts') {
        return 'Concept';
    }
    if (lower === 'mj: queries') {
        return 'Query';
    }
    if (lower === 'mj: user views' || lower === 'mj: entity alternate base views') {
        return 'View';
    }
    return 'Record';
}

/** Which concept fields a lookup may match on: those every principal may read. */
interface MatchableConceptFields {
    Name: boolean;
    Synonyms: boolean;
}

function emptyPath(message: string | undefined): GraphPath {
    return { Found: false, Nodes: [], Edges: [], PathWeight: 0, Message: message };
}

function scoreConceptMatch(
    concept: MJGraphConceptEntity,
    queryLower: string,
    queryWords: readonly string[],
    queryTokens: readonly string[],
    matchable: MatchableConceptFields,
): { Score: number; Kind: ConceptMatchKind } {
    const nameLower = matchable.Name ? concept.Name.trim().toLowerCase() : '';
    if (nameLower && nameLower === queryLower) {
        return { Score: 1.0, Kind: 'Exact' };
    }
    const synonyms = matchable.Synonyms ? parseSynonyms(concept.Synonyms).map((s) => s.toLowerCase()) : [];
    if (synonyms.some((syn) => syn === queryLower)) {
        return { Score: 0.95, Kind: 'Exact' };
    }
    const nameWords = nameLower ? tokenizeAlphanumeric(nameLower, 1) : [];
    if (nameWords.length > 0 && containsTokenSequence(queryWords, nameWords)) {
        return { Score: 0.9, Kind: 'Mention' };
    }
    if (queryLower.length >= 2 && nameWords.length > 0 && isPrefixFragmentOf(nameWords, queryWords)) {
        return { Score: 0.9, Kind: 'Partial' };
    }
    const synonymWords = synonyms.map((s) => tokenizeAlphanumeric(s, 1));
    if (synonymWords.some((words) => containsTokenSequence(queryWords, words))) {
        return { Score: 0.85, Kind: 'Mention' };
    }
    if (queryLower.length >= 2 && synonymWords.some((words) => isPrefixFragmentOf(words, queryWords))) {
        return { Score: 0.85, Kind: 'Partial' };
    }
    if (queryTokens.length > 0) {
        const candidateTokens = new Set(tokenizeAlphanumeric([nameLower, ...synonyms].join(' ')));
        const hits = queryTokens.filter((t) => candidateTokens.has(t)).length;
        if (hits > 0) {
            return { Score: 0.5 * (hits / queryTokens.length), Kind: 'Token' };
        }
    }
    return { Score: 0, Kind: 'Token' };
}

function containsTokenSequence(haystack: readonly string[], needle: readonly string[]): boolean {
    if (needle.length === 0 || needle.length > haystack.length) {
        return false;
    }
    for (let i = 0; i <= haystack.length - needle.length; i++) {
        let allMatch = true;
        for (let k = 0; k < needle.length; k++) {
            if (haystack[i + k] !== needle[k]) {
                allMatch = false;
                break;
            }
        }
        if (allMatch) {
            return true;
        }
    }
    return false;
}

function isPrefixFragmentOf(candidate: readonly string[], query: readonly string[]): boolean {
    if (query.length === 0 || query.length > candidate.length) {
        return false;
    }
    const lastIdx = query.length - 1;
    for (let i = 0; i <= candidate.length - query.length; i++) {
        let prefixMatch = true;
        for (let k = 0; k < lastIdx; k++) {
            if (candidate[i + k] !== query[k]) {
                prefixMatch = false;
                break;
            }
        }
        if (prefixMatch && candidate[i + lastIdx].startsWith(query[lastIdx])) {
            return true;
        }
    }
    return false;
}

function tokenizeAlphanumeric(input: string, minLength = 2): string[] {
    const tokens: string[] = [];
    let start = -1;
    for (let i = 0; i <= input.length; i++) {
        const code = i < input.length ? input.charCodeAt(i) : 0;
        const isWordChar = (code >= 97 && code <= 122) || (code >= 48 && code <= 57) || code === 95;
        if (isWordChar) {
            if (start === -1) {
                start = i;
            }
        } else if (start !== -1) {
            if (i - start >= minLength) {
                tokens.push(input.slice(start, i));
            }
            start = -1;
        }
    }
    return tokens;
}

function parseSynonyms(raw: string | null | undefined): string[] {
    if (!raw) {
        return [];
    }
    try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
            return parsed.map((item) => String(item).trim()).filter(Boolean);
        }
    } catch {
        return raw.split(',').map((s) => s.trim()).filter(Boolean);
    }
    return [];
}

function isUserInfoCandidate(value: unknown): value is UserInfo {
    return (
        value != null &&
        typeof value === 'object' &&
        'ID' in value &&
        typeof value.ID === 'string' &&
        !('User' in value) &&
        !('Provider' in value) &&
        !('IncludeOrgWide' in value) &&
        !('IncludeDisabled' in value) &&
        !('AudienceReaders' in value) &&
        !('IncludeParentBrands' in value)
    );
}

interface ParsedScopeLookup<TOptions extends GetGraphsForScopeOptions> {
    Options: TOptions;
    PrincipalRejected: boolean;
}

function parseScopeLookupArgs<TOptions extends GetGraphsForScopeOptions>(
    userOrOptions: UserInfo | TOptions | undefined,
    maybeOptions: TOptions | undefined,
): ParsedScopeLookup<TOptions> {
    const empty = {} as TOptions;

    if (isUserInfoCandidate(userOrOptions)) {
        if (!IsActivePrincipal(userOrOptions)) {
            LogError('CanonGraphEngine: rejected inactive positional caller principal.');
            return { Options: empty, PrincipalRejected: true };
        }
        if (maybeOptions !== undefined) {
            if (maybeOptions == null || typeof maybeOptions !== 'object') {
                LogError('CanonGraphEngine: invalid options object supplied alongside positional user.');
                return { Options: empty, PrincipalRejected: true };
            }
            if ('User' in maybeOptions) {
                const optUser = maybeOptions.User;
                if (!isUserInfoCandidate(optUser) || !IsActivePrincipal(optUser) || !UUIDsEqual(userOrOptions.ID, optUser.ID)) {
                    LogError('CanonGraphEngine: conflicting or invalid options.User alongside positional caller principal.');
                    return { Options: empty, PrincipalRejected: true };
                }
            }
        }
        const merged = { ...(maybeOptions ?? {}), User: userOrOptions } as TOptions;
        if (hasInvalidAudienceReaders(merged)) {
            return { Options: empty, PrincipalRejected: true };
        }
        return { Options: merged, PrincipalRejected: false };
    }

    if (maybeOptions !== undefined) {
        LogError('CanonGraphEngine: positional caller principal was supplied as an invalid or missing UserInfo.');
        return { Options: empty, PrincipalRejected: true };
    }

    if (userOrOptions !== undefined) {
        if (userOrOptions == null || typeof userOrOptions !== 'object') {
            LogError('CanonGraphEngine: invalid scope lookup options argument.');
            return { Options: empty, PrincipalRejected: true };
        }
        const opts = userOrOptions;
        if ('User' in opts && (!isUserInfoCandidate(opts.User) || !IsActivePrincipal(opts.User))) {
            LogError('CanonGraphEngine: explicit options.User is missing or inactive.');
            return { Options: empty, PrincipalRejected: true };
        }
        if (hasInvalidAudienceReaders(opts)) {
            return { Options: empty, PrincipalRejected: true };
        }
        if (resolveScopeLookupPrincipals(opts).length === 0) {
            LogError('CanonGraphEngine: caller User or AudienceReaders principal is required for scope graph lookup.');
            return { Options: empty, PrincipalRejected: true };
        }
        return { Options: opts, PrincipalRejected: false };
    }

    LogError('CanonGraphEngine: caller User or AudienceReaders principal is required for scope graph lookup.');
    return { Options: empty, PrincipalRejected: true };
}

function hasInvalidAudienceReaders(options: GetGraphsForScopeOptions): boolean {
    if (!('AudienceReaders' in options) || options.AudienceReaders === undefined) {
        return false;
    }
    if (!Array.isArray(options.AudienceReaders)) {
        LogError('CanonGraphEngine: AudienceReaders must be an array of active UserInfo principals.');
        return true;
    }
    if (options.AudienceReaders.length === 0 && !options.User) {
        LogError('CanonGraphEngine: empty AudienceReaders supplied with no User.');
        return true;
    }
    for (const reader of options.AudienceReaders) {
        if (!IsActivePrincipal(reader)) {
            LogError('CanonGraphEngine: AudienceReaders contains an inactive or invalid principal.');
            return true;
        }
    }
    return false;
}

function resolveScopeLookupPrincipals(options: GetGraphsForScopeOptions): UserInfo[] {
    const out: UserInfo[] = [];
    const seenIds = new UUIDSet();
    const append = (principal: UserInfo | undefined): void => {
        if (!IsActivePrincipal(principal) || seenIds.Has(principal.ID)) {
            return;
        }
        seenIds.Add(principal.ID);
        out.push(principal);
    };
    append(options.User);
    for (const reader of options.AudienceReaders ?? []) {
        append(reader);
    }
    return out;
}

function partitionScopeRecordIds(recordIds: readonly string[]): { uuidIds: string[]; exactIds: string[] } {
    const uuidIds: string[] = [];
    const exactIds: string[] = [];
    const seenUuids = new Set<string>();
    const seenExact = new Set<string>();
    for (const raw of recordIds) {
        const trimmed = raw.trim();
        if (!trimmed) {
            continue;
        }
        if (IsValidUUID(trimmed)) {
            const lower = NormalizeUUID(trimmed);
            if (!seenUuids.has(lower)) {
                seenUuids.add(lower);
                uuidIds.push(lower);
            }
        } else if (!seenExact.has(trimmed)) {
            seenExact.add(trimmed);
            exactIds.push(trimmed);
        }
    }
    return { uuidIds, exactIds };
}

function matchesScopeTargets(
    graph: MJGraphEntity,
    recordIdsByEntityId: ReadonlyMap<string, { EntityInfo: EntityInfo; RecordIds: string[] }>,
    includeOrgWide: boolean,
): boolean {
    if (graph.ScopeEntityID == null && graph.ScopeRecordID == null) {
        return includeOrgWide;
    }
    if (!graph.ScopeEntityID || !graph.ScopeRecordID) {
        return false;
    }
    const bucket = recordIdsByEntityId.get(graph.ScopeEntityID.toLowerCase());
    if (!bucket) {
        return false;
    }
    return bucket.RecordIds.some((targetId) => {
        if (IsValidUUID(targetId) && IsValidUUID(graph.ScopeRecordID)) {
            return UUIDsEqual(graph.ScopeRecordID, targetId);
        }
        return graph.ScopeRecordID?.trim() === targetId.trim();
    });
}

function compareText(a: string, b: string): number {
    return a < b ? -1 : a > b ? 1 : 0;
}

interface ParsedExplainConceptArgs {
    Options: ExplainConceptOptions;
    Provider: IMetadataProvider | undefined;
    IncludeProposed: boolean;
}

function isMetadataProvider(candidate: object | undefined): candidate is IMetadataProvider {
    return candidate != null && 'EntityByName' in candidate && typeof candidate.EntityByName === 'function';
}

function parseExplainConceptArgs(
    optionsOrProvider: ExplainConceptOptions | IMetadataProvider | undefined,
    includeProposed: boolean,
): ParsedExplainConceptArgs {
    if (isMetadataProvider(optionsOrProvider)) {
        return { Options: {}, Provider: optionsOrProvider, IncludeProposed: includeProposed };
    }
    const opts = optionsOrProvider ?? {};
    return {
        Options: opts,
        Provider: opts.Provider,
        IncludeProposed: opts.IncludeProposed ?? includeProposed,
    };
}

function parseExplainEntityArgs(optionsOrProvider: ExplainEntityOptions | IMetadataProvider | undefined): {
    Options: ExplainEntityOptions;
    Provider: IMetadataProvider | undefined;
} {
    if (isMetadataProvider(optionsOrProvider)) {
        return { Options: {}, Provider: optionsOrProvider };
    }
    const opts = optionsOrProvider ?? {};
    return { Options: opts, Provider: opts.Provider };
}

function resolveRequestedGraphScope(
    graphName: string | undefined,
    graphNames: readonly string[] | undefined,
): { Explicit: boolean; Names: string[] } {
    if (graphName === undefined && graphNames === undefined) {
        return { Explicit: false, Names: [] };
    }
    const names: string[] = [];
    const seen = new Set<string>();
    const add = (raw: string): void => {
        const trimmed = raw.trim();
        const key = trimmed.toLowerCase();
        if (trimmed && !seen.has(key)) {
            seen.add(key);
            names.push(trimmed);
        }
    };
    if (graphName !== undefined) {
        add(graphName);
    }
    if (graphNames !== undefined) {
        for (const item of graphNames) {
            add(item);
        }
    }
    return { Explicit: true, Names: names };
}

function conceptStatusPriority(status: MJGraphConceptEntity['Status'] | null | undefined): number {
    return status === 'Approved' ? 0 : 1;
}

function filterSeedsForGraph(
    seeds: readonly GraphSeedNode[],
    graph: MJGraphEntity,
    conceptById: ReturnType<typeof IndexByUUID<MJGraphConceptEntity>>,
): GraphNodeRef[] {
    const graphNameLower = graph.Name.trim().toLowerCase();
    const filtered: GraphNodeRef[] = [];
    for (const seed of seeds) {
        if (seed.GraphID?.trim()) {
            if (!UUIDsEqual(seed.GraphID, graph.ID)) {
                continue;
            }
        } else if (seed.GraphName?.trim()) {
            const seedGraphLower = seed.GraphName.trim().toLowerCase();
            if (seedGraphLower !== graphNameLower && !UUIDsEqual(seed.GraphName, graph.ID)) {
                continue;
            }
        }
        if (seed.EntityName.trim().toLowerCase() === CONCEPT_ENTITY.toLowerCase()) {
            const concept = conceptById.Get(seed.RecordID);
            if (concept && !UUIDsEqual(concept.GraphID, graph.ID)) {
                continue;
            }
        }
        filtered.push({ EntityName: seed.EntityName, RecordID: seed.RecordID });
    }
    return filtered;
}

function mergeSubgraphs(subgraphs: readonly GraphSubgraph[]): GraphSubgraph {
    const nodes = new Map<string, GraphNodeView>();
    const edges = new Map<string, GraphEdgeView>();
    const messages: string[] = [];
    for (const sg of subgraphs) {
        for (const node of sg.Nodes) {
            const existing = nodes.get(node.Key);
            if (
                !existing ||
                (node.Hop ?? Number.MAX_SAFE_INTEGER) < (existing.Hop ?? Number.MAX_SAFE_INTEGER) ||
                ((node.Hop ?? 0) === (existing.Hop ?? 0) && (node.PathWeight ?? 0) > (existing.PathWeight ?? 0))
            ) {
                nodes.set(node.Key, node);
            }
        }
        for (const edge of sg.Edges) {
            if (!edges.has(edge.ID)) {
                edges.set(edge.ID, edge);
            }
        }
        if (sg.Message) {
            messages.push(sg.Message);
        }
    }
    return {
        Nodes: Array.from(nodes.values()),
        Edges: Array.from(edges.values()).sort((a, b) => compareText(a.ID, b.ID)),
        ...(messages.length > 0 ? { Message: messages.join(' ') } : {}),
    };
}
