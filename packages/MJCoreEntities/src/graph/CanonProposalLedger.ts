/**
 * @fileoverview Canon Proposal Ledger — single shared write path for every Canon and semantic-graph
 * proposer (Slice 4.2, D43, D68, Frozen Test #8).
 *
 * Every proposer writes `Proposed` graph rows through this ledger so:
 * 1. Every candidate change appears in `MJ: AI Agent Learning Cycle Proposals` with a SHA-256
 *    `ClaimHash`, monotonic `SourceTrustCeiling`, `ProblemKey`, `Rationale`, and structured
 *    `ProposedPayload`, plus exclusive-arc `MJ: AI Agent Learning Cycle Proposal Sources` rows.
 * 2. Every graph concept or edge created by a proposer is linked directly to its proposal via
 *    `AppliedGraphConceptID` / `AppliedGraphEdgeID` (and lookup helpers traverse from the graph
 *    row back to its proposal).
 * 3. No proposer can write an `Approved` or `Applied` proposal through the ledger (Frozen Test #8).
 * 4. D43 source-retraction reviews raise a `'Source Retraction'` proposal and a non-waking
 *    `MJ: AI Agent Requests` row owned by `Canon Reviewer` (`OriginatingAgentRunID = null`) in the
 *    same transaction as evidence retraction, never auto-deleting or auto-deprecating the concept.
 *
 * @module @memberjunction/core-entities
 */

import {
    type IMetadataProvider,
    LogError,
    RunView,
    type UserInfo,
} from '@memberjunction/core';
import {
    ComputeContentHashAsync,
    EscapeSQLString,
    NormalizeUUID,
    UUIDsEqual,
} from '@memberjunction/global';
import type {
    MJAIAgentEntity,
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentRequestEntity,
    MJAIAgentRequestTypeEntity,
} from '../generated/entity_subclasses';

/** Entity name constants used by the Canon proposal ledger. */
export const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
export const PROPOSAL_SOURCE_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
export const AGENT_REQUESTS_ENTITY = 'MJ: AI Agent Requests';
export const AGENT_REQUEST_TYPES_ENTITY = 'MJ: AI Agent Request Types';

/** Metadata name and seeded ID of the disabled governance agent owning Canon review requests. */
export const CANON_REVIEWER_AGENT_NAME = 'Canon Reviewer';
export const CANON_REVIEWER_AGENT_ID = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411';

/** Seeded request type names and IDs for non-waking Canon governance requests. */
export const LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME = 'Learning Cycle Proposal Approval';
export const LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID = 'D0DBD465-620A-445B-AB3C-EC93C3CA244D';
export const CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME = 'Canon Source Retraction Review';
export const CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID = '2ECB140B-1350-4F25-9E16-FA58F65AB7F9';
export const CANON_AUDIT_REQUEST_TYPE_NAME = 'Canon Judged Precision Audit';
export const CANON_AUDIT_REQUEST_TYPE_ID = '0F490110-3A9D-4073-8093-97B077F40A15';

/** Named key in `ResponseSchema` JSON binding a review request to its ledger proposal for synchronous settlement. */
export const CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY = 'canonProposalSettlement';

/** Named key in `MJ: Graph Edges.Attributes` JSON recording the originating proposal ID when present. */
export const GRAPH_EDGE_ORIGIN_PROPOSAL_ATTRIBUTE_KEY = 'originProposalId';

const NON_WAKING_REQUEST_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set([
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_AUDIT_REQUEST_TYPE_NAME.toLowerCase(),
]);

const NON_WAKING_REQUEST_TYPE_IDS: readonly string[] = [
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CANON_AUDIT_REQUEST_TYPE_ID,
];

const PROPOSAL_SETTLEMENT_REQUEST_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set([
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME.toLowerCase(),
]);

const PROPOSAL_SETTLEMENT_REQUEST_TYPE_IDS: readonly string[] = [
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
];

/** Derived entity value-list types — never hand-copied. */
export type CanonProposalType = MJAIAgentLearningCycleProposalEntity['ProposalType'];
export type CanonProposalSamplerStrategy = MJAIAgentLearningCycleProposalEntity['SamplerStrategy'];
export type CanonProposalTrustCeiling = MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];
export type CanonProposalStatus = MJAIAgentLearningCycleProposalEntity['Status'];
export type CanonProposalSourceRole = MJAIAgentLearningCycleProposalSourceEntity['Role'];
export type CanonProposalSourceTrustTier = MJAIAgentLearningCycleProposalSourceEntity['TrustTierAtSnapshot'];

