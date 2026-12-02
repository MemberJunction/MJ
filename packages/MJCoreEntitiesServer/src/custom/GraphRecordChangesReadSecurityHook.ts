import {
    EntityInfo,
    FormatVisibilityNodeKey,
    GetDataHooks,
    IMetadataProvider,
    LogError,
    Metadata,
    PostRunViewHook,
    PreRunViewHook,
    RegisterDataHook,
    RegisterPostRunViewProtectedEntity,
    RegisterRecordChangeQueryRowFilter,
    ResolveVisibility,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
    type RecordChangeQueryRowFilterResult,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    GraphPermissionProvider,
    LoadCoreVisibilityRules,
} from '@memberjunction/core-entities';
import {
    EntityNamesMatch,
    ExtractSingleUuidFieldFromFilter,
    ResolveTargetEntityNameAsync,
    StripSyntheticFieldsFromRow,
} from './ArtifactSecurityHookHelpers';
import { IsProtectedHookExemptUser } from './ProtectedEntityReadHookHelper';
import {
    ExtractConceptEndpointsFromEdgeChangePayloads,
    ExtractGraphIdsFromRecordChangePayloads,
    ExtractParentIdsFromConceptChangePayloads,
    ExtractSingleRecordIdFromChange,
    ReadRecordChangeRowField,
    RECORD_CHANGE_SECURITY_FIELDS,
    REDACTED_RECORD_CHANGE_ALLOWED_FIELDS,
    RedactRecordChangeRowByAllowList,
    SanitizeGraphRecordChangeQueryRow,
    StripParentNameFromRecordChangePayload,
} from './GraphRecordChangePayloadHelpers';

export {
    ExtractGraphIdsFromRecordChangePayloads,
    ExtractSingleRecordIdFromChange,
    REDACTED_RECORD_CHANGE_ALLOWED_FIELDS,
};

const RECORD_CHANGES_ENTITY_NAME = 'MJ: Record Changes';

/**
 * Entities whose `MJ: Record Changes` audit rows contain graph-scoped state (link targets,
 * concept text, edge descriptions, graph metadata) and therefore require `Read` permission
 * on the owning graph before a non-admin caller can read those change rows (Finding 298 / D70).
 */
export const GRAPH_SCOPED_RECORD_CHANGE_ENTITIES = [
    'MJ: Graphs',
    'MJ: Graph Concepts',
    'MJ: Graph Edges',
    'MJ: Graph Links',
] as const;

const REQUIRED_SECURITY_FIELDS = RECORD_CHANGE_SECURITY_FIELDS;

const GLOBAL_KEY_INTERNAL_PARAMS = '__MJ_INTERNAL_GRAPH_RC_SECURITY_PARAMS__';
const GLOBAL_KEY_ORIGINAL_FIELDS = '__MJ_ORIGINAL_GRAPH_RC_FIELDS_BY_PARAMS__';

function getInternalParamsSet(): WeakSet<object> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INTERNAL_PARAMS];
        if (existing instanceof WeakSet) {
            return existing;
        }
        const created = new WeakSet<object>();
        store[GLOBAL_KEY_INTERNAL_PARAMS] = created;
        return created;
    }
    return new WeakSet<object>();
}

function getOriginalFieldsMap(): WeakMap<RunViewParams, string[]> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_ORIGINAL_FIELDS];
        if (existing instanceof WeakMap) {
            return existing;
        }
        const created = new WeakMap<RunViewParams, string[]>();
        store[GLOBAL_KEY_ORIGINAL_FIELDS] = created;
        return created;
    }
    return new WeakMap<RunViewParams, string[]>();
}

function resolveProvider(hookProvider: IMetadataProvider | undefined, contextUser: UserInfo | undefined): IMetadataProvider | null {
    return (
        hookProvider ??
        contextUser?.OwningProvider ??
        Metadata.Provider ?? // global-provider-ok: fallback when provider is not attached to user
        null
    );
}

function isExemptUser(user: UserInfo | undefined): boolean {
    return IsProtectedHookExemptUser(user, true);
}

interface GraphScopedEntityIndex {
    readonly GraphsEntityID: string | null;
    readonly ConceptsEntityID: string | null;
    readonly EdgesEntityID: string | null;
    readonly ByEntityId: UUIDMap<EntityInfo>;
}

