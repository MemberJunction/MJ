/**
 * @fileoverview Focused server helper utilities for {@link CanonReviewRequestClusterer}
 * (Wave 5 Slice 5.4, Decisions A53 & A54, Findings 598–601, 617–618, 978–987, 1013–1014).
 *
 * Delegates canonical human-settlement verification, concept-type resolution, Knowledge Hub
 * server-authority settings reads, and per-graph agreement aggregation to `@memberjunction/core-entities`
 * (`CanonAgreementStats`) so Fleet View and the AI Review Batch Runner always share ONE implementation.
 *
 * @module @memberjunction/clustering-engine
 */

import {
    CompositeKey,
    IMetadataProvider,
    LogError,
    RunView,
    UserInfo,
} from '@memberjunction/core';
import {
    AGENT_REQUESTS_ENTITY,
    BuildCaseInsensitiveUUIDInValues,
    ClassifyReviewBriefBlindSample,
    FormatDecisionClassKey,
    IsDecisionClassBlockedFromAutonomySuggestion,
    IsHumanDecisionOverrulingAI,
    LoadConceptTypesById,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJContentItemChunkEntity,
    MJContentItemEntity,
    MJGraphEdgeEntity,
    PROPOSAL_LEDGER_ENTITY,
    ProposalSettlementDecision,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    ReadKnowledgeHubSettingsWithSystemAuthority,
    ResolveProposalConceptTypeName,
} from '@memberjunction/core-entities';
import {
    EscapeSQLString,
    IsValidUUID,
    NormalizeUUID,
    UUIDMap,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import type { ClusterInputVector } from '../types';
import type {
    BatchReviewRequestSettlementItem,
    BatchSettleReviewRequestOptions,
    CanonReviewQueueItem,
} from './CanonReviewRequestClusterer';

const CONTENT_ITEMS_ENTITY_NAME = 'MJ: Content Items';
const CONTENT_ITEM_CHUNKS_ENTITY_NAME = 'MJ: Content Item Chunks';
const CONTENT_SOURCES_ENTITY_NAME = 'MJ: Content Sources';
const SQL_IN_CHUNK_SIZE = 100; // Bounds SQL IN clause width across SQL Server and PostgreSQL

/** Host setting keys in `Knowledge Hub` (`MJ: Application Settings`) for Slice 5.4 review queue clustering & batch caps. */
export const CANON_REVIEW_CLUSTER_SETTING_KEYS = {
    ClusterEpsilon: 'canon.reviewQueue.clusterEpsilon',
    ClusterMinPoints: 'canon.reviewQueue.clusterMinPoints',
    MaxBatchSettleSize: 'canon.reviewQueue.maxBatchSettleSize',
} as const;

export const DEFAULT_CANON_CLUSTER_EPSILON = 0.16; // Default DBSCAN epsilon (SimpleVectorService cosine score 1 - 0.16 = 0.84 => raw cosine >= 0.68)
export const DEFAULT_CANON_CLUSTER_MIN_POINTS = 2; // Default minimum requests to form a D67 batch suggestion
export const DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE = 50; // Default maximum items allowed in one batch settlement (Decision A54)
const MIN_BATCH_SETTLE_SIZE = 1; // Lower bound for canon.reviewQueue.maxBatchSettleSize (no artificial upper cutoff, Finding 1058)

// Named feature weights for 144-dim wording + metadata vectors (Decision A53 / Finding 978).
// First 16 slots carry structured proposal metadata; slots 16..143 carry hashed TF-weighted wording tokens & bigrams.
// AI reviewer decisions are NEVER embedded in the vector so blind-sample answers can never leak (Finding 1013).
const METADATA_FEATURE_OFFSET_PROPOSAL_TYPE = 0; // Slots 0..4: hashed ProposalType subspace
const METADATA_FEATURE_WIDTH_PROPOSAL_TYPE = 5;
const METADATA_FEATURE_OFFSET_CONCEPT_TYPE = 5; // Slots 5..8: hashed ConceptTypeName subspace
const METADATA_FEATURE_WIDTH_CONCEPT_TYPE = 4;
const METADATA_FEATURE_OFFSET_IMPACT_LEVEL = 9; // Slots 9..12: hashed ImpactLevel subspace
const METADATA_FEATURE_WIDTH_IMPACT_LEVEL = 4;
const METADATA_FEATURE_OFFSET_GRAPH_ID = 13; // Slots 13..15: hashed GraphID subspace
const METADATA_FEATURE_WIDTH_GRAPH_ID = 3;

const FEATURE_WEIGHT_PROPOSAL_TYPE = 1.0; // Keeps same-operation proposals aligned without overriding distinct wording
const FEATURE_WEIGHT_CONCEPT_TYPE = 1.2; // Separates distinct concept kinds (e.g., Term vs Policy) cleanly
const FEATURE_WEIGHT_IMPACT_LEVEL = 1.4; // Separates Low-impact batch candidates from High/Critical proposals
const FEATURE_WEIGHT_GRAPH_ID = 0.5; // Light affinity for same-graph requests while permitting wording to dominate
const CONTENT_FEATURE_SCALE_FACTOR = 4.2; // Ensures Title/Claim/Rationale TF wording dominates similarity over metadata
const SECONDARY_HASH_WEIGHT_RATIO = 0.5; // Attenuates secondary hash probe to curb hash-collision noise

const CONTENT_FEATURE_OFFSET = 16; // Slots 16..143 hold hashed TF-weighted content tokens & bigrams
const CONTENT_FEATURE_WIDTH = 128; // 128-dim wording subspace (total vector width = 144 dims)
const TOTAL_FEATURE_DIMENSIONS = CONTENT_FEATURE_OFFSET + CONTENT_FEATURE_WIDTH;

const STOP_WORDS = new Set<string>([
    'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it', 'of',
    'on', 'or', 'that', 'the', 'this', 'to', 'with', 'into', 'per', 'via', 'all', 'not',
]);

/** Document endpoint key used for D43 sole-source checks (supports Content Sources -> Items -> Chunks). */
export interface DocumentEndpointTarget {
    readonly EntityName: string;
    readonly EntityID: string | null;
    readonly RecordID: string;
}

/** Resolved Knowledge Hub clustering settings (`canon.reviewQueue.*`). */
export interface CanonReviewClusterSettings {
    readonly Epsilon: number;
    readonly MinPoints: number;
}

/** Linked proposal metadata loaded on the server during `BatchSettleReviewRequests` (A54 / Finding 1014 & 841). */
export type SettlementLinkedProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'ApprovalRequestID'
    | 'ProposalType'
    | 'AppliedGraphConceptID'
    | 'AppliedGraphEdgeID'
    | 'ProposedPayload'
    | 'ImpactLevel'
    | 'AIReviewerDecision'
    | 'ReviewBrief'
>;

function fnv1aHash(token: string): number {
    let hash = 2166136261;
    for (let i = 0; i < token.length; i++) {
        hash ^= token.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
    }
    return hash;
}

function accumulateHashedFeature(
    vec: number[],
    token: string,
    weight: number,
    offset: number,
    width: number,
): void {
    const hash = fnv1aHash(token);
    const slotA = offset + (Math.abs(hash) % width);
    const slotB = offset + (Math.abs(hash >>> 8) % width);
    const signA = (hash & 1) === 0 ? 1 : -1;
    const signB = (hash & 2) === 0 ? 1 : -1;
    vec[slotA] += weight * signA;
    if (slotB !== slotA) {
        vec[slotB] += weight * SECONDARY_HASH_WEIGHT_RATIO * signB;
    }
}

function tokenizeContentText(text: string): string[] {
    const cleaned = text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!cleaned) return [];
    const tokens = cleaned.split(/\s+/).filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
    const features: string[] = [...tokens];
    for (let i = 0; i + 1 < tokens.length; i++) {
        features.push(`${tokens[i]}_${tokens[i + 1]}`);
    }
    return features;
}