/** Allowed initial ledger statuses for proposer writes (Frozen Test #8: never Approved/Applied). */
export type ProposerInitialStatus = Extract<CanonProposalStatus, 'Draft' | 'Awaiting Approval'>;

const ALLOWED_PROPOSER_INITIAL_STATUSES: ReadonlySet<string> = new Set<ProposerInitialStatus>(['Draft', 'Awaiting Approval']);

const MAX_TITLE_LENGTH = 255; // Matches AIAgentLearningCycleProposal.Title NVARCHAR(255)
const MAX_PROBLEM_KEY_LENGTH = 200; // Matches AIAgentLearningCycleProposal.ProblemKey NVARCHAR(200)
const DEFAULT_REVIEW_REQUEST_PRIORITY = 60; // Slightly above standard 50 so Canon governance reviews surface cleanly

const TRUST_TIER_RANK: Record<CanonProposalTrustCeiling, number> = {
    'Untrusted External': 0,
    'Provisional User': 1,
    'Verified Active': 2,
    'Approved Canon': 3,
};

/** Exclusive-arc source reference guaranteed to satisfy `CK_ProposalSource_OneTarget`. */
export type CanonProposalSourceInput =
    | { readonly Kind: 'Note'; readonly NoteID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier }
    | { readonly Kind: 'AgentRun'; readonly AgentRunID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier }
    | { readonly Kind: 'ConversationDetail'; readonly ConversationDetailID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier }
    | { readonly Kind: 'GraphConcept'; readonly GraphConceptID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier }
    | { readonly Kind: 'GraphEdge'; readonly GraphEdgeID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier }
    | { readonly Kind: 'Record'; readonly EntityID: string; readonly RecordID: string; readonly Role: CanonProposalSourceRole; readonly TrustTier: CanonProposalSourceTrustTier };

/** Structured settlement metadata embedded in an `MJ: AI Agent Requests.ResponseSchema` JSON document. */
export interface CanonProposalSettlementMetadata {
    readonly proposalId: string;
    readonly proposalType: CanonProposalType;
    readonly graphId?: string | null;
    readonly conceptId?: string | null;
    readonly edgeId?: string | null;
}

/** Strongly-typed JSON value used for `ProposedPayload` and `ResponseSchema` objects. */
export type ProposalJsonPrimitive = string | number | boolean | null;
export type ProposalJsonValue =
    | ProposalJsonPrimitive
    | readonly ProposalJsonValue[]
    | { readonly [key: string]: ProposalJsonValue | undefined };
export type ProposalJsonObject = { readonly [key: string]: ProposalJsonValue | undefined };

/** Optional review-request configuration when raising a non-waking `MJ: AI Agent Requests` row alongside a proposal. */
export interface CreateProposalReviewRequestOptions {
    /** Request type name to resolve (`'Learning Cycle Proposal Approval'` or `'Canon Source Retraction Review'`). */
    readonly RequestTypeName: typeof LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME | typeof CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME;
    /** Prompt text shown to the human reviewer in MJ's agent request inbox. */
    readonly RequestText: string;
    /** Optional target reviewer user ID; null targets the unassigned steward inbox (for Owner callers). */
    readonly RequestForUserID?: string | null;
    /** Optional request priority (1–100, default 60). */
    readonly Priority?: number;
    /** Optional JSON-serializable response form object (`canonProposalSettlement` is attached automatically). */
    readonly ResponseSchemaObject?: ProposalJsonObject;
}

