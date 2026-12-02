import {
    BaseEntity,
    CompositeKey,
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
    ResolveVisibility,
    RunView,
    RunViewParams,
    RunViewResult,
    UserInfo,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    GraphPermissionProvider,
    LoadCoreVisibilityRules,
    MJRecordChangeEntity,
} from '@memberjunction/core-entities';
import {
    EntityNamesMatch,
    ExtractSingleUuidFieldFromFilter,
    ResolveTargetEntityNameAsync,
    StripSyntheticFieldsFromRow,
} from './ArtifactSecurityHookHelpers';
import { IsGraphOwnerUser } from './graphPermissionGuard';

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

const REQUIRED_SECURITY_FIELDS = ['ID', 'EntityID', 'RecordID', 'FullRecordJSON', 'ChangesJSON'] as const;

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
    if (!user) {
        return false;
    }
    return WellKnownUserSource.Instance.IsSystemUser(user) || IsGraphOwnerUser(user);
}

type RecordChangeSecurityField = (typeof REQUIRED_SECURITY_FIELDS)[number];

function readRowField(row: unknown, fieldName: RecordChangeSecurityField): unknown {
    if (!row || typeof row !== 'object') {
        return undefined;
    }
    if (row instanceof MJRecordChangeEntity) {
        switch (fieldName) {
            case 'ID':
                return row.ID;
            case 'EntityID':
                return row.EntityID;
            case 'RecordID':
                return row.RecordID;
            case 'FullRecordJSON':
                return row.FullRecordJSON;
            case 'ChangesJSON':
                return row.ChangesJSON;
        }
    }
    if (row instanceof BaseEntity) {
        return row.GetFieldByName(fieldName)?.Value;
    }
    return (row as Record<string, unknown>)[fieldName];
}

function readJsonFieldCaseInsensitive(obj: Record<string, unknown>, targetLower: string): unknown {
    for (const [k, v] of Object.entries(obj)) {
        if (k.trim().toLowerCase() === targetLower) {
            return v;
        }
    }
    return undefined;
}

/**
 * Extracts all `GraphID` UUIDs referenced by a `MJ: Record Changes` row's `FullRecordJSON` and/or
 * `ChangesJSON` payloads (including both `OldValue` and `NewValue` on a graph reparent).
 */
export function ExtractGraphIdsFromRecordChangePayloads(
    fullRecordJson: string | null | undefined,
    changesJson: string | null | undefined,
): string[] {
    const seen = new UUIDSet();
    const ids: string[] = [];
    const add = (candidate: unknown): void => {
        if (typeof candidate !== 'string') {
            return;
        }
        const trimmed = candidate.trim();
        if (trimmed.length > 0 && !seen.Has(trimmed)) {
            seen.Add(trimmed);
            ids.push(trimmed);
        }
    };

    if (typeof fullRecordJson === 'string' && fullRecordJson.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(fullRecordJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                add(readJsonFieldCaseInsensitive(parsed as Record<string, unknown>, 'graphid'));
            }
        } catch {
            // Malformed JSON — fail closed via empty extraction unless live lookup resolves it.
        }
    }

    if (typeof changesJson === 'string' && changesJson.trim().length > 0) {
        try {
            const parsed: unknown = JSON.parse(changesJson);
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const entry = readJsonFieldCaseInsensitive(parsed as Record<string, unknown>, 'graphid');
                if (typeof entry === 'string') {
                    add(entry);
                } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const changeObj = entry as Record<string, unknown>;
                    add(readJsonFieldCaseInsensitive(changeObj, 'oldvalue'));
                    add(readJsonFieldCaseInsensitive(changeObj, 'newvalue'));
                }
            }
        } catch {
            // Malformed JSON — handled fail-closed downstream.
        }
    }

    return ids;
}

/**
 * Extracts the bare primary-key UUID from a `MJ: Record Changes.RecordID` value (handling both
 * `'ID|<uuid>'` concatenated keys and bare `'<uuid>'` strings).
 */
export function ExtractSingleRecordIdFromChange(entity: EntityInfo, rawRecordId: string | null | undefined): string | null {
    const trimmed = typeof rawRecordId === 'string' ? rawRecordId.trim() : '';
    if (trimmed.length === 0) {
        return null;
    }
    try {
        const key = CompositeKey.FromRecordID(entity, trimmed);
        const firstVal = key.KeyValuePairs[0]?.Value;
        const normalized = firstVal != null ? String(firstVal).trim() : '';
        return normalized.length > 0 ? normalized : null;
    } catch {
        const pipeIdx = trimmed.indexOf('|');
        const fallback = pipeIdx >= 0 ? trimmed.slice(pipeIdx + 1).trim() : trimmed;
        return fallback.length > 0 ? fallback : null;
    }
}

