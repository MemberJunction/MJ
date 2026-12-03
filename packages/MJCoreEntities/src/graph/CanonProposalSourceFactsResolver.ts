/**
 * @fileoverview Authoritative stored-source fact resolver for Canon proposals
 * (Findings 634, 636, 638, 643, 652).
 *
 * Reads persisted source rows (Content Sources/Items/Chunks, AI Agent Notes, Conversation
 * Details/Conversations, AI Agent Runs, Graph Concepts, and Graph Edges) via batched `RunViews`
 * as the system user to derive:
 * - `DerivedSourceTrustCeiling`: monotonic minimum trust tier from actual stored rows (NEVER
 *   caller-supplied `SourceTrustCeiling` or `TrustTier`, Finding 634).
 * - `DerivedDistinctUserCount`: count of distinct real `UserID`s across stored source rows
 *   (NEVER caller-supplied `DistinctUserCount`, Finding 636).
 * - `SourceAuthorityTierID` / `SourceAuthorityTierName`: authority tier configured on stored
 *   Content Sources (NEVER caller payload `authorityTierId`, Finding 638).
 * - `ExplicitSourceKind`, `SourceApproverUserID`, `SourceApproverRoleID`, `HasDocumentSource`,
 *   `HasEmployeeStatementSource`, `EvidenceSourceCount`.
 *
 * @module @memberjunction/core-entities
 */

import {
    LogError,
    RunView,
    type IMetadataProvider,
    type RunViewParams,
    type UserInfo,
} from '@memberjunction/core';
import { EscapeSQLString, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRunEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJContentSourceEntity,
    MJConversationDetailEntity,
    MJConversationEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import type { CanonScorerSourceTrustCeiling } from './CanonProposalScorer';
import {
    ResolveGraphOverlaySourcePolicy,
    type CanonSourceKind,
} from './GraphOverlayConfig';

const CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const EDGES_ENTITY = 'MJ: Graph Edges';
const PROPOSAL_SOURCES_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY = 'MJ: Content Sources';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const CONVERSATION_DETAILS_ENTITY = 'MJ: Conversation Details';
const CONVERSATIONS_ENTITY = 'MJ: Conversations';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';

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
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly PendingSources?: readonly PendingProposalSourceRef[] | null;
}

/** Complete authoritative source-derived facts for one proposal (Findings 634, 636, 638). */
export interface ResolvedProposalSourceFacts {
    readonly HasDocumentSource: boolean;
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
}

interface SourceBuckets {
    readonly contentItemIds: UUIDSet;
    readonly contentChunkIds: UUIDSet;
    readonly noteIds: UUIDSet;
    readonly conversationDetailIds: UUIDSet;
    readonly agentRunIds: UUIDSet;
    readonly conceptIds: UUIDSet;
    readonly edgeIds: UUIDSet;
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
}

interface ProviderWithRunView extends IMetadataProvider {
    RunView?: unknown;
    RunViews?: unknown;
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
        hasEmployeeStatementSource: false,
        hasOpaqueOtherSource: false,
        evidenceSourceCount: 0,
    };
}

