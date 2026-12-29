import { IMetadataProvider, LogError, LogStatus, RunView, UserInfo } from '@memberjunction/core';
import {
    EscapeSQLString,
    IndexByUUID,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    MJContentItemEntity,
    MJContentSourceEntity,
    MJGraphConceptEntity,
    MJGraphEntity,
} from '../generated/entity_subclasses';
import {
    BuildSqlInClause,
    FormatGraphNodeKey,
    IsGraphDataProvider,
    type GraphDataProvider,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphNodeView,
} from './BaseGraphEdgeProvider';
import {
    AUTHORITATIVE_FOR_EDGE_TYPE,
    BROADER_THAN_EDGE_TYPE,
    BuildUnrankedConceptAuthority,
    ClampAuthorityAncestorDepth,
    RankSourcesForConceptsPure,
    type ConceptAuthorityConceptSnapshot,
    type ConceptAuthorityEdgeSnapshot,
    type ConceptAuthorityEdgeSubject,
    type ConceptAuthoritySourceInput,
    type ConceptSourceRanking,
    type ResolvedConceptAuthority,
} from './ConceptAuthorityRanker';
import { ResolveEffectiveAsOfDate } from './EffectiveDateFilter';
import { CanUserReadEntity, GraphEngine, IsFieldReadableByAll } from './GraphEngine';

export * from './ConceptAuthorityRanker';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';

/** Shared options for engine-backed per-concept authority resolution. */
export interface ResolveAuthorityCommonOptions {
    /** Active graph name or ID; when omitted, inferred from each concept's owning active graph. */
    readonly GraphNameOrID?: string;
    /** When `true`, `Proposed` concepts and `AuthoritativeFor`/`BroaderThan` edges participate (`false` by default). */
    readonly IncludeProposed?: boolean;
    /** Maximum ancestor hops along visible `ParentID` / `BroaderThan` edges (default `4`, clamped to `0..4`). */
    readonly MaxAncestorDepth?: number;
    /** Additional principals besides the caller who must also be able to see concepts, edges, and source defaults. */
    readonly AudienceReaders?: readonly UserInfo[];
    /** Point-in-time date for filtering `MJ: Graph Concepts` by `[EffectiveFrom, EffectiveTo]` (D16 / Finding 253). */
    readonly AsOfDate?: Date | string;
    /** Optional metadata/data provider override. */
    readonly Provider?: IMetadataProvider;
}

/** Parameters for {@link ResolveSourceAuthorityForConcept}. */
export interface ResolveSourceAuthorityParams extends ResolveAuthorityCommonOptions {
    readonly ConceptID: string;
    readonly Source: ConceptAuthoritySourceInput;
}

/** Parameters for {@link RankSourcesForConcepts}. */
export interface RankSourcesForConceptsParams extends ResolveAuthorityCommonOptions {
    readonly ConceptIDs: readonly string[];
    readonly Sources: readonly ConceptAuthoritySourceInput[];
}

type ContentItemSourceRow = Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>;
type ContentSourceConfigRow = Pick<MJContentSourceEntity, 'ID' | 'Configuration'>;

interface CollectHierarchyOptions {
    readonly IncludeProposed: boolean;
    readonly MaxDepth: number;
    readonly CanReadParentId: boolean;
    readonly AudienceReaders?: readonly UserInfo[];
    readonly AsOfDate: Date | string;
    readonly User: UserInfo;
    readonly Provider: GraphDataProvider;
}

interface CollectedGraphAuthoritySlice {
    readonly VisibleTargetIds: string[];
    readonly Concepts: ConceptAuthorityConceptSnapshot[];
    readonly Edges: ConceptAuthorityEdgeSnapshot[];
}

/**
 * Engine-backed resolution of one source/item's authority for one concept in an active graph.
 *
 * Security: reads concepts exclusively via `GraphEngine.Instance.FilterNodesForUser` and edges
 * exclusively via `GraphEngine.Instance.GetEdges` with `user` + `AudienceReaders`, honoring RLS,
 * FLS (`AuthorityTierID`), graph permissions, and provenance access policies.
 */