interface GraphScopedEntityIndex {
    readonly GraphsEntityID: string | null;
    readonly ConceptsEntityID: string | null;
    readonly ByEntityId: UUIDMap<EntityInfo>;
}

function buildGraphScopedEntityIndex(provider: IMetadataProvider): GraphScopedEntityIndex {
    const byId = new UUIDMap<EntityInfo>();
    let graphsEntityId: string | null = null;
    let conceptsEntityId: string | null = null;
    for (const name of GRAPH_SCOPED_RECORD_CHANGE_ENTITIES) {
        const ent = provider.EntityByName(name);
        if (ent) {
            byId.Set(ent.ID, ent);
            if (name === 'MJ: Graphs') {
                graphsEntityId = ent.ID;
            } else if (name === 'MJ: Graph Concepts') {
                conceptsEntityId = ent.ID;
            }
        }
    }
    return { GraphsEntityID: graphsEntityId, ConceptsEntityID: conceptsEntityId, ByEntityId: byId };
}

async function loadReadableGraphIdsForUser(
    user: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    if (!provider.EntityByName('MJ: Graph Permissions')) {
        return new UUIDSet();
    }
    try {
        const permProvider = new GraphPermissionProvider();
        const resources = await permProvider.GetUserResources(user, 'Graphs', provider);
        return new UUIDSet(
            resources
                .filter((r) => r.Actions.includes('Read'))
                .map((r) => r.ResourceID),
        );
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`GraphRecordChangesReadSecurityHook: failed loading readable graphs for user '${user.ID}': ${msg}`);
        return new UUIDSet();
    }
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
 * Explicit allow-list of non-sensitive structural columns preserved on a Redacted concept's
 * `MJ: Record Changes` row (Finding 394). Every other column (including `FullRecordJSON`,
 * `ChangesJSON`, `ChangesDescription`, `ErrorLog`, `Comments`, `RestoreReason`, `ChangeContext`,
 * and any future text column) is nulled so hidden concept text cannot leak.
 */
export const REDACTED_RECORD_CHANGE_ALLOWED_FIELDS = new Set<string>([
    'id',
    'entityid',
    'recordid',
    'userid',
    'type',
    'source',
    'changedat',
    'status',
    '__mj_createdat',
    '__mj_updatedat',
]);

function redactRecordChangeRowByAllowList(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    if (row instanceof BaseEntity) {
        for (const field of row.Fields) {
            if (!REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(field.Name.trim().toLowerCase()) && field.Value != null) {
                field.Value = null;
                field.ResetOldValue();
            }
        }
        return row;
    }
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        if (!REDACTED_RECORD_CHANGE_ALLOWED_FIELDS.has(key.trim().toLowerCase())) {
            copy[key] = null;
        }
    }
    return copy;
}

/**
 * Extracts `ParentID` values referenced inside `FullRecordJSON` (`ParentID`) and `ChangesJSON`
 * (`ParentID.OldValue` / `ParentID.NewValue`) for an `MJ: Graph Concepts` change row (Finding 394).
 */
function extractParentIdsFromConceptChangePayloads(
    fullRecordJson: string | null | undefined,
    changesJson: string | null | undefined,
): { ParentIds: string[]; ParseError: boolean } {
    const ids: string[] = [];
    const seen = new Set<string>();
    let parseError = false;
    const add = (val: unknown): void => {
        if (typeof val === 'string' && val.trim().length > 0) {
            const trimmed = val.trim();
            const lower = trimmed.toLowerCase();
            if (!seen.has(lower)) {
                seen.add(lower);
                ids.push(trimmed);
            }
        }
    };
    if (typeof fullRecordJson === 'string' && fullRecordJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(fullRecordJson) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                add(parsed['ParentID'] ?? parsed['parentId'] ?? parsed['parentid']);
            }
        } catch {
            parseError = true;
        }
    }
    if (typeof changesJson === 'string' && changesJson.trim().length > 0) {
        try {
            const parsed = JSON.parse(changesJson) as Record<string, unknown>;
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                const entry = parsed['ParentID'] ?? parsed['parentId'] ?? parsed['parentid'];
                if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
                    const delta = entry as Record<string, unknown>;
                    add(delta['OldValue'] ?? delta['oldValue']);
                    add(delta['NewValue'] ?? delta['newValue']);
                }
            }
        } catch {
            parseError = true;
        }
    }
    return { ParentIds: ids, ParseError: parseError };
}