function buildGraphScopedEntityIndex(provider: IMetadataProvider): GraphScopedEntityIndex {
    const byId = new UUIDMap<EntityInfo>();
    let graphsEntityId: string | null = null;
    let conceptsEntityId: string | null = null;
    let edgesEntityId: string | null = null;
    for (const name of GRAPH_SCOPED_RECORD_CHANGE_ENTITIES) {
        const ent = provider.EntityByName(name);
        if (ent) {
            byId.Set(ent.ID, ent);
            if (name === 'MJ: Graphs') {
                graphsEntityId = ent.ID;
            } else if (name === 'MJ: Graph Concepts') {
                conceptsEntityId = ent.ID;
            } else if (name === 'MJ: Graph Edges') {
                edgesEntityId = ent.ID;
            }
        }
    }
    return { GraphsEntityID: graphsEntityId, ConceptsEntityID: conceptsEntityId, EdgesEntityID: edgesEntityId, ByEntityId: byId };
}

async function loadUserReadableGraphIds(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    if (!provider.EntityByName('MJ: Graph Permissions')) {
        return new UUIDSet();
    }
    try {
        const permProvider = new GraphPermissionProvider();
        const resources = await permProvider.GetUserResources(user, 'Graphs', provider);
        return new UUIDSet(resources.filter((r) => r.Actions.includes('Read')).map((r) => r.ResourceID));
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: failed loading graph permissions for user '${user.ID}': ${msg}`);
        return new UUIDSet();
    }
}

async function lookupLiveEdgeConceptEndpoints(
    edgeRecordIds: readonly string[],
    conceptsEntityId: string,
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<UUIDMap<{ Found: boolean; ConceptIds: string[]; UpdatedAtMs: number | null }>> {
    const out = new UUIDMap<{ Found: boolean; ConceptIds: string[]; UpdatedAtMs: number | null }>();
    const unique = Array.from(new Set(edgeRecordIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const params: RunViewParams = {
        EntityName: 'MJ: Graph Edges',
        ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: ['ID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID', '__mj_UpdatedAt'],
        ResultType: 'simple',
    };
    getInternalParamsSet().add(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(params, systemUser);
        if (!res.Success) {
            // Finding 437: always log failed live edge lookup (never silently return empty).
            LogError(`GraphRecordChangesReadSecurityHook: live edge endpoint lookup failed; failing closed: ${res.ErrorMessage ?? 'unknown error'}`);
            return out;
        }
        if (Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const edgeId = typeof row['ID'] === 'string' ? row['ID'].trim() : '';
                if (!edgeId) {
                    continue;
                }
                const cids: string[] = [];
                const srcEntity = row['SourceEntityID'];
                const srcRec = row['SourceRecordID'];
                const tgtEntity = row['TargetEntityID'];
                const tgtRec = row['TargetRecordID'];
                if (typeof srcEntity === 'string' && UUIDsEqual(srcEntity, conceptsEntityId) && typeof srcRec === 'string' && srcRec.trim().length > 0) {
                    cids.push(srcRec.trim());
                }
                if (typeof tgtEntity === 'string' && UUIDsEqual(tgtEntity, conceptsEntityId) && typeof tgtRec === 'string' && tgtRec.trim().length > 0) {
                    cids.push(tgtRec.trim());
                }
                const rawUpdated = row['__mj_UpdatedAt'];
                const updatedAtMs = rawUpdated instanceof Date
                    ? rawUpdated.getTime()
                    : typeof rawUpdated === 'string' && rawUpdated.trim().length > 0
                        ? Date.parse(rawUpdated)
                        : Number.NaN;
                out.Set(edgeId, {
                    Found: true,
                    ConceptIds: cids,
                    UpdatedAtMs: Number.isNaN(updatedAtMs) ? null : updatedAtMs,
                });
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: live edge endpoint lookup failed; failing closed: ${msg}`);
    }
    return out;
}