/**
 * Builds 144-dim wording + metadata normalized vectors for {@link ClusteringEngine.RunPipeline}
 * (Decision A53 / Findings 598, 978 & 1013).
 *
 * Uses caller-supplied embeddings when all items carry uniform finite vectors; otherwise builds a
 * 144-dim vector combining structured proposal metadata (`ProposalType`, `ConceptTypeName`,
 * `ImpactLevel`, `GraphID`) with TF-weighted hashed tokens and bigrams from `Title`, `Claim`, and
 * `Rationale`. Deliberately excludes `AIReviewerDecision` so blind-sample answers can never influence
 * cluster membership or leak via grouping.
 */
export function BuildReviewRequestInputVectors<T extends CanonReviewQueueItem>(items: readonly T[]): ClusterInputVector[] {
    const firstDim = items[0]?.Vector?.length ?? 0;
    const allHaveMatchingVectors =
        firstDim > 0 &&
        items.every(
            (item) =>
                Array.isArray(item.Vector) &&
                item.Vector.length === firstDim &&
                item.Vector.every((n) => typeof n === 'number' && Number.isFinite(n)),
        );

    return items.map((item) => ({
        Key: item.RequestID,
        Label: item.Title,
        Vector: allHaveMatchingVectors
            ? [...(item.Vector as readonly number[])]
            : buildContentAndMetadataVector(item),
        Metadata: {
            ProposalID: item.ProposalID,
            ProposalType: item.ProposalType,
            ConceptTypeName: item.ConceptTypeName ?? '',
            ImpactLevel: item.ImpactLevel ?? 'Unknown',
            GraphID: item.GraphID ?? '',
        },
    }));
}

