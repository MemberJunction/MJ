/**
 * @fileoverview Server-side `PreRunView`/`PostRunView`, `InnerLoad`, and single-record GraphQL
 * read-security hook for `MJ: Graph Edges` enforcing Decision A69 (Finding 1237):
 *
 * For any `Contradicts` edge connecting two `MJ: Graph Concepts` rows, a non-exempt reader who
 * cannot see BOTH endpoint concepts still receives the edge row (so graph structure/counts stay
 * intact, `NeverDropsRows: true`), but `Description` is blanked to `null` and `Attributes` is
 * stripped of judge/authority free text (`higherAuthorityNote`, `priorRejections[].previousDescription`).
 *
 * Zero-overhead fast path: when a result set contains no `Contradicts` edges, returns immediately
 * with zero additional queries.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    FormatVisibilityNodeKey,
    type IMetadataProvider,
    type IRunViewProvider,
    LogError,
    RegisterEntitySingleRecordReadChecker,
    ResolveVisibility,
    RunView,
    type RunViewParams,
    type UserInfo,
    ValidationErrorInfo,
    ValidationErrorType,
    type VisibilityNodeRef,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, SafeJSONParse, UUIDsEqual } from '@memberjunction/global';
import { LoadCoreVisibilityRules } from '@memberjunction/core-entities';
import {
    BlankFieldsOnProtectedRow,
    CreateProtectedEntityReadHooks,
    IsProtectedHookExemptUser,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';

const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPH_EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const GLOBAL_KEY_REDACTED_EDGE_ENTITIES = '__MJ_A69_REDACTED_GRAPH_EDGE_ENTITIES__';

function getRedactedEdgeEntitiesSet(): WeakSet<BaseEntity> {
    const store = GetGlobalObjectStore();
    if (!store) {
        return new WeakSet<BaseEntity>();
    }
    if (!(store[GLOBAL_KEY_REDACTED_EDGE_ENTITIES] instanceof WeakSet)) {
        store[GLOBAL_KEY_REDACTED_EDGE_ENTITIES] = new WeakSet<BaseEntity>();
    }
    return store[GLOBAL_KEY_REDACTED_EDGE_ENTITIES] as WeakSet<BaseEntity>;
}

/** True when `entity` was A69-redacted on load (`InnerLoad` or `RunView('entity_object')`) (Finding 1248). */
export function IsGraphEdgeRedactedOnLoad(entity: BaseEntity): boolean {
    return getRedactedEdgeEntitiesSet().has(entity);
}

/** Refuses client edits to A69-redacted `Description` or `Attributes` on a redacted-load edge (Finding 1248). */
export function CheckRedactedGraphEdgeClientEditError(entity: BaseEntity): ValidationErrorInfo | null {
    for (const fieldName of ['Description', 'Attributes'] as const) {
        const field = entity.GetFieldByName(fieldName);
        if (field?.Dirty) {
            return new ValidationErrorInfo(
                fieldName,
                `Cannot modify "${fieldName}" on a Contradicts edge whose text was redacted under visibility rules (A69).`,
                field.Value,
                ValidationErrorType.Failure,
            );
        }
    }
    return null;
}

/**
 * Reloads the authoritative unredacted `Description` and `Attributes` from the database as the system
 * user before saving a redacted-load `Contradicts` edge (Finding 1248). Fails closed if no system
 * user exists or the read fails so redacted values are never written back to the database.
 */