/** Input to {@link RecordCanonProposal}. */
export interface RecordCanonProposalInput {
    readonly ProposalType: CanonProposalType;
    readonly SamplerStrategy: CanonProposalSamplerStrategy;
    readonly Title: string;
    readonly Claim: string;
    readonly Rationale: string;
    readonly ProblemKey: string;
    readonly ProblemSummary?: string | null;
    readonly TestablePrediction?: string | null;
    /** Structured payload object serialized into `ProposedPayload` JSON. */
    readonly ProposedPayload: ProposalJsonObject;
    /** Optional target graph ID folded into `ClaimHash` when `ClaimHash` is not supplied. */
    readonly GraphID?: string | null;
    /** Optional precomputed 64-char SHA-256 hex digest; computed deterministically when omitted. */
    readonly ClaimHash?: string;
    /** Upper bound trust ceiling before taking the monotonic minimum across `Sources`. */
    readonly SourceTrustCeiling?: CanonProposalTrustCeiling;
    /** Initial ledger status; defaults to `'Awaiting Approval'`. Refuses `'Approved'` / `'Applied'` (Frozen Test #8). */
    readonly InitialStatus?: ProposerInitialStatus;
    readonly LearningCycleID?: string | null;
    readonly TargetAgentID?: string | null;
    readonly CompanyID?: string | null;
    readonly UserID?: string | null;
    readonly PrimaryScopeEntityID?: string | null;
    readonly PrimaryScopeRecordID?: string | null;
    readonly ProposingModelID?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly AppliedNoteID?: string | null;
    readonly AppliedSkillID?: string | null;
    readonly AppliedEntityID?: string | null;
    readonly AppliedRecordID?: string | null;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ReviewRequest?: CreateProposalReviewRequestOptions;
}

/** Result returned by {@link RecordCanonProposal}. */
export interface RecordedCanonProposal {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly ProposalID: string;
    readonly SourceIDs: string[];
    readonly ApprovalRequestID: string | null;
    readonly ClaimHash: string;
}

/** Input to {@link RaiseCanonSourceRetractionReview} (D43). */
export interface RaiseCanonSourceRetractionInput {
    readonly GraphID: string;
    readonly ConceptID: string;
    readonly ConceptName: string;
    readonly RetractedEntityName: string;
    readonly RetractedRecordIDs: readonly string[];
    readonly RequestForUserID?: string | null;
}

/** Result returned by {@link RaiseCanonSourceRetractionReview} (D43). */
export interface RaisedCanonSourceRetractionReview {
    readonly ProposalID: string;
    readonly ApprovalRequestID: string;
    readonly AlreadyExisted: boolean;
}

/** True when `requestTypeName` is a non-waking Canon governance request type. */
export function IsNonWakingCanonRequestTypeName(requestTypeName: string | null | undefined): boolean {
    return typeof requestTypeName === 'string' && NON_WAKING_REQUEST_TYPE_NAMES_LOWER.has(requestTypeName.trim().toLowerCase());
}

/** True when `requestTypeID` matches a seeded non-waking Canon governance request type ID. */
export function IsNonWakingCanonRequestTypeID(requestTypeID: string | null | undefined): boolean {
    if (!requestTypeID) {
        return false;
    }
    return NON_WAKING_REQUEST_TYPE_IDS.some((id) => UUIDsEqual(id, requestTypeID));
}

/** True when a request carries a proposal-settlement request type (by name or seeded ID). */
export function IsCanonProposalSettlementRequestType(
    requestTypeName: string | null | undefined,
    requestTypeID: string | null | undefined,
): boolean {
    if (typeof requestTypeName === 'string' && PROPOSAL_SETTLEMENT_REQUEST_TYPE_NAMES_LOWER.has(requestTypeName.trim().toLowerCase())) {
        return true;
    }
    if (requestTypeID && PROPOSAL_SETTLEMENT_REQUEST_TYPE_IDS.some((id) => UUIDsEqual(id, requestTypeID))) {
        return true;
    }
    return false;
}

/** True when `agentID` or `agentName` identifies the disabled `Canon Reviewer` governance agent. */
export function IsCanonReviewerAgent(agentID: string | null | undefined, agentName?: string | null): boolean {
    if (agentID && UUIDsEqual(agentID, CANON_REVIEWER_AGENT_ID)) {
        return true;
    }
    return typeof agentName === 'string' && agentName.trim().toLowerCase() === CANON_REVIEWER_AGENT_NAME.toLowerCase();
}

/**
 * Computes the monotonic minimum trust tier across all sources and an optional declared ceiling.
 * Fails closed to `'Untrusted External'` when no tier is supplied.
 */
export function ComputeMonotonicSourceTrustCeiling(
    tiers: readonly CanonProposalSourceTrustTier[],
    declaredCeiling?: CanonProposalTrustCeiling,
): CanonProposalTrustCeiling {
    const all: CanonProposalTrustCeiling[] = [...tiers];
    if (declaredCeiling) {
        all.push(declaredCeiling);
    }
    if (all.length === 0) {
        return 'Untrusted External';
    }
    let lowest: CanonProposalTrustCeiling = 'Approved Canon';
    for (const tier of all) {
        if (TRUST_TIER_RANK[tier] < TRUST_TIER_RANK[lowest]) {
            lowest = tier;
        }
    }
    return lowest;
}