export async function ResolveSourceAuthorityForConcept(
    params: ResolveSourceAuthorityParams,
    user: UserInfo,
    provider?: IMetadataProvider,
): Promise<ResolvedConceptAuthority> {
    if (!user || !params.ConceptID?.trim()) {
        return BuildUnrankedConceptAuthority(params.ConceptID ?? '', null, params.Source);
    }
    const rankings = await RankSourcesForConcepts(
        {
            ConceptIDs: [params.ConceptID],
            Sources: [params.Source],
            GraphNameOrID: params.GraphNameOrID,
            IncludeProposed: params.IncludeProposed,
            MaxAncestorDepth: params.MaxAncestorDepth,
            AudienceReaders: params.AudienceReaders,
            AsOfDate: params.AsOfDate,
            Provider: params.Provider ?? provider,
        },
        user,
        provider,
    );
    const first = rankings[0]?.RankedSources[0];
    if (first) {
        return first;
    }
    const maxDepth = ClampAuthorityAncestorDepth(params.MaxAncestorDepth);
    const depthClamped =
        params.MaxAncestorDepth != null &&
        Number.isFinite(params.MaxAncestorDepth) &&
        Math.floor(params.MaxAncestorDepth) !== maxDepth;
    return {
        ...BuildUnrankedConceptAuthority(params.ConceptID, null, params.Source),
        ...(depthClamped ? { AncestorDepthClamped: true as const, EffectiveMaxAncestorDepth: maxDepth } : {}),
    };
}

/**
 * Engine-backed per-concept ranking of sources across one or more concepts (MJ #6757, D17).
 *
 * Returns one {@link ConceptSourceRanking} per visible concept so two sources with opposite
 * authority on two concepts rank independently for each concept without query-wide flattening.
 */