function stripParentKeyFromJsonString(raw: unknown): { Value: string | null; HadParentKey: boolean; Failed: boolean } {
    if (typeof raw !== 'string' || raw.trim().length === 0) {
        return { Value: typeof raw === 'string' ? raw : null, HadParentKey: false, Failed: false };
    }
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            return { Value: null, HadParentKey: false, Failed: true };
        }
        const obj = { ...(parsed as Record<string, unknown>) };
        let hadParentKey = false;
        for (const key of Object.keys(obj)) {
            if (key.trim().toLowerCase() === 'parent') {
                delete obj[key];
                hadParentKey = true;
            }
        }
        return { Value: hadParentKey ? JSON.stringify(obj) : raw, HadParentKey: hadParentKey, Failed: false };
    } catch {
        return { Value: null, HadParentKey: false, Failed: true };
    }
}

/**
 * Strips the virtual `Parent` key from `FullRecordJSON` and `ChangesJSON` on an Allowed concept
 * change row whose parent concept did not resolve `'Allowed'` (Finding 394). If either JSON blob
 * cannot be safely parsed, nulls both columns (fail closed). Never mutates frozen cache rows.
 */
function stripParentNameFromRecordChangePayload(row: unknown): unknown {
    if (!row || typeof row !== 'object') {
        return row;
    }
    const fullRes = stripParentKeyFromJsonString(readRowField(row, 'FullRecordJSON'));
    const changesRes = stripParentKeyFromJsonString(readRowField(row, 'ChangesJSON'));
    const nullBoth = fullRes.Failed || changesRes.Failed;
    const nextFull = nullBoth ? null : fullRes.Value;
    const nextChanges = nullBoth ? null : changesRes.Value;
    const clearDesc = nullBoth || changesRes.HadParentKey;

    if (row instanceof BaseEntity) {
        const fullField = row.GetFieldByName('FullRecordJSON');
        if (fullField && fullField.Value !== nextFull) {
            fullField.Value = nextFull;
            fullField.ResetOldValue();
        }
        const changesField = row.GetFieldByName('ChangesJSON');
        if (changesField && changesField.Value !== nextChanges) {
            changesField.Value = nextChanges;
            changesField.ResetOldValue();
        }
        if (clearDesc) {
            const descField = row.GetFieldByName('ChangesDescription');
            if (descField && descField.Value != null) {
                descField.Value = null;
                descField.ResetOldValue();
            }
        }
        return row;
    }
    const copy: Record<string, unknown> = { ...(row as Record<string, unknown>) };
    for (const key of Object.keys(copy)) {
        const lower = key.trim().toLowerCase();
        if (lower === 'fullrecordjson') {
            copy[key] = nextFull;
        } else if (lower === 'changesjson') {
            copy[key] = nextChanges;
        } else if (clearDesc && lower === 'changesdescription') {
            copy[key] = null;
        }
    }
    return copy;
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
        const entityId = String(readRowField(row, 'EntityID') ?? '').trim();
        if (!entityId) {
            continue;
        }
        const entity = index.ByEntityId.Get(entityId);
        if (!entity) {
            continue;
        }
        const rawRecordId = readRowField(row, 'RecordID');
        const recordId = ExtractSingleRecordIdFromChange(entity, typeof rawRecordId === 'string' ? rawRecordId : null);
        let graphIds: string[] = [];
        if (index.GraphsEntityID && UUIDsEqual(entity.ID, index.GraphsEntityID)) {
            if (recordId) {
                graphIds = [recordId];
            }
        } else {
            const fullJson = readRowField(row, 'FullRecordJSON');
            const changesJson = readRowField(row, 'ChangesJSON');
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

    // Check graph read permission via GraphEngine.CanUserReadGraph for non-Owner admin roles
    // (respecting explicit user-direct 'None' denies per A26 / Finding 362), or batch via
    // GraphPermissionProvider.GetUserResources for standard users.
    const isAdminRole = GraphEngine.Instance.IsGraphAdminUser(user);
    const readableGraphIds = isAdminRole ? null : await loadReadableGraphIdsForUser(user, provider);
    const adminReadCache = new UUIDMap<boolean>();
    const canReadGraph = async (graphId: string): Promise<boolean> => {
        if (readableGraphIds !== null) {
            return readableGraphIds.Has(graphId);
        }
        const cached = adminReadCache.Get(graphId);
        if (cached !== undefined) {
            return cached;
        }
        const allowed = await GraphEngine.Instance.CanUserReadGraph(user, graphId, provider);
        adminReadCache.Set(graphId, allowed);
        return allowed;
    };

    const denied = new Set<number>();
    const redacted = new Set<number>();
    const survivingConceptRows: Array<{ RowIndex: number; RecordId: string }> = [];

    for (const item of graphRows) {
        let effectiveGraphIds = item.GraphIds;
        if (effectiveGraphIds.length === 0 && item.RecordId) {
            const liveGraphId = liveGraphByEntityAndRecord.Get(item.Entity.ID)?.Get(item.RecordId);
            if (liveGraphId) {
                effectiveGraphIds = [liveGraphId];
            }
        }
        // Fail closed: if GraphID cannot be established OR any referenced graph is unreadable, drop row.
        if (effectiveGraphIds.length === 0) {
            denied.add(item.RowIndex);
            continue;
        }
        let allReadable = true;
        for (const gid of effectiveGraphIds) {
            if (!(await canReadGraph(gid))) {
                allReadable = false;
                break;
            }
        }
        if (!allReadable) {
            denied.add(item.RowIndex);
            continue;
        }
        if (index.ConceptsEntityID && UUIDsEqual(item.Entity.ID, index.ConceptsEntityID)) {
            if (!item.RecordId) {
                denied.add(item.RowIndex);
            } else {
                survivingConceptRows.push({ RowIndex: item.RowIndex, RecordId: item.RecordId });
            }
        }
    }

    // Finding 375 & 394: resolve provenance/source visibility for surviving MJ: Graph Concepts change rows
    // AND any ParentID referenced in Allowed concept change payloads in ONE batched ResolveVisibility call.
    // Hidden concepts drop their Record Changes rows; Redacted concepts redact via allow-list; Allowed
    // concepts whose parent is not Allowed strip the virtual `Parent` key from FullRecordJSON/ChangesJSON.
    const stripParentFromPayload = new Set<number>();
    if (survivingConceptRows.length > 0 && index.ConceptsEntityID) {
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
            const fullJson = readRowField(rawRow, 'FullRecordJSON');
            const changesJson = readRowField(rawRow, 'ChangesJSON');
            const pInfo = extractParentIdsFromConceptChangePayloads(
                typeof fullJson === 'string' ? fullJson : null,
                typeof changesJson === 'string' ? changesJson : null,
            );
            parentInfoByRowIndex.set(entry.RowIndex, pInfo);
            for (const pid of pInfo.ParentIds) {
                addRef(pid);
            }
        }
        const decisions = await ResolveVisibility(refs, user, {
            Provider: provider,
            Caller: 'GraphRecordChangesReadSecurityHook',
        });
        for (const entry of survivingConceptRows) {
            const key = FormatVisibilityNodeKey(
                {
                    EntityName: 'MJ: Graph Concepts',
                    EntityID: index.ConceptsEntityID,
                    RecordID: entry.RecordId,
                },
                provider,
            );
            const decision = decisions.get(key);
            if (!decision || decision.Outcome === 'Hidden') {
                denied.add(entry.RowIndex);
            } else if (decision.Outcome === 'Redacted') {
                redacted.add(entry.RowIndex);
            } else {
                const pInfo = parentInfoByRowIndex.get(entry.RowIndex);
                if (pInfo) {
                    if (pInfo.ParseError) {
                        stripParentFromPayload.add(entry.RowIndex);
                    } else if (pInfo.ParentIds.length > 0) {
                        const anyParentNotAllowed = pInfo.ParentIds.some((pid) => {
                            const pKey = FormatVisibilityNodeKey(
                                { EntityName: 'MJ: Graph Concepts', EntityID: index.ConceptsEntityID!, RecordID: pid },
                                provider,
                            );
                            return decisions.get(pKey)?.Outcome !== 'Allowed';
                        });
                        if (anyParentNotAllowed) {
                            stripParentFromPayload.add(entry.RowIndex);
                        }
                    }
                }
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
                row = redactRecordChangeRowByAllowList(row);
            } else if (stripParent.has(idx)) {
                row = stripParentNameFromRecordChangePayload(row);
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

/**
 * Ensures {@link GraphRecordChangesPreRunViewHook} and {@link GraphRecordChangesPostRunViewHook}
 * are registered and `MJ: Record Changes` is protected from differential-cache / raw-view bypasses.
 * Idempotent.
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
    RegisterPostRunViewProtectedEntity(RECORD_CHANGES_ENTITY_NAME);
}

// Auto-register when @memberjunction/core-entities-server is loaded
EnsureGraphRecordChangesReadHookRegistered();
