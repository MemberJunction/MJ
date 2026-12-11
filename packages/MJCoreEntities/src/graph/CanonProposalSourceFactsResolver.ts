/**
 * @fileoverview Authoritative stored-source fact resolver for Canon proposals
 * (Findings 634, 636, 638, 643, 652, 657, 658, 659, 670).
 *
 * Reads persisted source rows via batched `RunViews` as the system user AND verifies proposer
 * readability on every cited source before allowing it to contribute trust, document backing,
 * authority tier, or distinct human authors:
 * - `DerivedSourceTrustCeiling`: monotonic minimum trust tier across stored rows; ANY absent
 *   trust fact, missing row, unreadable row, or non-Approved/non-canonical row fails closed to
 *   `'Untrusted External'` (Finding 657).
 * - `DerivedDistinctUserCount`: count of distinct real stored statement authors (from
 *   `MJ: Record Changes` `Type = 'Create'` on readable `MJ: AI Agent Notes`, plus server-verified
 *   `Role = 'User'` `UserID` on readable `MJ: Conversation Details`; NEVER client-set
 *   `AIAgentNote.UserID` scope or `AIAgentRun.UserID`; Finding 658).
 * - `HasDocumentSource`: `true` ONLY when at least one cited Content Item / Chunk exists AND is
 *   readable by the proposer (Finding 658).
 * - Proposal claim sources are read strictly from `PendingSources` / `MJ: AI Agent Learning Cycle
 *   Proposal Sources` — target concepts' pre-existing `SourcedFrom` edges are never folded in
 *   (Findings 675 & 704).
 *
 * @module @memberjunction/core-entities
 */

import {
    FormatVisibilityNodeKey,
    LogError,
    ResolveVisibility,
    RunView,
    UserInfo,
    UserRoleInfo,
    WellKnownUserSource,
    type IMetadataProvider,
    type RunViewParams,
    type VisibilityNodeRef,
} from '@memberjunction/core';
import { EscapeSQLString, IndexByUUID, NormalizeUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJConversationDetailEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJUserEntity,
    MJUserRoleEntity,
} from '../generated/entity_subclasses';
import {
    GetActiveCanonExtractionReadMemo,
    GetExtractionMemoProviderPrefix,
    INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY,
    INTERNAL_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    IsInDomainProposalWriterScope,
} from './canonProposalInternalScopes';
import type { CanonScorerSourceTrustCeiling } from './CanonProposalScorer';
import {
    ResolveGraphOverlayActivationState,
    ResolveGraphOverlaySourcePolicy,
    ResolveGraphOverlayTargetGraphIDs,
    type CanonSourceKind,
    type GraphOverlayActivationState,
    type GraphOverlaySourcePolicy,
} from './GraphOverlayConfig';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from './CanonProposalOverrule';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
const PROPOSAL_SOURCES_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
const AGENT_REQUESTS_ENTITY = 'MJ: AI Agent Requests';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const CONVERSATION_DETAILS_ENTITY = 'MJ: Conversation Details';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';
const ENTITIES_ENTITY = 'MJ: Entities';
const USERS_ENTITY = 'MJ: Users';
const USER_ROLES_ENTITY = 'MJ: User Roles';

const TRUST_TIER_RANK: Record<CanonScorerSourceTrustCeiling, number> = {
    'Untrusted External': 0,
    'Provisional User': 1,
    'Verified Active': 2,
    'Approved Canon': 3,
};

const SOURCE_KIND_STRICTNESS: Record<CanonSourceKind, number> = {
    OrganizingPolicy: 4,
    ProcessDocumentation: 3,
    EmployeeStatement: 2,
    GeneralReference: 1,
};

/** Minimal source reference shape accepted before `ProposalSources` rows are saved on create. */
export interface PendingProposalSourceRef {
    readonly Kind: 'Note' | 'AgentRun' | 'ConversationDetail' | 'GraphConcept' | 'GraphEdge' | 'Record';
    readonly NoteID?: string;
    readonly AgentRunID?: string;
    readonly ConversationDetailID?: string;
    readonly GraphConceptID?: string;
    readonly GraphEdgeID?: string;
    readonly EntityID?: string;
    readonly RecordID?: string;
}

/** Input to {@link ResolveProposalSourceFactsOrThrow}. */
export interface ResolveProposalSourceFactsInput {
    readonly ProposalID?: string | null;
    readonly SamplerStrategy?: string | null;
    /** Forces strict taxonomy overlay validation (enabled GraphOverlay and matching target graph) regardless of SamplerStrategy (1355). */
    readonly RequireStrictTaxonomyBacking?: boolean;
    readonly TargetGraphID?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly PendingSources?: readonly PendingProposalSourceRef[] | null;
    readonly ProposerUserID?: string | null;
    readonly ProposerUser?: UserInfo | null;
}

/** Complete authoritative source-derived facts for one proposal (Findings 634, 636, 638, 657, 658). */
export interface ResolvedProposalSourceFacts {
    readonly HasDocumentSource: boolean;
    /** True only when at least one cited document or Approved upstream concept/edge exists and is readable by the proposer (Finding 677). */
    readonly HasVerifiedNonEmployeeSource: boolean;
    readonly HasEmployeeStatementSource: boolean;
    readonly ExplicitSourceKind: CanonSourceKind | null;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly SourceAuthorityTierID: string | null;
    readonly SourceAuthorityTierName: string | null;
    readonly DerivedSourceTrustCeiling: CanonScorerSourceTrustCeiling;
    readonly DerivedDistinctUserCount: number;
    readonly EvidenceSourceCount: number;
    readonly SourcesVerifiedFromDb: boolean;
    /** Authoritative persisted `SamplerStrategy` loaded when `ProposalID` is provided. */
    readonly PersistedSamplerStrategy: string | null;
    /** Authoritative persisted `SourceTrustCeiling` loaded when `ProposalID` is provided. */
    readonly PersistedSourceTrustCeiling: CanonScorerSourceTrustCeiling | null;
    /** True ONLY when a persisted proposal's server-locked ApprovalRequestID links to a Canon Source Retraction Review request (Finding 695). */
    readonly IsVerifiedSourceRetractionProposal: boolean;
    /** Authoritative derived trust tier per `PendingSources` index for `TrustTierAtSnapshot` stamping (Finding 657). */
    readonly DerivedTrustTierByPendingIndex: ReadonlyMap<number, CanonScorerSourceTrustCeiling>;
}

type TrackedSourceCategory =
    | 'contentItem'
    | 'contentChunk'
    | 'note'
    | 'convDetail'
    | 'agentRun'
    | 'concept'
    | 'edge'
    | 'entityMetadata'
    | 'opaque'
    | 'self';

interface TrackedPendingEntry {
    readonly index: number;
    readonly category: TrackedSourceCategory;
    readonly recordId: string | null;
}

interface SourceBuckets {
    readonly contentItemIds: UUIDSet;
    readonly contentChunkIds: UUIDSet;
    readonly noteIds: UUIDSet;
    readonly conversationDetailIds: UUIDSet;
    readonly agentRunIds: UUIDSet;
    readonly conceptIds: UUIDSet;
    readonly edgeIds: UUIDSet;
    readonly entityMetadataIds: UUIDSet;
    readonly pendingEntries: TrackedPendingEntry[];
    hasEmployeeStatementSource: boolean;
    hasOpaqueOtherSource: boolean;
    evidenceSourceCount: number;
}

interface KnownSourceEntityIds {
    readonly items: string | null;
    readonly chunks: string | null;
    readonly notes: string | null;
    readonly convDetails: string | null;
    readonly agentRuns: string | null;
    readonly concepts: string | null;
    readonly edges: string | null;
    readonly entities: string | null;
}

interface ProviderWithRunView extends IMetadataProvider {
    RunView?: unknown;
    RunViews?: unknown;
}

interface ReadabilitySets {
    readonly items: UUIDSet;
    readonly chunks: UUIDSet;
    readonly notes: UUIDSet;
    readonly convDetails: UUIDSet;
    readonly agentRuns: UUIDSet;
    readonly concepts: UUIDSet;
    readonly edges: UUIDSet;
}

function canRunView(provider: IMetadataProvider): boolean {
    return typeof (provider as ProviderWithRunView).RunView === 'function';
}

function monotonicMinTrust(tiers: readonly CanonScorerSourceTrustCeiling[]): CanonScorerSourceTrustCeiling {
    if (tiers.length === 0) {
        return 'Untrusted External';
    }
    let minTier: CanonScorerSourceTrustCeiling = 'Approved Canon';
    for (const tier of tiers) {
        if (TRUST_TIER_RANK[tier] < TRUST_TIER_RANK[minTier]) {
            minTier = tier;
        }
    }
    return minTier;
}