function buildContentAndMetadataVector(item: CanonReviewQueueItem): number[] {
    const vec = new Array<number>(TOTAL_FEATURE_DIMENSIONS).fill(0);
    accumulateHashedFeature(
        vec,
        `ptype:${item.ProposalType}`,
        FEATURE_WEIGHT_PROPOSAL_TYPE,
        METADATA_FEATURE_OFFSET_PROPOSAL_TYPE,
        METADATA_FEATURE_WIDTH_PROPOSAL_TYPE,
    );
    accumulateHashedFeature(
        vec,
        `ctype:${(item.ConceptTypeName ?? item.DecisionClass ?? 'general').trim().toLowerCase()}`,
        FEATURE_WEIGHT_CONCEPT_TYPE,
        METADATA_FEATURE_OFFSET_CONCEPT_TYPE,
        METADATA_FEATURE_WIDTH_CONCEPT_TYPE,
    );
    accumulateHashedFeature(
        vec,
        `impact:${item.ImpactLevel ?? 'none'}`,
        FEATURE_WEIGHT_IMPACT_LEVEL,
        METADATA_FEATURE_OFFSET_IMPACT_LEVEL,
        METADATA_FEATURE_WIDTH_IMPACT_LEVEL,
    );
    accumulateHashedFeature(
        vec,
        `graph:${item.GraphID ? NormalizeUUID(item.GraphID) : 'none'}`,
        FEATURE_WEIGHT_GRAPH_ID,
        METADATA_FEATURE_OFFSET_GRAPH_ID,
        METADATA_FEATURE_WIDTH_GRAPH_ID,
    );

    const contentText = [item.Title, item.Claim ?? '', item.Rationale ?? ''].filter(Boolean).join(' ');
    const contentFeatures = tokenizeContentText(contentText);
    if (contentFeatures.length > 0) {
        const tfCounts = new Map<string, number>();
        for (const feat of contentFeatures) {
            tfCounts.set(feat, (tfCounts.get(feat) ?? 0) + 1);
        }
        const scale = CONTENT_FEATURE_SCALE_FACTOR / Math.sqrt(contentFeatures.length);
        for (const [feat, count] of tfCounts.entries()) {
            accumulateHashedFeature(
                vec,
                `txt:${feat}`,
                (1 + Math.log(count)) * scale,
                CONTENT_FEATURE_OFFSET,
                CONTENT_FEATURE_WIDTH,
            );
        }
    }

    let normSq = 0;
    for (const v of vec) normSq += v * v;
    const norm = Math.sqrt(normSq);
    if (norm <= 0) {
        vec[0] = 1;
        return vec;
    }
    return vec.map((v) => v / norm);
}

