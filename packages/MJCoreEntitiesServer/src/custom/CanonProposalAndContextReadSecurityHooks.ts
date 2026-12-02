/**
 * @fileoverview Server-side `PreRunView`/`PostRunView` and `InnerLoad` read-security hooks for:
 * - `MJ: AI Agent Learning Cycle Proposals` (Findings 417 & 429)
 * - `MJ: AI Agent Learning Cycle Proposal Sources` (Findings 417 & 429)
 * - `MJ: AI Agent Context Items` (Finding 429)
 *
 * Built on the shared {@link CreateProtectedEntityReadHooks} helper (Finding 431) so every hook
 * enforces row filtering, allow-list / joined-label blanking, exact visible `TotalRowCount` on
 * paged/empty/`count_only` queries, direct `InnerLoad` checks, and fail-closed error handling.
 *
 * All three entities are registered with `RegisterPostRunViewProtectedEntity` and blocked in the
 * saved-query gate (`GenericDatabaseProvider`) for non-Owner, non-system callers.
 *
 * @module @memberjunction/core-entities-server
 */

import {
    BaseEntity,
    CompositeKey,
    FormatVisibilityNodeKey,
    IMetadataProvider,
    LogError,
    ResolveVisibility,
    RunView,
    RunViewParams,
    UserInfo,
    WellKnownUserSource,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, RegisterClass, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    GraphEngine,
    LoadCoreVisibilityRules,
    MJAIAgentContextItemEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
} from '@memberjunction/core-entities';
import {
    BlankFieldsOnProtectedRow,
    CreateProtectedEntityReadHooks,
    type ProtectedRowDecision,
    ReadProtectedRowStringField,
} from './ProtectedEntityReadHookHelper';

export const LEARNING_CYCLE_PROPOSALS_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
export const LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
export const AI_AGENT_CONTEXT_ITEMS_ENTITY = 'MJ: AI Agent Context Items';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const GRAPHS_ENTITY = 'MJ: Graphs';

const PROPOSAL_REQUIRED_FIELDS = [
    'ID',
    'UserID',
    'PrimaryScopeEntityID',
    'PrimaryScopeRecordID',
    'AppliedGraphConceptID',
    'AppliedGraphEdgeID',
    'AppliedGraphConcept',
    'ProposedPayload',
] as const;

const PROPOSAL_SOURCE_REQUIRED_FIELDS = [
    'ID',
    'ProposalID',
    'SourceGraphConceptID',
    'SourceGraphEdgeID',
    'SourceGraphConcept',
] as const;

const CONTEXT_ITEM_REQUIRED_FIELDS = [
    'ID',
    'GraphConceptID',
    'GraphConcept',
] as const;

interface ProposalPayloadGraphRef {
    graphId?: string;
    graphID?: string;
    conceptId?: string;
    conceptID?: string;
}

interface LiveConceptMeta {
    readonly GraphID: string;
}

interface LiveEdgeMeta {
    readonly GraphID: string;
    readonly ConceptIds: string[];
}

interface ProposalRowMeta {
    readonly Index: number;
    readonly ProposalId: string | null;
    readonly ProposerUserId: string | null;
    readonly TargetGraphId: string | null;
    readonly ConceptId: string | null;
    readonly EdgeId: string | null;
}

async function resolveSystemReadUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        const sys = await WellKnownUserSource.Instance.GetSystemUser(provider);
        return sys ?? fallback;
    } catch (err: unknown) {
        LogError(`CanonProposalAndContextReadSecurityHooks: failed resolving system user: ${err instanceof Error ? err.message : String(err)}`);
        return fallback;
    }
}