function classifyEntityRecordSource(
    entityId: string | null | undefined,
    recordId: string | null | undefined,
    entityIds: KnownSourceEntityIds,
    appliedConceptId: string | null,
    appliedEdgeId: string | null,
    buckets: SourceBuckets,
): void {
    const trimmedRec = recordId?.trim();
    if (!entityId?.trim() || !trimmedRec) {
        return;
    }
    if (entityIds.items && UUIDsEqual(entityId, entityIds.items)) {
        buckets.contentItemIds.Add(trimmedRec);
    } else if (entityIds.chunks && UUIDsEqual(entityId, entityIds.chunks)) {
        buckets.contentChunkIds.Add(trimmedRec);
    } else if (entityIds.notes && UUIDsEqual(entityId, entityIds.notes)) {
        buckets.noteIds.Add(trimmedRec);
        buckets.hasEmployeeStatementSource = true;
    } else if (entityIds.convDetails && UUIDsEqual(entityId, entityIds.convDetails)) {
        buckets.conversationDetailIds.Add(trimmedRec);
        buckets.hasEmployeeStatementSource = true;
    } else if (entityIds.agentRuns && UUIDsEqual(entityId, entityIds.agentRuns)) {
        buckets.agentRunIds.Add(trimmedRec);
    } else if (entityIds.concepts && UUIDsEqual(entityId, entityIds.concepts)) {
        if (!appliedConceptId || !UUIDsEqual(trimmedRec, appliedConceptId)) {
            buckets.conceptIds.Add(trimmedRec);
        }
    } else if (entityIds.edges && UUIDsEqual(entityId, entityIds.edges)) {
        if (!appliedEdgeId || !UUIDsEqual(trimmedRec, appliedEdgeId)) {
            buckets.edgeIds.Add(trimmedRec);
        }
    } else {
        buckets.hasOpaqueOtherSource = true;
    }
}