/** Computes a deterministic 64-character SHA-256 hex digest for proposal deduplication. */
export async function ComputeCanonProposalClaimHash(
    proposalType: CanonProposalType,
    graphID: string | null | undefined,
    canonicalClaim: string,
): Promise<string> {
    return ComputeContentHashAsync({
        proposalType,
        graphID: graphID ? NormalizeUUID(graphID) : '',
        claim: canonicalClaim.trim().toLowerCase(),
    });
}

/** True when `provider` exposes the proposal ledger entity metadata. */
export function HasProposalLedgerEntity(provider: IMetadataProvider): boolean {
    return typeof provider.EntityByName === 'function' && provider.EntityByName(PROPOSAL_LEDGER_ENTITY) != null;
}

function clampString(value: string, maxLen: number): string {
    const trimmed = value.trim();
    return trimmed.length <= maxLen ? trimmed : trimmed.slice(0, maxLen);
}

function assertProposerInitialStatus(status: string): ProposerInitialStatus {
    if (!ALLOWED_PROPOSER_INITIAL_STATUSES.has(status)) {
        throw new Error(
            `Frozen Test #8 violation: proposers may only write '${Array.from(ALLOWED_PROPOSER_INITIAL_STATUSES).join("' or '")}' proposals to the ledger; received '${status}'.`,
        );
    }
    return status as ProposerInitialStatus;
}

function isOwnerUser(user: UserInfo): boolean {
    return user.Type?.trim().toLowerCase() === 'owner';
}

/**
 * Writes a proposal row to `MJ: AI Agent Learning Cycle Proposals`, its exclusive-arc source rows
 * to `MJ: AI Agent Learning Cycle Proposal Sources`, and optionally a linked non-waking
 * `MJ: AI Agent Requests` review request.
 */