export async function HydrateUnredactedGraphEdgeFieldsForSaveAsync(
    entity: BaseEntity,
    provider: IMetadataProvider,
): Promise<string | null> {
    const idVal = entity.GetFieldByName('ID')?.Value;
    const edgeId = typeof idVal === 'string' ? idVal.trim() : '';
    if (!edgeId) {
        return 'Cannot save redacted Contradicts edge without a saved ID.';
    }
    if (!isRunViewProvider(provider)) {
        return `Cannot save redacted Contradicts edge '${edgeId}': provider does not support authoritative RunView reads.`;
    }
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    if (!systemUser) {
        const msg = `Cannot save redacted Contradicts edge '${edgeId}': no system user is available to reload unredacted Description/Attributes (A69).`;
        LogError(`GraphEdgeContradictionReadSecurityHook: ${msg}`);
        return msg;
    }
    try {
        const res = await new RunView(provider).RunView<{ ID: string; Description: string | null; Attributes: string | null }>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                Fields: ['ID', 'Description', 'Attributes'],
                ExtraFilter: `[ID] = '${EscapeSQLString(edgeId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            systemUser,
        );
        if (!res.Success || !res.Results?.[0]) {
            const msg = `Cannot save redacted Contradicts edge '${edgeId}': failed reloading authoritative Description/Attributes (${res.ErrorMessage || 'row not found'}).`;
            LogError(`GraphEdgeContradictionReadSecurityHook: ${msg}`);
            return msg;
        }
        const stored = res.Results[0];
        const descField = entity.GetFieldByName('Description');
        if (descField) {
            descField.Value = stored.Description ?? null;
            descField.ResetOldValue();
        }
        const attrField = entity.GetFieldByName('Attributes');
        if (attrField) {
            attrField.Value = stored.Attributes ?? null;
            attrField.ResetOldValue();
        }
        return null;
    } catch (err: unknown) {
        const msg = `Cannot save redacted Contradicts edge '${edgeId}': exception reloading authoritative Description/Attributes: ${err instanceof Error ? err.message : String(err)}`;
        LogError(`GraphEdgeContradictionReadSecurityHook: ${msg}`);
        return msg;
    }
}

/** Re-applies A69 in-memory redaction to `entity` after a system-hydrated save completes (Finding 1248). */
export function ReapplyRestrictedContradictionEdgeRedaction(entity: BaseEntity): void {
    applyRestrictedContradictionEdgeRedaction(entity);
}

const EDGE_A69_REQUIRED_FIELDS = [
    'ID',
    'EdgeTypeID',
    'EdgeType',
    'SourceEntityID',
    'SourceRecordID',
    'TargetEntityID',
    'TargetRecordID',
] as const;

/**
 * Explicit structural allow-list for `Contradicts` edge `Attributes` when redacted under Decision A69
 * (Finding 1237). Any free-text or unknown key (`higherAuthorityNote`, `description`, `reason`, etc.)
 * is dropped fail-closed.
 */
const CONTRADICTION_EDGE_ATTRIBUTES_ALLOWED_KEYS: ReadonlySet<string> = new Set([
    'similarity',
    'conceptContentFingerprints',
    'ReviewedByUserID',
    'ReviewedAt',
]);

const CONTRADICTION_PRIOR_REJECTION_ALLOWED_KEYS: ReadonlySet<string> = new Set([
    'reviewedByUserId',
    'reviewedAt',
    'previousConfidence',
    'previousConceptContentFingerprints',
    'reopenedAt',
]);

function isRunViewProvider(provider: IMetadataProvider): provider is IMetadataProvider & IRunViewProvider {
    return 'RunView' in provider && typeof (provider as Partial<IRunViewProvider>).RunView === 'function';
}

type EdgeTypeLookupResult =
    | { readonly Ok: true; readonly Ids: ReadonlySet<string> }
    | { readonly Ok: false };

async function resolveContradictsEdgeTypeIdsForProvider(
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<EdgeTypeLookupResult> {
    if (!isRunViewProvider(provider)) {
        return { Ok: false };
    }
    try {
        const rv = new RunView(provider);
        const result = await rv.RunView<{ ID: string }>(
            {
                EntityName: GRAPH_EDGE_TYPES_ENTITY,
                ExtraFilter: `LOWER(Name) = 'contradicts'`,
                Fields: ['ID'],
                SkipTotalRowCount: true,
                ResultType: 'simple',
            },
            contextUser,
        );
        if (!result.Success || !Array.isArray(result.Results)) {
            LogError(
                `GraphEdgeContradictionReadSecurityHook: failed resolving Contradicts edge type IDs (failing closed): ${result.ErrorMessage || 'unknown error'}`,
            );
            return { Ok: false };
        }
        const ids = new Set<string>();
        for (const row of result.Results) {
            if (row?.ID) {
                ids.add(row.ID.trim().toLowerCase());
            }
        }
        return { Ok: true, Ids: ids };
    } catch (err: unknown) {
        LogError(
            `GraphEdgeContradictionReadSecurityHook: exception resolving Contradicts edge type IDs (failing closed): ${err instanceof Error ? err.message : String(err)}`,
        );
        return { Ok: false };
    }
}

/**
 * Sanitizes a `Contradicts` edge's `Attributes` JSON under Decision A69 (Finding 1237) using an
 * explicit structural allow-list: retains only `similarity`, `conceptContentFingerprints`,
 * `ReviewedByUserID`, `ReviewedAt`, and structural fields inside `priorRejections`. Strips
 * `higherAuthorityNote`, `priorRejections[].previousDescription`, and any other free-text or
 * unknown keys fail-closed. Returns `null` if `rawAttributes` is absent or not valid JSON object text.
 */
export function SanitizeRestrictedContradictionEdgeAttributes(rawAttributes: string | null | undefined): string | null {
    if (!rawAttributes || rawAttributes.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<unknown>(rawAttributes);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const source = parsed as Record<string, unknown>;
    const sanitized: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(source)) {
        if (CONTRADICTION_EDGE_ATTRIBUTES_ALLOWED_KEYS.has(key)) {
            sanitized[key] = value;
        }
    }
    if (Array.isArray(source['priorRejections'])) {
        sanitized['priorRejections'] = source['priorRejections']
            .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
            .map((entry) => {
                const cleaned: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(entry)) {
                    if (CONTRADICTION_PRIOR_REJECTION_ALLOWED_KEYS.has(k)) {
                        cleaned[k] = v;
                    }
                }
                return cleaned;
            });
    }
    return JSON.stringify(sanitized);
}

function applyRestrictedContradictionEdgeRedaction(row: unknown): unknown {
    const blanked = BlankFieldsOnProtectedRow(row, ['Description']);
    if (blanked instanceof BaseEntity) {
        getRedactedEdgeEntitiesSet().add(blanked);
    }
    const rawAttrs = ReadProtectedRowStringField(blanked, 'Attributes');
    if (rawAttrs === null) {
        return blanked;
    }
    const sanitizedAttrs = SanitizeRestrictedContradictionEdgeAttributes(rawAttrs);
    if (blanked instanceof BaseEntity) {
        const field = blanked.GetFieldByName('Attributes');
        if (field) {
            field.Value = sanitizedAttrs;
            field.ResetOldValue();
        }
        return blanked;
    }
    if (blanked && typeof blanked === 'object') {
        const rec = blanked as Record<string, unknown>;
        const attrKey = Object.keys(rec).find((k) => k.trim().toLowerCase() === 'attributes') ?? 'Attributes';
        if (rec[attrKey] === sanitizedAttrs) {
            return blanked;
        }
        return { ...rec, [attrKey]: sanitizedAttrs };
    }
    return blanked;
}

async function resolveAllowedEdgeEndpointKeys(
    nodes: readonly VisibilityNodeRef[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Set<string>> {
    const allowed = new Set<string>();
    if (nodes.length === 0) {
        return allowed;
    }
    LoadCoreVisibilityRules();
    try {
        const map = await ResolveVisibility([...nodes], contextUser, { Provider: provider });
        for (const node of nodes) {
            const key = FormatVisibilityNodeKey(node, provider);
            if (map.get(key)?.Outcome === 'Allowed') {
                allowed.add(key);
            }
        }
    } catch (err: unknown) {
        LogError(
            `GraphEdgeContradictionReadSecurityHook: ResolveVisibility failed; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return allowed;
}

function resolveEntityNameById(provider: IMetadataProvider, entityId: string | null): string | null {
    if (!entityId) {
        return null;
    }
    if (typeof provider.EntityByID === 'function') {
        const found = provider.EntityByID(entityId);
        if (found?.Name) {
            return found.Name;
        }
    }
    if (Array.isArray(provider.Entities)) {
        const found = provider.Entities.find((e) => e?.ID && UUIDsEqual(e.ID, entityId));
        if (found?.Name) {
            return found.Name;
        }
    }
    return null;
}

async function evaluateGraphEdgeRows(
    rows: readonly unknown[],
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProtectedRowDecision[]> {
    const needsEdgeTypeIdLookup = rows.some((row) => {
        const name = ReadProtectedRowStringField(row, 'EdgeType');
        const id = ReadProtectedRowStringField(row, 'EdgeTypeID');
        return (!name || name.trim().length === 0) && Boolean(id && id.trim().length > 0);
    });
    const edgeTypeLookup: EdgeTypeLookupResult = needsEdgeTypeIdLookup
        ? await resolveContradictsEdgeTypeIdsForProvider(provider, contextUser)
        : { Ok: true, Ids: new Set<string>() };

    interface CandidateRow {
        readonly Index: number;
        readonly ForceRedact: boolean;
        readonly EndpointKeys: string[];
    }
    const candidates: CandidateRow[] = [];
    const uniqueNodes = new Map<string, VisibilityNodeRef>();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const edgeTypeName = ReadProtectedRowStringField(row, 'EdgeType');
        const edgeTypeId = ReadProtectedRowStringField(row, 'EdgeTypeID');
        const hasEdgeTypeName = Boolean(edgeTypeName && edgeTypeName.trim().length > 0);
        // Finding 1251: fail closed when EdgeType name is absent and the EdgeTypes lookup failed.
        if (!hasEdgeTypeName && !edgeTypeLookup.Ok) {
            candidates.push({ Index: i, ForceRedact: true, EndpointKeys: [] });
            continue;
        }
        const isContradicts =
            (hasEdgeTypeName && edgeTypeName!.trim().toLowerCase() === 'contradicts') ||
            (!hasEdgeTypeName && edgeTypeLookup.Ok && edgeTypeId !== null && edgeTypeLookup.Ids.has(edgeTypeId.trim().toLowerCase()));
        if (!isContradicts) {
            continue;
        }

        // Finding 1255: enforce Decision A69 across BOTH actual endpoints regardless of entity type
        // (e.g., Concept <-> Concept AND Concept <-> Content Item Chunk). Both endpoints must resolve
        // to valid entities with non-empty record IDs and pass ResolveVisibility === 'Allowed';
        // unresolved or unreadable endpoints fail closed (redacted).
        const srcEntityId = ReadProtectedRowStringField(row, 'SourceEntityID');
        const tgtEntityId = ReadProtectedRowStringField(row, 'TargetEntityID');
        const srcRec = ReadProtectedRowStringField(row, 'SourceRecordID');
        const tgtRec = ReadProtectedRowStringField(row, 'TargetRecordID');
        const srcEntityName = resolveEntityNameById(provider, srcEntityId);
        const tgtEntityName = resolveEntityNameById(provider, tgtEntityId);

        const endpointKeys: string[] = [];
        for (const ep of [
            { entityId: srcEntityId, entityName: srcEntityName, recordId: srcRec },
            { entityId: tgtEntityId, entityName: tgtEntityName, recordId: tgtRec },
        ]) {
            if (ep.entityId && ep.entityName && ep.recordId) {
                const ref: VisibilityNodeRef = {
                    EntityName: ep.entityName,
                    EntityID: ep.entityId,
                    RecordID: ep.recordId,
                };
                const key = FormatVisibilityNodeKey(ref, provider);
                endpointKeys.push(key);
                if (!uniqueNodes.has(key)) {
                    uniqueNodes.set(key, ref);
                }
            }
        }
        candidates.push({ Index: i, ForceRedact: endpointKeys.length < 2, EndpointKeys: endpointKeys });
    }

    // Zero-overhead fast path: non-Contradicts edge queries make 0 extra DB calls.
    if (candidates.length === 0) {
        return rows.map(() => ({ Action: 'Keep' }));
    }

    const allowedKeys = await resolveAllowedEdgeEndpointKeys(
        Array.from(uniqueNodes.values()),
        contextUser,
        provider,
    );

    const decisions: ProtectedRowDecision[] = rows.map(() => ({ Action: 'Keep' }));
    for (const candidate of candidates) {
        const canSeeBoth =
            !candidate.ForceRedact &&
            candidate.EndpointKeys.length >= 2 &&
            candidate.EndpointKeys.every((key) => allowedKeys.has(key));
        if (!canSeeBoth) {
            const rawRow = rows[candidate.Index];
            const redacted = applyRestrictedContradictionEdgeRedaction(rawRow);
            if (redacted !== rawRow || rawRow instanceof BaseEntity) {
                decisions[candidate.Index] = { Action: 'Transform', Row: redacted };
            }
        }
    }
    return decisions;
}

const graphEdgeContradictionHooks = CreateProtectedEntityReadHooks({
    EntityName: GRAPH_EDGES_ENTITY,
    LogTag: 'GraphEdgeContradictionReadSecurityHook',
    ExemptOwners: true,
    NeverDropsRows: true,
    RequiredFields: () => EDGE_A69_REQUIRED_FIELDS,
    EvaluateRows: evaluateGraphEdgeRows,
});

export const GraphEdgeContradictionPreRunViewHook = graphEdgeContradictionHooks.PreRunViewHook;
export const GraphEdgeContradictionPostRunViewHook = graphEdgeContradictionHooks.PostRunViewHook;
export const EnforceGraphEdgeContradictionDirectLoadVisibility = graphEdgeContradictionHooks.EnforceDirectLoad;

/**
 * Single-record GraphQL read authorization checker for `MJ: Graph Edges` (Decision A69 / Finding 1237):
 * applies identical `Description` + `Attributes` redaction for `Contradicts` edges when the caller
 * cannot see both endpoint concepts.
 */
export async function CheckSingleGraphEdgeRecordVisibilityForUser(
    provider: IMetadataProvider,
    user: UserInfo,
    _entityName: string,
    record: Record<string, unknown>,
): Promise<boolean> {
    if (IsProtectedHookExemptUser(user, true)) {
        return true;
    }
    const decisions = await evaluateGraphEdgeRows(
        [record],
        { EntityName: GRAPH_EDGES_ENTITY },
        user,
        provider,
    );
    const decision = decisions[0];
    if (decision?.Action === 'Transform' && decision.Row && typeof decision.Row === 'object') {
        const transformed = decision.Row as Record<string, unknown>;
        for (const key of Object.keys(record)) {
            if (key in transformed) {
                record[key] = transformed[key];
            }
        }
    }
    return true;
}

/** Registers A69 `Contradicts` edge read-security hooks and single-record checker (idempotent). */
export function EnsureGraphEdgeContradictionReadSecurityRegistered(): void {
    graphEdgeContradictionHooks.EnsureRegistered();
    RegisterEntitySingleRecordReadChecker(
        GRAPH_EDGES_ENTITY,
        (provider, user, targetEntity, record) =>
            CheckSingleGraphEdgeRecordVisibilityForUser(provider, user, targetEntity, record),
    );
}