async function lookupLiveGraphIdsByRecordIds(
    entity: EntityInfo,
    recordIds: readonly string[],
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<UUIDMap<string>> {
    const out = new UUIDMap<string>();
    const unique = Array.from(new Set(recordIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return out;
    }
    const pkName = entity.FirstPrimaryKey?.Name; // first-pk-ok: Graph entities all use single GUID PK 'ID'
    if (!pkName) {
        return out;
    }
    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? contextUser;
    const params: RunViewParams = {
        EntityName: entity.Name,
        ExtraFilter: `[${pkName}] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        Fields: [pkName, 'GraphID'],
        ResultType: 'simple',
    };
    getInternalParamsSet().add(params);
    try {
        const res = await RunView.FromMetadataProvider(provider).RunView<Record<string, string | null>>(params, systemUser);
        if (res.Success && Array.isArray(res.Results)) {
            for (const row of res.Results) {
                const recId = row[pkName];
                const graphId = row['GraphID'];
                if (typeof recId === 'string' && typeof graphId === 'string' && graphId.trim().length > 0) {
                    out.Set(recId, graphId.trim());
                }
            }
        }
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: live GraphID lookup failed for '${entity.Name}': ${msg}`);
    }
    return out;
}

interface RecordChangeVisibilityEvaluation {
    readonly Denied: Set<number>;
    readonly Redacted: Set<number>;
    readonly StripParentFromPayload: Set<number>;
}

/**
 * Evaluates which rows in `rows` (`MJ: Record Changes` rows) belong to a graph-scoped entity
 * and fail either the caller's per-graph `Read` check (Finding 298) OR — for `MJ: Graph Concepts`
 * rows — core `ResolveVisibility` (Finding 375: drop when `Hidden`, strip `FullRecordJSON` /
 * `ChangesJSON` / `ChangesDescription` when `Redacted`).
 */
async function evaluateGraphRecordChangeRows(
    rows: readonly unknown[],
    index: GraphScopedEntityIndex,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordChangeVisibilityEvaluation> {
    const graphRows: Array<{
        RowIndex: number;
        Entity: EntityInfo;
        RecordId: string | null;
        GraphIds: string[];
    }> = [];

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const entityId = String(ReadRecordChangeRowField(row, 'EntityID') ?? '').trim();
        if (!entityId) {
            continue;
        }
        const entity = index.ByEntityId.Get(entityId);
        if (!entity) {
            continue;
        }
        const rawRecordId = ReadRecordChangeRowField(row, 'RecordID');
        const recordId = ExtractSingleRecordIdFromChange(entity, typeof rawRecordId === 'string' ? rawRecordId : null);
        let graphIds: string[] = [];
        if (index.GraphsEntityID && UUIDsEqual(entity.ID, index.GraphsEntityID)) {
            if (recordId) {
                graphIds = [recordId];
            }
        } else {
            const fullJson = ReadRecordChangeRowField(row, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(row, 'ChangesJSON');
            graphIds = ExtractGraphIdsFromRecordChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
        }
        graphRows.push({ RowIndex: i, Entity: entity, RecordId: recordId, GraphIds: graphIds });
    }

    if (graphRows.length === 0) {
        return { Denied: new Set<number>(), Redacted: new Set<number>(), StripParentFromPayload: new Set<number>() };
    }

    // Batch live lookups for any non-Graph rows whose JSON payloads omitted GraphID
    const missingByEntity = new UUIDMap<{ Entity: EntityInfo; RecordIds: string[] }>();
    for (const item of graphRows) {
        if (
            item.GraphIds.length === 0 &&
            item.RecordId &&
            (!index.GraphsEntityID || !UUIDsEqual(item.Entity.ID, index.GraphsEntityID))
        ) {
            const bucket = missingByEntity.Get(item.Entity.ID) ?? { Entity: item.Entity, RecordIds: [] };
            bucket.RecordIds.push(item.RecordId);
            missingByEntity.Set(item.Entity.ID, bucket);
        }
    }
    const liveGraphByEntityAndRecord = new UUIDMap<UUIDMap<string>>();
    for (const [entityId, bucket] of missingByEntity) {
        liveGraphByEntityAndRecord.Set(
            entityId,
            await lookupLiveGraphIdsByRecordIds(bucket.Entity, bucket.RecordIds, provider, user),
        );
    }

    // Finding 385: resolve all distinct graph IDs in ONE batched permission read per request.
    const allDistinctGraphIds = new UUIDSet();
    for (const item of graphRows) {
        for (const gid of item.GraphIds) {
            allDistinctGraphIds.Add(gid);
        }
        if (item.GraphIds.length === 0 && item.RecordId) {
            const liveGraphId = liveGraphByEntityAndRecord.Get(item.Entity.ID)?.Get(item.RecordId);
            if (liveGraphId) {
                allDistinctGraphIds.Add(liveGraphId);
            }
        }
    }
    // Finding 400: NEVER skip concept/edge visibility for holders of Graph: Approve Edges
    // (which includes the Developer role). Owner and system user are already exempt via isExemptUser();
    // every other reader must pass ResolveVisibility for concept and edge change history.
    const isAdminRole = GraphEngine.Instance.IsGraphAdminUser(user);
    const readableGraphIds = isAdminRole ? null : await loadUserReadableGraphIds(user, provider);
    let adminDeniedGraphs: UUIDSet | null = null;
    if (isAdminRole && allDistinctGraphIds.Size > 0) {
        if (!provider.EntityByName('MJ: Graph Permissions')) {
            adminDeniedGraphs = new UUIDSet();
        } else {
            try {
                const permProvider = new GraphPermissionProvider();
                adminDeniedGraphs = await permProvider.GetDirectUserDeniedGraphIds(user, Array.from(allDistinctGraphIds), provider);
            } catch (err: unknown) {
                LogError(`GraphRecordChangesReadSecurityHook: failed checking admin graph denies for '${user.ID}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                adminDeniedGraphs = new UUIDSet(Array.from(allDistinctGraphIds));
            }
        }
    }
    const canReadGraph = (graphId: string): boolean => {
        if (readableGraphIds !== null) {
            return readableGraphIds.Has(graphId);
        }
        return adminDeniedGraphs ? !adminDeniedGraphs.Has(graphId) : true;
    };

    const denied = new Set<number>();
    const redacted = new Set<number>();
    const survivingConceptRows: Array<{ RowIndex: number; RecordId: string }> = [];
    const survivingEdgeRows: Array<{ RowIndex: number; ConceptIds: string[]; ParseError: boolean }> = [];
    const edgesNeedingLiveLookup: Array<{ RowIndex: number; RecordId: string | null; ExistingConceptIds: string[] }> = [];

    for (const item of graphRows) {
        let effectiveGraphIds = item.GraphIds;
        if (effectiveGraphIds.length === 0 && item.RecordId) {
            const liveGraphId = liveGraphByEntityAndRecord.Get(item.Entity.ID)?.Get(item.RecordId);
            if (liveGraphId) {
                effectiveGraphIds = [liveGraphId];
            }
        }
        // Fail closed: if GraphID cannot be established OR any referenced graph is unreadable, drop row.
        if (effectiveGraphIds.length === 0 || !effectiveGraphIds.every((gid) => canReadGraph(gid))) {
            denied.add(item.RowIndex);
            continue;
        }
        if (index.ConceptsEntityID && UUIDsEqual(item.Entity.ID, index.ConceptsEntityID)) {
            if (!item.RecordId) {
                denied.add(item.RowIndex);
            } else {
                survivingConceptRows.push({ RowIndex: item.RowIndex, RecordId: item.RecordId });
            }
        } else if (index.EdgesEntityID && index.ConceptsEntityID && UUIDsEqual(item.Entity.ID, index.EdgesEntityID)) {
            // Findings 397 & 411: check concept endpoint visibility for MJ: Graph Edges change rows so
            // edge Descriptions/Attributes never quote a Hidden or Redacted concept's name. When the
            // change payload omits either endpoint's EntityID, look up the live edge (failing closed
            // if the edge no longer exists or cannot be resolved).
            const rawRow = rows[item.RowIndex];
            const fullJson = ReadRecordChangeRowField(rawRow, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(rawRow, 'ChangesJSON');
            const epInfo = ExtractConceptEndpointsFromEdgeChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
                index.ConceptsEntityID,
            );
            if (epInfo.ParseError) {
                survivingEdgeRows.push({
                    RowIndex: item.RowIndex,
                    ConceptIds: epInfo.ConceptIds,
                    ParseError: true,
                });
            } else if (!epInfo.HasBothEndpointEntities) {
                edgesNeedingLiveLookup.push({
                    RowIndex: item.RowIndex,
                    RecordId: item.RecordId,
                    ExistingConceptIds: epInfo.ConceptIds,
                });
            } else if (epInfo.ConceptIds.length > 0) {
                survivingEdgeRows.push({
                    RowIndex: item.RowIndex,
                    ConceptIds: epInfo.ConceptIds,
                    ParseError: false,
                });
            }
        }
    }

    if (edgesNeedingLiveLookup.length > 0 && index.ConceptsEntityID) {
        const lookupIds = edgesNeedingLiveLookup
            .map((e) => e.RecordId)
            .filter((id): id is string => typeof id === 'string' && id.trim().length > 0);
        const liveEdgeEndpoints = await lookupLiveEdgeConceptEndpoints(lookupIds, index.ConceptsEntityID, provider, user);
        for (const pending of edgesNeedingLiveLookup) {
            if (!pending.RecordId) {
                denied.add(pending.RowIndex);
                continue;
            }
            const live = liveEdgeEndpoints.Get(pending.RecordId);
            if (!live || !live.Found) {
                // Fail closed: change payload omitted endpoints and live edge could not be resolved.
                denied.add(pending.RowIndex);
                continue;
            }
            // Findings 437 & 446: an endpoint-less edge change row MUST carry a valid ChangedAt timestamp
            // so we can verify the live edge was not re-pointed after this change row was recorded.
            // If ChangedAt is missing or unparseable, OR if the live edge was modified after ChangedAt,
            // fail closed and deny (never fall through to checking current endpoints without ChangedAt).
            const rawChangedAt = ReadRecordChangeRowField(rows[pending.RowIndex], 'ChangedAt');
            const changedAtMs = rawChangedAt instanceof Date
                ? rawChangedAt.getTime()
                : typeof rawChangedAt === 'string' && rawChangedAt.trim().length > 0
                    ? Date.parse(rawChangedAt)
                    : Number.NaN;
            if (Number.isNaN(changedAtMs)) {
                denied.add(pending.RowIndex);
                continue;
            }
            if (live.UpdatedAtMs != null && live.UpdatedAtMs > changedAtMs + 1000) {
                denied.add(pending.RowIndex);
                continue;
            }
            const mergedIds = Array.from(new Set([...pending.ExistingConceptIds, ...live.ConceptIds]));
            if (mergedIds.length > 0) {
                survivingEdgeRows.push({
                    RowIndex: pending.RowIndex,
                    ConceptIds: mergedIds,
                    ParseError: false,
                });
            }
        }
    }

    // Findings 375, 394 & 397: resolve provenance/source visibility for surviving concept change rows,
    // ParentIDs referenced in Allowed concept payloads, AND concept endpoints referenced in surviving
    // edge change rows in ONE batched ResolveVisibility call.
    const stripParentFromPayload = new Set<number>();
    if ((survivingConceptRows.length > 0 || survivingEdgeRows.length > 0) && index.ConceptsEntityID) {
        LoadCoreVisibilityRules();
        const refs: VisibilityNodeRef[] = [];
        const seenConceptIds = new Set<string>();
        const addRef = (id: string): void => {
            const norm = id.toLowerCase();
            if (!seenConceptIds.has(norm)) {
                seenConceptIds.add(norm);
                refs.push({
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: index.ConceptsEntityID!,
                    RecordID: id,
                });
            }
        };
        const parentInfoByRowIndex = new Map<number, { ParentIds: string[]; ParseError: boolean }>();
        for (const entry of survivingConceptRows) {
            addRef(entry.RecordId);
            const rawRow = rows[entry.RowIndex];
            const fullJson = ReadRecordChangeRowField(rawRow, 'FullRecordJSON');
            const changesJson = ReadRecordChangeRowField(rawRow, 'ChangesJSON');
            const pInfo = ExtractParentIdsFromConceptChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
            parentInfoByRowIndex.set(entry.RowIndex, pInfo);
            for (const pid of pInfo.ParentIds) {
                addRef(pid);
            }
        }
        for (const edgeEntry of survivingEdgeRows) {
            for (const cid of edgeEntry.ConceptIds) {
                addRef(cid);
            }
        }
        const decisions =
            refs.length > 0
                ? await ResolveVisibility(refs, user, {
                      Provider: provider,
                      Caller: 'GraphRecordChangesReadSecurityHook',
                  })
                : new Map();
        const outcomeOf = (id: string) =>
            decisions.get(
                FormatVisibilityNodeKey(
                    { EntityName: 'MJ: Graph Concepts', EntityID: index.ConceptsEntityID!, RecordID: id },
                    provider,
                ),
            )?.Outcome;

        for (const entry of survivingConceptRows) {
            const outcome = outcomeOf(entry.RecordId);
            if (!outcome || outcome === 'Hidden') {
                denied.add(entry.RowIndex);
            } else if (outcome === 'Redacted') {
                redacted.add(entry.RowIndex);
            } else {
                const pInfo = parentInfoByRowIndex.get(entry.RowIndex);
                if (pInfo && (pInfo.ParseError || pInfo.ParentIds.some((pid) => outcomeOf(pid) !== 'Allowed'))) {
                    stripParentFromPayload.add(entry.RowIndex);
                }
            }
        }
        for (const edgeEntry of survivingEdgeRows) {
            if (edgeEntry.ParseError) {
                denied.add(edgeEntry.RowIndex);
                continue;
            }
            let hasRedacted = false;
            let hasHidden = false;
            for (const cid of edgeEntry.ConceptIds) {
                const outcome = outcomeOf(cid);
                if (!outcome || outcome === 'Hidden') {
                    hasHidden = true;
                    break;
                }
                if (outcome === 'Redacted') {
                    hasRedacted = true;
                }
            }
            if (hasHidden) {
                denied.add(edgeEntry.RowIndex);
            } else if (hasRedacted) {
                redacted.add(edgeEntry.RowIndex);
            }
        }
    }

    return { Denied: denied, Redacted: redacted, StripParentFromPayload: stripParentFromPayload };
}

/**
 * Server-side `PreRunView` hook for `MJ: Record Changes` (Finding 298).
 * Ensures `EntityID`, `RecordID`, `FullRecordJSON`, and `ChangesJSON` are projected when a
 * non-admin caller specifies a narrow `Fields` list, so `PostRunView` can filter graph-scoped
 * change history without mutating the caller's requested shape afterward.
 */
export const GraphRecordChangesPreRunViewHook: PreRunViewHook = async (
    params: RunViewParams,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewParams> => {
    if (!params || !contextUser || getInternalParamsSet().has(params) || isExemptUser(contextUser)) {
        return params;
    }
    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return params;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, RECORD_CHANGES_ENTITY_NAME, provider)) {
        return params;
    }
    if (!Array.isArray(params.Fields) || params.Fields.length === 0 || params.ResultType === 'count_only') {
        return params;
    }
    // Finding 367: skip projecting large JSON columns when ExtraFilter explicitly targets a single
    // non-graph EntityID (zero overhead for ordinary entity Record Changes queries).
    const filteredEntityId = ExtractSingleUuidFieldFromFilter(params.ExtraFilter, 'EntityID');
    if (filteredEntityId) {
        const index = buildGraphScopedEntityIndex(provider);
        if (!index.ByEntityId.Has(filteredEntityId)) {
            return params;
        }
    }
    const existingLower = new Set(params.Fields.map((f) => f.trim().toLowerCase()));
    const missing = REQUIRED_SECURITY_FIELDS.filter((f) => !existingLower.has(f.toLowerCase()));
    if (missing.length === 0) {
        return params;
    }
    getOriginalFieldsMap().set(params, [...params.Fields]);
    params.Fields = [...params.Fields, ...missing];
    return params;
};

/**
 * Server-side `PostRunView` hook for `MJ: Record Changes` (Finding 298).
 * Filters out change-history rows for `MJ: Graphs`, `MJ: Graph Concepts`, `MJ: Graph Edges`, and
 * `MJ: Graph Links` whenever the caller lacks `Read` permission on the owning graph (including
 * `count_only` queries). Never mutates `results.Results` in place.
 */
export const GraphRecordChangesPostRunViewHook: PostRunViewHook = async (
    params: RunViewParams,
    results: RunViewResult,
    contextUser: UserInfo | undefined,
    hookProvider?: IMetadataProvider,
): Promise<RunViewResult> => {
    const originalFieldsMap = getOriginalFieldsMap();
    const originalFields = originalFieldsMap.get(params);
    originalFieldsMap.delete(params);

    if (!results?.Success || getInternalParamsSet().has(params)) {
        return results;
    }

    const provider = resolveProvider(hookProvider, contextUser);
    if (!provider || provider.ProviderType !== 'Database') {
        return results;
    }
    const entityName = await ResolveTargetEntityNameAsync(params, provider, contextUser);
    if (!entityName || !EntityNamesMatch(entityName, RECORD_CHANGES_ENTITY_NAME, provider)) {
        return results;
    }
    if (!contextUser) {
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    if (isExemptUser(contextUser)) {
        return stripSyntheticFieldsIfNeeded(results, originalFields);
    }

    const index = buildGraphScopedEntityIndex(provider);
    if (index.ByEntityId.Size === 0) {
        return stripSyntheticFieldsIfNeeded(results, originalFields);
    }

    try {
        if (params.ResultType === 'count_only') {
            return await adjustCountOnlyResult(params, results, index, contextUser, provider);
        }

        const rows = Array.isArray(results.Results) ? (results.Results as unknown[]) : [];
        if (rows.length === 0) {
            return results;
        }

        const {
            Denied: denied,
            Redacted: redacted,
            StripParentFromPayload: stripParent,
        } = await evaluateGraphRecordChangeRows(rows, index, contextUser, provider);
        if (denied.size === 0 && redacted.size === 0 && stripParent.size === 0) {
            return stripSyntheticFieldsIfNeeded(results, originalFields);
        }

        const filteredRows: unknown[] = [];
        for (let idx = 0; idx < rows.length; idx++) {
            if (denied.has(idx)) {
                continue;
            }
            let row = rows[idx];
            if (redacted.has(idx)) {
                row = RedactRecordChangeRowByAllowList(row);
            } else if (stripParent.has(idx)) {
                row = StripParentNameFromRecordChangePayload(row);
            }
            filteredRows.push(originalFields ? stripRowSyntheticFields(row, originalFields) : row);
        }
        const removedCount = rows.length - filteredRows.length;
        return {
            ...results,
            Results: filteredRows,
            RowCount: filteredRows.length,
            TotalRowCount: Math.max(
                filteredRows.length,
                (results.TotalRowCount ?? results.RowCount ?? rows.length) - removedCount,
            ),
        };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesPostRunViewHook failed; failing closed: ${msg}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
};

function stripRowSyntheticFields(row: unknown, originalFields: string[]): unknown {
    return row != null && typeof row === 'object' ? StripSyntheticFieldsFromRow(row, originalFields) : row;
}

function stripSyntheticFieldsIfNeeded(
    results: RunViewResult,
    originalFields: string[] | undefined,
): RunViewResult {
    if (!originalFields || !Array.isArray(results.Results)) {
        return results;
    }
    return {
        ...results,
        Results: (results.Results as unknown[]).map((row) => stripRowSyntheticFields(row, originalFields)),
    };
}

async function adjustCountOnlyResult(
    params: RunViewParams,
    results: RunViewResult,
    index: GraphScopedEntityIndex,
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<RunViewResult> {
    const rawCount = results.TotalRowCount ?? 0;
    if (rawCount <= 0) {
        return results;
    }
    const entityIdList = Array.from(index.ByEntityId.Keys())
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(',');
    const graphEntityFilter = `[EntityID] IN (${entityIdList})`;
    const callerFilter = typeof params.ExtraFilter === 'string' && params.ExtraFilter.trim().length > 0
        ? `(${params.ExtraFilter}) AND (${graphEntityFilter})`
        : graphEntityFilter;

    const systemUser = (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? user;
    const probeParams: RunViewParams = {
        EntityName: RECORD_CHANGES_ENTITY_NAME,
        ExtraFilter: callerFilter,
        Fields: [...REQUIRED_SECURITY_FIELDS],
        ResultType: 'simple',
        IgnoreMaxRows: true,
    };
    getInternalParamsSet().add(probeParams);
    const probeRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(probeParams, systemUser);
    if (!probeRes.Success) {
        LogError(`GraphRecordChangesPostRunViewHook count_only probe failed; failing closed: ${probeRes.ErrorMessage}`);
        return { ...results, Results: [], RowCount: 0, TotalRowCount: 0 };
    }
    const graphRows = Array.isArray(probeRes.Results) ? probeRes.Results : [];
    if (graphRows.length === 0) {
        return results;
    }
    const { Denied: denied } = await evaluateGraphRecordChangeRows(graphRows, index, user, provider);
    if (denied.size === 0) {
        return results;
    }
    return {
        ...results,
        TotalRowCount: Math.max(0, rawCount - denied.size),
    };
}

function extractNonEmptyRowId(row: Record<string, unknown>): string | null {
    const rawId = ReadRecordChangeRowField(row, 'ID');
    if (typeof rawId !== 'string') {
        return null;
    }
    const trimmed = rawId.trim();
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Saved-query row filter for `MJ: Record Changes` (Findings 428, 442 & 469 / A39):
 * - Step 1: Every row MUST carry a non-empty Record Changes `ID`. If ANY row lacks `ID`
 *   (including aggregate queries returning no `ID`), refuses the query.
 * - Step 2: Re-reads those unique `ID`s from `MJ: Record Changes` in ONE batched `RunView` as
 *   `contextUser` (never system user, never marked internal) so the standard `PostRunView` hook
 *   enforces graph visibility, redaction, and parent-stripping. Drops any row whose `ID` does not
 *   come back from that re-read.
 * - Step 3: For every row whose re-read `EntityID` is a graph-scoped entity, projects ONLY
 *   allow-listed columns taken from the authoritative re-read row and sets every other projected
 *   column (e.g. `JSON_VALUE(FullRecordJSON, '$.Parent') AS P`) to `null`. Non-graph entity rows
 *   pass through unchanged.
 */
export async function EvaluateGraphRecordChangeQueryRows(
    rows: readonly Record<string, unknown>[],
    _sql: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordChangeQueryRowFilterResult> {
    if (isExemptUser(contextUser)) {
        return { Allowed: true, Rows: [...rows] };
    }
    const index = buildGraphScopedEntityIndex(provider);
    if (index.ByEntityId.Size === 0) {
        return { Allowed: true, Rows: [...rows] };
    }
    if (rows.length === 0) {
        return { Allowed: true, Rows: [] };
    }

    const rowIds: string[] = [];
    const uniqueIds: string[] = [];
    const seenLowerIds = new Set<string>();
    for (const row of rows) {
        const id = row != null && typeof row === 'object' ? extractNonEmptyRowId(row) : null;
        if (!id) {
            return {
                Allowed: false,
                Rows: [],
                RefusalReason:
                    'Saved queries over MJ: Record Changes for non-Owner callers require a non-empty ID column on every row and do not permit aggregates.',
            };
        }
        rowIds.push(id);
        const lower = id.toLowerCase();
        if (!seenLowerIds.has(lower)) {
            seenLowerIds.add(lower);
            uniqueIds.push(id);
        }
    }

    try {
        const rereadParams: RunViewParams = {
            EntityName: RECORD_CHANGES_ENTITY_NAME,
            ExtraFilter: `[ID] IN (${uniqueIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
        };
        const rereadRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(
            rereadParams,
            contextUser,
        );
        if (!rereadRes.Success || !Array.isArray(rereadRes.Results)) {
            const detail = rereadRes.ErrorMessage || 'unknown error';
            LogError(`EvaluateGraphRecordChangeQueryRows: authoritative RunView re-read failed; failing closed: ${detail}`);
            return {
                Allowed: false,
                Rows: [],
                RefusalReason: `Failed to verify MJ: Record Changes row visibility: ${detail}`,
            };
        }

        const rereadById = new Map<string, Record<string, unknown>>();
        for (const rec of rereadRes.Results) {
            if (!rec || typeof rec !== 'object') {
                continue;
            }
            const id = extractNonEmptyRowId(rec);
            if (id) {
                rereadById.set(id.toLowerCase(), rec);
            }
        }

        const filtered: Record<string, unknown>[] = [];
        for (let idx = 0; idx < rows.length; idx++) {
            const rereadRow = rereadById.get(rowIds[idx].toLowerCase());
            if (!rereadRow) {
                continue;
            }
            const rawEntityId = ReadRecordChangeRowField(rereadRow, 'EntityID');
            const rereadEntityId = typeof rawEntityId === 'string' ? rawEntityId.trim() : '';
            if (!rereadEntityId) {
                continue;
            }
            if (index.ByEntityId.Has(rereadEntityId)) {
                filtered.push(SanitizeGraphRecordChangeQueryRow(rows[idx], rereadRow));
            } else {
                filtered.push(rows[idx]);
            }
        }
        return { Allowed: true, Rows: filtered };
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`EvaluateGraphRecordChangeQueryRows failed; failing closed: ${msg}`);
        return { Allowed: false, Rows: [], RefusalReason: msg };
    }
}

/**
 * Ensures {@link GraphRecordChangesPreRunViewHook} and {@link GraphRecordChangesPostRunViewHook}
 * are registered, registers the saved-query row filter (Finding 428), and marks `MJ: Record Changes`
 * as protected from differential-cache / raw-view bypasses. Idempotent.
 */
export function EnsureGraphRecordChangesReadHookRegistered(): void {
    const existingPre = GetDataHooks<PreRunViewHook>('PreRunView');
    if (!existingPre.includes(GraphRecordChangesPreRunViewHook)) {
        RegisterDataHook('PreRunView', GraphRecordChangesPreRunViewHook);
    }
    const existingPost = GetDataHooks<PostRunViewHook>('PostRunView');
    if (!existingPost.includes(GraphRecordChangesPostRunViewHook)) {
        RegisterDataHook('PostRunView', GraphRecordChangesPostRunViewHook);
    }
    RegisterRecordChangeQueryRowFilter(EvaluateGraphRecordChangeQueryRows);
    RegisterPostRunViewProtectedEntity(RECORD_CHANGES_ENTITY_NAME);
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureGraphRecordChangesReadHookRegistered();
