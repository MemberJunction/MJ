import { RunView } from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import { QueryEngine } from '../../engines/QueryEngine';
import type { MJComponentDependencyEntityType, MJComponentEntityType } from '../../generated/entities/__mj';
import {
    IsCanonStateAdmitted,
    ResolveStaleMemberPolicy,
    type BaseCanonMemberAdapter,
    type CanonMemberEvaluation,
    type CanonMemberFieldBag,
    type StaleMemberPolicy,
} from '../canon-members/BaseCanonMemberAdapter';
import { CanonFingerprintRecording } from '../canon-members/CanonFingerprintRecording';
import { CanonMemberAdapterRegistry } from '../canon-members/CanonMemberAdapterRegistry';
import { LoadCoreCanonMemberAdapters } from '../canon-members/CoreCanonMemberAdapters';
import {
    BaseGraphEdgeProvider,
    FormatGraphNodeKey,
    MatchesEdgeTypeFilter,
    ResolveMaxRowsPerStep,
    type GraphEdgeRequest,
    type GraphEdgeView,
    type GraphNodeRef,
    type GraphProviderContext,
    type GraphSnapshotRecord,
} from '../BaseGraphEdgeProvider';

/** Configuration for {@link ComponentMetadataEdgeProvider}. */
export interface ComponentMetadataEdgeProviderConfig {
    Include?: Array<'Reads' | 'Composes'>;
    MaxRowsPerStep?: number;
}

const COMPONENTS_ENTITY = 'MJ: Components';
const COMPONENT_DEPENDENCIES_ENTITY = 'MJ: Component Dependencies';
const ENTITIES_ENTITY = 'MJ: Entities';
const QUERIES_ENTITY = 'MJ: Queries';
const COMPONENT_READS_WEIGHT = 0.8; // Matches QueryMetadataEdgeProvider Reads weight
const COMPONENT_COMPOSES_WEIGHT = 0.9; // Matches QueryMetadataEdgeProvider Composes weight

type ComponentSpecRow = Pick<
    MJComponentEntityType,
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
    | 'Version'
>;

type ComponentDepRow = Pick<MJComponentDependencyEntityType, 'ComponentID' | 'DependencyComponentID'>;

interface ParsedSpecRefs {
    readonly EntityNames: string[];
    readonly QueryRefs: Array<{ readonly Name: string; readonly CategoryPath?: string }>;
}

interface AdmittedComponent {
    readonly Row: ComponentSpecRow;
    readonly Status: 'Approved' | 'Proposed';
    readonly IsStale: boolean;
    readonly StaleWarning?: string;
}

/**
 * Derived edge provider for `MJ: Components` (Canon U2 / Slice 2.1).
 *
 * Projects `Reads` (`MJ: Components` -> `MJ: Entities` and `MJ: Queries`, parsed from the component's
 * `Specification` JSON) and `Composes` (`MJ: Components` -> `MJ: Components`, from
 * `MJ: Component Dependencies`), gated by {@link ComponentCanonMemberAdapter} (D20/D55) and
 * {@link QueryCanonMemberAdapter} + `UserCanRun` so unapproved, rejected, or hidden-stale components
 * never enter Canon traversals. Every read executes as `ctx.User` with bounded `MaxRows`.
 */
@RegisterClass(BaseGraphEdgeProvider, 'ComponentMetadataEdgeProvider')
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
            const candidateComponents = await this.loadCandidateComponents(
                needReadsIn ? null : componentIds,
                includeProposed,
                maxRows,
                ctx,
            );
            const admittedList = await this.admitComponents(
                candidateComponents,
                componentAdapter,
                includeProposed,
                stalePolicy,
                admittedCache,
                ctx,
            );
            for (const item of admittedList) {
                const refs = parseComponentSpecRefs(item.Row.Specification);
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
                    edges.push(buildComponentEdge(
                        `derived:ComponentMetadataEdgeProvider:Reads:${sKey}:${tKey}`,
                        ctx.Graph.Name,
                        'Reads',
                        'Read By',
                        compNode,
                        targetNode,
                        COMPONENT_READS_WEIGHT,
                        `Component ${item.Row.Name} reads entity ${ent.Name}`,
                        { EntityID: ent.ID, EntityName: ent.Name },
                        item,
                    ));
                }

                // Component -> Query (Reads)
                const seenQueryIds = new UUIDSet();
                for (const qRef of refs.QueryRefs) {
                    const query = findQueryBySpecRef(qRef.Name, qRef.CategoryPath);
                    if (!query || seenQueryIds.Has(query.ID)) {
                        continue;
                    }
                    seenQueryIds.Add(query.ID);
                    const matchesFrontier =
                        (wantOut && compInFrontier) || (wantIn && queryIds.Has(query.ID));
                    if (!matchesFrontier || !query.UserCanRun(ctx.User).canRun) {
                        continue;
                    }
                    if (queryAdapter) {
                        const qEval = await queryAdapter.Evaluate(query);
                        CanonFingerprintRecording.Instance.RequestIfNeeded(qEval, QUERIES_ENTITY, query.ID, ctx.Provider);
                        if (!IsCanonStateAdmitted(qEval.State, { IncludeProposed: includeProposed, StaleMemberPolicy: stalePolicy })) {
                            continue;
                        }
                    }
                    const targetNode: GraphNodeRef = {
                        EntityName: QUERIES_ENTITY,
                        EntityID: queryMetaId,
                        RecordID: query.ID,
                    };
                    const tKey = FormatGraphNodeKey(targetNode.EntityID ?? targetNode.EntityName, targetNode.RecordID);
                    edges.push(buildComponentEdge(
                        `derived:ComponentMetadataEdgeProvider:Reads:${sKey}:${tKey}`,
                        ctx.Graph.Name,
                        'Reads',
                        'Read By',
                        compNode,
                        targetNode,
                        COMPONENT_READS_WEIGHT,
                        `Component ${item.Row.Name} reads query ${query.Name}`,
                        { QueryID: query.ID, QueryName: query.Name },
                        item,
                    ));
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

    private async loadCandidateComponents(
        restrictIds: UUIDSet | null,
        includeProposed: boolean,
        maxRows: number,
        ctx: GraphProviderContext<ComponentMetadataEdgeProviderConfig>,
    ): Promise<ComponentSpecRow[]> {
        const approvalList = includeProposed ? `'Approved', 'Pending'` : `'Approved'`;
        const clauses = [`[Status] = 'Published'`, `[ApprovalStatus] IN (${approvalList})`];
        if (restrictIds && restrictIds.Size > 0) {
            const quoted = Array.from(restrictIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            clauses.push(`[ID] IN (${quoted})`);
        }
        const rv = RunView.FromMetadataProvider(ctx.Provider);
        const res = await rv.RunView<ComponentSpecRow>(
            {
                EntityName: COMPONENTS_ENTITY,
                ExtraFilter: clauses.join(' AND '),
                Fields: [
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
                ],
                OrderBy: '[ID]',
                ResultType: 'simple',
                MaxRows: maxRows,
            },
            ctx.User,
        );
        if (!res.Success || !Array.isArray(res.Results)) {
            return [];
        }
        if (res.Results.length >= maxRows) {
            this.LogTruncation('ComponentMetadataEdgeProvider', COMPONENTS_ENTITY, maxRows, ctx.Graph.Name);
        }
        return res.Results;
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
            const evaluation = await adapter.Evaluate(row as unknown as CanonMemberFieldBag);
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
        const quoted = Array.from(componentIds).map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const dirClauses: string[] = [];
        if (wantOut) dirClauses.push(`[ComponentID] IN (${quoted})`);
        if (wantIn) dirClauses.push(`[DependencyComponentID] IN (${quoted})`);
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
        if (!depRes.Success || !Array.isArray(depRes.Results) || depRes.Results.length === 0) {
            return;
        }
        if (depRes.Results.length >= maxRows) {
            this.LogTruncation('ComponentMetadataEdgeProvider', COMPONENT_DEPENDENCIES_ENTITY, maxRows, ctx.Graph.Name);
        }

        const missingIds = new UUIDSet();
        for (const dep of depRes.Results) {
            if (dep.ComponentID && !cache.Has(dep.ComponentID)) missingIds.Add(dep.ComponentID);
            if (dep.DependencyComponentID && !cache.Has(dep.DependencyComponentID)) missingIds.Add(dep.DependencyComponentID);
        }
        if (missingIds.Size > 0) {
            const loaded = await this.loadCandidateComponents(missingIds, includeProposed, maxRows, ctx);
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
            edges.push(buildComponentEdge(
                `derived:ComponentMetadataEdgeProvider:Composes:${sKey}:${tKey}`,
                ctx.Graph.Name,
                'Composes',
                'Composed Into',
                sourceNode,
                targetNode,
                COMPONENT_COMPOSES_WEIGHT,
                `Component ${source.Row.Name} composes ${target.Row.Name}`,
                { DependencyComponentID: target.Row.ID },
                combined,
            ));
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

function parseComponentSpecRefs(specRaw: string | null | undefined): ParsedSpecRefs {
    const entityNames: string[] = [];
    const queryRefs: Array<{ readonly Name: string; readonly CategoryPath?: string }> = [];
    if (typeof specRaw !== 'string' || specRaw.trim().length === 0) {
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(specRaw);
    } catch {
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { EntityNames: entityNames, QueryRefs: queryRefs };
    }
    const spec = parsed as Record<string, unknown>;
    if (typeof spec['entityName'] === 'string' && spec['entityName'].trim().length > 0) {
        entityNames.push(spec['entityName'].trim());
    }
    const dataReq = spec['dataRequirements'];
    if (dataReq && typeof dataReq === 'object' && !Array.isArray(dataReq)) {
        const dr = dataReq as Record<string, unknown>;
        if (Array.isArray(dr['entities'])) {
            for (const entry of dr['entities']) {
                if (typeof entry === 'string' && entry.trim().length > 0) {
                    entityNames.push(entry.trim());
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const obj = entry as Record<string, unknown>;
                    const name = typeof obj['name'] === 'string' ? obj['name'].trim() : '';
                    if (name.length > 0) entityNames.push(name);
                }
            }
        }
        if (Array.isArray(dr['queries'])) {
            for (const entry of dr['queries']) {
                if (typeof entry === 'string' && entry.trim().length > 0) {
                    queryRefs.push({ Name: entry.trim() });
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const obj = entry as Record<string, unknown>;
                    const name =
                        typeof obj['name'] === 'string'
                            ? obj['name'].trim()
                            : typeof obj['queryName'] === 'string'
                              ? obj['queryName'].trim()
                              : '';
                    const cat = typeof obj['categoryPath'] === 'string' ? obj['categoryPath'].trim() : undefined;
                    if (name.length > 0) {
                        queryRefs.push(cat ? { Name: name, CategoryPath: cat } : { Name: name });
                    }
                }
            }
        }
    }
    return { EntityNames: entityNames, QueryRefs: queryRefs };
}

function findQueryBySpecRef(name: string, categoryPath?: string) {
    const targetLower = name.trim().toLowerCase();
    const catLower = categoryPath?.trim().toLowerCase();
    const queries = QueryEngine.Instance.Queries ?? [];
    if (catLower) {
        const exact = queries.find(
            (q) => q.Name?.trim().toLowerCase() === targetLower && q.CategoryPath?.trim().toLowerCase() === catLower,
        );
        if (exact) return exact;
    }
    return queries.find((q) => q.Name?.trim().toLowerCase() === targetLower);
}

/** Tree-shaking anchor for {@link ComponentMetadataEdgeProvider}. */
export function LoadComponentMetadataEdgeProvider(): void {
    void ComponentMetadataEdgeProvider;
}
