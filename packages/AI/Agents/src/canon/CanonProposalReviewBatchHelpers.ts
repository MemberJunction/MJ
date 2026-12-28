/**
 * @fileoverview Settings-backed cap loaders and evidence/dependent hydration helpers for
 * `CanonProposalReviewBatchRunner` and `CanonProposalAIReviewer` (Findings 731, 732, 733, 747 & 750).
 *
 * @module @memberjunction/ai-agents
 */

import crypto from 'node:crypto';
import {
    CompositeKey,
    LogError,
    LogWarning,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type IMetadataProvider,
    type UserInfo,
} from '@memberjunction/core';
import { AssertCanonOperationNotAborted, CanonGovernanceError } from './CanonGovernanceError';
import {
    BuildBlindReviewHoldoutJSON,
    GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
    InsertBlindReviewInTx,
    LockAndReadProposalRowInTx,
    ProcessExpiredProvisionalNoteProposals,
    ProcessExpiredProvisionalProposals,
    PROPOSAL_BLIND_REVIEW_ENTITY,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
    ReadCanonFleetHistoryCapPerGraph,
    ReadKnowledgeHubSettingsWithSystemAuthority,
    RedactUnsettledBlindReviewBrief,
    RunWithInMemoryProposalLock,
    type ExpiredProvisionalProcessingResult,
    type MJAIAgentLearningCycleProposalEntity,
    type MJAIAgentLearningCycleProposalSourceEntity,
    type MJGraphConceptEntity,
    type MJGraphEdgeEntity,
} from '@memberjunction/core-entities';
import { EscapeSQLString, IndexByUUID, SafeJSONParse, UUIDMap, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import {
    AssertProposalReviewClaimTokenMatches,
    AcquireCanonProposalReviewClaim,
    CountAuthoritativePendingReviewProposals,
    CountExcludedUnreviewedProposals,
    IsProposalActivelyClaimedForReview,
    ParseActiveProposalReviewClaim,
    PROPOSAL_REVIEW_CLAIM_PREFIX,
    ReadCanonReviewRotationCursor,
    ReleaseCanonProposalReviewClaim,
    SaveCanonReviewRotationCursor,
    type CanonProposalReviewClaimHandle,
    type CanonReviewKeysetCursor,
} from './CanonProposalReviewClaims';
export {
    AcquireCanonProposalReviewClaim,
    AssertProposalReviewClaimTokenMatches,
    CountAuthoritativePendingReviewProposals,
    CountExcludedUnreviewedProposals,
    IsProposalActivelyClaimedForReview,
    ParseActiveProposalReviewClaim,
    PROPOSAL_REVIEW_CLAIM_PREFIX,
    ReadCanonReviewRotationCursor,
    ReleaseCanonProposalReviewClaim,
    SaveCanonReviewRotationCursor,
    type CanonProposalReviewClaimHandle,
    type CanonReviewKeysetCursor,
};
import {
    ApplyAutomaticProposalPromotion,
    type AutomaticProposalPromotionResult,
} from '@memberjunction/core-entities';

/** Auto-promotes non-blind approved graph proposals after AI review stamping (Slice 5.3 / Finding 753). */
export async function TryAutoPromoteAfterAIReview(params: {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly Brief: CanonReviewBrief;
    readonly Decision: CanonAIReviewerDecisionValue;
    readonly SaveProposal?: boolean;
    readonly AutoPromoteAfterReview?: boolean;
    readonly ReviewedAt?: Date;
    readonly ContextUser: UserInfo;
    readonly Provider?: IMetadataProvider;
}): Promise<AutomaticProposalPromotionResult | null> {
    if (params.Brief.IsRecommendationHidden || params.SaveProposal === false || params.AutoPromoteAfterReview !== true) {
        return null;
    }
    const providerForAuto = params.Provider;
    const providerSupportsEntityTx =
        providerForAuto != null &&
        'SupportsEntityTransactions' in providerForAuto &&
        (providerForAuto as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in providerForAuto;
    if (
        params.Decision !== 'Approve' ||
        params.Proposal.Status !== 'Awaiting Approval' ||
        (!params.Proposal.AppliedGraphConceptID && !params.Proposal.AppliedGraphEdgeID) ||
        !providerSupportsEntityTx ||
        !providerForAuto
    ) {
        return null;
    }
    return ApplyAutomaticProposalPromotion(
        { Proposal: params.Proposal, Now: params.ReviewedAt },
        params.ContextUser,
        providerForAuto,
    );
}
import {
    type CanonAIReviewerDecisionValue,
    type CanonReviewBrief,
    type CanonReviewBriefDependent,
    type CanonReviewBriefEvidenceHighlight,
    type CanonReviewBriefEvidenceLink,
} from './CanonReviewBriefBuilder';
import { HydrateCanonProposalEvidenceExcerpts, type CanonEvidenceFocus } from './CanonProposalEvidenceHydrator';

const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const CONTENT_ITEM_CHUNKS_ENTITY = 'MJ: Content Item Chunks';
const CONTENT_ITEMS_ENTITY = 'MJ: Content Items';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const SQL_IN_CHUNK_SIZE = 100; // Bounds SQL IN clause width for dependent concept hydration

/** Named Knowledge Hub setting keys controlling AI Review batch caps (Findings 731, 733 & 833). */
export const CANON_AI_REVIEW_BATCH_SETTING_KEYS = {
    DefaultBatchSize: 'canon.aiReview.defaultBatchSize',
    MaxBatchSize: 'canon.aiReview.maxBatchSize',
    MaxEvidenceLinks: 'canon.aiReview.maxEvidenceLinks',
    MaxDependents: 'canon.aiReview.maxDependents',
    MaxReviewAttempts: 'canon.aiReview.maxReviewAttempts',
    MaxAutonomyHistoryRows: 'canon.aiReview.maxAutonomyHistoryRows',
    MaxExpiryPagesPerGraph: 'canon.provisional.maxExpiryPagesPerGraph',
} as const;

const DEFAULT_BATCH_SIZE = 20; // Default proposals per run; overridable via canon.aiReview.defaultBatchSize
const DEFAULT_MAX_BATCH_SIZE = 100; // Default batch ceiling; overridable via canon.aiReview.maxBatchSize
const DEFAULT_MAX_EVIDENCE_LINKS = 50; // Default evidence cap; overridable via canon.aiReview.maxEvidenceLinks
const DEFAULT_MAX_DEPENDENTS = 25; // Default dependents cap; overridable via canon.aiReview.maxDependents
const DEFAULT_MAX_REVIEW_ATTEMPTS = 3; // Default retry ceiling before marking ReviewState=Failed
const DEFAULT_MAX_EXPIRY_PAGES_PER_GRAPH = 100; // Default D28 provisional expiry page cap (Findings 833 & 945, matches metadata seed)

/** Resolved operational caps applied to a batch invocation (Findings 733 & 833). */
export interface CanonProposalReviewBatchCaps {
    readonly DefaultBatchSize: number;
    readonly MaxBatchSize: number;
    readonly EffectiveBatchSize: number;
    readonly MaxEvidenceLinks: number;
    readonly MaxDependents: number;
    readonly MaxReviewAttempts: number;
    readonly MaxAutonomyHistoryRows: number;
    readonly MaxExpiryPagesPerGraph: number;
}

/**
 * Shared Knowledge Hub numeric setting reader under server system-user authority with logged
 * fallback (Findings 595, 733, 750, 981 & 1054).
 */
export async function ReadCanonKnowledgeHubNumericSetting(
    settingKey: string,
    defaultValue: number,
    minValue: number,
    maxValue: number,
    isInteger: boolean,
    contextUser: UserInfo,
    provider?: IMetadataProvider,
): Promise<number> {
    const resolvedProvider = provider ?? contextUser?.OwningProvider;
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [settingKey],
        contextUser,
        resolvedProvider,
        `CanonProposalAIReviewer(${settingKey})`,
    );
    const raw = map.get(settingKey);
    if (raw === undefined) {
        return defaultValue;
    }
    const parsed = Number(raw);
    if (Number.isFinite(parsed) && parsed >= minValue && parsed <= maxValue) {
        return isInteger ? Math.floor(parsed) : parsed;
    }
    LogError(
        `CanonProposalAIReviewer: ignoring out-of-range '${settingKey}' value '${raw}' (must be in [${minValue}, ${maxValue}]); using default ${defaultValue}.`,
    );
    return defaultValue;
}

/**
 * Reads all AI-review batch caps from `MJ: Application Settings` (`Knowledge Hub`) under server
 * system-user authority, delegating `MaxAutonomyHistoryRows` to the single canonical
 * {@link ReadCanonFleetHistoryCapPerGraph} so Fleet View and the batch runner never disagree
 * (Findings 731, 733, 981 & 1054).
 */
export async function ReadCanonReviewBatchCaps(
    requestedMaxProposals: number | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonProposalReviewBatchCaps> {
    const batchSettingKeys = [
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.DefaultBatchSize,
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxBatchSize,
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxEvidenceLinks,
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxDependents,
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxReviewAttempts,
        CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxExpiryPagesPerGraph,
    ];
    const [settingsMap, maxAutonomyHistory] = await Promise.all([
        ReadKnowledgeHubSettingsWithSystemAuthority(
            batchSettingKeys,
            contextUser,
            provider,
            'ReadCanonReviewBatchCaps',
        ),
        ReadCanonFleetHistoryCapPerGraph(contextUser, provider),
    ]);

    const readPositiveInt = (key: string, min: number, fallback: number): number => {
        const raw = settingsMap.get(key);
        if (raw === undefined) return fallback;
        const n = Number(raw);
        if (Number.isFinite(n) && n >= min) return Math.floor(n);
        LogWarning(`RunCanonProposalReviewBatch: ignoring invalid setting '${key}'='${raw}' (expected >= ${min}); using ${fallback}.`);
        return fallback;
    };

    const defaultBatch = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.DefaultBatchSize, 1, DEFAULT_BATCH_SIZE);
    const maxBatch = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxBatchSize, 1, DEFAULT_MAX_BATCH_SIZE);
    const maxEvidence = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxEvidenceLinks, 1, DEFAULT_MAX_EVIDENCE_LINKS);
    const maxDependents = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxDependents, 1, DEFAULT_MAX_DEPENDENTS);
    const maxAttempts = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxReviewAttempts, 1, DEFAULT_MAX_REVIEW_ATTEMPTS);
    const maxExpiryPages = readPositiveInt(CANON_AI_REVIEW_BATCH_SETTING_KEYS.MaxExpiryPagesPerGraph, 1, DEFAULT_MAX_EXPIRY_PAGES_PER_GRAPH);

    const effectiveBatchSize = Math.max(1, Math.min(maxBatch, Math.floor(requestedMaxProposals ?? defaultBatch)));
    return {
        DefaultBatchSize: defaultBatch,
        MaxBatchSize: maxBatch,
        EffectiveBatchSize: effectiveBatchSize,
        MaxEvidenceLinks: maxEvidence,
        MaxDependents: maxDependents,
        MaxReviewAttempts: maxAttempts,
        MaxAutonomyHistoryRows: maxAutonomyHistory,
        MaxExpiryPagesPerGraph: maxExpiryPages,
    };
}