export async function RecordCanonProposal(
    input: RecordCanonProposalInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordedCanonProposal> {
    const initialStatus = assertProposerInitialStatus(input.InitialStatus ?? 'Awaiting Approval');
    const title = clampString(input.Title, MAX_TITLE_LENGTH);
    const claim = input.Claim.trim();
    const rationale = input.Rationale.trim();
    const problemKey = clampString(input.ProblemKey, MAX_PROBLEM_KEY_LENGTH);
    if (!title || !claim || !rationale || !problemKey) {
        throw new Error('RecordCanonProposal requires non-empty Title, Claim, Rationale, and ProblemKey.');
    }

    const claimHash = input.ClaimHash ?? (await ComputeCanonProposalClaimHash(input.ProposalType, input.GraphID, `${problemKey}|${claim}`));
    const sources = input.Sources ?? [];
    const trustCeiling = ComputeMonotonicSourceTrustCeiling(
        sources.map((s) => s.TrustTier),
        input.SourceTrustCeiling,
    );

    const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
    proposal.NewRecord();
    proposal.LearningCycleID = input.LearningCycleID ?? null;
    proposal.TargetAgentID = input.TargetAgentID ?? null;
    proposal.CompanyID = input.CompanyID ?? null;
    proposal.UserID = input.UserID ?? null;
    proposal.PrimaryScopeEntityID = input.PrimaryScopeEntityID ?? null;
    proposal.PrimaryScopeRecordID = input.PrimaryScopeRecordID ?? null;
    proposal.ProposalType = input.ProposalType;
    proposal.SamplerStrategy = input.SamplerStrategy;
    proposal.Title = title;
    proposal.Claim = claim;
    proposal.TestablePrediction = input.TestablePrediction ?? null;
    proposal.ProposedPayload = JSON.stringify(input.ProposedPayload);
    proposal.ClaimHash = claimHash;
    proposal.SourceTrustCeiling = trustCeiling;
    proposal.ProblemKey = problemKey;
    proposal.ProblemSummary = input.ProblemSummary ?? null;
    proposal.Rationale = rationale;
    proposal.ProposingModelID = input.ProposingModelID ?? null;
    proposal.Status = initialStatus;
    proposal.AppliedGraphConceptID = input.AppliedGraphConceptID ?? null;
    proposal.AppliedGraphEdgeID = input.AppliedGraphEdgeID ?? null;
    proposal.AppliedNoteID = input.AppliedNoteID ?? null;
    proposal.AppliedSkillID = input.AppliedSkillID ?? null;
    proposal.AppliedEntityID = input.AppliedEntityID ?? null;
    proposal.AppliedRecordID = input.AppliedRecordID ?? null;

    if (!(await proposal.Save())) {
        const msg = `RecordCanonProposal failed saving '${title}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }

    const sourceIDs: string[] = [];
    for (const src of sources) {
        const sourceRow = await saveProposalSource(proposal.ID, src, contextUser, provider);
        sourceIDs.push(sourceRow.ID);
    }

    let approvalRequestID: string | null = null;
    if (input.ReviewRequest) {
        const request = await createNonWakingProposalReviewRequest(proposal, input.GraphID ?? null, input.ReviewRequest, contextUser, provider);
        approvalRequestID = request.ID;
        proposal.ApprovalRequestID = approvalRequestID;
        if (!(await proposal.Save())) {
            const msg = `RecordCanonProposal failed linking ApprovalRequestID '${approvalRequestID}' to proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
    }

    return {
        Proposal: proposal,
        ProposalID: proposal.ID,
        SourceIDs: sourceIDs,
        ApprovalRequestID: approvalRequestID,
        ClaimHash: claimHash,
    };
}

async function saveProposalSource(
    proposalID: string,
    src: CanonProposalSourceInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalSourceEntity> {
    const row = await provider.GetEntityObject<MJAIAgentLearningCycleProposalSourceEntity>(PROPOSAL_SOURCE_ENTITY, contextUser);
    row.NewRecord();
    row.ProposalID = proposalID;
    row.Role = src.Role;
    row.TrustTierAtSnapshot = src.TrustTier;

    switch (src.Kind) {
        case 'Note':
            row.SourceNoteID = src.NoteID;
            break;
        case 'AgentRun':
            row.SourceAgentRunID = src.AgentRunID;
            break;
        case 'ConversationDetail':
            row.SourceConversationDetailID = src.ConversationDetailID;
            break;
        case 'GraphConcept':
            row.SourceGraphConceptID = src.GraphConceptID;
            break;
        case 'GraphEdge':
            row.SourceGraphEdgeID = src.GraphEdgeID;
            break;
        case 'Record':
            row.SourceEntityID = src.EntityID;
            row.SourceRecordID = src.RecordID;
            break;
    }

    if (!(await row.Save())) {
        const msg = `RecordCanonProposal failed saving proposal source (${src.Kind}) for proposal '${proposalID}': ${row.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return row;
}

/**
 * Raises a non-waking `MJ: AI Agent Requests` review request linked to `proposal`, owned by the
 * disabled `Canon Reviewer` agent with `OriginatingAgentRunID = null` and `OriginatingTaskID = null`.
 */
export async function CreateProposalReviewRequest(
    proposal: MJAIAgentLearningCycleProposalEntity,
    graphID: string | null,
    options: CreateProposalReviewRequestOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentRequestEntity> {
    const request = await createNonWakingProposalReviewRequest(proposal, graphID, options, contextUser, provider);
    proposal.ApprovalRequestID = request.ID;
    if (!(await proposal.Save())) {
        const msg = `CreateProposalReviewRequest failed linking request '${request.ID}' to proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return request;
}

async function createNonWakingProposalReviewRequest(
    proposal: MJAIAgentLearningCycleProposalEntity,
    graphID: string | null,
    options: CreateProposalReviewRequestOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentRequestEntity> {
    // Sequential lookups avoid dangling sibling queries if called inside an active entity transaction.
    const agentID = await resolveCanonReviewerAgentID(contextUser, provider);
    const requestTypeID = await resolveRequestTypeID(options.RequestTypeName, contextUser, provider);

    const settlementMeta: CanonProposalSettlementMetadata = {
        proposalId: proposal.ID,
        proposalType: proposal.ProposalType,
        graphId: graphID,
        conceptId: proposal.AppliedGraphConceptID ?? null,
        edgeId: proposal.AppliedGraphEdgeID ?? null,
    };
    const responseSchema = {
        ...(options.ResponseSchemaObject ?? {}),
        [CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY]: settlementMeta,
    };

    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, contextUser);
    request.NewRecord();
    request.AgentID = agentID;
    request.RequestTypeID = requestTypeID;
    request.RequestedAt = new Date();
    // Respect MJAIAgentRequestEntityServer ownership: non-Owner users may only create requests for themselves.
    request.RequestForUserID = options.RequestForUserID !== undefined
        ? options.RequestForUserID
        : (isOwnerUser(contextUser) ? null : contextUser.ID);
    request.Status = 'Requested';
    request.Priority = options.Priority ?? DEFAULT_REVIEW_REQUEST_PRIORITY;
    request.Request = options.RequestText;
    request.ResponseSchema = JSON.stringify(responseSchema);
    request.OriginatingAgentRunID = null;
    request.OriginatingAgentRunStepID = null;
    request.OriginatingTaskID = null;

    if (!(await request.Save())) {
        const msg = `Failed to create Canon proposal review request (${options.RequestTypeName}) for proposal '${proposal.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return request;
}

async function resolveCanonReviewerAgentID(contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJAIAgentEntity, 'ID' | 'Name'>>(
        {
            EntityName: 'MJ: AI Agents',
            Fields: ['ID', 'Name'],
            ExtraFilter: `[Name] = '${EscapeSQLString(CANON_REVIEWER_AGENT_NAME)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`CanonProposalLedger: failed resolving agent '${CANON_REVIEWER_AGENT_NAME}': ${res.ErrorMessage}`);
    }
    const id = res.Results?.[0]?.ID;
    if (!id) {
        throw new Error(`CanonProposalLedger: required agent '${CANON_REVIEWER_AGENT_NAME}' was not found in MJ: AI Agents.`);
    }
    return id;
}

async function resolveRequestTypeID(requestTypeName: string, contextUser: UserInfo, provider: IMetadataProvider): Promise<string> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJAIAgentRequestTypeEntity, 'ID' | 'Name'>>(
        {
            EntityName: AGENT_REQUEST_TYPES_ENTITY,
            Fields: ['ID', 'Name'],
            ExtraFilter: `[Name] = '${EscapeSQLString(requestTypeName)}'`,
            MaxRows: 1,
            ResultType: 'simple',
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`CanonProposalLedger: failed resolving request type '${requestTypeName}': ${res.ErrorMessage}`);
    }
    const id = res.Results?.[0]?.ID;
    if (!id) {
        throw new Error(`CanonProposalLedger: required request type '${requestTypeName}' was not found in ${AGENT_REQUEST_TYPES_ENTITY}.`);
    }
    return id;
}

/**
 * Finds all proposal ledger rows linked to a `MJ: Graph Concepts` row via `AppliedGraphConceptID`.
 */
export async function FindProposalsForGraphConcept(
    conceptID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[AppliedGraphConceptID] = '${EscapeSQLString(conceptID)}'`,
            OrderBy: '__mj_CreatedAt DESC',
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`FindProposalsForGraphConcept failed for concept '${conceptID}': ${res.ErrorMessage}`);
    }
    return res.Results ?? [];
}

/**
 * Finds all proposal ledger rows linked to a `MJ: Graph Edges` row via `AppliedGraphEdgeID`.
 */
export async function FindProposalsForGraphEdge(
    edgeID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalEntity[]> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[AppliedGraphEdgeID] = '${EscapeSQLString(edgeID)}'`,
            OrderBy: '__mj_CreatedAt DESC',
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`FindProposalsForGraphEdge failed for edge '${edgeID}': ${res.ErrorMessage}`);
    }
    return res.Results ?? [];
}

