import { BaseEntity, LogError, RunView, type QueryInfo } from '@memberjunction/core';
import { RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { QueryEngine } from '../../engines/QueryEngine';
import type { MJComponentDependencyEntityType, MJComponentEntityType } from '../../generated/entities/__mj';
import type { MJQueryEntityExtended } from '../../custom/MJQueryEntityExtended';
import {
    IsCanonStateAdmitted,
    ResolveStaleMemberPolicy,
    type BaseCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberFieldValue,
    type CanonMemberRecord,
    type StaleMemberPolicy,
} from '../canon-members/BaseCanonMemberAdapter';
import { CanonFingerprintRecording } from '../canon-members/CanonFingerprintRecording';
import { CanonMemberAdapterRegistry } from '../canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../canon-members/CoreCanonMemberAdapters';
import {
    BaseGraphEdgeProvider,
    BuildSqlInClause,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
    type GraphSnapshotRecord,
} from '../BaseGraphEdgeProvider';
import { GraphEngine } from '../GraphEngine';
import { ParseComponentSpecificationRefs } from './ComponentSpecParser';

/** Configuration for {@link ComponentMetadataEdgeProvider}. */
export interface ComponentMetadataEdgeProviderConfig {
    Include?: Array<'Reads' | 'Composes'>;
    MaxRowsPerStep?: number;
}

const PROVIDER_NAME = 'ComponentMetadataEdgeProvider';
const COMPONENTS_ENTITY = 'MJ: Components';
const COMPONENT_DEPENDENCIES_ENTITY = 'MJ: Component Dependencies';
const ENTITIES_ENTITY = 'MJ: Entities';
const QUERIES_ENTITY = 'MJ: Queries';
const COMPONENT_READS_WEIGHT = 0.8; // Matches QueryMetadataEdgeProvider Reads weight
const COMPONENT_COMPOSES_WEIGHT = 0.9; // Matches QueryMetadataEdgeProvider Composes weight
const COMPONENT_ID_BATCH_SIZE = 200; // Chunk size for [ID] IN (...) lookups so >200 matches are never dropped

type ComponentSpecField =
    | 'ID'
    | 'Name'
    | 'Title'
    | 'Namespace'
    | 'Status'
    | 'ApprovalStatus'
    | 'ApprovedFingerprint'
    | 'ApprovedAt'
    | 'ApprovedByUserID'
    | 'Specification'
    | 'Version';

const COMPONENT_SPEC_FIELDS: ComponentSpecField[] = [
    'ID',
    'Name',
    'Title',
    'Namespace',
    'Status',
    'ApprovalStatus',
    'ApprovedFingerprint',
    'ApprovedAt',
    'ApprovedByUserID',
    'Specification',
    'Version',
];

/** Plain-object `MJ: Components` row assignable to `CanonMemberFieldBag` without casts (Finding 236). */
type ComponentSpecRow = {
    [K in ComponentSpecField]: MJComponentEntityType[K];
} & { readonly [key: string]: CanonMemberFieldValue };

type ComponentDepRow = Pick<MJComponentDependencyEntityType, 'ComponentID' | 'DependencyComponentID'>;

interface AdmittedComponent {
    readonly Row: ComponentSpecRow;
    readonly Status: 'Approved' | 'Proposed';
    readonly IsStale: boolean;
    readonly StaleWarning?: string;
}

type QueryLookupEntry = MJQueryEntityExtended | QueryInfo;

interface QueryLookupCache {
    readonly Source: readonly QueryLookupEntry[];
    readonly ByNameAndCategory: Map<string, QueryLookupEntry>;
    readonly ByName: Map<string, QueryLookupEntry>;
    readonly ById: UUIDMap<QueryLookupEntry>;
}

let cachedQueryLookup: QueryLookupCache | null = null;

function getQueryLookup(provider?: { readonly Queries?: readonly QueryLookupEntry[] } & Parameters<typeof GraphEngine.Instance.IsSecondaryQueryProvider>[0]): QueryLookupCache {
    // Opus R15-H7: Secondary database providers read strictly from provider.Queries, never primary QueryEngine.Instance.
    const isSecondary = GraphEngine.Instance.IsSecondaryQueryProvider(provider);
    const queries: readonly QueryLookupEntry[] = isSecondary
        ? (provider?.Queries ?? [])
        : (QueryEngine.Instance.Queries ?? []);
    if (!isSecondary && cachedQueryLookup && cachedQueryLookup.Source === queries) {
        return cachedQueryLookup;
    }
    const byNameAndCategory = new Map<string, QueryLookupEntry>();
    const byName = new Map<string, QueryLookupEntry>();
    const byId = new UUIDMap<QueryLookupEntry>();
    for (const q of queries) {
        if (q.ID) {
            byId.Set(q.ID, q);
        }
        const nameLower = q.Name?.trim().toLowerCase();
        if (!nameLower) {
            continue;
        }
        if (!byName.has(nameLower)) {
            byName.set(nameLower, q);
        }
        const catLower = q.CategoryPath?.trim().toLowerCase();
        if (catLower) {
            const key = `${catLower}\0${nameLower}`;
            if (!byNameAndCategory.has(key)) {
                byNameAndCategory.set(key, q);
            }
        }
    }
    const result: QueryLookupCache = { Source: queries, ByNameAndCategory: byNameAndCategory, ByName: byName, ById: byId };
    if (!isSecondary) {
        cachedQueryLookup = result;
    }
    return result;
}

function findQueryBySpecRef(lookup: QueryLookupCache, name: string, categoryPath?: string): QueryLookupEntry | undefined {
    const targetLower = name.trim().toLowerCase();
    if (!targetLower) {
        return undefined;
    }
    const catLower = categoryPath?.trim().toLowerCase();
    if (catLower) {
        const exact = lookup.ByNameAndCategory.get(`${catLower}\0${targetLower}`);
        if (exact) {
            return exact;
        }
    }
    return lookup.ByName.get(targetLower);
}

/**
 * Derived edge provider for `MJ: Components` (Canon U2 / Slice 2.1).
 *
 * Projects `Reads` (`MJ: Components` -> `MJ: Entities` and `MJ: Queries`, parsed from the component's
 * `Specification` JSON) and `Composes` (`MJ: Components` -> `MJ: Components`, from
 * `MJ: Component Dependencies`), gated by {@link ComponentCanonMemberAdapter} (D20/D55) and
 * {@link QueryCanonMemberAdapter} + `UserCanRun` so unapproved, rejected, or hidden-stale components
 * never enter Canon traversals.
 *
 * Inbound lookups from `MJ: Entities` or `MJ: Queries` resolve candidate component IDs from the
 * engine-cached {@link ComponentReadLookupIndex} (`GraphEngine.Instance.GetComponentReadIndex`,
 * invalidated by `MJ: Components` entity events — Finding 230) with zero per-hop spec scans and zero
 * 200-row cap, then load those candidate rows strictly as `ctx.User`.
 */
@RegisterClass(BaseGraphEdgeProvider, PROVIDER_NAME)
export class ComponentMetadataEdgeProvider extends BaseGraphEdgeProvider<ComponentMetadataEdgeProviderConfig> {
    public override async GetEdges(
        request: GraphEdgeRequest,
        ctx: GraphProviderContext<ComponentMetadataEdgeProviderConfig>,
    ): Promise<GraphEdgeView[]> {
        if (request.Nodes.length === 0) {
            return [];
        }
        LoadCoreCanonMemberAdapters();
        const componentAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(COMPONENTS_ENTITY);
        const queryAdapter = CanonMemberAdapterRegistry.Instance.GetAdapter(QUERIES_ENTITY);
        if (!componentAdapter) {
            return [];
        }

        const includeSet = new Set(ctx.Config?.Include ?? ['Reads', 'Composes']);
        const wantReads = includeSet.has('Reads') && MatchesEdgeTypeFilter('Reads', request.EdgeTypes);
        const wantComposes = includeSet.has('Composes') && MatchesEdgeTypeFilter('Composes', request.EdgeTypes);
        if (!wantReads && !wantComposes) {
            return [];
        }

        const componentIds = new UUIDSet();
        const entityIds = new UUIDSet();
        const queryIds = new UUIDSet();
        for (const n of request.Nodes) {
            const lower = n.EntityName.trim().toLowerCase();
            if (lower === 'mj: components' || lower === 'components') {
                componentIds.Add(n.RecordID);
            } else if (lower === 'mj: entities' || lower === 'entities') {
                entityIds.Add(n.RecordID);
            } else if (lower === 'mj: queries' || lower === 'queries') {
                queryIds.Add(n.RecordID);
            }
        }

        const wantOut = request.Direction === 'Out' || request.Direction === 'Both';
        const wantIn = request.Direction === 'In' || request.Direction === 'Both';
        const needReadsOut = wantReads && wantOut && componentIds.Size > 0;
        const needReadsIn = wantReads && wantIn && (entityIds.Size > 0 || queryIds.Size > 0);
        const needComposes = wantComposes && componentIds.Size > 0 && (wantOut || wantIn);
        if (!needReadsOut && !needReadsIn && !needComposes) {
            return [];
        }

        const includeProposed = request.IncludeProposed === true;
        const stalePolicy = ResolveStaleMemberPolicy(
            ctx.Graph?.StaleMemberPolicy,
            request.StaleMemberPolicy ?? ctx.StaleMemberPolicy,
        );
        const maxRows = ResolveMaxRowsPerStep(ctx.Config?.MaxRowsPerStep);
        const compMetaId = ctx.Provider.EntityByName(COMPONENTS_ENTITY)?.ID;
        const entMetaId = ctx.Provider.EntityByName(ENTITIES_ENTITY)?.ID;
        const queryMetaId = ctx.Provider.EntityByName(QUERIES_ENTITY)?.ID;

        const edges: GraphEdgeView[] = [];
        const admittedCache = new UUIDMap<AdmittedComponent | null>();

        if (needReadsOut || needReadsIn) {
            const queryLookup = getQueryLookup(ctx.Provider);
            const candidateIds = new UUIDSet();
            if (needReadsOut) {
                for (const id of componentIds) {
                    candidateIds.Add(id);
                }
            }
            if (needReadsIn) {
                // Findings 230 & 305: O(1) lookup from the engine-cached inverted component index
                // ONLY to choose candidate component IDs (zero per-hop spec scan, zero 200-row cap).
                // Specification is ALWAYS parsed from the row loaded as ctx.User below so FLS on
                // Specification never leaks cached entity/query refs.
                const readIndex = await GraphEngine.Instance.GetComponentReadIndex(ctx.Provider, ctx.User);
                if (readIndex) {
                    const entitiesById = GraphEngine.Instance.GetEntitiesByID(ctx.Provider);
                    for (const entId of entityIds) {
                        const ent = entitiesById.Get(entId);
                        const nameLower = ent?.Name?.trim().toLowerCase();
                        if (!nameLower) continue;
                        const matched = readIndex.ByEntityNameLower.get(nameLower);
                        if (matched) {
                            for (const compId of matched) candidateIds.Add(compId);
                        }
                    }
                    for (const qId of queryIds) {
                        const query = queryLookup.ById.Get(qId);
                        const nameLower = query?.Name?.trim().toLowerCase();
                        if (!nameLower) continue;
                        const matched = readIndex.ByQueryNameLower.get(nameLower);
                        if (matched) {
                            for (const compId of matched) candidateIds.Add(compId);
                        }
                    }
                }
            }

            if (candidateIds.Size > 0) {
                const compEntityMeta = ctx.Provider.EntityByName(COMPONENTS_ENTITY);
                const canReadSpec =
                    !compEntityMeta ||
                    typeof compEntityMeta.IsFieldReadableByUser !== 'function' ||
                    compEntityMeta.IsFieldReadableByUser('Specification', ctx.User);
                const candidateComponents = await this.loadComponentsByIds(candidateIds, includeProposed, ctx);
                const admittedList = await this.admitComponents(
                    candidateComponents,
                    componentAdapter,
                    includeProposed,
                    stalePolicy,
                    admittedCache,
                    ctx,
                );
                // Finding 238 + Opus R15-H7: memoize QueryCanonMemberAdapter admission per query ID for
                // this hop and evaluate secondary provider QueryInfo rows without touching primary QueryEngine.
                const isSecondaryProvider = GraphEngine.Instance.IsSecondaryQueryProvider(ctx.Provider);
                const queryAdmittedCache = new UUIDMap<boolean>();
                const isQueryAdmitted = async (query: QueryLookupEntry): Promise<boolean> => {
                    if (queryAdmittedCache.Has(query.ID)) {
                        return queryAdmittedCache.Get(query.ID) === true;
                    }
                    const runCheck = query.UserCanRun(ctx.User) as boolean | { canRun: boolean };
                    const canRun = typeof runCheck === 'boolean' ? runCheck : runCheck?.canRun === true;
                    if (!canRun) {
                        queryAdmittedCache.Set(query.ID, false);
                        return false;
                    }
                    if (queryAdapter) {
                        let queryRecord: CanonMemberRecord;
                        let evalCtx: Parameters<BaseCanonMemberAdapter['Evaluate']>[1];
                        if (isSecondaryProvider) {
                            const secondaryInput = await GraphEngine.Instance.LoadSecondaryQueryEvaluationInput(
                                query,
                                ctx.Provider,
                                ctx.User,
                                queryAdapter.RequiredFields,
                            );
                            queryRecord = secondaryInput.Record;
                            evalCtx = { Provider: ctx.Provider, QueryRows: secondaryInput.QueryRows };
                        } else {
                            queryRecord = query as CanonMemberRecord;
                            evalCtx = { Provider: ctx.Provider };
                        }
                        const qEval = await queryAdapter.Evaluate(queryRecord, evalCtx);
                        CanonFingerprintRecording.Instance.RequestIfNeeded(qEval, QUERIES_ENTITY, query.ID, ctx.Provider);
                        const ok = IsCanonStateAdmitted(qEval.State, {
                            IncludeProposed: includeProposed,
                            StaleMemberPolicy: stalePolicy,
                        });
                        queryAdmittedCache.Set(query.ID, ok);
                        return ok;
                    }
                    queryAdmittedCache.Set(query.ID, true);
                    return true;
                };

                for (const item of admittedList) {
                    // Finding 305: always parse Specification from the reader's own loaded row (never cached index specs).
                    const refs = canReadSpec
                        ? ParseComponentSpecificationRefs(item.Row.Specification, item.Row.ID)
                        : { EntityNames: [], QueryRefs: [] };
                    const compInFrontier = componentIds.Has(item.Row.ID);
                    const compNode: GraphNodeRef = {
                        EntityName: COMPONENTS_ENTITY,
                        EntityID: compMetaId,
                        RecordID: item.Row.ID,
                    };
                    const sKey = FormatGraphNodeKey(compNode.EntityID ?? compNode.EntityName, compNode.RecordID);

                    // Component -> Entity (Reads)
                    const seenEntityIds = new UUIDSet();
                    for (const entName of refs.EntityNames) {
                        const ent = ctx.Provider.EntityByName(entName);
                        if (!ent || seenEntityIds.Has(ent.ID)) {
                            continue;
                        }
                        seenEntityIds.Add(ent.ID);
                        const matchesFrontier =
                            (wantOut && compInFrontier) || (wantIn && entityIds.Has(ent.ID));
                        if (!matchesFrontier) {
                            continue;
                        }
                        const targetNode: GraphNodeRef = {
                            EntityName: ENTITIES_ENTITY,
                            EntityID: entMetaId,
                            RecordID: ent.ID,
                        };
                        const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
                        edges.push(
                            buildComponentEdge(
                                `derived:${PROVIDER_NAME}:Reads:${sKey}:${tKey}`,
                                ctx.Graph.Name,
                                'Reads',
                                'Read By',
                                compNode,
                                targetNode,
                                COMPONENT_READS_WEIGHT,
                                `Component ${item.Row.Name} reads entity ${ent.Name}`,
                                { EntityID: ent.ID, EntityName: ent.Name },
                                item,
                            ),
                        );
                    }

                    // Component -> Query (Reads)
                    const seenQueryIds = new UUIDSet();
                    for (const qRef of refs.QueryRefs) {
                        const query = findQueryBySpecRef(queryLookup, qRef.Name, qRef.CategoryPath);
                        if (!query || seenQueryIds.Has(query.ID)) {
                            continue;
                        }
                        seenQueryIds.Add(query.ID);
                        const matchesFrontier =
                            (wantOut && compInFrontier) || (wantIn && queryIds.Has(query.ID));
                        if (!matchesFrontier || !(await isQueryAdmitted(query))) {
                            continue;
                        }
                        const targetNode: GraphNodeRef = {
                            EntityName: QUERIES_ENTITY,
                            EntityID: queryMetaId,
                            RecordID: query.ID,
                        };
                        const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
                        edges.push(
                            buildComponentEdge(
                                `derived:${PROVIDER_NAME}:Reads:${sKey}:${tKey}`,
                                ctx.Graph.Name,
                                'Reads',
                                'Read By',
                                compNode,
                                targetNode,
                                COMPONENT_READS_WEIGHT,
                                `Component ${item.Row.Name} reads query ${query.Name}`,
                                { QueryID: query.ID, QueryName: query.Name },
                                item,
                            ),
                        );
                    }
                }
            }
        }

        if (needComposes) {
            await this.collectComposesEdges(
                componentIds,
                wantOut,
                wantIn,
                includeProposed,
                stalePolicy,
                maxRows,
                compMetaId,
                componentAdapter,
                admittedCache,
                ctx,
                edges,
            );
        }

        return edges;
    }

    /**
     * Load specific candidate component IDs as `ctx.User` in chunks with `IgnoreMaxRows: true`
     * so entity permissions, RLS, FLS, and D20/D55 apply without ever hitting a silent 200-row cap (Finding 230).
     */
    private async loadComponentsByIds(
        ids: UUIDSet,
        includeProposed: boolean,
        ctx: GraphProviderContext<ComponentMetadataEdgeProviderConfig>,
    ): Promise<ComponentSpecRow[]> {
        if (ids.Size === 0) {
            return [];
        }
        const approvalList = includeProposed ? `'Approved', 'Pending'` : `'Approved'`;
        const allIds = Array.from(ids);
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const rows: ComponentSpecRow[] = [];

        for (let offset = 0; offset < allIds.length; offset += COMPONENT_ID_BATCH_SIZE) {
            const chunk = allIds.slice(offset, offset + COMPONENT_ID_BATCH_SIZE);
            const filter = `[Status] = 'Published' AND [ApprovalStatus] IN (${approvalList}) AND ${BuildSqlInClause('ID', chunk)}`;
            const res = await rv.RunView<ComponentSpecRow>(
                {
                    EntityName: COMPONENTS_ENTITY,
                    ExtraFilter: filter,
                    Fields: COMPONENT_SPEC_FIELDS,
                    OrderBy: '[ID]',
                    IgnoreMaxRows: true,
                    ResultType: 'simple',
                },
                ctx.User,
            );
            if (!res.Success) {
                LogError(`${PROVIDER_NAME}: failed loading ${COMPONENTS_ENTITY} in graph "${ctx.Graph.Name}": ${res.ErrorMessage}`);
                continue;
            }
            if (Array.isArray(res.Results)) {
                rows.push(...res.Results);
            }
        }
        return rows;
    }

    private async admitComponents(
        rows: readonly ComponentSpecRow[],
        adapter: BaseCanonMemberAdapter,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        cache: UUIDMap<AdmittedComponent | null>,
        ctx: GraphProviderContext<ComponentMetadataEdgeProviderConfig>,
    ): Promise<AdmittedComponent[]> {
        const admitted: AdmittedComponent[] = [];
        for (const row of rows) {
            if (cache.Has(row.ID)) {
                const cached = cache.Get(row.ID);
                if (cached) {
                    admitted.push(cached);
                }
                continue;
            }
            const evaluation = await adapter.Evaluate(row, { Provider: ctx.Provider });
            CanonFingerprintRecording.Instance.RequestIfNeeded(evaluation, COMPONENTS_ENTITY, row.ID, ctx.Provider);
            const item = toAdmittedComponent(row, evaluation, includeProposed, stalePolicy);
            cache.Set(row.ID, item);
            if (item) {
                admitted.push(item);
            }
        }
        return admitted;
    }

    private async collectComposesEdges(
        componentIds: UUIDSet,
        wantOut: boolean,
        wantIn: boolean,
        includeProposed: boolean,
        stalePolicy: StaleMemberPolicy,
        maxRows: number,
        compMetaId: string | undefined,
        adapter: BaseCanonMemberAdapter,
        cache: UUIDMap<AdmittedComponent | null>,
        ctx: GraphProviderContext<ComponentMetadataEdgeProviderConfig>,
        edges: GraphEdgeView[],
    ): Promise<void> {
        const dirClauses: string[] = [];
        if (wantOut) dirClauses.push(BuildSqlInClause('ComponentID', componentIds));
        if (wantIn) dirClauses.push(BuildSqlInClause('DependencyComponentID', componentIds));
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const depRes = await rv.RunView<ComponentDepRow>(
            {
                EntityName: COMPONENT_DEPENDENCIES_ENTITY,
                ExtraFilter: dirClauses.join(' OR '),
                Fields: ['ComponentID', 'DependencyComponentID'],
                OrderBy: '[ComponentID], [DependencyComponentID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!depRes.Success) {
            LogError(`${PROVIDER_NAME}: failed loading ${COMPONENT_DEPENDENCIES_ENTITY} in graph "${ctx.Graph.Name}": ${depRes.ErrorMessage}`);
            return;
        }
        if (!Array.isArray(depRes.Results) || depRes.Results.length === 0) {
            return;
        }
        if (depRes.Results.length >= maxRows) {
            this.LogTruncation(PROVIDER_NAME, COMPONENT_DEPENDENCIES_ENTITY, maxRows, ctx.Graph.Name);
        }

        const missingIds = new UUIDSet();
        for (const dep of depRes.Results) {
            if (dep.ComponentID && !cache.Has(dep.ComponentID)) missingIds.Add(dep.ComponentID);
            if (dep.DependencyComponentID && !cache.Has(dep.DependencyComponentID)) missingIds.Add(dep.DependencyComponentID);
        }
        if (missingIds.Size > 0) {
            const loaded = await this.loadComponentsByIds(missingIds, includeProposed, ctx);
            await this.admitComponents(loaded, adapter, includeProposed, stalePolicy, cache, ctx);
            for (const id of missingIds) {
                if (!cache.Has(id)) cache.Set(id, null);
            }
        }

        for (const dep of depRes.Results) {
            if (!dep.ComponentID || !dep.DependencyComponentID || UUIDsEqual(dep.ComponentID, dep.DependencyComponentID)) {
                continue;
            }
            const source = cache.Get(dep.ComponentID);
            const target = cache.Get(dep.DependencyComponentID);
            if (!source || !target) {
                continue;
            }
            const sourceNode: GraphNodeRef = { EntityName: COMPONENTS_ENTITY, EntityID: compMetaId, RecordID: source.Row.ID };
            const targetNode: GraphNodeRef = { EntityName: COMPONENTS_ENTITY, EntityID: compMetaId, RecordID: target.Row.ID };
            const sKey = FormatGraphNodeKey(sourceNode.EntityID ?? sourceNode.EntityName, sourceNode.RecordID);
            const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
            const combined: AdmittedComponent = {
                Row: source.Row,
                Status: source.Status === 'Proposed' || target.Status === 'Proposed' ? 'Proposed' : 'Approved',
                IsStale: source.IsStale || target.IsStale,
                StaleWarning: source.StaleWarning ?? target.StaleWarning,
            };
            edges.push(
                buildComponentEdge(
                    `derived:${PROVIDER_NAME}:Composes:${sKey}:${tKey}`,
                    ctx.Graph.Name,
                    'Composes',
                    'Composed Into',
                    sourceNode,
                    targetNode,
                    COMPONENT_COMPOSES_WEIGHT,
                    `Component ${source.Row.Name} composes ${target.Row.Name}`,
                    { DependencyComponentID: target.Row.ID },
                    combined,
                ),
            );
        }
    }
}

function toAdmittedComponent(
    row: ComponentSpecRow,
    evaluation: CanonMemberEvaluation,
    includeProposed: boolean,
    stalePolicy: StaleMemberPolicy,
): AdmittedComponent | null {
    if (!IsCanonStateAdmitted(evaluation.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
        return null;
    }
    return {
        Row: row,
        Status: evaluation.State === 'Proposed' ? 'Proposed' : 'Approved',
        IsStale: evaluation.State === 'Stale',
        StaleWarning: evaluation.StaleWarning,
    };
}

function buildComponentEdge(
    id: string,
    graphName: string,
    typeName: 'Reads' | 'Composes',
    inverseLabel: 'Read By' | 'Composed Into',
    source: GraphNodeRef,
    target: GraphNodeRef,
    weight: number,
    description: string,
    baseAttrs: GraphSnapshotRecord,
    admission: AdmittedComponent,
): GraphEdgeView {
    const attrs: GraphSnapshotRecord = { ...baseAttrs };
    if (admission.IsStale) {
        attrs['CanonState'] = 'Stale';
        if (admission.StaleWarning) {
            attrs['StaleWarning'] = admission.StaleWarning;
        }
    }
    return {
        ID: id,
        GraphName: graphName,
        TypeName: typeName,
        InverseTypeName: inverseLabel,
        Source: source,
        Target: target,
        IsDirected: true,
        Weight: weight,
        Description: description,
        Attributes: attrs,
        Origin: 'Derived',
        Status: admission.Status,
        Confidence: null,
    };
}

/** Tree-shaking anchor for {@link ComponentMetadataEdgeProvider}. */
export function LoadComponentMetadataEdgeProvider(): void {
    void ComponentMetadataEdgeProvider;
}