function classifyPendingSource(
    src: PendingProposalSourceRef,
    entityIds: KnownSourceEntityIds,
    appliedConceptId: string | null,
    appliedEdgeId: string | null,
    buckets: SourceBuckets,
): void {
    switch (src.Kind) {
        case 'Note':
            buckets.hasEmployeeStatementSource = true;
            if (src.NoteID?.trim()) {
                buckets.noteIds.Add(src.NoteID.trim());
            }
            break;
        case 'ConversationDetail':
            buckets.hasEmployeeStatementSource = true;
            if (src.ConversationDetailID?.trim()) {
                buckets.conversationDetailIds.Add(src.ConversationDetailID.trim());
            }
            break;
        case 'AgentRun':
            if (src.AgentRunID?.trim()) {
                buckets.agentRunIds.Add(src.AgentRunID.trim());
            }
            break;
        case 'GraphConcept':
            if (src.GraphConceptID?.trim() && (!appliedConceptId || !UUIDsEqual(src.GraphConceptID.trim(), appliedConceptId))) {
                buckets.conceptIds.Add(src.GraphConceptID.trim());
            }
            break;
        case 'GraphEdge':
            if (src.GraphEdgeID?.trim() && (!appliedEdgeId || !UUIDsEqual(src.GraphEdgeID.trim(), appliedEdgeId))) {
                buckets.edgeIds.Add(src.GraphEdgeID.trim());
            }
            break;
        case 'Record':
            classifyEntityRecordSource(src.EntityID, src.RecordID, entityIds, appliedConceptId, appliedEdgeId, buckets);
            break;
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

function formatSqlInList(ids: UUIDSet): string {
    return Array.from(ids)
        .map((id) => `'${EscapeSQLString(id)}'`)
        .join(', ');
}

function deriveContentSourceTrustTier(policy: ReturnType<typeof ResolveGraphOverlaySourcePolicy>): CanonScorerSourceTrustCeiling {
    if (policy.SourceTrustTier) {
        return policy.SourceTrustTier;
    }
    if (!policy.Enabled) {
        return 'Untrusted External';
    }
    if (policy.SourceKind === 'OrganizingPolicy') {
        return 'Approved Canon';
    }
    if (policy.SourceKind === 'EmployeeStatement') {
        return 'Provisional User';
    }
    return 'Verified Active';
}

function deriveConceptTrustTier(status: MJGraphConceptEntity['Status'] | undefined): CanonScorerSourceTrustCeiling {
    if (status === 'Approved') {
        return 'Approved Canon';
    }
    if (status === 'Provisional') {
        return 'Verified Active';
    }
    if (status === 'Proposed' || status === 'Draft') {
        return 'Provisional User';
    }
    return 'Untrusted External';
}

function deriveEdgeTrustTier(status: MJGraphEdgeEntity['Status'] | undefined): CanonScorerSourceTrustCeiling {
    if (status === 'Approved') {
        return 'Approved Canon';
    }
    if (status === 'Provisional') {
        return 'Verified Active';
    }
    if (status === 'Proposed') {
        return 'Provisional User';
    }
    return 'Untrusted External';
}

function deriveNoteTrustTier(note: Pick<MJAIAgentNoteEntity, 'IsCanonical' | 'Status'>): CanonScorerSourceTrustCeiling {
    if (note.IsCanonical === true && note.Status === 'Active') {
        return 'Approved Canon';
    }
    if (note.Status === 'Active') {
        return 'Verified Active';
    }
    if (note.Status === 'Provisional') {
        return 'Provisional User';
    }
    return 'Untrusted External';
}

async function collectInitialSourceReferencesOrThrow(
    input: ResolveProposalSourceFactsInput,
    entityIds: KnownSourceEntityIds,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly buckets: SourceBuckets; readonly readFromDb: boolean }> {
    const buckets = createEmptySourceBuckets();
    const appliedConceptId = input.AppliedGraphConceptID?.trim() || null;
    const appliedEdgeId = input.AppliedGraphEdgeID?.trim() || null;

    if (input.PendingSources) {
        buckets.evidenceSourceCount = input.PendingSources.length;
        for (const src of input.PendingSources) {
            classifyPendingSource(src, entityIds, appliedConceptId, appliedEdgeId, buckets);
        }
    }

    if (!canRunView(provider)) {
        return { buckets, readFromDb: false };
    }

    const specs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    if (!input.PendingSources && input.ProposalID?.trim() && provider.EntityByName?.(PROPOSAL_SOURCES_ENTITY)) {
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
                ExtraFilter: `[ProposalID] = '${EscapeSQLString(input.ProposalID.trim())}'`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (appliedConceptId && provider.EntityByName?.(EDGES_ENTITY)) {
        specs.push({
            key: 'sourcedFromEdges',
            params: {
                EntityName: EDGES_ENTITY,
                Fields: ['TargetEntityID', 'TargetRecordID'],
                ExtraFilter:
                    `[SourceRecordID] = '${EscapeSQLString(appliedConceptId)}' ` +
                    `AND [EdgeType] = 'SourcedFrom' ` +
                    `AND [Status] IN ('Approved', 'Provisional', 'Proposed')`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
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

    const sfRows = (batch.get('sourcedFromEdges') ?? []) as Array<Pick<MJGraphEdgeEntity, 'TargetEntityID' | 'TargetRecordID'>>;
    for (const row of sfRows) {
        classifyEntityRecordSource(row.TargetEntityID, row.TargetRecordID, entityIds, appliedConceptId, appliedEdgeId, buckets);
    }

    return { buckets, readFromDb: true };
}

interface ContentSourcePolicySummary {
    readonly ExplicitSourceKind: CanonSourceKind | null;
    readonly SourceApproverUserID: string | null;
    readonly SourceApproverRoleID: string | null;
    readonly SourceAuthorityTierID: string | null;
    readonly SourceAuthorityTierName: string | null;
    readonly TrustTiers: readonly CanonScorerSourceTrustCeiling[];
}

async function resolveContentSourcesOrThrow(
    contentItemIds: UUIDSet,
    contentChunkIds: UUIDSet,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ContentSourcePolicySummary> {
    const resolvedItemIds = new UUIDSet();
    for (const id of contentItemIds) {
        resolvedItemIds.Add(id);
    }
    const trustTiers: CanonScorerSourceTrustCeiling[] = [];
    if (contentChunkIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY)) {
        const chunkBatch = await runBatchedViewsOrThrow(
            [
                {
                    key: 'chunks',
                    params: {
                        EntityName: CONTENT_ITEM_CHUNKS_ENTITY,
                        Fields: ['ID', 'ContentItemID'],
                        ExtraFilter: `[ID] IN (${formatSqlInList(contentChunkIds)})`,
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                },
            ],
            readUser,
            provider,
        );
        const rows = (chunkBatch.get('chunks') ?? []) as Array<Pick<MJContentItemChunkEntity, 'ID' | 'ContentItemID'>>;
        if (rows.length < contentChunkIds.Size) {
            trustTiers.push('Untrusted External');
        }
        for (const row of rows) {
            if (row.ContentItemID?.trim()) {
                resolvedItemIds.Add(row.ContentItemID.trim());
            }
        }
    }

    const contentSourceIds = new UUIDSet();
    if (resolvedItemIds.Size > 0 && provider.EntityByName?.(CONTENT_ITEMS_ENTITY)) {
        const itemBatch = await runBatchedViewsOrThrow(
            [
                {
                    key: 'items',
                    params: {
                        EntityName: CONTENT_ITEMS_ENTITY,
                        Fields: ['ID', 'ContentSourceID'],
                        ExtraFilter: `[ID] IN (${formatSqlInList(resolvedItemIds)})`,
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                },
            ],
            readUser,
            provider,
        );
        const rows = (itemBatch.get('items') ?? []) as Array<Pick<MJContentItemEntity, 'ID' | 'ContentSourceID'>>;
        if (rows.length < resolvedItemIds.Size) {
            trustTiers.push('Untrusted External');
        }
        for (const row of rows) {
            if (row.ContentSourceID?.trim()) {
                contentSourceIds.Add(row.ContentSourceID.trim());
            }
        }
    }

    let strictestKind: CanonSourceKind | null = null;
    let approverUserId: string | null = null;
    let approverRoleId: string | null = null;
    let authorityTierId: string | null = null;
    let authorityTierName: string | null = null;

    if (contentSourceIds.Size > 0 && provider.EntityByName?.(CONTENT_SOURCES_ENTITY)) {
        const csBatch = await runBatchedViewsOrThrow(
            [
                {
                    key: 'contentSources',
                    params: {
                        EntityName: CONTENT_SOURCES_ENTITY,
                        Fields: ['ID', 'Configuration'],
                        ExtraFilter: `[ID] IN (${formatSqlInList(contentSourceIds)})`,
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                },
            ],
            readUser,
            provider,
        );
        const rows = (csBatch.get('contentSources') ?? []) as Array<Pick<MJContentSourceEntity, 'ID' | 'Configuration'>>;
        if (rows.length < contentSourceIds.Size) {
            trustTiers.push('Untrusted External');
        }
        for (const cs of rows) {
            const policy = ResolveGraphOverlaySourcePolicy(cs.Configuration);
            trustTiers.push(deriveContentSourceTrustTier(policy));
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
            if (!authorityTierId && policy.AuthorityTierID) {
                authorityTierId = policy.AuthorityTierID;
            }
            if (!authorityTierName && policy.AuthorityTier) {
                authorityTierName = policy.AuthorityTier;
            }
        }
    }

    return {
        ExplicitSourceKind: strictestKind,
        SourceApproverUserID: approverUserId,
        SourceApproverRoleID: approverRoleId,
        SourceAuthorityTierID: authorityTierId,
        SourceAuthorityTierName: authorityTierName,
        TrustTiers: trustTiers,
    };
}

function buildDirectSourceReadSpecs(
    buckets: SourceBuckets,
    provider: IMetadataProvider,
): Array<{ readonly key: string; readonly params: RunViewParams }> {
    const specs: Array<{ readonly key: string; readonly params: RunViewParams }> = [];
    if (buckets.noteIds.Size > 0 && provider.EntityByName?.(AGENT_NOTES_ENTITY)) {
        specs.push({
            key: 'notes',
            params: {
                EntityName: AGENT_NOTES_ENTITY,
                Fields: ['ID', 'IsCanonical', 'Status', 'UserID'],
                ExtraFilter: `[ID] IN (${formatSqlInList(buckets.noteIds)})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (buckets.conversationDetailIds.Size > 0 && provider.EntityByName?.(CONVERSATION_DETAILS_ENTITY)) {
        specs.push({
            key: 'convDetails',
            params: {
                EntityName: CONVERSATION_DETAILS_ENTITY,
                Fields: ['ID', 'ConversationID', 'UserID'],
                ExtraFilter: `[ID] IN (${formatSqlInList(buckets.conversationDetailIds)})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (buckets.agentRunIds.Size > 0 && provider.EntityByName?.(AGENT_RUNS_ENTITY)) {
        specs.push({
            key: 'agentRuns',
            params: {
                EntityName: AGENT_RUNS_ENTITY,
                Fields: ['ID', 'Status', 'UserID'],
                ExtraFilter: `[ID] IN (${formatSqlInList(buckets.agentRunIds)})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (buckets.conceptIds.Size > 0 && provider.EntityByName?.(CONCEPTS_ENTITY)) {
        specs.push({
            key: 'concepts',
            params: {
                EntityName: CONCEPTS_ENTITY,
                Fields: ['ID', 'Status'],
                ExtraFilter: `[ID] IN (${formatSqlInList(buckets.conceptIds)})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    if (buckets.edgeIds.Size > 0 && provider.EntityByName?.(EDGES_ENTITY)) {
        specs.push({
            key: 'edges',
            params: {
                EntityName: EDGES_ENTITY,
                Fields: ['ID', 'Status'],
                ExtraFilter: `[ID] IN (${formatSqlInList(buckets.edgeIds)})`,
                IgnoreMaxRows: true,
                ResultType: 'simple',
                BypassCache: true,
            },
        });
    }
    return specs;
}

async function aggregateDirectSourceRowsOrThrow(
    buckets: SourceBuckets,
    directBatch: Map<string, readonly Record<string, unknown>[]>,
    trustTiers: CanonScorerSourceTrustCeiling[],
    distinctUserIds: UUIDSet,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const noteRows = (directBatch.get('notes') ?? []) as Array<Pick<MJAIAgentNoteEntity, 'ID' | 'IsCanonical' | 'Status' | 'UserID'>>;
    if (buckets.noteIds.Size > 0 && noteRows.length < buckets.noteIds.Size) {
        trustTiers.push('Untrusted External');
    }
    for (const row of noteRows) {
        trustTiers.push(deriveNoteTrustTier(row));
        if (row.UserID?.trim()) {
            distinctUserIds.Add(row.UserID.trim());
        }
    }

    const convDetailRows = (directBatch.get('convDetails') ?? []) as Array<
        Pick<MJConversationDetailEntity, 'ID' | 'ConversationID' | 'UserID'>
    >;
    if (buckets.conversationDetailIds.Size > 0 && convDetailRows.length < buckets.conversationDetailIds.Size) {
        trustTiers.push('Untrusted External');
    }
    const missingConvIds = new UUIDSet();
    for (const row of convDetailRows) {
        trustTiers.push('Provisional User');
        if (row.UserID?.trim()) {
            distinctUserIds.Add(row.UserID.trim());
        } else if (row.ConversationID?.trim()) {
            missingConvIds.Add(row.ConversationID.trim());
        }
    }
    if (missingConvIds.Size > 0 && provider.EntityByName?.(CONVERSATIONS_ENTITY)) {
        const convBatch = await runBatchedViewsOrThrow(
            [
                {
                    key: 'conversations',
                    params: {
                        EntityName: CONVERSATIONS_ENTITY,
                        Fields: ['ID', 'UserID'],
                        ExtraFilter: `[ID] IN (${formatSqlInList(missingConvIds)})`,
                        IgnoreMaxRows: true,
                        ResultType: 'simple',
                        BypassCache: true,
                    },
                },
            ],
            readUser,
            provider,
        );
        for (const row of (convBatch.get('conversations') ?? []) as Array<Pick<MJConversationEntity, 'ID' | 'UserID'>>) {
            if (row.UserID?.trim()) {
                distinctUserIds.Add(row.UserID.trim());
            }
        }
    }

    const runRows = (directBatch.get('agentRuns') ?? []) as Array<Pick<MJAIAgentRunEntity, 'ID' | 'Status' | 'UserID'>>;
    if (buckets.agentRunIds.Size > 0 && runRows.length < buckets.agentRunIds.Size) {
        trustTiers.push('Untrusted External');
    }
    for (const row of runRows) {
        trustTiers.push(row.Status === 'Completed' ? 'Verified Active' : 'Provisional User');
        if (row.UserID?.trim()) {
            distinctUserIds.Add(row.UserID.trim());
        }
    }

    const conceptRows = (directBatch.get('concepts') ?? []) as Array<Pick<MJGraphConceptEntity, 'ID' | 'Status'>>;
    if (buckets.conceptIds.Size > 0 && conceptRows.length < buckets.conceptIds.Size) {
        trustTiers.push('Untrusted External');
    }
    for (const row of conceptRows) {
        trustTiers.push(deriveConceptTrustTier(row.Status));
    }

    const edgeRows = (directBatch.get('edges') ?? []) as Array<Pick<MJGraphEdgeEntity, 'ID' | 'Status'>>;
    if (buckets.edgeIds.Size > 0 && edgeRows.length < buckets.edgeIds.Size) {
        trustTiers.push('Untrusted External');
    }
    for (const row of edgeRows) {
        trustTiers.push(deriveEdgeTrustTier(row.Status));
    }
}

/**
 * Resolves all stored source facts (trust ceiling, distinct real users, document backing,
 * Content Source D61 policy & authority tier) via batched system-user queries (Findings 634,
 * 636, 638, 643, 652).
 */
export async function ResolveProposalSourceFactsOrThrow(
    input: ResolveProposalSourceFactsInput,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedProposalSourceFacts> {
    const entityIds = buildKnownSourceEntityIds(provider);
    const { buckets, readFromDb } = await collectInitialSourceReferencesOrThrow(input, entityIds, readUser, provider);
    const hasDocumentSource = buckets.contentItemIds.Size > 0 || buckets.contentChunkIds.Size > 0;

    if (!readFromDb) {
        return {
            HasDocumentSource: hasDocumentSource,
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
        };
    }

    const trustTiers: CanonScorerSourceTrustCeiling[] = [];
    const distinctUserIds = new UUIDSet();
    if (buckets.hasOpaqueOtherSource) {
        trustTiers.push('Untrusted External');
    }

    const specs = buildDirectSourceReadSpecs(buckets, provider);
    const [directBatch, contentPolicy] = await Promise.all([
        runBatchedViewsOrThrow(specs, readUser, provider),
        hasDocumentSource
            ? resolveContentSourcesOrThrow(buckets.contentItemIds, buckets.contentChunkIds, readUser, provider)
            : Promise.resolve<ContentSourcePolicySummary>({
                  ExplicitSourceKind: null,
                  SourceApproverUserID: null,
                  SourceApproverRoleID: null,
                  SourceAuthorityTierID: null,
                  SourceAuthorityTierName: null,
                  TrustTiers: [],
              }),
    ]);

    trustTiers.push(...contentPolicy.TrustTiers);
    await aggregateDirectSourceRowsOrThrow(buckets, directBatch, trustTiers, distinctUserIds, readUser, provider);

    return {
        HasDocumentSource: hasDocumentSource,
        HasEmployeeStatementSource: buckets.hasEmployeeStatementSource,
        ExplicitSourceKind: contentPolicy.ExplicitSourceKind,
        SourceApproverUserID: contentPolicy.SourceApproverUserID,
        SourceApproverRoleID: contentPolicy.SourceApproverRoleID,
        SourceAuthorityTierID: contentPolicy.SourceAuthorityTierID,
        SourceAuthorityTierName: contentPolicy.SourceAuthorityTierName,
        DerivedSourceTrustCeiling: monotonicMinTrust(trustTiers),
        DerivedDistinctUserCount: distinctUserIds.Size,
        EvidenceSourceCount: buckets.evidenceSourceCount,
        SourcesVerifiedFromDb: true,
    };
}