function buildKnownSourceEntityIds(provider: IMetadataProvider): KnownSourceEntityIds {
    return {
        items: provider.EntityByName?.(CONTENT_ITEMS_ENTITY)?.ID ?? null,
        chunks: provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)?.ID ?? null,
        notes: provider.EntityByName?.(AGENT_NOTES_ENTITY)?.ID ?? null,
        convDetails: provider.EntityByName?.(CONVERSATION_DETAILS_ENTITY)?.ID ?? null,
        agentRuns: provider.EntityByName?.(AGENT_RUNS_ENTITY)?.ID ?? null,
        concepts: provider.EntityByName?.(CONCEPTS_ENTITY)?.ID ?? null,
        edges: provider.EntityByName?.(EDGES_ENTITY)?.ID ?? null,
        entities: provider.EntityByName?.(ENTITIES_ENTITY)?.ID ?? null,
    };
}

function createEmptySourceBuckets(): SourceBuckets {
    return {
        contentItemIds: new UUIDSet(),
        contentChunkIds: new UUIDSet(),
        noteIds: new UUIDSet(),
        conversationDetailIds: new UUIDSet(),
        agentRunIds: new UUIDSet(),
        conceptIds: new UUIDSet(),
        edgeIds: new UUIDSet(),
        entityMetadataIds: new UUIDSet(),
        pendingEntries: [],
        hasEmployeeStatementSource: false,
        hasOpaqueOtherSource: false,
        evidenceSourceCount: 0,
    };
}

function createEmptyReadabilitySets(): ReadabilitySets {
    return {
        items: new UUIDSet(),
        chunks: new UUIDSet(),
        notes: new UUIDSet(),
        convDetails: new UUIDSet(),
        agentRuns: new UUIDSet(),
        concepts: new UUIDSet(),
        edges: new UUIDSet(),
    };
}

function classifyEntityRecordSource(
    entityId: string | null | undefined,
    recordId: string | null | undefined,
    entityIds: KnownSourceEntityIds,
    appliedConceptId: string | null,
    appliedEdgeId: string | null,
    buckets: SourceBuckets,
): { readonly category: TrackedSourceCategory; readonly recordId: string | null } {
    const trimmedRec = recordId?.trim() || null;
    if (!entityId?.trim() || !trimmedRec) {
        buckets.hasOpaqueOtherSource = true;
        return { category: 'opaque', recordId: null };
    }
    if (entityIds.items && UUIDsEqual(entityId, entityIds.items)) {
        buckets.contentItemIds.Add(trimmedRec);
        return { category: 'contentItem', recordId: trimmedRec };
    }
    if (entityIds.chunks && UUIDsEqual(entityId, entityIds.chunks)) {
        buckets.contentChunkIds.Add(trimmedRec);
        return { category: 'contentChunk', recordId: trimmedRec };
    }
    if (entityIds.notes && UUIDsEqual(entityId, entityIds.notes)) {
        buckets.noteIds.Add(trimmedRec);
        buckets.hasEmployeeStatementSource = true;
        return { category: 'note', recordId: trimmedRec };
    }
    if (entityIds.convDetails && UUIDsEqual(entityId, entityIds.convDetails)) {
        buckets.conversationDetailIds.Add(trimmedRec);
        buckets.hasEmployeeStatementSource = true;
        return { category: 'convDetail', recordId: trimmedRec };
    }
    if (entityIds.agentRuns && UUIDsEqual(entityId, entityIds.agentRuns)) {
        buckets.agentRunIds.Add(trimmedRec);
        return { category: 'agentRun', recordId: trimmedRec };
    }
    if (entityIds.concepts && UUIDsEqual(entityId, entityIds.concepts)) {
        if (appliedConceptId && UUIDsEqual(trimmedRec, appliedConceptId)) {
            return { category: 'self', recordId: trimmedRec };
        }
        buckets.conceptIds.Add(trimmedRec);
        return { category: 'concept', recordId: trimmedRec };
    }
    if (entityIds.edges && UUIDsEqual(entityId, entityIds.edges)) {
        if (appliedEdgeId && UUIDsEqual(trimmedRec, appliedEdgeId)) {
            return { category: 'self', recordId: trimmedRec };
        }
        buckets.edgeIds.Add(trimmedRec);
        return { category: 'edge', recordId: trimmedRec };
    }
    if (entityIds.entities && UUIDsEqual(entityId, entityIds.entities)) {
        buckets.entityMetadataIds.Add(trimmedRec);
        return { category: 'entityMetadata', recordId: trimmedRec };
    }
    buckets.hasOpaqueOtherSource = true;
    return { category: 'opaque', recordId: trimmedRec };
}

function classifyPendingSource(
    src: PendingProposalSourceRef,
    index: number,
    entityIds: KnownSourceEntityIds,
    appliedConceptId: string | null,
    appliedEdgeId: string | null,
    buckets: SourceBuckets,
): void {
    switch (src.Kind) {
        case 'Note': {
            buckets.hasEmployeeStatementSource = true;
            const id = src.NoteID?.trim() || null;
            if (id) {
                buckets.noteIds.Add(id);
            }
            buckets.pendingEntries.push({ index, category: 'note', recordId: id });
            return;
        }
        case 'ConversationDetail': {
            buckets.hasEmployeeStatementSource = true;
            const id = src.ConversationDetailID?.trim() || null;
            if (id) {
                buckets.conversationDetailIds.Add(id);
            }
            buckets.pendingEntries.push({ index, category: 'convDetail', recordId: id });
            return;
        }
        case 'AgentRun': {
            const id = src.AgentRunID?.trim() || null;
            if (id) {
                buckets.agentRunIds.Add(id);
            }
            buckets.pendingEntries.push({ index, category: 'agentRun', recordId: id });
            return;
        }
        case 'GraphConcept': {
            const id = src.GraphConceptID?.trim() || null;
            if (id && appliedConceptId && UUIDsEqual(id, appliedConceptId)) {
                buckets.pendingEntries.push({ index, category: 'self', recordId: id });
                return;
            }
            if (id) {
                buckets.conceptIds.Add(id);
            }
            buckets.pendingEntries.push({ index, category: 'concept', recordId: id });
            return;
        }
        case 'GraphEdge': {
            const id = src.GraphEdgeID?.trim() || null;
            if (id && appliedEdgeId && UUIDsEqual(id, appliedEdgeId)) {
                buckets.pendingEntries.push({ index, category: 'self', recordId: id });
                return;
            }
            if (id) {
                buckets.edgeIds.Add(id);
            }
            buckets.pendingEntries.push({ index, category: 'edge', recordId: id });
            return;
        }
        case 'Record': {
            const tracked = classifyEntityRecordSource(
                src.EntityID,
                src.RecordID,
                entityIds,
                appliedConceptId,
                appliedEdgeId,
                buckets,
            );
            buckets.pendingEntries.push({ index, category: tracked.category, recordId: tracked.recordId });
        }
    }
}

function classifyPersistedProposalSourceRow(
    row: Pick<
        MJAIAgentLearningCycleProposalSourceEntity,
        'SourceNoteID' | 'SourceAgentRunID' | 'SourceConversationDetailID' | 'SourceGraphConceptID' | 'SourceGraphEdgeID' | 'SourceEntityID' | 'SourceRecordID'
    >,
    entityIds: KnownSourceEntityIds,
    appliedConceptId: string | null,
    appliedEdgeId: string | null,
    buckets: SourceBuckets,
): void {
    if (row.SourceNoteID?.trim()) {
        buckets.noteIds.Add(row.SourceNoteID.trim());
        buckets.hasEmployeeStatementSource = true;
    }
    if (row.SourceConversationDetailID?.trim()) {
        buckets.conversationDetailIds.Add(row.SourceConversationDetailID.trim());
        buckets.hasEmployeeStatementSource = true;
    }
    if (row.SourceAgentRunID?.trim()) {
        buckets.agentRunIds.Add(row.SourceAgentRunID.trim());
    }
    if (row.SourceGraphConceptID?.trim() && (!appliedConceptId || !UUIDsEqual(row.SourceGraphConceptID.trim(), appliedConceptId))) {
        buckets.conceptIds.Add(row.SourceGraphConceptID.trim());
    }
    if (row.SourceGraphEdgeID?.trim() && (!appliedEdgeId || !UUIDsEqual(row.SourceGraphEdgeID.trim(), appliedEdgeId))) {
        buckets.edgeIds.Add(row.SourceGraphEdgeID.trim());
    }
    if (row.SourceEntityID && row.SourceRecordID?.trim()) {
        classifyEntityRecordSource(row.SourceEntityID, row.SourceRecordID, entityIds, appliedConceptId, appliedEdgeId, buckets);
    }
}