/**
 * Loads bounded evidence links with deterministic ordering and graph-scoped excerpt hydration;
 * throws on read error (Findings 732, 733, 747, 758 & 759).
 */
export async function LoadProposalEvidenceLinksForReview(
    proposalId: string,
    maxEvidenceLinks: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: {
        readonly TargetGraphID?: string | null;
        readonly ProposerUserID?: string | null;
        /** The proposal's own edge/concept, so located extraction evidence can be highlighted in its chunks. */
        readonly Focus?: CanonEvidenceFocus;
    },
): Promise<{
    readonly Links: CanonReviewBriefEvidenceLink[];
    readonly Truncated: boolean;
    readonly TotalCount: number;
    readonly ExcerptsWithheld: boolean;
    readonly ExcerptsWithheldReason: string | null;
}> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'SourceEntityID'
            | 'SourceRecordID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'TrustTierAtSnapshot'
            | 'Role'
        >
    >(
        {
            EntityName: PROPOSAL_SOURCE_ENTITY,
            Fields: [
                'SourceEntityID',
                'SourceRecordID',
                'SourceGraphConceptID',
                'SourceGraphEdgeID',
                'SourceNoteID',
                'SourceAgentRunID',
                'SourceConversationDetailID',
                'TrustTierAtSnapshot',
                'Role',
            ],
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposalId)}'`,
            OrderBy: 'ID ASC',
            MaxRows: maxEvidenceLinks + 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`Failed loading proposal evidence links for '${proposalId}': ${res.ErrorMessage ?? 'unknown error'}`);
    }
    const rawRows = res.Results ?? [];
    const truncated = rawRows.length > maxEvidenceLinks || (typeof res.TotalRowCount === 'number' && res.TotalRowCount > maxEvidenceLinks);
    const totalCount = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rawRows.length ? res.TotalRowCount : rawRows.length;
    const rows = rawRows.slice(0, maxEvidenceLinks);
    const entitiesById = IndexByUUID(provider.Entities ?? []);
    const targetGraphId = options?.TargetGraphID?.trim() ?? '';
    const excerpts = targetGraphId
        ? await HydrateCanonProposalEvidenceExcerpts(rows, entitiesById, targetGraphId, options?.ProposerUserID, contextUser, provider, options?.Focus)
        : {
              ChunkExcerpts: new UUIDMap<string>(),
              ItemExcerpts: new UUIDMap<string>(),
              ConceptExcerpts: new UUIDMap<string>(),
              EdgeExcerpts: new UUIDMap<string>(),
              NoteExcerpts: new UUIDMap<string>(),
              ChunkHighlights: new UUIDMap<CanonReviewBriefEvidenceHighlight>(),
              ExcerptsWithheld: rows.length > 0,
              ExcerptsWithheldReason: rows.length > 0 ? 'Target graph ID was not supplied; excerpts withheld.' : null,
          };

    const links = rows.map((s): CanonReviewBriefEvidenceLink => {
        if (s.SourceEntityID && s.SourceRecordID) {
            const entName = entitiesById.Get(s.SourceEntityID)?.Name ?? s.SourceEntityID;
            const excerpt =
                entName === CONTENT_ITEM_CHUNKS_ENTITY
                    ? (excerpts.ChunkExcerpts.Get(s.SourceRecordID) ?? null)
                    : entName === CONTENT_ITEMS_ENTITY
                      ? (excerpts.ItemExcerpts.Get(s.SourceRecordID) ?? null)
                      : null;
            const highlight = entName === CONTENT_ITEM_CHUNKS_ENTITY ? excerpts.ChunkHighlights.Get(s.SourceRecordID) : undefined;
            return {
                SourceEntityName: entName,
                SourceRecordID: s.SourceRecordID,
                Label: `${entName} (${s.Role})`,
                AuthorityTier: s.TrustTierAtSnapshot,
                Excerpt: excerpt,
                ...(highlight ? { Highlight: highlight } : {}),
            };
        }
        if (s.SourceGraphConceptID) {
            return { SourceEntityName: GRAPH_CONCEPTS_ENTITY, SourceRecordID: s.SourceGraphConceptID, Label: `Graph Concept (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.ConceptExcerpts.Get(s.SourceGraphConceptID) ?? null };
        }
        if (s.SourceGraphEdgeID) {
            return { SourceEntityName: GRAPH_EDGES_ENTITY, SourceRecordID: s.SourceGraphEdgeID, Label: `Graph Edge (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.EdgeExcerpts.Get(s.SourceGraphEdgeID) ?? null };
        }
        if (s.SourceNoteID) {
            return { SourceEntityName: AGENT_NOTES_ENTITY, SourceRecordID: s.SourceNoteID, Label: `Agent Note (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: excerpts.NoteExcerpts.Get(s.SourceNoteID) ?? null };
        }
        if (s.SourceAgentRunID) {
            return { SourceEntityName: 'MJ: AI Agent Runs', SourceRecordID: s.SourceAgentRunID, Label: `Agent Run (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
        }
        return { SourceEntityName: 'MJ: Conversation Details', SourceRecordID: s.SourceConversationDetailID ?? '', Label: `Conversation Detail (${s.Role})`, AuthorityTier: s.TrustTierAtSnapshot, Excerpt: null };
    });

    return {
        Links: links,
        Truncated: truncated,
        TotalCount: totalCount,
        ExcerptsWithheld: excerpts.ExcerptsWithheld,
        ExcerptsWithheldReason: excerpts.ExcerptsWithheldReason,
    };
}

/** Loads bounded downstream dependents scoped strictly to the proposal's graph; throws on read error (Findings 732, 733, 747 & 780). */
export async function LoadProposalDependentsForReview(
    proposal: MJAIAgentLearningCycleProposalEntity,
    maxDependents: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    targetGraphId?: string | null,
): Promise<{ readonly Dependents: CanonReviewBriefDependent[]; readonly Truncated: boolean; readonly TotalCount: number }> {
    const effectiveGraphId = (targetGraphId ?? proposal.PrimaryScopeRecordID ?? '').trim();
    if (!effectiveGraphId) {
        return { Dependents: [], Truncated: false, TotalCount: 0 };
    }
    const escapedGraphId = EscapeSQLString(effectiveGraphId);
    const rv = RunView.FromMetadataProvider(provider);
    const targetConceptId = proposal.AppliedGraphConceptID?.trim();
    if (targetConceptId) {
        const escaped = EscapeSQLString(targetConceptId);
        const res = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'EdgeType' | 'SourceRecordID' | 'TargetRecordID'>>(
            {
                EntityName: GRAPH_EDGES_ENTITY,
                Fields: ['ID', 'EdgeType', 'SourceRecordID', 'TargetRecordID'],
                ExtraFilter: `[GraphID] = '${escapedGraphId}' AND ([SourceRecordID] = '${escaped}' OR [TargetRecordID] = '${escaped}') AND [Status] IN ('Approved', 'Provisional')`,
                OrderBy: 'ID ASC',
                MaxRows: maxDependents + 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading downstream dependents for concept '${targetConceptId}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        const rawRows = res.Results ?? [];
        const truncated = rawRows.length > maxDependents || (typeof res.TotalRowCount === 'number' && res.TotalRowCount > maxDependents);
        const totalCount = typeof res.TotalRowCount === 'number' && res.TotalRowCount >= rawRows.length ? res.TotalRowCount : rawRows.length;
        const dependents = rawRows.slice(0, maxDependents).map((e) => ({
            Kind: 'GraphEdge',
            ID: e.ID,
            Name: e.EdgeType ?? 'Edge',
            Relationship: e.EdgeType ?? 'Related',
        }));
        return { Dependents: dependents, Truncated: truncated, TotalCount: totalCount };
    }

    const parsedPayload = proposal.ProposedPayload ? SafeJSONParse<Record<string, unknown>>(proposal.ProposedPayload) : null;
    const relatedConceptIds = new UUIDSet();
    if (parsedPayload && typeof parsedPayload === 'object') {
        for (const key of ['parentId', 'sourceRecordId', 'targetRecordId', 'conceptId'] as const) {
            const val = parsedPayload[key];
            if (typeof val === 'string' && val.trim().length > 0) {
                relatedConceptIds.Add(val.trim());
            }
        }
    }
    if (relatedConceptIds.Size === 0) {
        return { Dependents: [], Truncated: false, TotalCount: 0 };
    }
    // Findings 758, 780 & 838: filter by [GraphID] BEFORE slicing so other-graph IDs never push out
    // same-graph concepts or inflate TotalCount.
    const allIds = Array.from(relatedConceptIds).sort();
    const matchedRows: Array<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>> = [];
    for (let offset = 0; offset < allIds.length; offset += SQL_IN_CHUNK_SIZE) {
        const chunk = allIds.slice(offset, offset + SQL_IN_CHUNK_SIZE);
        const res = await rv.RunView<Pick<MJGraphConceptEntity, 'ID' | 'Name' | 'ConceptType'>>(
            {
                EntityName: GRAPH_CONCEPTS_ENTITY,
                Fields: ['ID', 'Name', 'ConceptType'],
                ExtraFilter: `[GraphID] = '${escapedGraphId}' AND [ID] IN (${chunk.map((id) => `'${EscapeSQLString(id)}'`).join(',')})`,
                OrderBy: 'ID ASC',
                MaxRows: chunk.length,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading referenced concepts for proposal '${proposal.ID}': ${res.ErrorMessage ?? 'unknown error'}`);
        }
        matchedRows.push(...(res.Results ?? []));
    }
    const truncated = matchedRows.length > maxDependents;
    const totalCount = matchedRows.length;
    const dependents = matchedRows.slice(0, maxDependents).map((c) => ({
        Kind: 'GraphConcept',
        ID: c.ID,
        Name: c.Name ?? c.ID,
        Relationship: c.ConceptType ?? 'ReferencedConcept',
    }));
    return { Dependents: dependents, Truncated: truncated, TotalCount: totalCount };
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider | undefined): TransactableProvider {
    return provider &&
        'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/**
 * Decision A50 + Findings 754 & 781: fails closed unless a transactable provider is available (and
 * when blind-sampled, `MJ: AI Agent Proposal Blind Reviews` entity metadata resolves). Atomically
 * locks the proposal row inside `RunInEntityTransaction`, verifies `Status === 'Awaiting Approval'`
 * and `AIReviewedAt == null`, writes the secret blind answer to `MJ: AI Agent Proposal Blind Reviews`
 * (when blind-sampled), and stamps the ledger row inside the SAME database transaction.
 */
export async function PersistCanonAIReviewStampAtomically(params: {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly Brief: CanonReviewBrief;
    readonly EffectiveReviewerModelID: string;
    readonly Decision: CanonAIReviewerDecisionValue;
    readonly Rationale: string;
    readonly CalibratedConfidence: number;
    readonly ReviewedAt: Date;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider | undefined;
    readonly AbortSignal?: AbortSignal;
    readonly ExpectedClaimToken?: string;
    readonly ClaimNow?: () => Date;
}): Promise<void> {
    const { Proposal: proposal, Brief: brief, ContextUser: contextUser } = params;
    const resolvedProvider = params.Provider ?? contextUser?.OwningProvider;
    if (!resolvedProvider) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' without a metadata provider (Finding 781).`,
        );
    }
    const txProvider = toTransactableProvider(resolvedProvider);
    if (!txProvider) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' without an entity-transaction-capable provider (Finding 781).`,
        );
    }
    const isBlind = brief.IsRecommendationHidden === true;
    if (isBlind && !resolvedProvider.EntityByName?.(PROPOSAL_BLIND_REVIEW_ENTITY)) {
        throw new Error(
            `ReviewCanonProposalWithAI: refusing to stamp blind-sampled proposal '${proposal.ID}' because '${PROPOSAL_BLIND_REVIEW_ENTITY}' entity metadata is unavailable (Decision A50 / Finding 781).`,
        );
    }

    // Finding 773: withhold CaseFor, CaseAgainst, and Recommendation server-side on blind-sample items
    // until settlement (stored strictly in AIAgentProposalBlindReview, absent from the ledger ReviewBrief).
    const ledgerBriefJson = isBlind
        ? (RedactUnsettledBlindReviewBrief(JSON.stringify(brief)) ??
              JSON.stringify({ IsRecommendationHidden: true, DisplayedRecommendation: null }))
        : JSON.stringify(brief);

    const executeInLock = async (): Promise<void> => {
        AssertCanonOperationNotAborted(params.AbortSignal, 'PersistCanonAIReviewStampAtomically');
        // Finding 807: fail closed when provider lacks ExecuteSQL instead of skipping the row lock.
        if (typeof (resolvedProvider as { ExecuteSQL?: unknown }).ExecuteSQL !== 'function') {
            throw new Error(
                `ReviewCanonProposalWithAI: refusing to stamp proposal '${proposal.ID}' because provider lacks ExecuteSQL row-locking support (Finding 807).`,
            );
        }
        const stored = await LockAndReadProposalRowInTx(proposal.ID, contextUser, resolvedProvider, 'AI review');
        AssertCanonOperationNotAborted(params.AbortSignal, 'PersistCanonAIReviewStampAtomically');
        if (stored.Status !== 'Awaiting Approval') {
            throw new Error(
                `CanonProposalAIReviewer: proposal '${proposal.ID}' changed status to '${stored.Status}' concurrently and cannot be stamped (Finding 754).`,
            );
        }
        if (stored.AIReviewedAt != null) {
            throw new Error(
                `CanonProposalAIReviewer: proposal '${proposal.ID}' was already AI-reviewed concurrently at ${String(stored.AIReviewedAt)}; refusing duplicate stamp (Finding 728).`,
            );
        }

        const prevSnapshot = {
            AIReviewerModelID: proposal.AIReviewerModelID,
            AIReviewerDecision: proposal.AIReviewerDecision,
            AIReviewerRationale: proposal.AIReviewerRationale,
            AIReviewerConfidence: proposal.AIReviewerConfidence,
            AIReviewedAt: proposal.AIReviewedAt,
            ReviewBrief: proposal.ReviewBrief,
            AIReviewState: proposal.AIReviewState,
            AIReviewLastError: proposal.AIReviewLastError,
        };

        try {
            if (isBlind) {
                await InsertBlindReviewInTx({
                    ProposalID: proposal.ID,
                    AIReviewerDecision: params.Decision,
                    AIReviewerRationale: params.Rationale,
                    AIReviewerConfidence: params.CalibratedConfidence,
                    RecommendationJSON: BuildBlindReviewHoldoutJSON(
                        brief.Recommendation ?? null,
                        brief.CaseFor,
                        brief.CaseAgainst,
                    ),
                    ContextUser: contextUser,
                    Provider: resolvedProvider,
                });
            }

            // Opus R5-M5 / Astra R5-H9, R6-H6: When a durable claim was acquired, ALWAYS reload a fresh
            // proposal entity inside the lock transaction and verify our live claim token — fail closed
            // if reload fails instead of falling through to stamping a stale entity!
            let targetEntity = proposal;
            let loadedFresh = false;
            if (params.ExpectedClaimToken) {
                if (typeof resolvedProvider.GetEntityObject !== 'function') {
                    throw new Error(
                        `ReviewCanonProposalWithAI: cannot verify durable review lease on proposal '${proposal.ID}' because provider lacks GetEntityObject (Astra R6-H6).`,
                    );
                }
                const fresh = await resolvedProvider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    PROPOSAL_LEDGER_ENTITY,
                    contextUser,
                );
                if (!(await fresh.InnerLoad(CompositeKey.FromID(proposal.ID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                    throw new Error(
                        `ReviewCanonProposalWithAI: failed reloading proposal '${proposal.ID}' to verify durable review lease; refusing stale stamp (Astra R6-H6).`,
                    );
                }
                AssertProposalReviewClaimTokenMatches(
                    proposal.ID,
                    fresh.AIReviewState,
                    fresh.AIReviewLastError,
                    params.ExpectedClaimToken,
                    (params.ClaimNow?.() ?? new Date()).getTime(),
                );
                targetEntity = fresh;
                loadedFresh = true;
            }

            targetEntity.AIReviewerModelID = params.EffectiveReviewerModelID;
            targetEntity.AIReviewerDecision = isBlind ? null : params.Decision;
            targetEntity.AIReviewerRationale = isBlind ? null : params.Rationale;
            targetEntity.AIReviewerConfidence = isBlind ? null : params.CalibratedConfidence;
            targetEntity.AIReviewedAt = params.ReviewedAt;
            targetEntity.ReviewBrief = ledgerBriefJson;
            targetEntity.AIReviewState = 'Completed';
            targetEntity.AIReviewLastError = null;
            AssertCanonOperationNotAborted(params.AbortSignal, 'PersistCanonAIReviewStampAtomically');

            const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: targetEntity.ContextCurrentUser?.ID ?? contextUser.ID,
                    targetRecordId: targetEntity.ID,
                },
                () => targetEntity.Save(),
            );
            if (!saved) {
                throw new Error(
                    `ReviewCanonProposalWithAI: failed saving proposal '${targetEntity.ID}': ${targetEntity.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
            if (loadedFresh) {
                proposal.AIReviewerModelID = targetEntity.AIReviewerModelID;
                proposal.AIReviewerDecision = targetEntity.AIReviewerDecision;
                proposal.AIReviewerRationale = targetEntity.AIReviewerRationale;
                proposal.AIReviewerConfidence = targetEntity.AIReviewerConfidence;
                proposal.AIReviewedAt = targetEntity.AIReviewedAt;
                proposal.ReviewBrief = targetEntity.ReviewBrief;
                proposal.AIReviewState = targetEntity.AIReviewState;
                proposal.AIReviewLastError = targetEntity.AIReviewLastError;
            }
        } catch (err: unknown) {
            proposal.AIReviewerModelID = prevSnapshot.AIReviewerModelID;
            proposal.AIReviewerDecision = prevSnapshot.AIReviewerDecision;
            proposal.AIReviewerRationale = prevSnapshot.AIReviewerRationale;
            proposal.AIReviewerConfidence = prevSnapshot.AIReviewerConfidence;
            proposal.AIReviewedAt = prevSnapshot.AIReviewedAt;
            proposal.ReviewBrief = prevSnapshot.ReviewBrief;
            proposal.AIReviewState = prevSnapshot.AIReviewState;
            proposal.AIReviewLastError = prevSnapshot.AIReviewLastError;
            throw err;
        }
    };

    await RunWithInMemoryProposalLock(
        proposal.ID,
        resolvedProvider,
        `Proposal '${proposal.ID}' is already being reviewed or settled concurrently.`,
        () => RunInEntityTransaction(txProvider, executeInLock),
    );
}

/**
 * Atomically increments `AIReviewAttemptCount` and updates `AIReviewState` (`'Retrying'` or
 * `'Failed'` at cap) under a locked read + entity transaction, honoring cooperative cancellation
 * immediately before saving (Findings 755 & 769, Astra M4).
 */
export async function RecordFailedCanonReviewAttemptOnProposal(params: {
    readonly ProposalID: string;
    readonly FallbackPriorAttempts: number;
    readonly MaxAttempts: number;
    readonly ErrorMessage: string;
    readonly BlindFailureMessage: string;
    readonly IsBlindFailure?: boolean;
    readonly ContextUser: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly AbortSignal?: AbortSignal;
    readonly ExpectedClaimToken?: string;
    readonly ClaimNow?: () => Date;
}): Promise<{ readonly AttemptCount: number; readonly CapReached: boolean; readonly ConcurrentlySettled?: boolean; readonly SaveError?: string }> {
    const { ProposalID: proposalId, FallbackPriorAttempts: fallbackPriorAttempts, MaxAttempts: maxAttempts, ContextUser: contextUser, Provider: provider } = params;
    let durablePriorAttempts = fallbackPriorAttempts;
    let nextAttempt = fallbackPriorAttempts + 1;
    let capReached = nextAttempt >= maxAttempts;
    let concurrentlySettled = false;

    const persistAttempt = async (): Promise<void> => {
        AssertCanonOperationNotAborted(params.AbortSignal, 'RecordFailedCanonReviewAttemptOnProposal');
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            const locked = await LockAndReadProposalRowInTx(proposalId, contextUser, provider, 'AI review attempt');
            durablePriorAttempts = Math.max(0, Math.floor(Number(locked.AIReviewAttemptCount ?? 0)));
            if (locked.Status !== 'Awaiting Approval' || locked.AIReviewedAt != null) {
                concurrentlySettled = true;
                return;
            }
            nextAttempt = durablePriorAttempts + 1;
            capReached = nextAttempt >= maxAttempts;
        }
        const fresh = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        if (!(await fresh.InnerLoad(CompositeKey.FromID(proposalId)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            throw new Error(`Could not reload proposal '${proposalId}' to record failed AI review attempt.`);
        }
        if (fresh.Status !== 'Awaiting Approval' || fresh.AIReviewedAt != null) {
            durablePriorAttempts = Math.max(0, Math.floor(Number(fresh.AIReviewAttemptCount ?? durablePriorAttempts)));
            concurrentlySettled = true;
            return;
        }
        AssertProposalReviewClaimTokenMatches(
            proposalId,
            fresh.AIReviewState,
            fresh.AIReviewLastError,
            params.ExpectedClaimToken,
            (params.ClaimNow?.() ?? new Date()).getTime(),
        );
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL !== 'function') {
            durablePriorAttempts = Math.max(fallbackPriorAttempts, Math.floor(Number(fresh.AIReviewAttemptCount ?? 0)));
            nextAttempt = durablePriorAttempts + 1;
            capReached = nextAttempt >= maxAttempts;
        }
        AssertCanonOperationNotAborted(params.AbortSignal, 'RecordFailedCanonReviewAttemptOnProposal');
        fresh.AIReviewAttemptCount = nextAttempt;
        fresh.AIReviewState = capReached ? 'Failed' : 'Retrying';
        fresh.AIReviewLastError = params.IsBlindFailure
            ? params.BlindFailureMessage
            : params.ErrorMessage.slice(0, 1000);
        const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_AI_REVIEW_STAMP_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: contextUser.ID,
                targetRecordId: fresh.ID,
            },
            () => fresh.Save(),
        );
        if (!saved) {
            throw new Error(fresh.LatestResult?.CompleteMessage ?? 'proposal.Save() returned false');
        }
    };

    try {
        const txProvider = toTransactableProvider(provider);
        if (txProvider) {
            await RunWithInMemoryProposalLock(
                proposalId,
                provider,
                `Proposal '${proposalId}' is locked while recording AI review attempt failure.`,
                () => RunInEntityTransaction(txProvider, persistAttempt),
            );
        } else {
            await RunWithInMemoryProposalLock(
                proposalId,
                provider,
                `Proposal '${proposalId}' is locked while recording AI review attempt failure.`,
                persistAttempt,
            );
        }
        if (concurrentlySettled) {
            // Astra R9-M6: Proposal settled concurrently — return durable count with CapReached=false so batch skips fictitious failure metrics.
            return { AttemptCount: durablePriorAttempts, CapReached: false, ConcurrentlySettled: true };
        }
        return { AttemptCount: nextAttempt, CapReached: capReached, ConcurrentlySettled: false };
    } catch (saveErr: unknown) {
        if (params.AbortSignal?.aborted || (saveErr instanceof Error && saveErr.name === 'CanonGovernanceError')) {
            throw saveErr;
        }
        const saveMsg = saveErr instanceof Error ? saveErr.message : String(saveErr);
        LogError(`RecordFailedCanonReviewAttemptOnProposal: failed recording attempt state for proposal '${proposalId}': ${saveMsg}`);
        // Astra R8-M6: On save failure, report the durable prior attempt count (NEVER the uncommitted increment)
        // so the batch runner treats the proposal as retryable and triggers an authoritative backlog recount.
        return { AttemptCount: durablePriorAttempts, CapReached: durablePriorAttempts >= maxAttempts, SaveError: saveMsg };
    }
}

/**
 * Drains expired D28 Provisional concepts and edges across authorized graphs up to the configured
 * page cap (Findings 783, 833 & 869), respecting cooperative `AbortSignal`.
 */
export async function ExecuteCanonProvisionalExpiryStage(
    uniqueGraphIds: readonly string[],
    now: Date,
    maxExpiryPagesPerGraph: number,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    abortSignal?: AbortSignal,
): Promise<{
    readonly Results: ExpiredProvisionalProcessingResult[];
    readonly Errors: Array<{ readonly GraphID: string; readonly ErrorMessage: string }>;
}> {
    const results: ExpiredProvisionalProcessingResult[] = [];
    const errors: Array<{ readonly GraphID: string; readonly ErrorMessage: string }> = [];
    for (const gid of uniqueGraphIds) {
        AssertCanonOperationNotAborted(abortSignal, 'RunCanonProposalReviewBatch.ProvisionalExpiry');
        try {
            let startRow = 0;
            let checkedTotal = 0;
            let expiredTotal = 0;
            let skippedTotal = 0;
            let maxRowsCap = 100;
            let hasMore = false;
            let stoppedOnNoAdvance = false;
            const raisedProposalIDs: string[] = [];
            const raisedApprovalRequestIDs: string[] = [];

            for (let pageIndex = 0; pageIndex < maxExpiryPagesPerGraph; pageIndex++) {
                AssertCanonOperationNotAborted(abortSignal, 'RunCanonProposalReviewBatch.ProvisionalExpiry');
                const pageRes = await ProcessExpiredProvisionalProposals(gid, contextUser, provider, {
                    Now: now,
                    StartRow: startRow,
                    AbortSignal: abortSignal,
                });
                checkedTotal += pageRes.CheckedCount;
                expiredTotal += pageRes.ExpiredCount;
                skippedTotal += pageRes.SkippedAlreadyOpenCount;
                maxRowsCap = pageRes.MaxRowsCap;
                raisedProposalIDs.push(...pageRes.RaisedProposalIDs);
                raisedApprovalRequestIDs.push(...pageRes.RaisedApprovalRequestIDs);
                for (const itemErr of pageRes.FailedItemErrors ?? []) {
                    errors.push({
                        GraphID: gid,
                        ErrorMessage: `Provisional target '${itemErr.TargetID}': ${itemErr.Error}`,
                    });
                }
                hasMore = pageRes.HasMore;
                if (!pageRes.HasMore) {
                    break;
                }
                const nextStart = pageRes.NextStartRow ?? startRow + pageRes.MaxRowsCap;
                if (nextStart <= startRow) {
                    stoppedOnNoAdvance = true;
                    errors.push({
                        GraphID: gid,
                        ErrorMessage: `Provisional expiry paging stopped: StartRow did not advance past ${startRow} while HasMore remained true.`,
                    });
                    break;
                }
                startRow = nextStart;
            }
            if (hasMore && !stoppedOnNoAdvance) {
                errors.push({
                    GraphID: gid,
                    ErrorMessage: `Provisional expiry reached maximum page cap (${maxExpiryPagesPerGraph}) while more due items remained (Finding 783/833).`,
                });
            }
            results.push({
                GraphID: gid,
                CheckedCount: checkedTotal,
                ExpiredCount: expiredTotal,
                RaisedProposalIDs: raisedProposalIDs,
                RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
                SkippedAlreadyOpenCount: skippedTotal,
                HasMore: hasMore,
                MaxRowsCap: maxRowsCap,
            });
        } catch (err: unknown) {
            if (err instanceof CanonGovernanceError && err.Code === 'CANCELLED') {
                throw err;
            }
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonProposalReviewBatch: ProcessExpiredProvisionalProposals failed on graph '${gid}': ${msg}`);
            errors.push({ GraphID: gid, ErrorMessage: msg });
        }
    }

    // Opus R12-M9: Also sweep graphless Provisional notes (e.g., Supersede Notes / Create Note
    // capped at Provisional by the monotonic trust ceiling) so they enter D28 ratification & retirement.
    if (provider.EntityByName?.('MJ: AI Agent Notes')) {
        AssertCanonOperationNotAborted(abortSignal, 'RunCanonProposalReviewBatch.ProvisionalExpiryNotes');
        try {
            let startRow = 0;
            let checkedTotal = 0;
            let expiredTotal = 0;
            let skippedTotal = 0;
            let maxRowsCap = 100;
            let hasMore = false;
            let stoppedOnNoAdvance = false;
            const raisedProposalIDs: string[] = [];
            const raisedApprovalRequestIDs: string[] = [];
            for (let pageIndex = 0; pageIndex < maxExpiryPagesPerGraph; pageIndex++) {
                AssertCanonOperationNotAborted(abortSignal, 'RunCanonProposalReviewBatch.ProvisionalExpiryNotes');
                const pageRes = await ProcessExpiredProvisionalNoteProposals(contextUser, provider, {
                    Now: now,
                    StartRow: startRow,
                    AbortSignal: abortSignal,
                });
                checkedTotal += pageRes.CheckedCount;
                expiredTotal += pageRes.ExpiredCount;
                skippedTotal += pageRes.SkippedAlreadyOpenCount;
                maxRowsCap = pageRes.MaxRowsCap;
                raisedProposalIDs.push(...pageRes.RaisedProposalIDs);
                raisedApprovalRequestIDs.push(...pageRes.RaisedApprovalRequestIDs);
                for (const itemErr of pageRes.FailedItemErrors ?? []) {
                    errors.push({
                        GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
                        ErrorMessage: `Provisional note '${itemErr.TargetID}': ${itemErr.Error}`,
                    });
                }
                hasMore = pageRes.HasMore;
                if (!pageRes.HasMore) break;
                const nextStart = pageRes.NextStartRow ?? startRow + pageRes.MaxRowsCap;
                if (nextStart <= startRow) {
                    stoppedOnNoAdvance = true;
                    errors.push({
                        GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
                        ErrorMessage: `Provisional note expiry paging stopped: StartRow did not advance past ${startRow} while HasMore remained true.`,
                    });
                    break;
                }
                startRow = nextStart;
            }
            if (hasMore && !stoppedOnNoAdvance) {
                errors.push({
                    GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
                    ErrorMessage: `Provisional note expiry reached maximum page cap (${maxExpiryPagesPerGraph}) while more due items remained.`,
                });
            }
            if (checkedTotal > 0 || expiredTotal > 0 || raisedProposalIDs.length > 0) {
                results.push({
                    GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID,
                    CheckedCount: checkedTotal,
                    ExpiredCount: expiredTotal,
                    RaisedProposalIDs: raisedProposalIDs,
                    RaisedApprovalRequestIDs: raisedApprovalRequestIDs,
                    SkippedAlreadyOpenCount: skippedTotal,
                    HasMore: hasMore,
                    MaxRowsCap: maxRowsCap,
                });
            }
        } catch (err: unknown) {
            if (err instanceof CanonGovernanceError && err.Code === 'CANCELLED') {
                throw err;
            }
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`RunCanonProposalReviewBatch: ProcessExpiredProvisionalNoteProposals failed: ${msg}`);
            errors.push({ GraphID: PROVISIONAL_NOTES_SWEEP_SCOPE_ID, ErrorMessage: msg });
        }
    }
    return { Results: results, Errors: errors };
}