/**
 * Reads `canon.reviewQueue.clusterEpsilon` & `canon.reviewQueue.clusterMinPoints` from Knowledge Hub
 * under server system-user authority, logging any invalid/out-of-range fallback (Finding 981).
 */
export async function ReadCanonReviewClusterSettings(
    fallbackUser: UserInfo,
    provider: IMetadataProvider,
): Promise<CanonReviewClusterSettings> {
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon, CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints],
        fallbackUser,
        provider,
        'ReadCanonReviewClusterSettings',
    );
    let epsilon = DEFAULT_CANON_CLUSTER_EPSILON;
    const rawEpsStr = map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon);
    if (rawEpsStr !== undefined) {
        const parsed = Number(rawEpsStr);
        if (Number.isFinite(parsed) && parsed > 0 && parsed <= 2) {
            epsilon = parsed;
        } else {
            LogError(
                `ReadCanonReviewClusterSettings: ignoring out-of-range '${CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterEpsilon}' value '${rawEpsStr}' (expected (0, 2]); using default ${DEFAULT_CANON_CLUSTER_EPSILON}.`,
            );
        }
    }
    let minPoints = DEFAULT_CANON_CLUSTER_MIN_POINTS;
    const rawMinStr = map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints);
    if (rawMinStr !== undefined) {
        const parsed = Number(rawMinStr);
        if (Number.isFinite(parsed) && parsed >= 2) {
            minPoints = Math.floor(parsed);
        } else {
            LogError(
                `ReadCanonReviewClusterSettings: ignoring out-of-range '${CANON_REVIEW_CLUSTER_SETTING_KEYS.ClusterMinPoints}' value '${rawMinStr}' (expected >= 2); using default ${DEFAULT_CANON_CLUSTER_MIN_POINTS}.`,
            );
        }
    }
    return { Epsilon: epsilon, MinPoints: minPoints };
}

/**
 * Reads `canon.reviewQueue.maxBatchSettleSize` from Knowledge Hub under server system-user authority,
 * honoring any finite integer `>= 1` configured by an admin without silently cutting large values
 * and logging any invalid fallback (Decision A54 / Findings 981 & 1058).
 */
export async function ReadCanonMaxBatchSettleSize(
    fallbackUser: UserInfo,
    provider: IMetadataProvider,
): Promise<number> {
    const map = await ReadKnowledgeHubSettingsWithSystemAuthority(
        [CANON_REVIEW_CLUSTER_SETTING_KEYS.MaxBatchSettleSize],
        fallbackUser,
        provider,
        'ReadCanonMaxBatchSettleSize',
    );
    const rawStr = map.get(CANON_REVIEW_CLUSTER_SETTING_KEYS.MaxBatchSettleSize);
    if (rawStr === undefined) {
        return DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE;
    }
    const parsed = Number(rawStr);
    if (Number.isFinite(parsed) && parsed >= MIN_BATCH_SETTLE_SIZE) {
        return Math.floor(parsed);
    }
    LogError(
        `ReadCanonMaxBatchSettleSize: ignoring invalid '${CANON_REVIEW_CLUSTER_SETTING_KEYS.MaxBatchSettleSize}' value '${rawStr}' ` +
            `(expected finite number >= ${MIN_BATCH_SETTLE_SIZE}); using default ${DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE}.`,
    );
    return DEFAULT_CANON_MAX_BATCH_SETTLE_SIZE;
}

/**
 * Runs chunked `IN (...)` queries so large ID sets stay safely within SQL parameter/clause limits.
 * Pass `caseInsensitive = true` for `VARCHAR`/`NVARCHAR` polymorphic record-ID columns (`TargetRecordID`,
 * `SourceRecordID`, `PrimaryScopeRecordID`) to emit SARGable `[Col] IN (lower, UPPER, ...)` predicates
 * that remain index-friendly on both SQL Server and PostgreSQL (Finding 987).
 */