/**
 * Finds the proposal ledger row linked to an `MJ: AI Agent Requests` row via `ApprovalRequestID`.
 */
export async function FindProposalForApprovalRequest(
    requestID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalEntity | null> {
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<MJAIAgentLearningCycleProposalEntity>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[ApprovalRequestID] = '${EscapeSQLString(requestID)}'`,
            MaxRows: 1,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`FindProposalForApprovalRequest failed for request '${requestID}': ${res.ErrorMessage}`);
    }
    return res.Results?.[0] ?? null;
}

/**
 * D43: Raises a `'Source Retraction'` ledger proposal and a non-waking `Canon Source Retraction Review`
 * request when an `Approved` concept in a Canon graph loses its last `SourcedFrom` document.
 *
 * Idempotent while an open `'Source Retraction'` proposal already exists for the concept.
 * Intended to execute inside the caller's active `RunInEntityTransaction` so edge retraction and
 * review-request creation commit or roll back atomically.
 */
export async function RaiseCanonSourceRetractionReview(
    input: RaiseCanonSourceRetractionInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RaisedCanonSourceRetractionReview> {
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ApprovalRequestID'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'ApprovalRequestID'],
            ExtraFilter:
                `[AppliedGraphConceptID] = '${EscapeSQLString(input.ConceptID)}' ` +
                `AND [SamplerStrategy] = 'Source Retraction' ` +
                `AND [Status] IN ('Draft', 'Awaiting Approval')`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        contextUser,
    );
    if (!existingRes.Success) {
        throw new Error(`RaiseCanonSourceRetractionReview failed checking open retraction proposals: ${existingRes.ErrorMessage}`);
    }
    const open = existingRes.Results?.[0];
    if (open && open.ApprovalRequestID) {
        return {
            ProposalID: open.ID,
            ApprovalRequestID: open.ApprovalRequestID,
            AlreadyExisted: true,
        };
    }

    const problemKey = clampString(`canon:source-retraction:${NormalizeUUID(input.GraphID)}:${NormalizeUUID(input.ConceptID)}`, MAX_PROBLEM_KEY_LENGTH);
    const retractedList = input.RetractedRecordIDs.slice(0, 10).join(', ');
    const requestText =
        `Approved Canon concept "${input.ConceptName}" (${input.ConceptID}) lost its last SourcedFrom source document ` +
        `during retraction of ${input.RetractedEntityName} (${retractedList}). ` +
        `Per D43, the concept was kept and never auto-deprecated. ` +
        `Choose whether to attach a replacement source (keeps the concept Approved) or deprecate the concept.`;

    const recorded = await RecordCanonProposal(
        {
            ProposalType: 'Deprecate Concept',
            SamplerStrategy: 'Source Retraction',
            GraphID: input.GraphID,
            Title: `Source retracted for Approved Canon concept "${input.ConceptName}"`,
            Claim: `Approved Canon concept "${input.ConceptName}" has no remaining SourcedFrom evidence after ${input.RetractedEntityName} retraction.`,
            Rationale:
                'D43 source retraction review: an Approved concept in a Canon graph is kept when its last source document is deleted; a person must decide whether to provide a new source or deprecate it.',
            ProblemKey: problemKey,
            SourceTrustCeiling: 'Approved Canon',
            AppliedGraphConceptID: input.ConceptID,
            ProposedPayload: {
                proposalKind: 'SourceRetraction',
                graphId: input.GraphID,
                conceptId: input.ConceptID,
                conceptName: input.ConceptName,
                retractedEntityName: input.RetractedEntityName,
                retractedRecordIds: [...input.RetractedRecordIDs],
            },
            Sources: [
                {
                    Kind: 'GraphConcept',
                    GraphConceptID: input.ConceptID,
                    Role: 'Bridge Node',
                    TrustTier: 'Approved Canon',
                },
            ],
            ReviewRequest: {
                RequestTypeName: CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME,
                RequestText: requestText,
                RequestForUserID: input.RequestForUserID,
                Priority: 75, // High priority: Approved Canon concept is now sourceless
                ResponseSchemaObject: {
                    title: `Source Retracted: ${input.ConceptName}`,
                    description: 'Select whether to attach a replacement source or deprecate this Approved Canon concept.',
                    questions: [
                        {
                            id: 'action',
                            label: 'Disposition for this Approved Canon concept',
                            required: true,
                            type: {
                                type: 'radio',
                                options: [
                                    { value: 'attach_source', label: 'Attach a new source (keep Approved)' },
                                    { value: 'deprecate', label: 'Deprecate concept' },
                                ],
                            },
                        },
                        {
                            id: 'replacementSourceNote',
                            label: 'Replacement source reference or steward rationale',
                            required: false,
                            type: { type: 'textarea' },
                        },
                    ],
                },
            },
        },
        contextUser,
        provider,
    );

    if (!recorded.ApprovalRequestID) {
        throw new Error(`RaiseCanonSourceRetractionReview: expected ApprovalRequestID for proposal '${recorded.ProposalID}'.`);
    }

    return {
        ProposalID: recorded.ProposalID,
        ApprovalRequestID: recorded.ApprovalRequestID,
        AlreadyExisted: false,
    };
}
