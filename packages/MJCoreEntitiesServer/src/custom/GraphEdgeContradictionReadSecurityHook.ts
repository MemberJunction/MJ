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
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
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
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';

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

async function resolveContradictsEdgeTypeIdsForProvider(
    provider: IMetadataProvider,
    contextUser: UserInfo,
): Promise<Set<string>> {
    const ids = new Set<string>();
    if (!isRunViewProvider(provider)) {
        return ids;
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
        if (result.Success && Array.isArray(result.Results)) {
            for (const row of result.Results) {
                if (row?.ID) {
                    ids.add(row.ID.trim().toLowerCase());
                }
            }
        }
    } catch (err: unknown) {
        LogError(
            `GraphEdgeContradictionReadSecurityHook: failed resolving Contradicts edge type IDs: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return ids;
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

async function resolveAllowedEdgeConceptIds(
    conceptIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const allowed = new UUIDSet();
    if (conceptIds.length === 0) {
        return allowed;
    }
    LoadCoreVisibilityRules();
    const nodes: VisibilityNodeRef[] = conceptIds.map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        RecordID: id,
    }));
    try {
        const map = await ResolveVisibility(nodes, contextUser, { Provider: provider });
        for (const id of conceptIds) {
            const key = FormatVisibilityNodeKey({ EntityName: GRAPH_CONCEPTS_ENTITY, RecordID: id }, provider);
            if (map.get(key)?.Outcome === 'Allowed') {
                allowed.Add(id);
            }
        }
    } catch (err: unknown) {
        LogError(
            `GraphEdgeContradictionReadSecurityHook: ResolveVisibility failed; failing closed: ${err instanceof Error ? err.message : String(err)}`,
        );
    }
    return allowed;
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
    const contradictsTypeIds = needsEdgeTypeIdLookup
        ? await resolveContradictsEdgeTypeIdsForProvider(provider, contextUser)
        : new Set<string>();
    const conceptsEntityId = provider.EntityByName?.(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;

    interface CandidateRow {
        readonly Index: number;
        readonly ConceptIds: string[];
    }
    const candidates: CandidateRow[] = [];
    const conceptIdsToCheck = new UUIDSet();

    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const edgeTypeName = ReadProtectedRowStringField(row, 'EdgeType');
        const edgeTypeId = ReadProtectedRowStringField(row, 'EdgeTypeID');
        const isContradicts =
            (edgeTypeName !== null && edgeTypeName.trim().toLowerCase() === 'contradicts') ||
            (edgeTypeId !== null && contradictsTypeIds.has(edgeTypeId.trim().toLowerCase()));
        if (!isContradicts) {
            continue;
        }
        const srcEntity = ReadProtectedRowStringField(row, 'SourceEntityID');
        const tgtEntity = ReadProtectedRowStringField(row, 'TargetEntityID');
        const srcRec = ReadProtectedRowStringField(row, 'SourceRecordID');
        const tgtRec = ReadProtectedRowStringField(row, 'TargetRecordID');
        const cids: string[] = [];
        if (conceptsEntityId && srcEntity && srcRec && UUIDsEqual(srcEntity, conceptsEntityId)) {
            cids.push(srcRec);
            conceptIdsToCheck.Add(srcRec);
        }
        if (conceptsEntityId && tgtEntity && tgtRec && UUIDsEqual(tgtEntity, conceptsEntityId)) {
            cids.push(tgtRec);
            conceptIdsToCheck.Add(tgtRec);
        }
        candidates.push({ Index: i, ConceptIds: cids });
    }

    // Zero-overhead fast path: non-Contradicts edge queries make 0 extra DB calls.
    if (candidates.length === 0) {
        return rows.map(() => ({ Action: 'Keep' }));
    }

    const allowedConceptIds = await resolveAllowedEdgeConceptIds(
        Array.from(conceptIdsToCheck),
        contextUser,
        provider,
    );

    const decisions: ProtectedRowDecision[] = rows.map(() => ({ Action: 'Keep' }));
    for (const candidate of candidates) {
        const canSeeBoth =
            candidate.ConceptIds.length >= 2 &&
            candidate.ConceptIds.every((cid) => allowedConceptIds.Has(cid));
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