async function lookupConceptsGraphIds(
    conceptIds: readonly string[],
    provider: IMetadataProvider,
    readUser: UserInfo,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<LiveConceptMeta>> {
    const out = new UUIDMap<LiveConceptMeta>();
    const unique = Array.from(new UUIDSet(conceptIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0 || !provider.EntityByName(GRAPH_CONCEPTS_ENTITY)) {
        return out;
    }
    const params: RunViewParams = {
        EntityName: GRAPH_CONCEPTS_ENTITY,
        Fields: ['ID', 'GraphID'],
        ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        ResultType: 'simple',
        IgnoreMaxRows: true,
    };
    markInternal(params);
    const res = await RunView.FromMetadataProvider(provider).RunView<{ ID: string; GraphID: string }>(params, readUser);
    if (!res.Success) {
        throw new Error(`Failed loading concept metadata for proposal visibility check: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (row.ID && row.GraphID) {
            out.Set(row.ID, { GraphID: row.GraphID });
        }
    }
    return out;
}

async function lookupEdgesMeta(
    edgeIds: readonly string[],
    conceptsEntityId: string | null,
    provider: IMetadataProvider,
    readUser: UserInfo,
    markInternal: (p: RunViewParams) => void,
): Promise<UUIDMap<LiveEdgeMeta>> {
    const out = new UUIDMap<LiveEdgeMeta>();
    const unique = Array.from(new UUIDSet(edgeIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0 || !provider.EntityByName(GRAPH_EDGES_ENTITY)) {
        return out;
    }
    const params: RunViewParams = {
        EntityName: GRAPH_EDGES_ENTITY,
        Fields: ['ID', 'GraphID', 'SourceEntityID', 'SourceRecordID', 'TargetEntityID', 'TargetRecordID'],
        ExtraFilter: `[ID] IN (${unique.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
        ResultType: 'simple',
        IgnoreMaxRows: true,
    };
    markInternal(params);
    const res = await RunView.FromMetadataProvider(provider).RunView<{
        ID: string;
        GraphID: string;
        SourceEntityID: string | null;
        SourceRecordID: string | null;
        TargetEntityID: string | null;
        TargetRecordID: string | null;
    }>(params, readUser);
    if (!res.Success) {
        throw new Error(`Failed loading edge metadata for proposal visibility check: ${res.ErrorMessage ?? 'unknown error'}`);
    }
    for (const row of res.Results ?? []) {
        if (!row.ID || !row.GraphID) continue;
        const cids: string[] = [];
        if (conceptsEntityId && row.SourceEntityID && UUIDsEqual(row.SourceEntityID, conceptsEntityId) && row.SourceRecordID?.trim()) {
            cids.push(row.SourceRecordID.trim());
        }
        if (conceptsEntityId && row.TargetEntityID && UUIDsEqual(row.TargetEntityID, conceptsEntityId) && row.TargetRecordID?.trim()) {
            cids.push(row.TargetRecordID.trim());
        }
        out.Set(row.ID, { GraphID: row.GraphID, ConceptIds: cids });
    }
    return out;
}

/**
 * Batched visibility resolution for `conceptIds` via core `ResolveVisibility` (Findings 417 & 429).
 * Returns a `UUIDSet` containing ONLY the concept IDs that resolved strictly `'Allowed'`.
 */
async function resolveAllowedConceptIds(
    conceptIds: readonly string[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
    caller: string,
): Promise<UUIDSet> {
    const allowed = new UUIDSet();
    const unique = Array.from(new UUIDSet(conceptIds.filter((id) => id.trim().length > 0)));
    if (unique.length === 0) {
        return allowed;
    }
    const conceptEntity = provider.EntityByName(GRAPH_CONCEPTS_ENTITY);
    if (!conceptEntity) {
        return allowed;
    }
    LoadCoreVisibilityRules();
    const refs: VisibilityNodeRef[] = unique.map((id) => ({
        EntityName: GRAPH_CONCEPTS_ENTITY,
        EntityID: conceptEntity.ID,
        RecordID: id,
    }));
    const decisions = await ResolveVisibility(refs, contextUser, {
        Provider: provider,
        Caller: caller,
    });
    for (const id of unique) {
        const key = FormatVisibilityNodeKey(
            { EntityName: GRAPH_CONCEPTS_ENTITY, EntityID: conceptEntity.ID, RecordID: id },
            provider,
        );
        if (decisions.get(key)?.Outcome === 'Allowed') {
            allowed.Add(id);
        }
    }
    return allowed;
}

function parseProposalMeta(rows: readonly unknown[], graphsEntityId: string | null): ProposalRowMeta[] {
    const parsed: ProposalRowMeta[] = [];
    for (let i = 0; i < rows.length; i++) {
        const row = rows[i];
        const proposalId = ReadProtectedRowStringField(row, 'ID');
        const proposerUserId = ReadProtectedRowStringField(row, 'UserID');
        const primaryScopeEntityId = ReadProtectedRowStringField(row, 'PrimaryScopeEntityID');
        const primaryScopeRecordId = ReadProtectedRowStringField(row, 'PrimaryScopeRecordID');
        const appliedConceptId = ReadProtectedRowStringField(row, 'AppliedGraphConceptID');
        const appliedEdgeId = ReadProtectedRowStringField(row, 'AppliedGraphEdgeID');
        const rawPayload = ReadProtectedRowStringField(row, 'ProposedPayload');
        const payload = rawPayload ? SafeJSONParse<ProposalPayloadGraphRef>(rawPayload) : null;

        let targetGraphId: string | null = null;
        if (graphsEntityId && primaryScopeEntityId && UUIDsEqual(primaryScopeEntityId, graphsEntityId) && primaryScopeRecordId) {
            targetGraphId = primaryScopeRecordId;
        } else if (typeof payload?.graphId === 'string' && payload.graphId.trim().length > 0) {
            targetGraphId = payload.graphId.trim();
        } else if (typeof payload?.graphID === 'string' && payload.graphID.trim().length > 0) {
            targetGraphId = payload.graphID.trim();
        }

        const payloadConceptId =
            (typeof payload?.conceptId === 'string' && payload.conceptId.trim().length > 0 ? payload.conceptId.trim() : null) ??
            (typeof payload?.conceptID === 'string' && payload.conceptID.trim().length > 0 ? payload.conceptID.trim() : null);

        parsed.push({
            Index: i,
            ProposalId: proposalId,
            ProposerUserId: proposerUserId,
            TargetGraphId: targetGraphId,
            ConceptId: appliedConceptId ?? payloadConceptId,
            EdgeId: appliedEdgeId,
        });
    }
    return parsed;
}

/**
 * Shared batched evaluator for `MJ: AI Agent Learning Cycle Proposals` rows (Findings 417 & 429):
 * - Linked to a graph concept or edge: caller must have `Read` on the graph AND every linked
 *   concept must resolve `'Allowed'` in ONE batched `ResolveVisibility` call; otherwise DROP.
 * - Unlinked graph proposal (has target graph, no linked concept/edge): readable ONLY by its
 *   proposer (`UserID === contextUser.ID`) OR a holder of `Approve` on the target graph; otherwise DROP.
 * - Non-graph proposal (no graph scope and no linked concept/edge): kept unchanged.
 */
async function evaluateProposalRows(
    rows: readonly unknown[],
    _params: RunViewParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    markInternal: (p: RunViewParams) => void,
): Promise<ProtectedRowDecision[]> {
    const graphsEntityId = provider.EntityByName(GRAPHS_ENTITY)?.ID ?? null;
    const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;
    const metas = parseProposalMeta(rows, graphsEntityId);

    const conceptIdsToLookup: string[] = [];
    const edgeIdsToLookup: string[] = [];
    for (const m of metas) {
        if (m.ConceptId && !m.TargetGraphId) {
            conceptIdsToLookup.push(m.ConceptId);
        }
        if (m.EdgeId) {
            edgeIdsToLookup.push(m.EdgeId);
        }
    }

    const readUser = await resolveSystemReadUser(provider, contextUser);
    const [conceptMetaMap, edgeMetaMap] = await Promise.all([
        lookupConceptsGraphIds(conceptIdsToLookup, provider, readUser, markInternal),
        lookupEdgesMeta(edgeIdsToLookup, conceptsEntityId, provider, readUser, markInternal),
    ]);

    const conceptIdsToCheck = new UUIDSet();
    const graphIdsForReadCheck = new UUIDSet();
    const graphIdsForApproveCheck = new UUIDSet();

    interface ResolvedProposalRow {
        readonly Meta: ProposalRowMeta;
        readonly EffectiveGraphId: string | null;
        readonly LinkedConceptIds: string[];
        readonly HasLinkedGraphRow: boolean;
    }

    const resolved: ResolvedProposalRow[] = metas.map((m) => {
        const edgeMeta = m.EdgeId ? edgeMetaMap.Get(m.EdgeId) : undefined;
        const conceptMeta = m.ConceptId ? conceptMetaMap.Get(m.ConceptId) : undefined;
        const effectiveGraphId = m.TargetGraphId ?? conceptMeta?.GraphID ?? edgeMeta?.GraphID ?? null;
        const linkedConceptIds: string[] = [];
        if (m.ConceptId) {
            linkedConceptIds.push(m.ConceptId);
        }
        if (edgeMeta) {
            for (const cid of edgeMeta.ConceptIds) {
                linkedConceptIds.push(cid);
            }
        }
        const hasLinkedGraphRow = Boolean(m.ConceptId || m.EdgeId);
        for (const cid of linkedConceptIds) {
            conceptIdsToCheck.Add(cid);
        }
        if (effectiveGraphId) {
            if (hasLinkedGraphRow) {
                graphIdsForReadCheck.Add(effectiveGraphId);
            } else {
                graphIdsForApproveCheck.Add(effectiveGraphId);
            }
        }
        return {
            Meta: m,
            EffectiveGraphId: effectiveGraphId,
            LinkedConceptIds: linkedConceptIds,
            HasLinkedGraphRow: hasLinkedGraphRow,
        };
    });

    const allowedConceptIds = await resolveAllowedConceptIds(
        Array.from(conceptIdsToCheck),
        contextUser,
        provider,
        'CanonProposalReadSecurityHook',
    );

    const graphReadCache = new UUIDMap<boolean>();
    for (const gid of graphIdsForReadCheck) {
        try {
            graphReadCache.Set(gid, await GraphEngine.Instance.CanUserReadGraph(contextUser, gid, provider));
        } catch (err: unknown) {
            LogError(`CanonProposalReadSecurityHook: CanUserReadGraph failed for '${gid}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            graphReadCache.Set(gid, false);
        }
    }

    const graphApproveCache = new UUIDMap<boolean>();
    for (const gid of graphIdsForApproveCheck) {
        try {
            graphApproveCache.Set(gid, await GraphEngine.Instance.CanUserApproveGraph(contextUser, gid, provider));
        } catch (err: unknown) {
            LogError(`CanonProposalReadSecurityHook: CanUserApproveGraph failed for '${gid}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
            graphApproveCache.Set(gid, false);
        }
    }

    return resolved.map((entry, idx): ProtectedRowDecision => {
        const { Meta, EffectiveGraphId, LinkedConceptIds, HasLinkedGraphRow } = entry;
        if (!EffectiveGraphId && !HasLinkedGraphRow) {
            return { Action: 'Keep' };
        }
        if (HasLinkedGraphRow) {
            if (!EffectiveGraphId || graphReadCache.Get(EffectiveGraphId) !== true) {
                return { Action: 'Drop' };
            }
            // If linked to an edge that no longer exists, fail closed.
            if (Meta.EdgeId && !edgeMetaMap.Get(Meta.EdgeId)) {
                return { Action: 'Drop' };
            }
            if (LinkedConceptIds.some((cid) => !allowedConceptIds.Has(cid))) {
                return { Action: 'Drop' };
            }
            return { Action: 'Keep' };
        }
        // Unlinked graph proposal: readable ONLY by its proposer OR an Approve holder on EffectiveGraphId (Finding 417).
        const isProposer = Boolean(Meta.ProposerUserId && contextUser.ID && UUIDsEqual(Meta.ProposerUserId, contextUser.ID));
        const canApprove = EffectiveGraphId ? graphApproveCache.Get(EffectiveGraphId) === true : false;
        if (!isProposer && !canApprove) {
            return { Action: 'Drop' };
        }
        // Defense-in-depth (Finding 429): blank AppliedGraphConcept label if present without an Allowed concept.
        const rawRow = rows[idx];
        const joinedConceptLabel = ReadProtectedRowStringField(rawRow, 'AppliedGraphConcept');
        if (joinedConceptLabel) {
            return { Action: 'Transform', Row: BlankFieldsOnProtectedRow(rawRow, ['AppliedGraphConcept']) };
        }
        return { Action: 'Keep' };
    });
}

// ---------------------------------------------------------------------------
// 1. MJ: AI Agent Learning Cycle Proposals (Findings 417 & 429)
// ---------------------------------------------------------------------------

const proposalHooks = CreateProtectedEntityReadHooks({
    EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
    LogTag: 'CanonProposalReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => PROPOSAL_REQUIRED_FIELDS,
    EvaluateRows: (rows, params, user, provider) =>
        evaluateProposalRows(rows, params, user, provider, (p) => proposalHooks.MarkInternalParams(p)),
});

export const CanonProposalPreRunViewHook = proposalHooks.PreRunViewHook;
export const CanonProposalPostRunViewHook = proposalHooks.PostRunViewHook;
export const EnforceProposalDirectLoadVisibility = proposalHooks.EnforceDirectLoad;

// ---------------------------------------------------------------------------
// 2. MJ: AI Agent Learning Cycle Proposal Sources (Findings 417 & 429)
// ---------------------------------------------------------------------------

const proposalSourceHooks = CreateProtectedEntityReadHooks({
    EntityName: LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY,
    LogTag: 'CanonProposalSourceReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => PROPOSAL_SOURCE_REQUIRED_FIELDS,
    EvaluateRows: async (rows, params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const conceptsEntityId = provider.EntityByName(GRAPH_CONCEPTS_ENTITY)?.ID ?? null;
        const readUser = await resolveSystemReadUser(provider, contextUser);

        const rowEntries = rows.map((row) => ({
            Row: row,
            ProposalId: ReadProtectedRowStringField(row, 'ProposalID'),
            SourceConceptId: ReadProtectedRowStringField(row, 'SourceGraphConceptID'),
            SourceEdgeId: ReadProtectedRowStringField(row, 'SourceGraphEdgeID'),
        }));

        // 1. Batch-check parent proposals through the exact same proposal visibility evaluator (Finding 417).
        const parentProposalIds = Array.from(
            new UUIDSet(rowEntries.map((e) => e.ProposalId).filter((id): id is string => Boolean(id))),
        );
        const visibleParentProposalIds = new UUIDSet();
        if (parentProposalIds.length > 0 && provider.EntityByName(LEARNING_CYCLE_PROPOSALS_ENTITY)) {
            const pParams: RunViewParams = {
                EntityName: LEARNING_CYCLE_PROPOSALS_ENTITY,
                Fields: [...PROPOSAL_REQUIRED_FIELDS],
                ExtraFilter: `[ID] IN (${parentProposalIds.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
            };
            proposalHooks.MarkInternalParams(pParams);
            const pRes = await RunView.FromMetadataProvider(provider).RunView<Record<string, unknown>>(pParams, readUser);
            if (!pRes.Success) {
                throw new Error(`Failed loading parent proposals for proposal-source security check: ${pRes.ErrorMessage ?? 'unknown error'}`);
            }
            const parentRows = Array.isArray(pRes.Results) ? pRes.Results : [];
            const parentDecisions = await evaluateProposalRows(
                parentRows,
                params,
                contextUser,
                provider,
                (p) => proposalHooks.MarkInternalParams(p),
            );
            for (let i = 0; i < parentRows.length; i++) {
                if (parentDecisions[i]?.Action !== 'Drop') {
                    const pid = ReadProtectedRowStringField(parentRows[i], 'ID');
                    if (pid) {
                        visibleParentProposalIds.Add(pid);
                    }
                }
            }
        }

        // 2. Batch-check linked SourceGraphConceptID and SourceGraphEdgeID endpoints (Findings 417 & 429).
        const edgeIds = rowEntries.map((e) => e.SourceEdgeId).filter((id): id is string => Boolean(id));
        const edgeMetaMap = await lookupEdgesMeta(edgeIds, conceptsEntityId, provider, readUser, (p) =>
            proposalSourceHooks.MarkInternalParams(p),
        );

        const conceptIds = new UUIDSet();
        const edgeGraphIds = new UUIDSet();
        for (const e of rowEntries) {
            if (e.SourceConceptId) {
                conceptIds.Add(e.SourceConceptId);
            }
            if (e.SourceEdgeId) {
                const em = edgeMetaMap.Get(e.SourceEdgeId);
                if (em) {
                    edgeGraphIds.Add(em.GraphID);
                    for (const cid of em.ConceptIds) {
                        conceptIds.Add(cid);
                    }
                }
            }
        }

        const [allowedConceptIds, conceptMetaMap] = await Promise.all([
            resolveAllowedConceptIds(
                Array.from(conceptIds),
                contextUser,
                provider,
                'CanonProposalSourceReadSecurityHook',
            ),
            lookupConceptsGraphIds(Array.from(conceptIds), provider, readUser, (p) =>
                proposalSourceHooks.MarkInternalParams(p),
            ),
        ]);

        for (const [, cm] of conceptMetaMap) {
            edgeGraphIds.Add(cm.GraphID);
        }
        const graphReadCache = new UUIDMap<boolean>();
        for (const gid of edgeGraphIds) {
            try {
                graphReadCache.Set(gid, await GraphEngine.Instance.CanUserReadGraph(contextUser, gid, provider));
            } catch (err: unknown) {
                LogError(`CanonProposalSourceReadSecurityHook: CanUserReadGraph failed for '${gid}'; failing closed: ${err instanceof Error ? err.message : String(err)}`);
                graphReadCache.Set(gid, false);
            }
        }

        return rowEntries.map((entry): ProtectedRowDecision => {
            if (!entry.ProposalId || !visibleParentProposalIds.Has(entry.ProposalId)) {
                return { Action: 'Drop' };
            }
            if (entry.SourceConceptId) {
                const cm = conceptMetaMap.Get(entry.SourceConceptId);
                if (!cm || graphReadCache.Get(cm.GraphID) !== true || !allowedConceptIds.Has(entry.SourceConceptId)) {
                    return { Action: 'Drop' };
                }
            }
            if (entry.SourceEdgeId) {
                const em = edgeMetaMap.Get(entry.SourceEdgeId);
                if (!em || graphReadCache.Get(em.GraphID) !== true || em.ConceptIds.some((cid) => !allowedConceptIds.Has(cid))) {
                    return { Action: 'Drop' };
                }
            }
            return { Action: 'Keep' };
        });
    },
});

export const CanonProposalSourcePreRunViewHook = proposalSourceHooks.PreRunViewHook;
export const CanonProposalSourcePostRunViewHook = proposalSourceHooks.PostRunViewHook;
export const EnforceProposalSourceDirectLoadVisibility = proposalSourceHooks.EnforceDirectLoad;

@RegisterClass(BaseEntity, LEARNING_CYCLE_PROPOSAL_SOURCES_ENTITY)
export class MJAIAgentLearningCycleProposalSourceEntityServer extends MJAIAgentLearningCycleProposalSourceEntity {
    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceProposalSourceDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }
}

// ---------------------------------------------------------------------------
// 3. MJ: AI Agent Context Items (Finding 429)
// ---------------------------------------------------------------------------

const contextItemHooks = CreateProtectedEntityReadHooks({
    EntityName: AI_AGENT_CONTEXT_ITEMS_ENTITY,
    LogTag: 'AIAgentContextItemReadSecurityHook',
    ExemptOwners: true,
    RequiredFields: () => CONTEXT_ITEM_REQUIRED_FIELDS,
    EvaluateRows: async (rows, _params, contextUser, provider): Promise<ProtectedRowDecision[]> => {
        const conceptIds = new UUIDSet();
        const rowConceptIds = rows.map((row) => ReadProtectedRowStringField(row, 'GraphConceptID'));
        for (const cid of rowConceptIds) {
            if (cid) {
                conceptIds.Add(cid);
            }
        }
        if (conceptIds.Size === 0) {
            return rows.map(() => ({ Action: 'Keep' }));
        }
        const allowedConceptIds = await resolveAllowedConceptIds(
            Array.from(conceptIds),
            contextUser,
            provider,
            'AIAgentContextItemReadSecurityHook',
        );
        return rows.map((row, idx): ProtectedRowDecision => {
            const cid = rowConceptIds[idx];
            if (!cid || allowedConceptIds.Has(cid)) {
                return { Action: 'Keep' };
            }
            // Finding 429: blank joined GraphConcept name unless linked concept resolves Allowed.
            const blanked = BlankFieldsOnProtectedRow(row, ['GraphConcept']);
            return blanked === row ? { Action: 'Keep' } : { Action: 'Transform', Row: blanked };
        });
    },
});

export const AIAgentContextItemPreRunViewHook = contextItemHooks.PreRunViewHook;
export const AIAgentContextItemPostRunViewHook = contextItemHooks.PostRunViewHook;
export const EnforceAIAgentContextItemDirectLoadVisibility = contextItemHooks.EnforceDirectLoad;

@RegisterClass(BaseEntity, AI_AGENT_CONTEXT_ITEMS_ENTITY)
export class MJAIAgentContextItemEntityServer extends MJAIAgentContextItemEntity {
    public override async InnerLoad(
        compositeKey: CompositeKey,
        EntityRelationshipsToLoad?: string[],
    ): Promise<boolean> {
        const loaded = await super.InnerLoad(compositeKey, EntityRelationshipsToLoad);
        if (!loaded) {
            return false;
        }
        const provider = isMetadataProvider(this.ProviderToUse) ? this.ProviderToUse : null;
        return EnforceAIAgentContextItemDirectLoadVisibility(this, this.ContextCurrentUser, provider);
    }
}

function isMetadataProvider(value: unknown): value is IMetadataProvider {
    return Boolean(value && typeof value === 'object' && 'ProviderType' in value && 'EntityByName' in value);
}

/**
 * Registers `PreRunView`/`PostRunView` hooks and `PostRunView`-protected entity flags for all
 * three Canon proposal/context entities (Findings 417, 429, 431). Idempotent.
 */
export function EnsureCanonProposalAndContextReadHooksRegistered(): void {
    proposalHooks.EnsureRegistered();
    proposalSourceHooks.EnsureRegistered();
    contextItemHooks.EnsureRegistered();
}

EnsureCanonProposalAndContextReadHooksRegistered();