async function runBatchedViewsOrThrow(
    specs: readonly { readonly key: string; readonly params: RunViewParams }[],
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Map<string, readonly Record<string, unknown>[]>> {
    const out = new Map<string, readonly Record<string, unknown>[]>();
    if (specs.length === 0) {
        return out;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
    const results = hasBatch
        ? await rv.RunViews<Record<string, unknown>>(specs.map((s) => s.params), readUser)
        : await Promise.all(specs.map((s) => rv.RunView<Record<string, unknown>>(s.params, readUser)));
    for (let i = 0; i < specs.length; i++) {
        const res = results[i];
        if (!res?.Success) {
            const msg = `Failed reading '${specs[i].params.EntityName}' (${specs[i].key}): ${res?.ErrorMessage ?? 'unknown error'}`;
            LogError(`CanonProposalSourceFactsResolver: ${msg}`);
            throw new Error(msg);
        }
        out.set(specs[i].key, res.Results ?? []);
    }
    return out;
}

const MAX_ID_QUERY_CHUNK_SIZE = 500; // Bounds known-ID IN(...) queries so we never set IgnoreMaxRows on MJ: Graph Concepts (Finding 674)

function chunkIdList(ids: UUIDSet, maxChunkSize = MAX_ID_QUERY_CHUNK_SIZE): string[][] {
    const all = Array.from(ids);
    const chunks: string[][] = [];
    const step = Math.max(1, maxChunkSize);
    for (let i = 0; i < all.length; i += step) {
        chunks.push(all.slice(i, i + step));
    }
    return chunks;
}

function formatIdChunkInList(chunk: readonly string[]): string {
    return chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
}

function pushChunkedIdSpecs(
    specs: Array<{ readonly key: string; readonly params: RunViewParams }>,
    keyPrefix: string,
    entityName: string,
    fields: string[],
    ids: UUIDSet,
    filterBuilder: (chunk: readonly string[]) => string = (chunk) => `[ID] IN (${formatIdChunkInList(chunk)})`,
    maxRowsPerItem = 1,
): void {
    const effectivePerItem = Math.max(1, maxRowsPerItem);
    const chunks = chunkIdList(ids, Math.max(1, Math.floor(MAX_ID_QUERY_CHUNK_SIZE / effectivePerItem)));
    for (let i = 0; i < chunks.length; i++) {
        specs.push({
            key: chunks.length === 1 ? keyPrefix : `${keyPrefix}:${i}`,
            params: {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: filterBuilder(chunks[i]),
                MaxRows: chunks[i].length * effectivePerItem,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
}

function collectChunkedBatchRows<T>(
    batch: Map<string, readonly Record<string, unknown>[]>,
    keyPrefix: string,
): T[] {
    const out: T[] = [];
    for (const [k, rows] of batch) {
        if (k === keyPrefix || k.startsWith(`${keyPrefix}:`)) {
            out.push(...(rows as T[]));
        }
    }
    return out;
}

/** Fail-closed Content Source trust derivation (Finding 657): absent SourceTrustTier ALWAYS fails closed. */
function deriveContentSourceTrustTier(policy: ReturnType<typeof ResolveGraphOverlaySourcePolicy>): CanonScorerSourceTrustCeiling {
    return policy.SourceTrustTier ?? 'Untrusted External';
}

/** Fail-closed Concept trust derivation (Finding 657): only Approved concepts carry Approved Canon trust. */
function deriveConceptTrustTier(status: MJGraphConceptEntity['Status'] | undefined): CanonScorerSourceTrustCeiling {
    return status === 'Approved' ? 'Approved Canon' : 'Untrusted External';
}

/** Fail-closed Edge trust derivation (Finding 657): only Approved edges carry Approved Canon trust. */
function deriveEdgeTrustTier(status: MJGraphEdgeEntity['Status'] | undefined): CanonScorerSourceTrustCeiling {
    return status === 'Approved' ? 'Approved Canon' : 'Untrusted External';
}

/** Fail-closed Note trust derivation (Finding 657): only Active canonical notes carry Approved Canon trust. */
function deriveNoteTrustTier(note: Pick<MJAIAgentNoteEntity, 'IsCanonical' | 'Status'>): CanonScorerSourceTrustCeiling {
    return note.IsCanonical === true && note.Status === 'Active' ? 'Approved Canon' : 'Untrusted External';
}

async function resolveProposerUserFromBatch(
    input: ResolveProposalSourceFactsInput,
    stage1Batch: Map<string, readonly Record<string, unknown>[]>,
    provider: IMetadataProvider,
): Promise<UserInfo | null> {
    const proposerId = input.ProposerUserID?.trim() || null;
    if (
        input.ProposerUser?.ID &&
        input.ProposerUser.IsActive !== false &&
        (!proposerId || UUIDsEqual(input.ProposerUser.ID, proposerId))
    ) {
        return input.ProposerUser;
    }
    if (!proposerId) {
        return null;
    }
    if (provider.CurrentUser?.ID && UUIDsEqual(provider.CurrentUser.ID, proposerId) && provider.CurrentUser.IsActive !== false) {
        return provider.CurrentUser;
    }
    const userRow = (stage1Batch.get('proposerUser') ?? [])[0] as
        | Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'FirstName' | 'LastName' | 'Type' | 'IsActive'>
        | undefined;
    if (!userRow?.ID || userRow.IsActive === false) {
        return null;
    }
    const roleRows = (stage1Batch.get('proposerUserRoles') ?? []) as Array<Pick<MJUserRoleEntity, 'UserID' | 'RoleID' | 'Role'>>;
    const roles = roleRows.map((r) => new UserRoleInfo({ UserID: r.UserID, RoleID: r.RoleID, Role: r.Role ?? '' }));
    return new UserInfo(provider, {
        ID: userRow.ID,
        Name: userRow.Name,
        Email: userRow.Email,
        FirstName: userRow.FirstName ?? undefined,
        LastName: userRow.LastName ?? undefined,
        Type: userRow.Type,
        IsActive: userRow.IsActive,
        UserRoles: roles,
    });
}

type PersistedProposalMeta = Pick<
    MJAIAgentLearningCycleProposalEntity,
    'ID' | 'UserID' | 'SamplerStrategy' | 'ProposalType' | 'ApprovalRequestID' | 'SourceTrustCeiling'
>;

async function collectStage1RefsAndProposerOrThrow(
    input: ResolveProposalSourceFactsInput,
    entityIds: KnownSourceEntityIds,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly buckets: SourceBuckets;
    readonly proposerUser: UserInfo | null;
    readonly persistedProposal: PersistedProposalMeta | null;
    readonly readFromDb: boolean;
}> {
    const buckets = createEmptySourceBuckets();
    const appliedConceptId = input.AppliedGraphConceptID?.trim() || null;
    const appliedEdgeId = input.AppliedGraphEdgeID?.trim() || null;

    if (input.PendingSources) {
        buckets.evidenceSourceCount = input.PendingSources.length;
        for (let i = 0; i < input.PendingSources.length; i++) {
            classifyPendingSource(input.PendingSources[i], i, entityIds, appliedConceptId, appliedEdgeId, buckets);
        }
    }

    if (!canRunView(provider)) {
        return { buckets, proposerUser: input.ProposerUser ?? null, persistedProposal: null, readFromDb: false };
    }

    const specs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    // Finding 675: Read strictly the proposal's own cited sources — NEVER fold the target concept's
    // pre-existing SourcedFrom edges into the proposal's claim sources.
    const trimmedProposalId = input.ProposalID?.trim() || null;
    if (trimmedProposalId && provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        specs.push({
            key: 'persistedProposal',
            params: {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID', 'UserID', 'SamplerStrategy', 'ProposalType', 'ApprovalRequestID', 'SourceTrustCeiling'],
                ExtraFilter: `[ID] = '${EscapeSQLString(trimmedProposalId)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (!input.PendingSources && trimmedProposalId && provider.EntityByName?.(PROPOSAL_SOURCES_ENTITY)) {
        specs.push({
            key: 'proposalSources',
            params: {
                EntityName: PROPOSAL_SOURCES_ENTITY,
                Fields: [
                    'ID',
                    'SourceNoteID',
                    'SourceAgentRunID',
                    'SourceConversationDetailID',
                    'SourceGraphConceptID',
                    'SourceGraphEdgeID',
                    'SourceEntityID',
                    'SourceRecordID',
                ],
                ExtraFilter: `[ProposalID] = '${EscapeSQLString(trimmedProposalId)}'`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    const proposerId = input.ProposerUserID?.trim() || null;
    const hasMatchingProposerUser = Boolean(
        input.ProposerUser?.ID &&
            input.ProposerUser.IsActive !== false &&
            (!proposerId || UUIDsEqual(input.ProposerUser.ID, proposerId)),
    );
    const needsProposerLookup =
        !hasMatchingProposerUser &&
        Boolean(proposerId) &&
        !(provider.CurrentUser?.ID && UUIDsEqual(provider.CurrentUser.ID, proposerId!));
    if (needsProposerLookup && provider.EntityByName?.(USERS_ENTITY)) {
        const safeUid = EscapeSQLString(proposerId!);
        specs.push({
            key: 'proposerUser',
            params: {
                EntityName: USERS_ENTITY,
                Fields: ['ID', 'Name', 'Email', 'FirstName', 'LastName', 'Type', 'IsActive'],
                ExtraFilter: `[ID] = '${safeUid}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
        if (provider.EntityByName?.(USER_ROLES_ENTITY)) {
            specs.push({
                key: 'proposerUserRoles',
                params: {
                    EntityName: USER_ROLES_ENTITY,
                    Fields: ['UserID', 'RoleID', 'Role'],
                    ExtraFilter: `[UserID] = '${safeUid}'`,
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
            });
        }
    }

    const batch = await runBatchedViewsOrThrow(specs, readUser, provider);
    const propSourceRows = (batch.get('proposalSources') ?? []) as Array<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            'SourceNoteID' | 'SourceAgentRunID' | 'SourceConversationDetailID' | 'SourceGraphConceptID' | 'SourceGraphEdgeID' | 'SourceEntityID' | 'SourceRecordID'
        >
    >;
    if (!input.PendingSources) {
        buckets.evidenceSourceCount = propSourceRows.length;
        for (const row of propSourceRows) {
            classifyPersistedProposalSourceRow(row, entityIds, appliedConceptId, appliedEdgeId, buckets);
        }
    }

    const persistedProposal = ((batch.get('persistedProposal') ?? [])[0] as PersistedProposalMeta | undefined) ?? null;
    const proposerUser = await resolveProposerUserFromBatch(input, batch, provider);
    return { buckets, proposerUser, persistedProposal, readFromDb: true };
}

async function resolveProposerReadabilityAsync(
    buckets: SourceBuckets,
    proposerUser: UserInfo | null,
    provider: IMetadataProvider,
): Promise<ReadabilitySets> {
    const out = createEmptyReadabilitySets();
    const groups: ReadonlyArray<{ readonly entityName: string; readonly ids: UUIDSet; readonly target: UUIDSet }> = [
        { entityName: CONTENT_ITEMS_ENTITY, ids: buckets.contentItemIds, target: out.items },
        { entityName: CONTENT_ITEM_CHUNKS_ENTITY, ids: buckets.contentChunkIds, target: out.chunks },
        { entityName: AGENT_NOTES_ENTITY, ids: buckets.noteIds, target: out.notes },
        { entityName: CONVERSATION_DETAILS_ENTITY, ids: buckets.conversationDetailIds, target: out.convDetails },
        { entityName: AGENT_RUNS_ENTITY, ids: buckets.agentRunIds, target: out.agentRuns },
        { entityName: CONCEPTS_ENTITY, ids: buckets.conceptIds, target: out.concepts },
        { entityName: EDGES_ENTITY, ids: buckets.edgeIds, target: out.edges },
    ];
    const activeGroups = groups.filter((g) => g.ids.Size > 0);
    if (activeGroups.length === 0 || !proposerUser || !canRunView(provider)) {
        return out;
    }

    const extractionMemo = GetActiveCanonExtractionReadMemo();
    const providerPrefix = extractionMemo ? GetExtractionMemoProviderPrefix(provider) : '';
    const proposerKey = extractionMemo && proposerUser.ID ? NormalizeUUID(proposerUser.ID) : '';
    const memoKeyFor = (entityName: string, id: string): string =>
        `${providerPrefix}${proposerKey}|${entityName}|${NormalizeUUID(id)}`;

    const visRefs: VisibilityNodeRef[] = [];
    const visTargets = new Map<string, { readonly id: string; readonly entityName: string; readonly target: UUIDSet }>();
    const fallbackSpecs: Array<{
        readonly entityName: string;
        readonly chunkIds: readonly string[];
        readonly target: UUIDSet;
        readonly params: RunViewParams;
    }> = [];

    for (const grp of activeGroups) {
        const meta = provider.EntityByName?.(grp.entityName);
        if (!meta) {
            continue;
        }
        const uncachedIds = new UUIDSet();
        for (const id of grp.ids) {
            if (extractionMemo && proposerKey) {
                const mk = memoKeyFor(grp.entityName, id);
                if (extractionMemo.ReadabilityByKey.has(mk)) {
                    if (extractionMemo.ReadabilityByKey.get(mk) === true) {
                        grp.target.Add(id);
                    }
                    continue;
                }
            }
            uncachedIds.Add(id);
        }
        if (uncachedIds.Size === 0) {
            continue;
        }
        if (typeof meta.GetUserPermisions === 'function') {
            for (const id of uncachedIds) {
                const ref: VisibilityNodeRef = { EntityName: grp.entityName, EntityID: meta.ID, RecordID: id };
                visRefs.push(ref);
                visTargets.set(FormatVisibilityNodeKey(ref, provider), { id, entityName: grp.entityName, target: grp.target });
            }
        } else {
            for (const chunk of chunkIdList(uncachedIds)) {
                fallbackSpecs.push({
                    entityName: grp.entityName,
                    chunkIds: chunk,
                    target: grp.target,
                    params: {
                        EntityName: grp.entityName,
                        Fields: ['ID'], // pk-filter-ok: activeGroups queries only MJ core single-PK ID entities
                        ExtraFilter: `[ID] IN (${formatIdChunkInList(chunk)})`, // pk-filter-ok: activeGroups queries only MJ core single-PK ID entities
                        MaxRows: chunk.length,
                        SkipTotalRowCount: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                });
            }
        }
    }

    if (visRefs.length > 0) {
        const decisions = await ResolveVisibility(visRefs, proposerUser, {
            Provider: provider,
            Caller: 'CanonProposalSourceFactsResolver',
            SkipAuditLog: true,
        });
        for (const [key, entry] of visTargets) {
            const allowed = decisions.get(key)?.Outcome === 'Allowed';
            if (allowed) {
                entry.target.Add(entry.id);
            }
            if (extractionMemo && proposerKey) {
                extractionMemo.ReadabilityByKey.set(memoKeyFor(entry.entityName, entry.id), allowed);
            }
        }
    }

    if (fallbackSpecs.length > 0) {
        const rv = RunView.FromMetadataProvider(provider);
        const hasBatch = typeof (provider as ProviderWithRunView).RunViews === 'function';
        const results = hasBatch
            ? await rv.RunViews<{ ID?: string }>(fallbackSpecs.map((s) => s.params), proposerUser)
            : await Promise.all(fallbackSpecs.map((s) => rv.RunView<{ ID?: string }>(s.params, proposerUser)));
        for (let i = 0; i < fallbackSpecs.length; i++) {
            const res = results[i];
            if (!res?.Success) {
                // Finding 682: log failed readability probe while continuing to fail closed (treat as unreadable).
                LogError(
                    `CanonProposalSourceFactsResolver: proposer readability probe failed for '${fallbackSpecs[i].params.EntityName}'; treating rows as unreadable: ${res?.ErrorMessage ?? 'unknown error'}`,
                );
                continue;
            }
            const allowedChunk = new UUIDSet();
            for (const row of res.Results ?? []) {
                if (typeof row.ID === 'string' && row.ID.trim()) {
                    const trimmedId = row.ID.trim();
                    fallbackSpecs[i].target.Add(trimmedId);
                    allowedChunk.Add(trimmedId);
                }
            }
            if (extractionMemo && proposerKey) {
                for (const cid of fallbackSpecs[i].chunkIds) {
                    extractionMemo.ReadabilityByKey.set(memoKeyFor(fallbackSpecs[i].entityName, cid), allowedChunk.Has(cid));
                }
            }
        }
    }

    return out;
}

const NOTE_CREATOR_CHUNK_SIZE = 125;
const NOTE_CREATOR_PAGE_SIZE = 500;
/**
 * Finding 714: 20 pages × 500 rows = 10,000 `Type = 'Create'` audit rows per 125-note chunk —
 * well above realistic note-creation history while bounding runaway loops; throws loudly on overflow.
 */
const NOTE_CREATOR_MAX_PAGES = 20;

interface NoteCreatorChangeRow {
    readonly RecordID?: string;
    readonly UserID?: string;
}

/**
 * Finding 700: pages `MJ: Record Changes` (`Type = 'Create'`) for cited notes so duplicate Create
 * rows can never silently truncate; throws if a chunk exceeds the safety page cap.
 */
async function fetchNoteCreatorChangesOrThrow(
    noteIds: UUIDSet,
    notesEntityId: string | null,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<readonly NoteCreatorChangeRow[]> {
    if (noteIds.Size === 0 || !notesEntityId || !provider.EntityByName?.(RECORD_CHANGES_ENTITY)) {
        return [];
    }
    const rv = RunView.FromMetadataProvider(provider);
    const escapedEntityId = EscapeSQLString(notesEntityId);
    const allRows: NoteCreatorChangeRow[] = [];
    for (const chunk of chunkIdList(noteIds, NOTE_CREATOR_CHUNK_SIZE)) {
        const candidates = chunk
            .flatMap((id) => {
                const lower = EscapeSQLString(id.trim().toLowerCase());
                return [`'${lower}'`, `'id|${lower}'`];
            })
            .join(', ');
        const filter = `[EntityID] = '${escapedEntityId}' AND [Type] = 'Create' AND LOWER([RecordID]) IN (${candidates})`;
        let startRow = 0;
        let completed = false;
        for (let page = 0; page < NOTE_CREATOR_MAX_PAGES; page++) {
            const res = await rv.RunView<NoteCreatorChangeRow>(
                {
                    EntityName: RECORD_CHANGES_ENTITY,
                    Fields: ['RecordID', 'UserID'],
                    ExtraFilter: filter,
                    OrderBy: 'ID ASC',
                    StartRow: startRow,
                    MaxRows: NOTE_CREATOR_PAGE_SIZE,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                readUser,
            );
            if (!res?.Success) {
                const msg = `Failed reading '${RECORD_CHANGES_ENTITY}' (noteCreators): ${res?.ErrorMessage ?? 'unknown error'}`;
                LogError(`CanonProposalSourceFactsResolver: ${msg}`);
                throw new Error(msg);
            }
            const pageRows = res.Results ?? [];
            allRows.push(...pageRows);
            if (pageRows.length < NOTE_CREATOR_PAGE_SIZE) {
                completed = true;
                break;
            }
            startRow += pageRows.length;
        }
        if (!completed) {
            const msg = `Truncated '${RECORD_CHANGES_ENTITY}' (noteCreators) lookup after ${NOTE_CREATOR_MAX_PAGES} pages (${NOTE_CREATOR_MAX_PAGES * NOTE_CREATOR_PAGE_SIZE} rows); refusing to under-count authors.`;
            LogError(`CanonProposalSourceFactsResolver: ${msg}`);
            throw new Error(msg);
        }
    }
    return allRows;
}

function buildStage2ReadSpecs(
    buckets: SourceBuckets,
    persistedProposal: PersistedProposalMeta | null,
    provider: IMetadataProvider,
    options?: {
        readonly skipContentReads?: boolean;
        readonly conceptIdsToRead?: UUIDSet;
    },
): Array<{ readonly key: string; readonly params: RunViewParams }> {
    const specs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    if (persistedProposal?.ApprovalRequestID?.trim() && provider.EntityByName?.(AGENT_REQUESTS_ENTITY)) {
        specs.push({
            key: 'approvalRequest',
            params: {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'RequestTypeID', 'ResponseSchema'],
                ExtraFilter: `[ID] = '${EscapeSQLString(persistedProposal.ApprovalRequestID.trim())}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (!options?.skipContentReads && buckets.contentChunkIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)) {
        pushChunkedIdSpecs(specs, 'chunks', CONTENT_ITEM_CHUNKS_ENTITY, ['ID', 'ContentItemID'], buckets.contentChunkIds);
    }
    if (!options?.skipContentReads && buckets.contentItemIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEMS_ENTITY)) {
        pushChunkedIdSpecs(specs, 'directItems', CONTENT_ITEMS_ENTITY, ['ID', 'ContentSourceID'], buckets.contentItemIds);
    }
    if (buckets.noteIds.Size > 0 && provider.EntityByName?.(AGENT_NOTES_ENTITY)) {
        pushChunkedIdSpecs(specs, 'notes', AGENT_NOTES_ENTITY, ['ID', 'IsCanonical', 'Status'], buckets.noteIds);
    }
    if (buckets.conversationDetailIds.Size > 0 && provider.EntityByName?.(CONVERSATION_DETAILS_ENTITY)) {
        pushChunkedIdSpecs(specs, 'convDetails', CONVERSATION_DETAILS_ENTITY, ['ID', 'Role', 'UserID'], buckets.conversationDetailIds);
    }
    if (buckets.agentRunIds.Size > 0 && provider.EntityByName?.(AGENT_RUNS_ENTITY)) {
        pushChunkedIdSpecs(specs, 'agentRuns', AGENT_RUNS_ENTITY, ['ID', 'Status'], buckets.agentRunIds);
    }
    const conceptsToRead = options?.conceptIdsToRead ?? buckets.conceptIds;
    if (conceptsToRead.Size > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
        // Finding 674: strictly bounded MaxRows (NEVER IgnoreMaxRows) on MJ: Graph Concepts!
        pushChunkedIdSpecs(specs, 'concepts', CONCEPTS_ENTITY, ['ID', 'Status'], conceptsToRead);
    }
    if (buckets.edgeIds.Size > 0 && provider.EntityByName?.(EDGES_ENTITY)) {
        pushChunkedIdSpecs(specs, 'edges', EDGES_ENTITY, ['ID', 'Status'], buckets.edgeIds);
    }
    return specs;
}

interface ContentSourceResolutionResult {
    readonly HasReadableDocumentSource: boolean;
    readonly ExplicitSourceKind: CanonSourceKind | null;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly SourceAuthorityTierID: string | null;
    readonly SourceAuthorityTierName: string | null;
    readonly TrustTiers: readonly CanonScorerSourceTrustCeiling[];
    readonly ChunkTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
    readonly ItemTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
}

interface AuthorizedContentSourceEntry {
    readonly Policy: GraphOverlaySourcePolicy;
    readonly ActivationState: GraphOverlayActivationState;
    readonly TargetGraphIDs: readonly string[];
}

function resolveConsistentMultiSourceAuthorityTier(
    tiers: ReadonlyArray<{ readonly ID: string | null; readonly Name: string | null }>,
): { readonly ID: string | null; readonly Name: string | null } {
    if (tiers.length === 0) {
        return { ID: null, Name: null };
    }
    const distinctIds = new UUIDSet();
    const distinctNamesLower = new Set<string>();
    let firstId: string | null = null;
    let firstName: string | null = null;
    let hasIdOnlyEntry = false;
    let hasNameOnlyEntry = false;
    let hasBothMatchingEntry = false;

    for (const entry of tiers) {
        const cleanId = entry.ID?.trim() || null;
        const cleanName = entry.Name?.trim() || null;
        if (cleanId) {
            distinctIds.Add(cleanId);
            firstId = firstId ?? cleanId;
        }
        if (cleanName) {
            distinctNamesLower.add(cleanName.toLowerCase());
            firstName = firstName ?? cleanName;
        }
        if (cleanId && cleanName) {
            hasBothMatchingEntry = true;
        } else if (cleanId) {
            hasIdOnlyEntry = true;
        } else if (cleanName) {
            hasNameOnlyEntry = true;
        }
    }

    // Q3: Fail closed cleanly whenever distinct Content Sources disagree on authority tier or mix
    // uncorrelatable ID-only / Name-only declarations so a human approver assigns the tier explicitly.
    if (distinctIds.Size > 1 || distinctNamesLower.size > 1 || (hasIdOnlyEntry && hasNameOnlyEntry && !hasBothMatchingEntry)) {
        return { ID: null, Name: null };
    }
    return { ID: firstId, Name: firstName };
}

async function resolveContentSourcesFromStage2OrThrow(
    buckets: SourceBuckets,
    readable: ReadabilitySets,
    stage2Batch: Map<string, readonly Record<string, unknown>[]>,
    targetGraphId: string | null,
    requireEnabledOverlayForDocBacking: boolean,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ContentSourceResolutionResult> {
    const chunkTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    const itemTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    const trustTiers: CanonScorerSourceTrustCeiling[] = [];

    const chunkRows = collectChunkedBatchRows<Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID'>>(stage2Batch, 'chunks');
    const chunkById = IndexByUUID(chunkRows);
    const directItemRows = collectChunkedBatchRows<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>(stage2Batch, 'directItems');

    const chunkToItem = new UUIDMap<string>();
    const extraItemIds = new UUIDSet();
    let readableDocCount = 0;

    for (const chunkId of buckets.contentChunkIds) {
        const row = chunkById.Get(chunkId);
        if (!row || !readable.chunks.Has(chunkId)) {
            chunkTrustMap.Set(chunkId, 'Untrusted External');
            trustTiers.push('Untrusted External');
            continue;
        }
        if (!requireEnabledOverlayForDocBacking) {
            readableDocCount++;
        }
        if (row.ContentItemID?.trim()) {
            const itemId = row.ContentItemID.trim();
            chunkToItem.Set(chunkId, itemId);
            if (!buckets.contentItemIds.Has(itemId)) {
                extraItemIds.Add(itemId);
            }
        } else {
            chunkTrustMap.Set(chunkId, 'Untrusted External');
            trustTiers.push('Untrusted External');
        }
    }

    const allItemRows: Array<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>> = [...directItemRows];
    if (extraItemIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEMS_ENTITY)) {
        const extraSpecs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
        pushChunkedIdSpecs(extraSpecs, 'chunkItems', CONTENT_ITEMS_ENTITY, ['ID', 'ContentSourceID'], extraItemIds);
        const extraBatch = await runBatchedViewsOrThrow(extraSpecs, readUser, provider);
        allItemRows.push(...collectChunkedBatchRows<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>(extraBatch, 'chunkItems'));
    }

    const itemById = new UUIDMap<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>();
    for (const r of allItemRows) {
        if (r.ID) {
            itemById.Set(r.ID, r);
        }
    }

    const contentSourceIds = new UUIDSet();
    for (const itemId of buckets.contentItemIds) {
        const row = itemById.Get(itemId);
        if (!row || !readable.items.Has(itemId)) {
            itemTrustMap.Set(itemId, 'Untrusted External');
            trustTiers.push('Untrusted External');
            continue;
        }
        if (!requireEnabledOverlayForDocBacking) {
            readableDocCount++;
        }
        if (row.ContentSourceID?.trim()) {
            contentSourceIds.Add(row.ContentSourceID.trim());
        } else {
            itemTrustMap.Set(itemId, 'Untrusted External');
            trustTiers.push('Untrusted External');
        }
    }
    for (const [, itemId] of chunkToItem) {
        const row = itemById.Get(itemId);
        if (row?.ContentSourceID?.trim()) {
            contentSourceIds.Add(row.ContentSourceID.trim());
        }
    }

    const csEntryById = new UUIDMap<AuthorizedContentSourceEntry>();
    if (contentSourceIds.Size > 0 && provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        const csSpecs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
        const csFields = requireEnabledOverlayForDocBacking ? ['ID', 'GraphID', 'Configuration'] : ['ID', 'Configuration'];
        pushChunkedIdSpecs(csSpecs, 'contentSources', CONTENT_SOURCES_ENTITY, csFields, contentSourceIds);
        const csBatch = await runBatchedViewsOrThrow(csSpecs, readUser, provider);
        for (const cs of collectChunkedBatchRows<Pick<MJContentSourceEntity, 'ID' | 'GraphID' | 'Configuration'>>(csBatch, 'contentSources')) {
            if (cs.ID) {
                csEntryById.Set(cs.ID, {
                    Policy: ResolveGraphOverlaySourcePolicy(
                        cs.Configuration,
                        requireEnabledOverlayForDocBacking ? targetGraphId : null,
                    ),
                    ActivationState: ResolveGraphOverlayActivationState(cs.Configuration),
                    TargetGraphIDs: requireEnabledOverlayForDocBacking
                        ? ResolveGraphOverlayTargetGraphIDs(cs.GraphID, cs.Configuration)
                        : [],
                });
            }
        }
    }

    let strictestKind: CanonSourceKind | null = null;
    let approverUserId: string | null = null;
    let approverRoleId: string | null = null;
    let legacyAuthorityTierId: string | null = null;
    let legacyAuthorityTierName: string | null = null;
    const observedTiers: Array<{ readonly ID: string | null; readonly Name: string | null }> = [];
    const normTargetGraphId = targetGraphId?.trim() || null;

    const recordPolicy = (csId: string | null | undefined): CanonScorerSourceTrustCeiling => {
        const entry = csId ? csEntryById.Get(csId) : undefined;
        if (!entry) {
            return 'Untrusted External';
        }
        if (requireEnabledOverlayForDocBacking) {
            // Q3/Q4 strictness gated to Taxonomy Import only (pipeline & ProcessDocumentation keep pre-existing D61 policy):
            // 1. Cross-graph Content Sources do not grant backing or tier in an unlisted target graph.
            // 2. Disabled, invalid, or unconfigured GraphOverlay Content Sources stay Untrusted External with 0 doc backing.
            // 3. Disagreement across multiple Content Sources clears SourceAuthorityTierID to null.
            if (
                normTargetGraphId &&
                entry.TargetGraphIDs.length > 0 &&
                !entry.TargetGraphIDs.some((gid) => UUIDsEqual(gid, normTargetGraphId))
            ) {
                return 'Untrusted External';
            }
            if (
                entry.ActivationState === 'disabled' ||
                entry.ActivationState === 'invalid' ||
                entry.ActivationState === 'unconfigured'
            ) {
                return 'Untrusted External';
            }
            readableDocCount++;
        }
        const policy = entry.Policy;
        if (
            policy.SourceKind &&
            (!strictestKind || SOURCE_KIND_STRICTNESS[policy.SourceKind] > SOURCE_KIND_STRICTNESS[strictestKind])
        ) {
            strictestKind = policy.SourceKind;
        }
        if (!approverUserId && policy.SourceApproverUserID) {
            approverUserId = policy.SourceApproverUserID;
        }
        if (!approverRoleId && policy.SourceApproverRoleID) {
            approverRoleId = policy.SourceApproverRoleID;
        }
        if (requireEnabledOverlayForDocBacking) {
            if (policy.AuthorityTierID || policy.AuthorityTier) {
                observedTiers.push({ ID: policy.AuthorityTierID, Name: policy.AuthorityTier });
            }
        } else {
            if (!legacyAuthorityTierId && policy.AuthorityTierID) {
                legacyAuthorityTierId = policy.AuthorityTierID;
            }
            if (!legacyAuthorityTierName && policy.AuthorityTier) {
                legacyAuthorityTierName = policy.AuthorityTier;
            }
        }
        return deriveContentSourceTrustTier(policy);
    };

    for (const [chunkId, itemId] of chunkToItem) {
        const tier = recordPolicy(itemById.Get(itemId)?.ContentSourceID);
        chunkTrustMap.Set(chunkId, tier);
        trustTiers.push(tier);
    }
    for (const itemId of buckets.contentItemIds) {
        if (!itemTrustMap.Has(itemId)) {
            const tier = recordPolicy(itemById.Get(itemId)?.ContentSourceID);
            itemTrustMap.Set(itemId, tier);
            trustTiers.push(tier);
        }
    }

    const resolvedTier = requireEnabledOverlayForDocBacking
        ? resolveConsistentMultiSourceAuthorityTier(observedTiers)
        : { ID: legacyAuthorityTierId, Name: legacyAuthorityTierName };

    return {
        HasReadableDocumentSource: readableDocCount > 0,
        ExplicitSourceKind: strictestKind,
        SourceApproverUserID: approverUserId,
        SourceApproverRoleID: approverRoleId,
        SourceAuthorityTierID: resolvedTier.ID,
        SourceAuthorityTierName: resolvedTier.Name,
        TrustTiers: trustTiers,
        ChunkTrustMap: chunkTrustMap,
        ItemTrustMap: itemTrustMap,
    };
}

interface DirectSourceAggregationResult {
    readonly TrustTiers: readonly CanonScorerSourceTrustCeiling[];
    readonly DistinctUserIds: UUIDSet;
    readonly HasReadableApprovedGraphSource: boolean;
    readonly NoteTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
    readonly ConceptTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
    readonly EdgeTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
    readonly EntityMetadataTrustMap: UUIDMap<CanonScorerSourceTrustCeiling>;
}

async function filterHumanAuthorUserIdsOrThrow(
    candidateIds: UUIDSet,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<UUIDSet> {
    const out = new UUIDSet();
    if (candidateIds.Size === 0) {
        return out;
    }
    // Findings 679 & 699: exclude the system user and inactive users (MJ: Users.Type is only Owner or User).
    const systemUser = await WellKnownUserSource.Instance.GetSystemUser(provider);
    const nonSystemCandidates = new UUIDSet();
    for (const uid of candidateIds) {
        if (systemUser?.ID && UUIDsEqual(uid, systemUser.ID)) {
            continue;
        }
        const probe = new UserInfo(provider, { ID: uid });
        if (WellKnownUserSource.Instance.IsSystemUser(probe)) {
            continue;
        }
        nonSystemCandidates.Add(uid);
    }
    if (nonSystemCandidates.Size === 0) {
        return out;
    }
    if (!provider.EntityByName?.(USERS_ENTITY)) {
        // Finding 699: fail closed when MJ: Users metadata is unavailable rather than counting unverified IDs.
        LogError(`CanonProposalSourceFactsResolver: '${USERS_ENTITY}' entity metadata unavailable; failing closed on distinct author count.`);
        return out;
    }
    const userSpecs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    pushChunkedIdSpecs(userSpecs, 'authorUsers', USERS_ENTITY, ['ID', 'Name', 'Email', 'Type', 'IsActive'], nonSystemCandidates);
    const userBatch = await runBatchedViewsOrThrow(userSpecs, readUser, provider);
    const userById = IndexByUUID(
        collectChunkedBatchRows<Pick<MJUserEntity, 'ID' | 'Name' | 'Email' | 'Type' | 'IsActive'>>(userBatch, 'authorUsers'),
    );
    for (const uid of nonSystemCandidates) {
        const row = userById.Get(uid);
        if (!row?.ID || row.IsActive === false) {
            continue;
        }
        const rowUser = new UserInfo(provider, { ID: row.ID, Name: row.Name, Email: row.Email, Type: row.Type, IsActive: row.IsActive });
        if (WellKnownUserSource.Instance.IsSystemUser(rowUser)) {
            continue;
        }
        out.Add(uid);
    }
    return out;
}

function aggregateDirectSourcesFromStage2(
    buckets: SourceBuckets,
    readable: ReadabilitySets,
    stage2Batch: Map<string, readonly Record<string, unknown>[]>,
    noteCreatorRows: readonly NoteCreatorChangeRow[],
    isAuthorizedDomainProposal: boolean,
    provider: IMetadataProvider,
): DirectSourceAggregationResult {
    const trustTiers: CanonScorerSourceTrustCeiling[] = [];
    const distinctUserIds = new UUIDSet();
    const noteTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    const conceptTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    const edgeTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    const entityMetadataTrustMap = new UUIDMap<CanonScorerSourceTrustCeiling>();
    let hasReadableApprovedGraphSource = false;

    // Map note ID -> Record Changes Create UserID (Finding 658: real stored creator, NEVER client-set Note.UserID)
    const creatorByNoteId = new Map<string, string>();
    for (const rc of noteCreatorRows) {
        if (rc.RecordID?.trim() && rc.UserID?.trim()) {
            const rawRecId = rc.RecordID.trim();
            const bareId = rawRecId.toLowerCase().startsWith('id|') ? rawRecId.slice(3).trim() : rawRecId;
            creatorByNoteId.set(NormalizeUUID(bareId), rc.UserID.trim());
        }
    }

    const noteById = IndexByUUID(collectChunkedBatchRows<Pick<MJAIAgentNoteEntity, 'ID' | 'IsCanonical' | 'Status'>>(stage2Batch, 'notes'));
    for (const noteId of buckets.noteIds) {
        const row = noteById.Get(noteId);
        if (!row || !readable.notes.Has(noteId)) {
            noteTrustMap.Set(noteId, 'Untrusted External');
            trustTiers.push('Untrusted External');
            continue;
        }
        const tier = deriveNoteTrustTier(row);
        noteTrustMap.Set(noteId, tier);
        trustTiers.push(tier);
        const creatorId = creatorByNoteId.get(NormalizeUUID(noteId));
        if (creatorId) {
            distinctUserIds.Add(creatorId);
        }
    }

    // Finding 657 & 658: ConversationDetail always fails closed on trust ('Untrusted External');
    // count server-verified Role='User' UserIDs only for readable details.
    const convById = IndexByUUID(collectChunkedBatchRows<Pick<MJConversationDetailEntity, 'ID' | 'Role' | 'UserID'>>(stage2Batch, 'convDetails'));
    for (const cdId of buckets.conversationDetailIds) {
        trustTiers.push('Untrusted External');
        const row = convById.Get(cdId);
        if (row && readable.convDetails.Has(cdId) && row.Role?.trim().toLowerCase() === 'user' && row.UserID?.trim()) {
            distinctUserIds.Add(row.UserID.trim());
        }
    }

    // Finding 657 & 658: AgentRun always fails closed on trust ('Untrusted External') and NEVER counts as an employee author.
    for (let i = 0; i < buckets.agentRunIds.Size; i++) {
        trustTiers.push('Untrusted External');
    }

    const conceptById = IndexByUUID(collectChunkedBatchRows<Pick<MJGraphConceptEntity, 'ID' | 'Status'>>(stage2Batch, 'concepts'));
    for (const conceptId of buckets.conceptIds) {
        const row = conceptById.Get(conceptId);
        const isReadable = Boolean(row && readable.concepts.Has(conceptId));
        const tier = isReadable ? deriveConceptTrustTier(row!.Status) : 'Untrusted External';
        if (isReadable && row!.Status === 'Approved') {
            hasReadableApprovedGraphSource = true;
        }
        conceptTrustMap.Set(conceptId, tier);
        trustTiers.push(tier);
    }

    const edgeById = IndexByUUID(collectChunkedBatchRows<Pick<MJGraphEdgeEntity, 'ID' | 'Status'>>(stage2Batch, 'edges'));
    for (const edgeId of buckets.edgeIds) {
        const row = edgeById.Get(edgeId);
        const isReadable = Boolean(row && readable.edges.Has(edgeId));
        const tier = isReadable ? deriveEdgeTrustTier(row!.Status) : 'Untrusted External';
        if (isReadable && row!.Status === 'Approved') {
            hasReadableApprovedGraphSource = true;
        }
        edgeTrustMap.Set(edgeId, tier);
        trustTiers.push(tier);
    }

    // Findings 698 & 706: MJ: Entities metadata citations NEVER earn trust on existence alone — restricted
    // strictly to schema-derived domain proposals authorized via DomainProposalWriter scope (create)
    // or the server-stamped frozen ResponseSchema marker on the linked review request (persisted).
    const entitiesById =
        buckets.entityMetadataIds.Size > 0 && provider.Entities ? IndexByUUID(provider.Entities) : null;
    for (const schemaEntityId of buckets.entityMetadataIds) {
        const matchedEntity = provider.EntityByID?.(schemaEntityId) ?? entitiesById?.Get(schemaEntityId);
        const isVerified = isAuthorizedDomainProposal && Boolean(matchedEntity);
        const tier: CanonScorerSourceTrustCeiling = isVerified ? 'Verified Active' : 'Untrusted External';
        if (isVerified) {
            hasReadableApprovedGraphSource = true;
        }
        entityMetadataTrustMap.Set(schemaEntityId, tier);
        trustTiers.push(tier);
    }

    return {
        TrustTiers: trustTiers,
        DistinctUserIds: distinctUserIds,
        HasReadableApprovedGraphSource: hasReadableApprovedGraphSource,
        NoteTrustMap: noteTrustMap,
        ConceptTrustMap: conceptTrustMap,
        EdgeTrustMap: edgeTrustMap,
        EntityMetadataTrustMap: entityMetadataTrustMap,
    };
}

function buildPendingSourceTrustMap(
    buckets: SourceBuckets,
    contentResult: ContentSourceResolutionResult,
    directResult: DirectSourceAggregationResult,
): Map<number, CanonScorerSourceTrustCeiling> {
    const out = new Map<number, CanonScorerSourceTrustCeiling>();
    for (const entry of buckets.pendingEntries) {
        let tier: CanonScorerSourceTrustCeiling = 'Untrusted External';
        if (entry.recordId) {
            if (entry.category === 'contentChunk') {
                tier = contentResult.ChunkTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            } else if (entry.category === 'contentItem') {
                tier = contentResult.ItemTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            } else if (entry.category === 'note') {
                tier = directResult.NoteTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            } else if (entry.category === 'concept') {
                tier = directResult.ConceptTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            } else if (entry.category === 'edge') {
                tier = directResult.EdgeTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            } else if (entry.category === 'entityMetadata') {
                tier = directResult.EntityMetadataTrustMap.Get(entry.recordId) ?? 'Untrusted External';
            }
        }
        out.set(entry.index, tier);
    }
    return out;
}

/**
 * Resolves all stored source facts (trust ceiling, distinct real authors, readable document backing,
 * Content Source D61 policy & authority tier) via batched system-user queries + proposer visibility
 * enforcement (Findings 634, 636, 638, 643, 652, 657, 658, 659, 670).
 */
export async function ResolveProposalSourceFactsOrThrow(
    input: ResolveProposalSourceFactsInput,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedProposalSourceFacts> {
    const entityIds = buildKnownSourceEntityIds(provider);
    const { buckets, proposerUser, persistedProposal, readFromDb } = await collectStage1RefsAndProposerOrThrow(
        input,
        entityIds,
        readUser,
        provider,
    );

    if (!readFromDb) {
        return {
            HasDocumentSource: false,
            HasVerifiedNonEmployeeSource: false,
            HasEmployeeStatementSource: buckets.hasEmployeeStatementSource,
            ExplicitSourceKind: null,
            SourceApproverUserID: null,
            SourceApproverRoleID: null,
            SourceAuthorityTierID: null,
            SourceAuthorityTierName: null,
            DerivedSourceTrustCeiling: 'Untrusted External',
            DerivedDistinctUserCount: 0,
            EvidenceSourceCount: buckets.evidenceSourceCount,
            SourcesVerifiedFromDb: false,
            PersistedSamplerStrategy: null,
            PersistedSourceTrustCeiling: null,
            IsVerifiedSourceRetractionProposal: false,
            DerivedTrustTierByPendingIndex: new Map(),
        };
    }

    const effectiveSamplerStrategy = persistedProposal?.SamplerStrategy ?? input.SamplerStrategy ?? null;
    const requireEnabledOverlayForDocBacking =
        Boolean(input.RequireStrictTaxonomyBacking) || effectiveSamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY;
    const overlayMemoFlag = requireEnabledOverlayForDocBacking ? 'reqOverlay1' : 'reqOverlay0';
    const normTargetGraph = input.TargetGraphID?.trim() ? NormalizeUUID(input.TargetGraphID.trim()) : '';
    const activeExtractionMemo = !input.ProposalID?.trim() ? GetActiveCanonExtractionReadMemo() : null;
    const providerPrefix = activeExtractionMemo ? GetExtractionMemoProviderPrefix(provider) : '';
    const isPurePendingDocSources =
        !input.ProposalID?.trim() &&
        Array.isArray(input.PendingSources) &&
        (buckets.contentChunkIds.Size > 0 || buckets.contentItemIds.Size > 0) &&
        buckets.noteIds.Size === 0 &&
        buckets.conversationDetailIds.Size === 0 &&
        buckets.agentRunIds.Size === 0 &&
        buckets.conceptIds.Size === 0 &&
        buckets.edgeIds.Size === 0 &&
        buckets.entityMetadataIds.Size === 0 &&
        !buckets.hasOpaqueOtherSource &&
        !buckets.hasEmployeeStatementSource;
    const docMemoKey =
        isPurePendingDocSources && activeExtractionMemo && proposerUser?.ID
            ? `${providerPrefix}${overlayMemoFlag}|${normTargetGraph}|${NormalizeUUID(proposerUser.ID)}|${(input.PendingSources ?? [])
                  .map((s) => `${s.Kind}:${s.EntityID ?? ''}:${s.RecordID ?? ''}`)
                  .join(',')}`
            : null;
    if (docMemoKey && activeExtractionMemo) {
        const cached = activeExtractionMemo.PendingDocSourceFactsByKey.get(docMemoKey) as ResolvedProposalSourceFacts | undefined;
        if (cached) {
            return cached;
        }
    }

    const contentMemoKey =
        activeExtractionMemo &&
        proposerUser?.ID &&
        (buckets.contentChunkIds.Size > 0 || buckets.contentItemIds.Size > 0)
            ? `${providerPrefix}${overlayMemoFlag}|${normTargetGraph}|${NormalizeUUID(proposerUser.ID)}|c:${Array.from(buckets.contentChunkIds).map(NormalizeUUID).sort().join(',')}|i:${Array.from(buckets.contentItemIds).map(NormalizeUUID).sort().join(',')}`
            : null;
    const cachedContentResult =
        contentMemoKey && activeExtractionMemo
            ? (activeExtractionMemo.ContentSourceFactsByKey.get(contentMemoKey) as ContentSourceResolutionResult | undefined)
            : undefined;

    // Finding 1256: never memoize mutable concept Status across a long extraction run so
    // TrustTierAtSnapshot always reflects current live approval/deprecation state.
    const stage2Specs = buildStage2ReadSpecs(buckets, persistedProposal, provider, {
        skipContentReads: Boolean(cachedContentResult),
    });
    const [stage2Batch, readable, noteCreatorRows] = await Promise.all([
        runBatchedViewsOrThrow(stage2Specs, readUser, provider),
        resolveProposerReadabilityAsync(buckets, proposerUser, provider),
        fetchNoteCreatorChangesOrThrow(buckets.noteIds, entityIds.notes, readUser, provider),
    ]);

    const contentResult =
        cachedContentResult ??
        (await resolveContentSourcesFromStage2OrThrow(
            buckets,
            readable,
            stage2Batch,
            input.TargetGraphID?.trim() || null,
            requireEnabledOverlayForDocBacking,
            readUser,
            provider,
        ));
    if (!cachedContentResult && contentMemoKey && activeExtractionMemo) {
        activeExtractionMemo.ContentSourceFactsByKey.set(contentMemoKey, contentResult);
    }
    const approvalReqRow = (stage2Batch.get('approvalRequest') ?? [])[0] as
        | Pick<MJAIAgentRequestEntity, 'ID' | 'RequestTypeID' | 'ResponseSchema'>
        | undefined;
    const parsedReqSchema = approvalReqRow?.ResponseSchema?.trim()
        ? SafeJSONParse<Record<string, unknown>>(approvalReqRow.ResponseSchema)
        : null;
    const hasVerifiedDomainWriterRequestMarker = Boolean(
        parsedReqSchema &&
            typeof parsedReqSchema === 'object' &&
            !Array.isArray(parsedReqSchema) &&
            parsedReqSchema['serverCreated'] === true &&
            parsedReqSchema[INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY] === true,
    );
    const domainTargetId = input.AppliedGraphConceptID?.trim() || input.AppliedGraphEdgeID?.trim() || null;
    // Findings 698 & 706: authorize entity-metadata citations strictly via the server-internal
    // DomainProposalWriter scope at create or the server-stamped frozen ResponseSchema marker on
    // the linked MJ: AI Agent Requests row at rest (preserving the human caller as proposer of record).
    const isAuthorizedDomainProposal = !input.ProposalID?.trim()
        ? IsInDomainProposalWriterScope(domainTargetId)
        : Boolean(
              persistedProposal &&
                  persistedProposal.SamplerStrategy === 'DBAutoDoc' &&
                  (persistedProposal.ProposalType === 'Create Canon Concept' ||
                      persistedProposal.ProposalType === 'Create Graph Edge') &&
                  hasVerifiedDomainWriterRequestMarker,
          );
    const directResult = aggregateDirectSourcesFromStage2(
        buckets,
        readable,
        stage2Batch,
        noteCreatorRows,
        isAuthorizedDomainProposal,
        provider,
    );
    const humanAuthors = await filterHumanAuthorUserIdsOrThrow(directResult.DistinctUserIds, readUser, provider);

    // Findings 695 & 708: match strictly on server-locked, frozen RequestTypeID (never name).
    const isVerifiedSourceRetractionProposal = Boolean(
        persistedProposal?.ProposalType === 'Deprecate Concept' &&
            approvalReqRow?.RequestTypeID &&
            UUIDsEqual(approvalReqRow.RequestTypeID, INTERNAL_SOURCE_RETRACTION_REQUEST_TYPE_ID),
    );

    const allTrustTiers: CanonScorerSourceTrustCeiling[] = [
        ...(buckets.hasOpaqueOtherSource ? (['Untrusted External'] as const) : []),
        ...contentResult.TrustTiers,
        ...directResult.TrustTiers,
    ];

    const resolved: ResolvedProposalSourceFacts = {
        HasDocumentSource: contentResult.HasReadableDocumentSource,
        HasVerifiedNonEmployeeSource:
            contentResult.HasReadableDocumentSource || directResult.HasReadableApprovedGraphSource,
        HasEmployeeStatementSource: buckets.hasEmployeeStatementSource,
        ExplicitSourceKind: contentResult.ExplicitSourceKind,
        SourceApproverUserID: contentResult.SourceApproverUserID,
        SourceApproverRoleID: contentResult.SourceApproverRoleID,
        SourceAuthorityTierID: contentResult.SourceAuthorityTierID,
        SourceAuthorityTierName: contentResult.SourceAuthorityTierName,
        DerivedSourceTrustCeiling: monotonicMinTrust(allTrustTiers),
        DerivedDistinctUserCount: humanAuthors.Size,
        EvidenceSourceCount: buckets.evidenceSourceCount,
        SourcesVerifiedFromDb: true,
        PersistedSamplerStrategy: persistedProposal?.SamplerStrategy ?? null,
        PersistedSourceTrustCeiling: persistedProposal?.SourceTrustCeiling ?? null,
        IsVerifiedSourceRetractionProposal: isVerifiedSourceRetractionProposal,
        DerivedTrustTierByPendingIndex: buildPendingSourceTrustMap(buckets, contentResult, directResult),
    };
    if (docMemoKey && activeExtractionMemo) {
        activeExtractionMemo.PendingDocSourceFactsByKey.set(docMemoKey, resolved);
    }
    return resolved;
}