export async function RunChunkedInView<T>(
    rv: RunView,
    entityName: string,
    fields: string[],
    idColumn: string,
    ids: readonly string[],
    extraPredicate: string,
    contextUser: UserInfo,
    caseInsensitive = false,
): Promise<T[]> {
    const out: T[] = [];
    const expanded = caseInsensitive ? BuildCaseInsensitiveUUIDInValues(ids) : [...ids];
    for (let i = 0; i < expanded.length; i += SQL_IN_CHUNK_SIZE) {
        const chunk = expanded.slice(i, i + SQL_IN_CHUNK_SIZE);
        const inClause = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
        const filter = extraPredicate
            ? `[${idColumn}] IN (${inClause}) AND (${extraPredicate})`
            : `[${idColumn}] IN (${inClause})`;
        const res = await rv.RunView<T>(
            {
                EntityName: entityName,
                Fields: fields,
                ExtraFilter: filter,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success) {
            throw new Error(`Failed loading ${entityName}: ${res.ErrorMessage}`);
        }
        out.push(...(res.Results ?? []));
    }
    return out;
}

/**
 * Expands a document or Content Source being deleted into every `(EntityName, EntityID, RecordID)`
 * endpoint that will vanish with it (Finding 599):
 * - `'MJ: Content Items'` -> the Content Item itself + all its `MJ: Content Item Chunks`.
 * - `'MJ: Content Sources'` -> the Content Source itself + all its `MJ: Content Items` + all their `MJ: Content Item Chunks`.
 * - Any other entity -> just that single `(EntityName, EntityID, RecordID)` endpoint.
 */
export async function ExpandDocumentDeletionEndpoints(
    documentEntityName: string,
    documentRecordId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<DocumentEndpointTarget[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const docEntityId = provider.EntityByName?.(documentEntityName)?.ID ?? null;
    const targets: DocumentEndpointTarget[] = [
        { EntityName: documentEntityName, EntityID: docEntityId, RecordID: documentRecordId },
    ];
    const normEntity = documentEntityName.trim().toLowerCase();

    let itemIds: string[] = [];
    if (normEntity === CONTENT_SOURCES_ENTITY_NAME.toLowerCase()) {
        const itemsEntityId = provider.EntityByName?.(CONTENT_ITEMS_ENTITY_NAME)?.ID ?? null;
        if (itemsEntityId) {
            const itemsRes = await rv.RunView<Pick<MJContentItemEntity, 'ID'>>(
                {
                    EntityName: CONTENT_ITEMS_ENTITY_NAME,
                    Fields: ['ID'],
                    ExtraFilter: `[ContentSourceID] = '${EscapeSQLString(documentRecordId)}'`,
                    ResultType: 'simple',
                    IgnoreMaxRows: true,
                    BypassCache: true,
                },
                contextUser,
            );
            if (!itemsRes.Success) {
                throw new Error(`CheckDocumentSoleSourceApprovedConcepts failed loading Content Items for source: ${itemsRes.ErrorMessage}`);
            }
            itemIds = (itemsRes.Results ?? []).map((r) => r.ID).filter((id): id is string => Boolean(id));
            for (const itemId of itemIds) {
                targets.push({ EntityName: CONTENT_ITEMS_ENTITY_NAME, EntityID: itemsEntityId, RecordID: itemId });
            }
        }
    } else if (normEntity === CONTENT_ITEMS_ENTITY_NAME.toLowerCase()) {
        itemIds = [documentRecordId];
    }

    const chunksEntityId = provider.EntityByName?.(CONTENT_ITEM_CHUNKS_ENTITY_NAME)?.ID ?? null;
    if (itemIds.length > 0 && chunksEntityId) {
        const chunks = await RunChunkedInView<Pick<MJContentItemChunkEntity, 'ID'>>(
            rv,
            CONTENT_ITEM_CHUNKS_ENTITY_NAME,
            ['ID'],
            'ContentItemID',
            itemIds,
            '',
            contextUser,
        );
        for (const chunk of chunks) {
            if (chunk.ID) {
                targets.push({ EntityName: CONTENT_ITEM_CHUNKS_ENTITY_NAME, EntityID: chunksEntityId, RecordID: chunk.ID });
            }
        }
    }
    return targets;
}

/** Tests whether a `SourcedFrom` edge targets any endpoint in `deletedTargets`. */
export function MatchesAnyDocumentEndpoint(
    edge: Pick<MJGraphEdgeEntity, 'TargetEntityID' | 'TargetEntity' | 'TargetRecordID'>,
    deletedTargets: readonly DocumentEndpointTarget[],
): boolean {
    for (const target of deletedTargets) {
        const recordMatches =
            IsValidUUID(edge.TargetRecordID) && IsValidUUID(target.RecordID)
                ? UUIDsEqual(edge.TargetRecordID, target.RecordID)
                : edge.TargetRecordID.trim().toLowerCase() === target.RecordID.trim().toLowerCase();
        if (!recordMatches) continue;
        if (target.EntityID && edge.TargetEntityID) {
            if (UUIDsEqual(edge.TargetEntityID, target.EntityID)) return true;
            continue;
        }
        if (edge.TargetEntity) {
            if (edge.TargetEntity.trim().toLowerCase() === target.EntityName.trim().toLowerCase()) return true;
            continue;
        }
        return true;
    }
    return false;
}

/** Loads linked proposals and their resolved concept-type names for server batch settlement validation (A54 / Finding 1014). */
export async function LoadProposalsForSettlement(
    requestIds: readonly string[],
    stewardUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly ProposalByRequestId: UUIDMap<SettlementLinkedProposalRow>;
    readonly ConceptTypeById: UUIDMap<string>;
}> {
    const proposalByReq = new UUIDMap<SettlementLinkedProposalRow>();
    const conceptTypeById = new UUIDMap<string>();
    if (requestIds.length === 0 || !provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY)) {
        return { ProposalByRequestId: proposalByReq, ConceptTypeById: conceptTypeById };
    }
    const rv = RunView.FromMetadataProvider(provider);
    const rows = await RunChunkedInView<SettlementLinkedProposalRow>(
        rv,
        PROPOSAL_LEDGER_ENTITY,
        [
            'ID',
            'ApprovalRequestID',
            'ProposalType',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
            'ProposedPayload',
            'ImpactLevel',
            'AIReviewerDecision',
            'ReviewBrief',
        ],
        'ApprovalRequestID',
        requestIds,
        '',
        stewardUser,
    );
    const conceptIds: string[] = [];
    for (const row of rows) {
        if (row.ApprovalRequestID) proposalByReq.Set(row.ApprovalRequestID, row);
        if (row.AppliedGraphConceptID) conceptIds.push(row.AppliedGraphConceptID);
    }
    const resolvedTypes = await LoadConceptTypesById(conceptIds, stewardUser, provider);
    for (const cid of conceptIds) {
        const ct = resolvedTypes.Get(cid);
        if (ct) conceptTypeById.Set(cid, ct);
    }
    return { ProposalByRequestId: proposalByReq, ConceptTypeById: conceptTypeById };
}

/**
 * Enforces Decision A54 (as amended by Finding 841) per-item batch eligibility on the server:
 * - Always refuses unlinked requests and blind-sampled items (A51).
 * - Under Finding 841 (amending A54), group settlement MAY extend `Ratify Provisional Item`
 *   requests (`decision === 'Provisional'`), subject to per-item `canon.provisional.maxExtensions`
 *   and `extensionReason` checks enforced in {@link BatchSettleReviewRequests}.
 * - For all other multi-item settlements, refuses non-Low impact items and D32 hard-floor classes.
 */
export function ValidateBatchItemEligibility(
    requestId: string,
    proposal: SettlementLinkedProposalRow | undefined,
    conceptTypeById: UUIDMap<string>,
    decision: ProposalSettlementDecision,
): string | null {
    if (!proposal) {
        return `Request '${requestId}' is not linked to a readable Canon proposal and cannot be settled in a batch (Decision A54).`;
    }
    const blindKind = ClassifyReviewBriefBlindSample(proposal.ReviewBrief);
    if (blindKind === 'blind' || blindKind === 'invalid') {
        return `Request '${requestId}' is a blind calibration sample and must be reviewed and settled individually (Decision A51 / A54).`;
    }
    // Finding 841 & 1127 (amends A54): group settlement may extend Provisional ratification windows.
    // Every Ratify Provisional Item belongs to a D32 hard-floor class and starts unscored (ImpactLevel=null),
    // so Provisional extensions return early here before the Low-impact / D32 auto-promotion checks;
    // blind-sample (A51), extensionReason (764/785), and per-item maxExtensions (841) checks still apply.
    const isProvisionalExtension =
        decision === 'Provisional' && proposal.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
    if (isProvisionalExtension) {
        return null;
    }
    if (proposal.ImpactLevel !== 'Low') {
        return `Request '${requestId}' has impact '${proposal.ImpactLevel ?? 'Unscored'}'; only Low-impact proposals may be batch-settled (Decision A54).`;
    }
    const conceptType = ResolveProposalConceptTypeName(proposal, conceptTypeById);
    const decisionClass = FormatDecisionClassKey(proposal.ProposalType, conceptType);
    if (IsDecisionClassBlockedFromAutonomySuggestion(decisionClass)) {
        return `Request '${requestId}' belongs to D32 hard-floor class '${decisionClass}' and must be settled individually (Decision A54).`;
    }
    return null;
}

const ALL_SETTLEMENT_DECISIONS: readonly ProposalSettlementDecision[] = ['Approved', 'Provisional', 'Rejected'];

/**
 * True when `decision` disagrees with a visible (non-blind) AI reviewer recommendation on `proposal`.
 * Delegates strictly to the single canonical {@link IsHumanDecisionOverrulingAI} predicate in
 * `@memberjunction/core-entities` so server and client always agree (Finding 1081).
 */
export function DoesDecisionOverruleVisibleAI(
    proposal: Pick<SettlementLinkedProposalRow, 'AIReviewerDecision' | 'ReviewBrief'> | undefined,
    decision: ProposalSettlementDecision,
): boolean {
    if (!proposal || !proposal.AIReviewerDecision) return false;
    const blindKind = ClassifyReviewBriefBlindSample(proposal.ReviewBrief);
    if (blindKind === 'blind' || blindKind === 'invalid') return false;
    return IsHumanDecisionOverrulingAI(proposal.AIReviewerDecision, decision);
}

/**
 * Computes the exact list of settlement decisions that require a `HumanOverruleReason` on `proposal`
 * so the server tells the client per item when a written reason is required (Finding 1081).
 */
export function ComputeOverruleRequiredDecisions(
    proposal: Pick<SettlementLinkedProposalRow, 'AIReviewerDecision' | 'ReviewBrief'> | undefined,
): ProposalSettlementDecision[] {
    return ALL_SETTLEMENT_DECISIONS.filter((decision) => DoesDecisionOverruleVisibleAI(proposal, decision));
}

/**
 * Resolves the per-item `HumanOverruleReason` (Findings 1014, 596 & 1126):
 * - When the decision does NOT overrule a visible AI recommendation, returns `OverruleReason: null`
 *   (so agreeing items are NEVER stamped as overrules!), and preserves any caller-supplied item
 *   reason as `FallbackResponseText` so written steward notes are never silently discarded.
 * - When overruling a visible AI recommendation, reads the per-item reason from `ItemOverruleReasons`
 *   (or single-item `HumanOverruleReason` when settling 1 item) and refuses if blank.
 */
export function ResolvePerItemOverruleReason(
    requestId: string,
    proposal: Pick<SettlementLinkedProposalRow, 'AIReviewerDecision' | 'ReviewBrief'> | undefined,
    decision: ProposalSettlementDecision,
    isBatchMulti: boolean,
    options?: BatchSettleReviewRequestOptions,
): { readonly OverruleReason: string | null; readonly FallbackResponseText: string | null; readonly Error: string | null } {
    let reason = '';
    if (options?.ItemOverruleReasons) {
        for (const [key, value] of Object.entries(options.ItemOverruleReasons)) {
            if (UUIDsEqual(key, requestId) && typeof value === 'string' && value.trim().length > 0) {
                reason = value.trim();
                break;
            }
        }
    }
    if (reason.length === 0 && !isBatchMulti && options?.HumanOverruleReason?.trim()) {
        reason = options.HumanOverruleReason.trim();
    }
    if (!DoesDecisionOverruleVisibleAI(proposal, decision)) {
        return { OverruleReason: null, FallbackResponseText: reason.length > 0 ? reason : null, Error: null };
    }
    if (reason.length === 0) {
        return {
            OverruleReason: null,
            FallbackResponseText: null,
            Error: `Request '${requestId}' overrules a visible AI reviewer recommendation and requires a per-item Human Overrule Reason (D41 / Finding 596).`,
        };
    }
    return { OverruleReason: reason, FallbackResponseText: null, Error: null };
}

/** Persists a single `MJ: AI Agent Requests` settlement row via `InnerLoad` + `Save()` (Finding 601 & 1014). */
export async function SettleSingleReviewRequest(params: {
    readonly RequestID: string;
    readonly TargetStatus: MJAIAgentRequestEntity['Status'];
    readonly ResponseDecisionValue: string;
    readonly ResponseText: string | null;
    readonly OverruleReason: string | null;
    readonly ExtensionReason: string | null;
    readonly ResponseSource: MJAIAgentRequestEntity['ResponseSource'];
    readonly AdditionalData: Readonly<Record<string, string | number | boolean | null>> | undefined;
    readonly StewardUser: UserInfo;
    readonly Provider: IMetadataProvider;
}): Promise<BatchReviewRequestSettlementItem> {
    try {
        const request = await params.Provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, params.StewardUser);
        const loaded = await request.InnerLoad(CompositeKey.FromID(params.RequestID)); // first-pk-ok: MJ: AI Agent Requests single PK ID
        if (!loaded) {
            return { RequestID: params.RequestID, Succeeded: false, ErrorMessage: `Review request '${params.RequestID}' could not be loaded.`, RecordedStatus: null };
        }
        if (request.Status !== 'Requested') {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: `Review request '${request.ID}' is already '${request.Status}' and cannot be settled again.`,
                RecordedStatus: request.Status,
            };
        }

        const payload: Record<string, string | number | boolean | null> = {
            ...(params.AdditionalData ?? {}),
            decision: params.ResponseDecisionValue,
        };
        if (params.OverruleReason) payload['humanOverruleReason'] = params.OverruleReason;
        if (params.ExtensionReason) payload['extensionReason'] = params.ExtensionReason;

        request.Status = params.TargetStatus;
        request.ResponseByUserID = params.StewardUser.ID;
        request.RespondedAt = new Date();
        request.ResponseSource = params.ResponseSource;
        // Finding 1014 / 596: never fabricate default fallback response text.
        request.Response = params.ResponseText || params.OverruleReason || params.ExtensionReason || null;
        request.ResponseData = JSON.stringify(payload);

        const saved = await request.Save();
        if (!saved) {
            return {
                RequestID: request.ID,
                Succeeded: false,
                ErrorMessage: request.LatestResult?.CompleteMessage || `Failed to save settlement for request '${request.ID}'.`,
                RecordedStatus: null,
            };
        }

        return { RequestID: request.ID, Succeeded: true, ErrorMessage: null, RecordedStatus: request.Status };
    } catch (err) {
        return { RequestID: params.RequestID, Succeeded: false, ErrorMessage: err instanceof Error ? err.message : String(err), RecordedStatus: null };
    }
}

export function MapDecisionToRequestStatus(decision: ProposalSettlementDecision): MJAIAgentRequestEntity['Status'] {
    switch (decision) {
        case 'Approved': return 'Approved';
        case 'Rejected': return 'Rejected';
        case 'Provisional': return 'Responded';
    }
}

export function MapDecisionToResponseDataValue(decision: ProposalSettlementDecision): string {
    switch (decision) {
        case 'Approved': return 'approved';
        case 'Rejected': return 'rejected';
        case 'Provisional': return 'provisional';
    }
}