export async function RankSourcesForConcepts(
    params: RankSourcesForConceptsParams,
    user: UserInfo,
    provider?: IMetadataProvider,
): Promise<ConceptSourceRanking[]> {
    if (!user || params.ConceptIDs.length === 0) {
        return [];
    }
    const effectiveProvider = params.Provider ?? provider;
    const engine = GraphEngine.Instance;
    await engine.Config(false, user, effectiveProvider);

    const dataProvider = resolveDataProvider(effectiveProvider);
    if (!dataProvider) {
        LogError('ConceptAuthorityResolver: no GraphDataProvider is available; returning empty authority rankings.');
        return [];
    }

    const principals = collectPrincipals(user, params.AudienceReaders);
    const includeProposed = params.IncludeProposed === true;
    const maxDepth = ClampAuthorityAncestorDepth(params.MaxAncestorDepth);
    const effectiveAsOf = ResolveEffectiveAsOfDate(params.AsOfDate);

    const requestedIds = deduplicateUUIDs(params.ConceptIDs);
    if (params.GraphNameOrID) {
        await engine.EnsureProviderGraphMetadataLoaded(effectiveProvider, user);
    }
    const explicitGraph = params.GraphNameOrID ? engine.GetGraphForProvider(params.GraphNameOrID, effectiveProvider) : undefined;
    if (params.GraphNameOrID && !explicitGraph) {
        LogError(`ConceptAuthorityResolver: requested graph '${params.GraphNameOrID}' was not found or is not active.`);
        return [];
    }
    if (explicitGraph) {
        await engine.EnsureGraphConceptsLoaded(explicitGraph.ID, user, effectiveProvider);
    } else if (requestedIds.length > 0) {
        // D38 lazy loading: resolve owning GraphIDs only for requested ConceptIDs that aren't cached yet
        const preloadedConceptsById = engine.GetConceptsByIDForProvider(effectiveProvider);
        const missingIds = requestedIds.filter((id) => !preloadedConceptsById.Has(id));
        if (missingIds.length > 0) {
            const probeRes = await RunView.FromMetadataProvider(dataProvider).RunView<{ ID: string; GraphID: string }>(
                {
                    EntityName: GRAPH_CONCEPTS_ENTITY,
                    ExtraFilter: `[ID] IN (${missingIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                    Fields: ['ID', 'GraphID'],
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                },
                user,
            );
            if (probeRes.Success && Array.isArray(probeRes.Results)) {
                const owningGraphIds = probeRes.Results.map((r) => r.GraphID).filter(Boolean);
                await engine.EnsureGraphsConceptsLoaded(owningGraphIds, user, effectiveProvider);
            }
        }
    }
    const cachedConceptsById = engine.GetConceptsByIDForProvider(effectiveProvider);
    // Astra R13-H6: Scope Graphs, GraphTypes, and AuthorityTiers strictly to the executing provider.
    const providerMeta = await engine.EnsureProviderGraphMetadataLoaded(effectiveProvider, user);

    const activeGraphsById = IndexByUUID(providerMeta.Graphs.filter((g) => g.Status === 'Active'));
    const conceptsByGraph = new UUIDMap<{ Graph: MJGraphEntity; ConceptIDs: string[] }>();
    for (const conceptId of requestedIds) {
        const cached = cachedConceptsById.Get(conceptId);
        const graph = explicitGraph ?? (cached ? activeGraphsById.Get(cached.GraphID) : undefined);
        if (!graph) {
            if (!explicitGraph && !cached) {
                LogStatus(
                    `ConceptAuthorityResolver: concept '${conceptId}' was not found in the GraphEngine cache and no GraphNameOrID was supplied; skipping.`,
                );
            }
            continue;
        }
        if (explicitGraph && cached && !UUIDsEqual(cached.GraphID, explicitGraph.ID)) {
            continue;
        }
        const bucket = conceptsByGraph.Get(graph.ID) ?? { Graph: graph, ConceptIDs: [] };
        bucket.ConceptIDs.push(conceptId);
        conceptsByGraph.Set(graph.ID, bucket);
    }
    if (conceptsByGraph.Size === 0) {
        return [];
    }

    const enrichedSources = await hydrateSourceInputsForPrincipals(params.Sources, principals, dataProvider);
    const graphTypesById = IndexByUUID(providerMeta.GraphTypes);
    const conceptEntity = dataProvider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    const canReadParentId = conceptEntity != null && IsFieldReadableByAll(conceptEntity, 'ParentID', principals);

    const rankingByConceptId = new UUIDMap<ConceptSourceRanking>();

    for (const { Graph: graph, ConceptIDs: graphConceptIds } of conceptsByGraph.Values()) {
        const collected = await collectVisibleHierarchyAndEdges(
            graph,
            graphConceptIds,
            cachedConceptsById,
            {
                IncludeProposed: includeProposed,
                MaxDepth: maxDepth,
                CanReadParentId: canReadParentId,
                AudienceReaders: params.AudienceReaders,
                AsOfDate: effectiveAsOf,
                User: user,
                Provider: dataProvider,
            },
        );
        if (collected.VisibleTargetIds.length === 0) {
            continue;
        }
        const graphType = graphTypesById.Get(graph.GraphTypeID);
        const graphRankings = RankSourcesForConceptsPure({
            ConceptIDs: collected.VisibleTargetIds,
            Sources: enrichedSources,
            Concepts: collected.Concepts,
            Edges: collected.Edges,
            AuthorityTiers: providerMeta.AuthorityTiers,
            GraphID: graph.ID,
            GraphTypeDefaultAuthorityTierID: graphType?.DefaultAuthorityTierID ?? null,
            IncludeProposed: includeProposed,
            MaxAncestorDepth: params.MaxAncestorDepth,
        });
        for (const r of graphRankings) {
            rankingByConceptId.Set(r.ConceptID, r);
        }
    }

    const ordered: ConceptSourceRanking[] = [];
    for (const conceptId of requestedIds) {
        const ranking = rankingByConceptId.Get(conceptId);
        if (ranking) {
            ordered.push(ranking);
        }
    }
    return ordered;
}

async function collectVisibleHierarchyAndEdges(
    graph: MJGraphEntity,
    targetConceptIds: readonly string[],
    cachedConceptsById: UUIDMap<MJGraphConceptEntity>,
    options: CollectHierarchyOptions,
): Promise<CollectedGraphAuthoritySlice> {
    const engine = GraphEngine.Instance;
    const conceptEntityId = options.Provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID;
    const keyOf = (id: string): string =>
        conceptEntityId ? FormatGraphNodeKey(conceptEntityId, id) : engine.GetNodeKey({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: id });

    const visibleTargets = await engine.FilterNodesForUser(
        targetConceptIds.map((id) => ({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: id })),
        options.User,
        options.AudienceReaders,
        { IncludeProposed: options.IncludeProposed, Graph: graph, AsOfDate: options.AsOfDate, Provider: options.Provider },
    );

    const visibleViewsById = new UUIDMap<GraphNodeView>();
    const visibleTargetIds: string[] = [];
    for (const id of targetConceptIds) {
        const view = visibleTargets.get(keyOf(id));
        if (view) {
            visibleViewsById.Set(view.RecordID, view);
            visibleTargetIds.push(view.RecordID);
        }
    }
    if (visibleTargetIds.length === 0) {
        return { VisibleTargetIds: [], Concepts: [], Edges: [] };
    }

    const broaderParentsByChild = new UUIDMap<UUIDSet>();
    const parentIdByChild = new UUIDMap<string>();
    let frontier: string[] = [...visibleTargetIds];

    for (let depth = 0; depth < options.MaxDepth && frontier.length > 0; depth++) {
        const nextCandidateParentIds = new UUIDSet();
        // Finding 240: fetch BroaderThan edges for the ENTIRE frontier in ONE batched GetEdgesForNodes call.
        const frontierRefs: GraphNodeRef[] = frontier.map((childId) => ({
            EntityName: GRAPH_CONCEPTS_ENTITY,
            RecordID: childId,
        }));
        const stepBroaderEdges = await engine.GetEdgesForNodes(
            graph.Name,
            frontierRefs,
            {
                Direction: 'In',
                EdgeTypes: [BROADER_THAN_EDGE_TYPE],
                IncludeProposed: options.IncludeProposed,
                AudienceReaders: options.AudienceReaders,
                AsOfDate: options.AsOfDate,
            },
            options.User,
            options.Provider,
        );
        const broaderByChildId = new UUIDMap<GraphEdgeView[]>();
        for (const edge of stepBroaderEdges) {
            if (edge.Source.EntityName.toLowerCase() === GRAPH_CONCEPTS_ENTITY.toLowerCase()) {
                const list = broaderByChildId.Get(edge.Target.RecordID) ?? [];
                list.push(edge);
                broaderByChildId.Set(edge.Target.RecordID, list);
            }
        }

        const parentCandidatesFromColumn: Array<{ ChildID: string; ParentID: string }> = [];
        const normGraphId = NormalizeUUID(graph.ID);
        for (const childId of frontier) {
            const normChildId = NormalizeUUID(childId);
            const cachedChild = cachedConceptsById.Get(childId);
            if (options.CanReadParentId && cachedChild?.ParentID) {
                const cachedParent = cachedConceptsById.Get(cachedChild.ParentID);
                if (!cachedParent || NormalizeUUID(cachedParent.GraphID) === normGraphId) {
                    parentCandidatesFromColumn.push({ ChildID: childId, ParentID: cachedChild.ParentID });
                }
            }
            for (const edge of broaderByChildId.Get(childId) ?? []) {
                if (NormalizeUUID(edge.Target.RecordID) === normChildId) {
                    const parentId = edge.Source.RecordID;
                    const cachedParent = cachedConceptsById.Get(parentId);
                    if (cachedParent && NormalizeUUID(cachedParent.GraphID) !== normGraphId) {
                        continue;
                    }
                    const set = broaderParentsByChild.Get(childId) ?? new UUIDSet();
                    set.Add(parentId);
                    broaderParentsByChild.Set(childId, set);
                    if (!visibleViewsById.Has(parentId)) {
                        nextCandidateParentIds.Add(parentId);
                    }
                }
            }
        }

        for (const pair of parentCandidatesFromColumn) {
            if (!visibleViewsById.Has(pair.ParentID)) {
                nextCandidateParentIds.Add(pair.ParentID);
            }
        }

        const refsToCheck: GraphNodeRef[] = Array.from(nextCandidateParentIds).map((id) => ({
            EntityName: GRAPH_CONCEPTS_ENTITY,
            RecordID: id,
        }));
        const visibleParents =
            refsToCheck.length > 0
                ? await engine.FilterNodesForUser(refsToCheck, options.User, options.AudienceReaders, {
                      IncludeProposed: options.IncludeProposed,
                      Graph: graph,
                      AsOfDate: options.AsOfDate,
                      Provider: options.Provider,
                  })
                : new Map<string, GraphNodeView>();

        const nextFrontier: string[] = [];
        for (const id of nextCandidateParentIds) {
            const view = visibleParents.get(keyOf(id));
            if (view && !visibleViewsById.Has(view.RecordID)) {
                visibleViewsById.Set(view.RecordID, view);
                nextFrontier.push(view.RecordID);
            }
        }
        for (const pair of parentCandidatesFromColumn) {
            if (visibleViewsById.Has(pair.ParentID)) {
                parentIdByChild.Set(pair.ChildID, pair.ParentID);
            }
        }
        frontier = nextFrontier;
    }

    const allVisibleIds = Array.from(visibleViewsById.Keys());
    // Finding 240: fetch AuthoritativeFor edges for ALL visible concepts in ONE batched GetEdgesForNodes call.
    const allVisibleRefs: GraphNodeRef[] = allVisibleIds.map((conceptId) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        RecordID: conceptId,
    }));
    const allAuthEdges = await engine.GetEdgesForNodes(
        graph.Name,
        allVisibleRefs,
        {
            Direction: 'In',
            EdgeTypes: [AUTHORITATIVE_FOR_EDGE_TYPE],
            IncludeProposed: options.IncludeProposed,
            AudienceReaders: options.AudienceReaders,
            AsOfDate: options.AsOfDate,
        },
        options.User,
        options.Provider,
    );

    const edgesById = new UUIDMap<ConceptAuthorityEdgeSnapshot>();
    for (const edge of allAuthEdges) {
        if (!visibleViewsById.Has(edge.Target.RecordID)) {
            continue;
        }
        const snapshot = toAuthorityEdgeSnapshot(edge, edge.Target.RecordID);
        if (snapshot && !edgesById.Has(snapshot.ID)) {
            edgesById.Set(snapshot.ID, snapshot);
        }
    }

    const concepts: ConceptAuthorityConceptSnapshot[] = [];
    for (const [conceptId, view] of visibleViewsById) {
        const broaderSet = broaderParentsByChild.Get(conceptId);
        const visibleBroader = broaderSet ? Array.from(broaderSet).filter((pid) => visibleViewsById.Has(pid)) : [];
        concepts.push({
            ID: view.RecordID,
            Name: view.Label,
            ParentID: parentIdByChild.Get(conceptId) ?? null,
            AuthorityTierID: null, // Finding 242: concept's own AuthorityTierID is never used to rank sources
            BroaderConceptIDs: visibleBroader,
        });
    }

    return {
        VisibleTargetIds: visibleTargetIds,
        Concepts: concepts,
        Edges: Array.from(edgesById.Values()),
    };
}

function toAuthorityEdgeSnapshot(edge: GraphEdgeView, targetConceptId: string): ConceptAuthorityEdgeSnapshot | null {
    if (!UUIDsEqual(edge.Target.RecordID, targetConceptId)) {
        return null;
    }
    const sourceEntityLower = edge.Source.EntityName.trim().toLowerCase();
    let subjectKind: ConceptAuthorityEdgeSubject | null = null;
    if (sourceEntityLower === CONTENT_ITEMS_ENTITY.toLowerCase()) {
        subjectKind = 'ContentItem';
    } else if (sourceEntityLower === CONTENT_SOURCES_ENTITY.toLowerCase()) {
        subjectKind = 'ContentSource';
    }
    if (!subjectKind) {
        return null;
    }
    return {
        ID: edge.ID,
        SubjectKind: subjectKind,
        SubjectRecordID: edge.Source.RecordID,
        TargetConceptID: targetConceptId,
        Status: edge.Status,
        AuthorityTierID: edge.AuthorityTierID ?? null,
    };
}

/**
 * Hydrate omitted `ContentSourceID` (from `MJ: Content Items`) and `ContentSourceConfiguration`
 * (from `MJ: Content Sources`) strictly as EVERY principal so RLS and FLS apply.
 */
async function hydrateSourceInputsForPrincipals(
    sources: readonly ConceptAuthoritySourceInput[],
    principals: readonly UserInfo[],
    provider: GraphDataProvider,
): Promise<ConceptAuthoritySourceInput[]> {
    if (sources.length === 0) {
        return [];
    }
    const itemIdsNeedingSource = new UUIDSet();
    for (const s of sources) {
        if (s.ContentItemID && !s.ContentSourceID) {
            itemIdsNeedingSource.Add(s.ContentItemID);
        }
    }

    const itemToSourceId =
        itemIdsNeedingSource.Size > 0
            ? await readSharedContentItemSourceIds(Array.from(itemIdsNeedingSource), principals, provider)
            : new UUIDMap<string>();

    const withSourceIds = sources.map((s) => {
        if (s.ContentSourceID || !s.ContentItemID) {
            return s;
        }
        const resolvedSourceId = itemToSourceId.Get(s.ContentItemID);
        return resolvedSourceId ? { ...s, ContentSourceID: resolvedSourceId } : s;
    });

    const sourceIdsNeedingConfig = new UUIDSet();
    for (const s of withSourceIds) {
        if (
            s.ContentSourceID &&
            s.DefaultAuthorityTierID == null &&
            s.DefaultAuthorityTier == null &&
            s.ContentSourceConfiguration === undefined
        ) {
            sourceIdsNeedingConfig.Add(s.ContentSourceID);
        }
    }

    const configBySourceId =
        sourceIdsNeedingConfig.Size > 0
            ? await readSharedContentSourceConfigs(Array.from(sourceIdsNeedingConfig), principals, provider)
            : new UUIDMap<string | null>();

    return withSourceIds.map((s) => {
        if (!s.ContentSourceID || s.ContentSourceConfiguration !== undefined) {
            return s;
        }
        const config = configBySourceId.Get(s.ContentSourceID);
        return config !== undefined ? { ...s, ContentSourceConfiguration: config } : s;
    });
}

async function readSharedContentItemSourceIds(
    itemIds: readonly string[],
    principals: readonly UserInfo[],
    provider: GraphDataProvider,
): Promise<UUIDMap<string>> {
    const entity = provider.EntityByName(CONTENT_ITEMS_ENTITY);
    if (
        !entity ||
        !principals.every((p) => CanUserReadEntity(entity, p)) ||
        !IsFieldReadableByAll(entity, 'ContentSourceID', principals)
    ) {
        return new UUIDMap<string>();
    }
    const rv = RunView.FromMetadataProvider(provider);
    const results = await Promise.all(
        principals.map((p) =>
            rv.RunView<ContentItemSourceRow>(
                {
                    EntityName: CONTENT_ITEMS_ENTITY,
                    ExtraFilter: BuildSqlInClause('ID', itemIds),
                    Fields: ['ID', 'ContentSourceID'],
                    ResultType: 'simple',
                },
                p,
            ),
        ),
    );
    const shared = new UUIDMap<string>();
    const failed = results.find((r) => !r.Success);
    if (failed) {
        LogError(`ConceptAuthorityResolver: reading ${CONTENT_ITEMS_ENTITY} failed: ${failed.ErrorMessage}`);
        return shared;
    }
    const [first, ...others] = results;
    const otherMaps = others.map((r) => IndexByUUID(r.Results));
    for (const row of first.Results) {
        if (!row.ContentSourceID) {
            continue;
        }
        const normSourceId = NormalizeUUID(row.ContentSourceID);
        if (
            otherMaps.every((m) => {
                const otherRow = m.Get(row.ID);
                return otherRow?.ContentSourceID != null && NormalizeUUID(otherRow.ContentSourceID) === normSourceId;
            })
        ) {
            shared.Set(row.ID, row.ContentSourceID);
        }
    }
    return shared;
}

async function readSharedContentSourceConfigs(
    sourceIds: readonly string[],
    principals: readonly UserInfo[],
    provider: GraphDataProvider,
): Promise<UUIDMap<string | null>> {
    const entity = provider.EntityByName(CONTENT_SOURCES_ENTITY);
    if (
        !entity ||
        !principals.every((p) => CanUserReadEntity(entity, p)) ||
        !IsFieldReadableByAll(entity, 'Configuration', principals)
    ) {
        return new UUIDMap<string | null>();
    }
    const rv = RunView.FromMetadataProvider(provider);
    const results = await Promise.all(
        principals.map((p) =>
            rv.RunView<ContentSourceConfigRow>(
                {
                    EntityName: CONTENT_SOURCES_ENTITY,
                    ExtraFilter: BuildSqlInClause('ID', sourceIds),
                    Fields: ['ID', 'Configuration'],
                    ResultType: 'simple',
                },
                p,
            ),
        ),
    );
    const shared = new UUIDMap<string | null>();
    const failed = results.find((r) => !r.Success);
    if (failed) {
        LogError(`ConceptAuthorityResolver: reading ${CONTENT_SOURCES_ENTITY} failed: ${failed.ErrorMessage}`);
        return shared;
    }
    const [first, ...others] = results;
    const otherMaps = others.map((r) => IndexByUUID(r.Results));
    for (const row of first.Results) {
        if (
            otherMaps.every((m) => {
                const otherRow = m.Get(row.ID);
                return otherRow !== undefined && (otherRow.Configuration ?? null) === (row.Configuration ?? null);
            })
        ) {
            shared.Set(row.ID, row.Configuration ?? null);
        }
    }
    return shared;
}

function resolveDataProvider(requested?: IMetadataProvider): GraphDataProvider | null {
    if (requested && IsGraphDataProvider(requested)) {
        return requested;
    }
    const bound = GraphEngine.Instance.ProviderToUse;
    return IsGraphDataProvider(bound) ? bound : null;
}

function collectPrincipals(user: UserInfo, audienceReaders: readonly UserInfo[] | undefined): UserInfo[] {
    const seen = new UUIDSet(user.ID ? [user.ID] : []);
    const result: UserInfo[] = [user];
    for (const reader of audienceReaders ?? []) {
        if (!reader || (reader.ID && seen.Has(reader.ID))) {
            continue;
        }
        if (reader.ID) {
            seen.Add(reader.ID);
        }
        result.push(reader);
    }
    return result;
}

function deduplicateUUIDs(ids: readonly string[]): string[] {
    const seen = new UUIDSet();
    const out: string[] = [];
    for (const id of ids) {
        const trimmed = id?.trim();
        if (trimmed && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            out.push(trimmed);
        }
    }
    return out;
}
