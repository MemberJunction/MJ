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
    CompositeKey,
    type IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ComputeContentHashAsync,
    EscapeSQLString,
    GetGlobalObjectStore,
    NormalizeUUID,
    SafeJSONParse,
    UUIDsEqual,
} from '@memberjunction/global';
import { GraphEngine } from './GraphEngine';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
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
export const CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME = 'Canon Instance Constraint Conflict';
export const CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID = 'CF1A53B5-F99C-4A8B-BF56-2D9A151ACFB1';
export const CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME = 'Canon Constraint Dispute Review';
export const CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID = 'F9BB212C-958E-47CB-809B-FBAF0D75778D';

/** Named key in `ResponseSchema` JSON binding a review request to its ledger proposal for synchronous settlement. */
export const CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY = 'canonProposalSettlement';

/** Named key in `ResponseSchema` JSON binding a D62 owner-first instance-constraint conflict request. */
export const CANON_INSTANCE_CONFLICT_SCHEMA_KEY = 'canonInstanceConstraintConflict';

/** Named key in `ResponseSchema` JSON binding a D62 steward dispute escalation request. */
export const CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY = 'canonConstraintDispute';

/** Named key in `MJ: Graph Edges.Attributes` JSON recording the originating proposal ID when present. */
export const GRAPH_EDGE_ORIGIN_PROPOSAL_ATTRIBUTE_KEY = 'originProposalId';

/**
 * Server-only operation key authorizing stamping `ApprovalRequestID` on a proposal inside the same
 * transaction that creates its Canon review request (Finding 448).
 */
export const GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION = 'Canon.LearningCycleProposal.BindApprovalRequest';

/**
 * Server-only operation key authorizing withdrawing/rolling back an open proposal and canceling its
 * linked open `MJ: AI Agent Requests` review request in the same transaction (Findings 450, 451, 460).
 */
export const GRAPH_PROPOSAL_WITHDRAW_OPERATION = 'Canon.LearningCycleProposal.Withdraw';

/**
 * Server-only operation key authorizing detaching `AppliedGraphConceptID` / `AppliedGraphEdgeID` on
 * historical proposal rows when the referenced graph concept or edge is deleted (Findings 455 & 457).
 */
export const GRAPH_PROPOSAL_DETACH_TARGET_OPERATION = 'Canon.LearningCycleProposal.DetachTarget';

/**
 * Server-only operation key authorizing attaching initial `MJ: AI Agent Learning Cycle Proposal Sources`
 * rows inside `RecordCanonProposal` while the parent proposal is created (Finding 451).
 */
export const GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION = 'Canon.LearningCycleProposal.CreateInitialSources';

/**
 * Server-only operation key raised ONLY by `MJAIAgentRequestEntityServer` when a verified registered
 * human-task provider answers a Canon review request (Finding 463; replaces exported boolean bypass).
 */
export const GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION = 'Canon.LearningCycleProposal.HumanTaskProviderAnswer';

/**
 * Private, unexported scope key & global-store nonce registry recording the exact `ApprovalRequestID`
 * created by `RecordCanonProposal` / `CreateProposalReviewRequest` inside the active transaction scope
 * (Finding 501). Runs on `ServerOperationScopeManager` (Node `AsyncLocalStorage`-backed, browser-safe)
 * so concurrent transactions stay isolated and callers cannot forge a bind scope for an unrelated request.
 */
const LEDGER_CREATED_APPROVAL_REQUEST_SCOPE_KEY = '__MJ_INTERNAL_CANON_LEDGER_CREATED_APPROVAL_REQUEST__';
const GLOBAL_KEY_LEDGER_CREATED_REQUEST_NONCES = '___MJ_CANON_LEDGER_CREATED_REQUEST_NONCES___';
let ledgerNonceCounter = 0;

function getLedgerCreatedRequestMap(): Map<string, string> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_LEDGER_CREATED_REQUEST_NONCES];
        if (existing instanceof Map) {
            return existing as Map<string, string>;
        }
        const created = new Map<string, string>();
        store[GLOBAL_KEY_LEDGER_CREATED_REQUEST_NONCES] = created;
        return created;
    }
    return new Map<string, string>();
}

async function runWithLedgerCreatedApprovalRequestScope<T>(
    requestID: string,
    userId: string,
    fn: () => Promise<T>,
): Promise<T> {
    const nonce = `canon-req-${++ledgerNonceCounter}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const registry = getLedgerCreatedRequestMap();
    registry.set(nonce, requestID);
    try {
        return await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: LEDGER_CREATED_APPROVAL_REQUEST_SCOPE_KEY,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId,
                operationToken: nonce,
            },
            fn,
        );
    } finally {
        registry.delete(nonce);
    }
}

/**
 * Returns the `ApprovalRequestID` recorded by the Canon proposal ledger in the active
 * async transaction scope, or `null` when no ledger-created request is bound in this scope
 * (Finding 501). Read-only: only `RecordCanonProposal` and `CreateProposalReviewRequest`
 * may establish this scope.
 */
export function GetActiveLedgerCreatedApprovalRequestID(): string | null {
    const frame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [LEDGER_CREATED_APPROVAL_REQUEST_SCOPE_KEY],
        PROPOSAL_LEDGER_ENTITY,
    );
    const nonce = frame?.operationToken;
    if (!nonce) {
        return null;
    }
    return getLedgerCreatedRequestMap().get(nonce) ?? null;
}

const RETRACTED_CONCEPT_STATUSES: ReadonlySet<MJGraphConceptEntity['Status']> = new Set(['Deprecated', 'Rejected']);
const RETRACTED_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set(['Rejected']);

const NON_WAKING_REQUEST_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set([
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_AUDIT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME.toLowerCase(),
]);

const NON_WAKING_REQUEST_TYPE_IDS: readonly string[] = [
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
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

/** True when `requestTypeID` matches a seeded proposal-settlement request type ID (Finding 413). */
export function IsCanonProposalSettlementRequestTypeID(requestTypeID: string | null | undefined): boolean {
    if (!requestTypeID) {
        return false;
    }
    return PROPOSAL_SETTLEMENT_REQUEST_TYPE_IDS.some((id) => UUIDsEqual(id, requestTypeID));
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
    return IsCanonProposalSettlementRequestTypeID(requestTypeID);
}

/** True when `agentID` matches the fixed seeded `Canon Reviewer` governance agent UUID (Finding 413). */
export function IsCanonReviewerAgentID(agentID: string | null | undefined): boolean {
    return Boolean(agentID && UUIDsEqual(agentID, CANON_REVIEWER_AGENT_ID));
}

/** True when `agentID` or `agentName` identifies the disabled `Canon Reviewer` governance agent. */
export function IsCanonReviewerAgent(agentID: string | null | undefined, agentName?: string | null): boolean {
    if (IsCanonReviewerAgentID(agentID)) {
        return true;
    }
    return typeof agentName === 'string' && agentName.trim().toLowerCase() === CANON_REVIEWER_AGENT_NAME.toLowerCase();
}

/** Parameters for constructing neutral Canon review request text without leaking hidden concept names (Finding 417). */
export interface NeutralProposalReviewRequestTextParams {
    readonly ProposalType: CanonProposalType;
    readonly GraphID?: string | null;
    readonly ConceptID?: string | null;
    readonly EdgeID?: string | null;
    readonly ProposalID?: string | null;
}

/**
 * Formats neutral `MJ: AI Agent Requests.Request` text referencing only IDs and `ProposalType`
 * (never concept names, descriptions, claims, or synonyms) so non-approvers reading agent requests
 * never learn a hidden concept's name or wording (Finding 417).
 */
export function FormatNeutralProposalReviewRequestText(params: NeutralProposalReviewRequestTextParams): string {
    const parts: string[] = [`type='${params.ProposalType}'`];
    if (params.GraphID) {
        parts.push(`graph='${params.GraphID}'`);
    }
    if (params.ConceptID) {
        parts.push(`concept='${params.ConceptID}'`);
    }
    if (params.EdgeID) {
        parts.push(`edge='${params.EdgeID}'`);
    }
    if (params.ProposalID) {
        parts.push(`proposal='${params.ProposalID}'`);
    }
    return `Canon proposal review required (${parts.join(', ')}). Open the linked proposal record to review details and approve or reject.`;
}

/**
 * Computes the monotonic minimum trust tier across all sources and an optional declared ceiling.
 * Fails closed to `'Untrusted External'` whenever `tiers` (the sources array) is empty (Finding 423).
 */
export function ComputeMonotonicSourceTrustCeiling(
    tiers: readonly CanonProposalSourceTrustTier[],
    declaredCeiling?: CanonProposalTrustCeiling,
): CanonProposalTrustCeiling {
    if (tiers.length === 0) {
        return 'Untrusted External';
    }
    const all: CanonProposalTrustCeiling[] = [...tiers];
    if (declaredCeiling) {
        all.push(declaredCeiling);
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

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonProposalLedger.resolveSystemUser failed: ${msg}`);
        return null;
    }
}

/**
 * Checks whether a previously `Rejected` proposal already exists in `MJ: AI Agent Learning Cycle Proposals`
 * for `claimHash` (D68 / Finding 423) so rejected content is never proposed again.
 */
export async function HasRejectedProposalWithClaimHash(
    claimHash: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!claimHash || claimHash.trim().length === 0) {
        return false;
    }
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID'],
            ExtraFilter: `[ClaimHash] = '${EscapeSQLString(claimHash.trim())}' AND [Status] = 'Rejected'`,
            MaxRows: 1,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`HasRejectedProposalWithClaimHash failed for claimHash '${claimHash}': ${res.ErrorMessage}`);
    }
    return (res.Results?.length ?? 0) > 0;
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

/**
 * Writes a proposal row to `MJ: AI Agent Learning Cycle Proposals`, its exclusive-arc source rows
 * to `MJ: AI Agent Learning Cycle Proposal Sources`, and optionally a linked non-waking
 * `MJ: AI Agent Requests` review request — all atomically in one database transaction (Findings 412,
 * 414, 416, 423, 426).
 */
export async function RecordCanonProposal(
    input: RecordCanonProposalInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordedCanonProposal> {
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `RecordCanonProposal requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write unlinked rows.`,
        );
    }
    const initialStatus = assertProposerInitialStatus(input.InitialStatus ?? 'Awaiting Approval');
    const title = clampString(input.Title, MAX_TITLE_LENGTH);
    const claim = input.Claim.trim();
    const rationale = input.Rationale.trim();
    const problemKey = clampString(input.ProblemKey, MAX_PROBLEM_KEY_LENGTH);
    if (!title || !claim || !rationale || !problemKey) {
        throw new Error('RecordCanonProposal requires non-empty Title, Claim, Rationale, and ProblemKey.');
    }

    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;
    const resolvedGraphID = await resolveProposalTargetGraphID(input, graphsEntityID, contextUser, provider);

    // Finding 463: ALWAYS derive ClaimHash on the server from canonical proposal fields —
    // never trust a caller-supplied ClaimHash to skip D68 rejection dedup.
    const claimHash = await ComputeCanonProposalClaimHash(input.ProposalType, resolvedGraphID, `${problemKey}|${claim}`);

    // D68 / Finding 423: refuse re-proposing claims matching a previously Rejected proposal.
    if (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) {
        throw new Error(
            `D68 duplicate rejection: a proposal with ClaimHash '${claimHash}' was previously Rejected and cannot be proposed again.`,
        );
    }

    const sources = input.Sources ?? [];
    const trustCeiling = ComputeMonotonicSourceTrustCeiling(
        sources.map((s) => s.TrustTier),
        input.SourceTrustCeiling,
    );

    // Record the proposing user immutably inside ProposedPayload (frozen while Awaiting Approval)
    // as well as proposal.UserID so settlement can unconditionally refuse proposer self-approval (Finding 416).
    const payloadWithProposer: ProposalJsonObject = {
        ...input.ProposedPayload,
        ...(resolvedGraphID ? { graphId: resolvedGraphID } : {}),
        proposedByUserId: contextUser.ID,
    };

    // Finding 478: whenever a proposal targets a graph concept/edge or graph scope, always stamp
    // PrimaryScopeEntityID = MJ: Graphs and PrimaryScopeRecordID = graphId so graph Approve holders
    // never lose visibility if the concept/edge is later deleted or retracted.
    const targetsGraphRow = Boolean(input.AppliedGraphConceptID || input.AppliedGraphEdgeID);
    const shouldStampGraphScope =
        Boolean(graphsEntityID && resolvedGraphID) &&
        (targetsGraphRow ||
            !input.PrimaryScopeEntityID ||
            UUIDsEqual(input.PrimaryScopeEntityID, graphsEntityID!));
    const effectivePrimaryScopeEntityID = shouldStampGraphScope
        ? graphsEntityID
        : (input.PrimaryScopeEntityID ?? null);
    const effectivePrimaryScopeRecordID = shouldStampGraphScope
        ? resolvedGraphID
        : (input.PrimaryScopeRecordID ?? null);

    return RunInEntityTransaction(toTransactableProvider(provider), async () => {
        let approvalRequestID: string | null = null;
        if (input.ReviewRequest) {
            const request = await createNonWakingProposalReviewRequest(
                input.ReviewRequest,
                contextUser,
                provider,
            );
            approvalRequestID = request.ID;
        }

        const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, contextUser);
        proposal.NewRecord();
        proposal.LearningCycleID = input.LearningCycleID ?? null;
        proposal.TargetAgentID = input.TargetAgentID ?? null;
        proposal.CompanyID = input.CompanyID ?? null;
        // Finding 449: always stamp UserID from the authenticated caller (ignore caller-supplied UserID).
        proposal.UserID = contextUser.ID;
        proposal.PrimaryScopeEntityID = effectivePrimaryScopeEntityID ?? null;
        proposal.PrimaryScopeRecordID = effectivePrimaryScopeRecordID ?? null;
        proposal.ProposalType = input.ProposalType;
        proposal.SamplerStrategy = input.SamplerStrategy;
        proposal.Title = title;
        proposal.Claim = claim;
        proposal.TestablePrediction = input.TestablePrediction ?? null;
        proposal.ProposedPayload = JSON.stringify(payloadWithProposer);
        proposal.ClaimHash = claimHash;
        proposal.SourceTrustCeiling = trustCeiling;
        proposal.ProblemKey = problemKey;
        proposal.ProblemSummary = input.ProblemSummary ?? null;
        proposal.Rationale = rationale;
        proposal.ProposingModelID = input.ProposingModelID ?? null;
        proposal.Status = initialStatus;
        proposal.ApprovalRequestID = approvalRequestID;
        proposal.AppliedGraphConceptID = input.AppliedGraphConceptID ?? null;
        proposal.AppliedGraphEdgeID = input.AppliedGraphEdgeID ?? null;
        proposal.AppliedNoteID = input.AppliedNoteID ?? null;
        proposal.AppliedSkillID = input.AppliedSkillID ?? null;
        proposal.AppliedEntityID = input.AppliedEntityID ?? null;
        proposal.AppliedRecordID = input.AppliedRecordID ?? null;

        // Findings 448 & 501: stamping ApprovalRequestID on create requires BOTH the server-only bind scope
        // AND the private ledger-created-request scope carrying the exact request ID created in this tx.
        const saved = approvalRequestID
            ? await runWithLedgerCreatedApprovalRequestScope(approvalRequestID, contextUser.ID, () =>
                  ServerOperationScopeManager.Instance.RunWithAuthority(
                      {
                          operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                          source: 'ServerEngine',
                          allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                          userId: contextUser.ID,
                          operationToken: approvalRequestID,
                      },
                      () => proposal.Save(),
                  ),
              )
            : await proposal.Save();
        if (!saved) {
            const msg = `RecordCanonProposal failed saving '${title}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }

        const sourceIDs: string[] = [];
        if (sources.length > 0) {
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_SOURCE_ENTITY],
                    userId: contextUser.ID,
                    targetRecordId: proposal.ID,
                },
                async () => {
                    for (const src of sources) {
                        const sourceRow = await saveProposalSource(proposal.ID, src, contextUser, provider);
                        sourceIDs.push(sourceRow.ID);
                    }
                },
            );
        }

        return {
            Proposal: proposal,
            ProposalID: proposal.ID,
            SourceIDs: sourceIDs,
            ApprovalRequestID: approvalRequestID,
            ClaimHash: claimHash,
        };
    });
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
 * disabled `Canon Reviewer` agent with `OriginatingAgentRunID = null`, `OriginatingTaskID = null`,
 * and `RequestForUserID = null` (addressed to no single user per Finding 416), stamping
 * `proposal.ApprovalRequestID` in the same transaction (Findings 412 & 414).
 */
export async function CreateProposalReviewRequest(
    proposal: MJAIAgentLearningCycleProposalEntity,
    _graphID: string | null,
    options: CreateProposalReviewRequestOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentRequestEntity> {
    return RunInEntityTransaction(toTransactableProvider(provider), async () => {
        const request = await createNonWakingProposalReviewRequest(options, contextUser, provider);
        proposal.ApprovalRequestID = request.ID;
        const saved = await runWithLedgerCreatedApprovalRequestScope(request.ID, contextUser.ID, () =>
            ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                    userId: contextUser.ID,
                    targetRecordId: proposal.ID,
                    operationToken: request.ID,
                },
                () => proposal.Save(),
            ),
        );
        if (!saved) {
            const msg = `CreateProposalReviewRequest failed linking request '${request.ID}' to proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
            LogError(msg);
            throw new Error(msg);
        }
        return request;
    });
}

function resolveSeededRequestTypeID(
    requestTypeName: CreateProposalReviewRequestOptions['RequestTypeName'],
): string {
    if (requestTypeName === CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME) {
        return CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID;
    }
    return LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID;
}

async function createNonWakingProposalReviewRequest(
    options: CreateProposalReviewRequestOptions,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentRequestEntity> {
    const requestTypeID = resolveSeededRequestTypeID(options.RequestTypeName);

    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, contextUser);
    request.NewRecord();
    request.AgentID = CANON_REVIEWER_AGENT_ID;
    request.RequestTypeID = requestTypeID;
    request.RequestedAt = new Date();
    // Finding 416: Canon review requests are addressed to no single user (RequestForUserID = null);
    // settlement enforces per-graph Approve permission and refuses proposer self-settlement.
    request.RequestForUserID = options.RequestForUserID !== undefined ? options.RequestForUserID : null;
    request.Status = 'Requested';
    request.Priority = options.Priority ?? DEFAULT_REVIEW_REQUEST_PRIORITY;
    request.Request = options.RequestText;
    request.ResponseSchema = options.ResponseSchemaObject ? JSON.stringify(options.ResponseSchemaObject) : null;
    request.OriginatingAgentRunID = null;
    request.OriginatingAgentRunStepID = null;
    request.OriginatingTaskID = null;

    if (!(await request.Save())) {
        const msg = `Failed to create Canon proposal review request (${options.RequestTypeName}): ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`;
        LogError(msg);
        throw new Error(msg);
    }
    return request;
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
 * Finds the unique proposal ledger row linked to an `MJ: AI Agent Requests` row via `ApprovalRequestID`.
 * Finding 448: queries with `MaxRows: 2` and refuses (logs error + throws) if more than one proposal
 * matches the same `ApprovalRequestID`.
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
            MaxRows: 2,
            ResultType: 'entity_object',
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(`FindProposalForApprovalRequest failed for request '${requestID}': ${res.ErrorMessage}`);
    }
    const rows = res.Results ?? [];
    if (rows.length > 1) {
        const msg = `FindProposalForApprovalRequest refused ambiguous binding: ${rows.length} proposals match ApprovalRequestID '${requestID}'.`;
        LogError(msg);
        throw new Error(msg);
    }
    return rows[0] ?? null;
}

async function resolveProposalTargetGraphID(
    input: RecordCanonProposalInput,
    graphsEntityID: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const callerGraphID = input.GraphID?.trim() || null;
    const scopeGraphID =
        graphsEntityID &&
        input.PrimaryScopeEntityID &&
        input.PrimaryScopeRecordID &&
        UUIDsEqual(input.PrimaryScopeEntityID, graphsEntityID) &&
        input.PrimaryScopeRecordID.trim().length > 0
            ? input.PrimaryScopeRecordID.trim()
            : null;
    const payloadGraphID =
        (typeof input.ProposedPayload.graphId === 'string' && input.ProposedPayload.graphId.trim().length > 0
            ? input.ProposedPayload.graphId.trim()
            : null) ??
        (typeof input.ProposedPayload.graphID === 'string' && input.ProposedPayload.graphID.trim().length > 0
            ? input.ProposedPayload.graphID.trim()
            : null);

    // Finding 500: ALWAYS load the target concept or edge FIRST so its real GraphID is authoritative,
    // treat retracted concepts/edges as gone, and refuse whenever caller GraphID, PrimaryScope*, or
    // ProposedPayload.graphId disagrees.
    const hasTargetConcept = Boolean(input.AppliedGraphConceptID && input.AppliedGraphConceptID.trim().length > 0);
    const hasTargetEdge = Boolean(input.AppliedGraphEdgeID && input.AppliedGraphEdgeID.trim().length > 0);

    if (hasTargetConcept || hasTargetEdge) {
        if (typeof provider.GetEntityObject !== 'function') {
            throw new Error(
                'RecordCanonProposal cannot verify target concept/edge GraphID without provider.GetEntityObject.',
            );
        }
        const readUser = (await resolveSystemUser(provider)) ?? contextUser;
        let conceptGraphID: string | null = null;
        let edgeGraphID: string | null = null;

        if (hasTargetConcept) {
            const conceptID = input.AppliedGraphConceptID!.trim();
            const concept = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', readUser);
            const loaded = await concept.InnerLoad(CompositeKey.FromID(conceptID)); // first-pk-ok: single PK ID
            if (!loaded || !concept.GraphID || (concept.Status != null && RETRACTED_CONCEPT_STATUSES.has(concept.Status))) {
                throw new Error(
                    `RecordCanonProposal refused: target concept '${conceptID}' could not be loaded, is unscoped, or is retracted.`,
                );
            }
            conceptGraphID = concept.GraphID;
        }
        if (hasTargetEdge) {
            const edgeID = input.AppliedGraphEdgeID!.trim();
            const edge = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', readUser);
            const loaded = await edge.InnerLoad(CompositeKey.FromID(edgeID)); // first-pk-ok: single PK ID
            if (!loaded || !edge.GraphID || (edge.Status != null && RETRACTED_EDGE_STATUSES.has(edge.Status))) {
                throw new Error(
                    `RecordCanonProposal refused: target edge '${edgeID}' could not be loaded, is unscoped, or is retracted.`,
                );
            }
            edgeGraphID = edge.GraphID;
        }
        if (conceptGraphID && edgeGraphID && !UUIDsEqual(conceptGraphID, edgeGraphID)) {
            throw new Error(
                `RecordCanonProposal refused: target concept graph '${conceptGraphID}' conflicts with target edge graph '${edgeGraphID}'.`,
            );
        }
        const authoritativeGraphID = conceptGraphID ?? edgeGraphID;
        if (!authoritativeGraphID) {
            throw new Error('RecordCanonProposal refused: target concept/edge has no authoritative GraphID.');
        }

        if (
            graphsEntityID &&
            input.PrimaryScopeEntityID &&
            !UUIDsEqual(input.PrimaryScopeEntityID, graphsEntityID)
        ) {
            throw new Error(
                `RecordCanonProposal refused: PrimaryScopeEntityID '${input.PrimaryScopeEntityID}' must target MJ: Graphs when referencing a graph concept or edge.`,
            );
        }
        if (callerGraphID && !UUIDsEqual(callerGraphID, authoritativeGraphID)) {
            throw new Error(
                `RecordCanonProposal refused: caller GraphID '${callerGraphID}' does not match target record's authoritative graph '${authoritativeGraphID}'.`,
            );
        }
        if (scopeGraphID && !UUIDsEqual(scopeGraphID, authoritativeGraphID)) {
            throw new Error(
                `RecordCanonProposal refused: PrimaryScopeRecordID '${scopeGraphID}' does not match target record's authoritative graph '${authoritativeGraphID}'.`,
            );
        }
        if (payloadGraphID && !UUIDsEqual(payloadGraphID, authoritativeGraphID)) {
            throw new Error(
                `RecordCanonProposal refused: ProposedPayload graphId '${payloadGraphID}' does not match target record's authoritative graph '${authoritativeGraphID}'.`,
            );
        }
        return authoritativeGraphID;
    }

    // No target concept/edge row yet (e.g. brand-new concept proposal): all caller-supplied graph IDs
    // must agree, and the proposer MUST hold Use permission on that graph (Finding 500).
    const supplied = [callerGraphID, scopeGraphID, payloadGraphID].filter((g): g is string => Boolean(g));
    for (let i = 1; i < supplied.length; i++) {
        if (!UUIDsEqual(supplied[0], supplied[i])) {
            throw new Error(
                `RecordCanonProposal refused: conflicting graph IDs supplied ('${supplied[0]}' vs '${supplied[i]}').`,
            );
        }
    }
    const candidateGraphID = supplied[0] ?? null;
    if (candidateGraphID) {
        const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, candidateGraphID, provider);
        if (!canUse) {
            throw new Error(
                `RecordCanonProposal refused: user '${contextUser.Name || contextUser.ID}' lacks Use permission on graph '${candidateGraphID}'.`,
            );
        }
    }
    return candidateGraphID;
}

const TERMINAL_PROPOSAL_STATUSES: ReadonlySet<CanonProposalStatus> = new Set([
    'Applied',
    'Rejected',
    'Rolled Back',
]);

const STANDALONE_CANON_GOVERNANCE_REQUEST_TYPE_IDS: readonly string[] = [
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
];

const STANDALONE_CANON_GOVERNANCE_REQUEST_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set([
    CANON_AUDIT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME.toLowerCase(),
]);

function isOwnerOrSystemUser(user: UserInfo): boolean {
    return user.Type?.trim().toLowerCase() === 'owner' || WellKnownUserSource.Instance.IsSystemUser(user);
}

function isStandaloneCanonGovernanceRequestType(
    requestTypeName: string | null | undefined,
    requestTypeID: string | null | undefined,
): boolean {
    if (requestTypeID && STANDALONE_CANON_GOVERNANCE_REQUEST_TYPE_IDS.some((id) => UUIDsEqual(id, requestTypeID))) {
        return true;
    }
    return (
        typeof requestTypeName === 'string' &&
        STANDALONE_CANON_GOVERNANCE_REQUEST_TYPE_NAMES_LOWER.has(requestTypeName.trim().toLowerCase())
    );
}

async function resolveProposalTargetGraphIDForWithdraw(
    proposal: MJAIAgentLearningCycleProposalEntity,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    if (typeof provider.GetEntityObject === 'function') {
        if (proposal.AppliedGraphConceptID?.trim()) {
            const concept = await provider.GetEntityObject<MJGraphConceptEntity>('MJ: Graph Concepts', readUser);
            if (await concept.InnerLoad(CompositeKey.FromID(proposal.AppliedGraphConceptID.trim())) && concept.GraphID) { // first-pk-ok: single PK ID
                return concept.GraphID;
            }
        }
        if (proposal.AppliedGraphEdgeID?.trim()) {
            const edge = await provider.GetEntityObject<MJGraphEdgeEntity>('MJ: Graph Edges', readUser);
            if (await edge.InnerLoad(CompositeKey.FromID(proposal.AppliedGraphEdgeID.trim())) && edge.GraphID) { // first-pk-ok: single PK ID
                return edge.GraphID;
            }
        }
    }
    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;
    if (
        graphsEntityID &&
        proposal.PrimaryScopeEntityID &&
        proposal.PrimaryScopeRecordID?.trim() &&
        UUIDsEqual(proposal.PrimaryScopeEntityID, graphsEntityID)
    ) {
        return proposal.PrimaryScopeRecordID.trim();
    }
    if (proposal.ProposedPayload?.trim()) {
        const parsed = SafeJSONParse<ProposalJsonObject>(proposal.ProposedPayload);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            const g1 = typeof parsed.graphId === 'string' && parsed.graphId.trim().length > 0 ? parsed.graphId.trim() : null;
            const g2 = typeof parsed.graphID === 'string' && parsed.graphID.trim().length > 0 ? parsed.graphID.trim() : null;
            return g1 ?? g2;
        }
    }
    return null;
}

/**
 * Product withdrawal path for an open Canon learning-cycle proposal (Finding 522):
 * loads `proposalId` inside `RunInEntityTransaction`, authorizes `contextUser` (Owner, system user,
 * original proposer `proposal.UserID`, or `Approve` permission on the target graph), returns `false`
 * when the proposal is already terminal (`Applied`, `Rejected`, `Rolled Back`), and otherwise
 * transitions the open proposal (`Draft` / `Awaiting Approval`) to `'Rolled Back'` under
 * {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION} AND cancels its linked open `ApprovalRequestID`
 * (`Status = 'Canceled'`) atomically in the same transaction.
 */
export async function WithdrawCanonProposal(
    proposalId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const trimmedProposalId = proposalId?.trim() ?? '';
    if (!trimmedProposalId) {
        throw new Error('WithdrawCanonProposal requires a non-empty proposalId.');
    }
    if (!contextUser?.ID) {
        throw new Error('WithdrawCanonProposal requires an authenticated contextUser.');
    }
    if (!HasProposalLedgerEntity(provider) || typeof provider.GetEntityObject !== 'function') {
        throw new Error(
            `WithdrawCanonProposal requires '${PROPOSAL_LEDGER_ENTITY}' metadata and provider.GetEntityObject.`,
        );
    }
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `Refusing to withdraw proposal '${trimmedProposalId}' without an entity-transaction-capable provider.`,
        );
    }

    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    return RunInEntityTransaction(txProvider, async () => {
        const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            adminUser,
        );
        if (!(await proposal.InnerLoad(CompositeKey.FromID(trimmedProposalId)))) { // first-pk-ok: single PK ID
            throw new Error(`WithdrawCanonProposal: proposal '${trimmedProposalId}' was not found.`);
        }

        const isProposer = Boolean(proposal.UserID && UUIDsEqual(proposal.UserID, contextUser.ID));
        let authorized = isOwnerOrSystemUser(contextUser) || isProposer;
        if (!authorized) {
            const targetGraphID = await resolveProposalTargetGraphIDForWithdraw(proposal, adminUser, provider);
            if (targetGraphID) {
                authorized = await GraphEngine.Instance.CanUserApproveGraph(contextUser, targetGraphID, provider);
            }
        }
        if (!authorized) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' is not authorized to withdraw proposal '${proposal.ID}' (requires Owner, system user, original proposer, or Approve permission on the target graph).`,
            );
        }

        if (proposal.Status != null && TERMINAL_PROPOSAL_STATUSES.has(proposal.Status)) {
            return false;
        }
        if (proposal.Status !== 'Draft' && proposal.Status !== 'Awaiting Approval') {
            throw new Error(
                `WithdrawCanonProposal: proposal '${proposal.ID}' has status '${proposal.Status}' and cannot be withdrawn.`,
            );
        }

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: adminUser.ID,
                targetRecordId: proposal.ID,
            },
            async () => {
                proposal.Status = 'Rolled Back';
                if (!(await proposal.Save())) {
                    throw new Error(
                        `WithdrawCanonProposal failed saving 'Rolled Back' on proposal '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );

        if (proposal.ApprovalRequestID?.trim()) {
            await cancelOpenProposalReviewRequest(proposal, adminUser, provider);
        }

        return true;
    });
}

/**
 * Product withdrawal path for standalone Canon governance requests (`Canon Judged Precision Audit`,
 * `Canon Source Retraction Review`, `Canon Instance Constraint Conflict`,
 * `Canon Constraint Dispute Review`) (Finding 522):
 * loads `requestId`, authorizes `contextUser` (Owner, system user, or `request.RequestForUserID`),
 * refuses if the request is linked as `ApprovalRequestID` of an open proposal (instructing the
 * caller to use {@link WithdrawCanonProposal}), returns `false` when already non-`'Requested'`,
 * and cancels it (`Status = 'Canceled'`) inside {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION}.
 */
export async function WithdrawCanonGovernanceRequest(
    requestId: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    const trimmedRequestId = requestId?.trim() ?? '';
    if (!trimmedRequestId) {
        throw new Error('WithdrawCanonGovernanceRequest requires a non-empty requestId.');
    }
    if (!contextUser?.ID) {
        throw new Error('WithdrawCanonGovernanceRequest requires an authenticated contextUser.');
    }
    if (typeof provider.GetEntityObject !== 'function') {
        throw new Error('WithdrawCanonGovernanceRequest requires provider.GetEntityObject.');
    }

    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    return RunInEntityTransaction(toTransactableProvider(provider), async () => {
        const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
        if (!(await request.InnerLoad(CompositeKey.FromID(trimmedRequestId)))) { // first-pk-ok: single PK ID
            throw new Error(`WithdrawCanonGovernanceRequest: request '${trimmedRequestId}' was not found.`);
        }

        const isAssignee = Boolean(
            request.RequestForUserID && UUIDsEqual(request.RequestForUserID, contextUser.ID),
        );
        if (!isOwnerOrSystemUser(contextUser) && !isAssignee) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' is not authorized to withdraw Canon governance request '${request.ID}' (requires Owner, system user, or request assignee).`,
            );
        }

        if (HasProposalLedgerEntity(provider)) {
            const linkedProposal = await FindProposalForApprovalRequest(request.ID, adminUser, provider);
            if (linkedProposal && !TERMINAL_PROPOSAL_STATUSES.has(linkedProposal.Status)) {
                throw new Error(
                    `WithdrawCanonGovernanceRequest refused for request '${request.ID}': it is linked as ApprovalRequestID of open proposal '${linkedProposal.ID}'. Call WithdrawCanonProposal('${linkedProposal.ID}', ...) instead.`,
                );
            }
        }

        if (!isStandaloneCanonGovernanceRequestType(request.RequestType, request.RequestTypeID)) {
            throw new Error(
                `WithdrawCanonGovernanceRequest only applies to standalone Canon governance requests (Canon Judged Precision Audit, Canon Source Retraction Review, Canon Instance Constraint Conflict, Canon Constraint Dispute Review); request '${request.ID}' has type '${request.RequestType ?? request.RequestTypeID ?? 'unknown'}'.`,
            );
        }

        if (request.Status !== 'Requested') {
            return false;
        }

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [AGENT_REQUESTS_ENTITY],
                userId: adminUser.ID,
                targetRecordId: request.ID,
            },
            async () => {
                request.Status = 'Canceled';
                if (!(await request.Save())) {
                    throw new Error(
                        `WithdrawCanonGovernanceRequest failed canceling request '${request.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );

        return true;
    });
}

async function cancelOpenProposalReviewRequest(
    proposal: MJAIAgentLearningCycleProposalEntity,
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const requestID = proposal.ApprovalRequestID?.trim();
    if (!requestID || typeof provider.GetEntityObject !== 'function') {
        return;
    }
    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
    if (!(await request.InnerLoad(CompositeKey.FromID(requestID)))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
        return;
    }
    if (request.Status !== 'Requested') {
        return;
    }
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: adminUser.ID,
            targetRecordId: request.ID,
        },
        async () => {
            request.Status = 'Canceled';
            if (!(await request.Save())) {
                throw new Error(
                    `Failed canceling open review request '${request.ID}' for detached proposal '${proposal.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        },
    );
}

/**
 * Detaches hard foreign-key references on `MJ: AI Agent Learning Cycle Proposals` (`AppliedGraphConceptID` /
 * `AppliedGraphEdgeID`) and `MJ: AI Agent Learning Cycle Proposal Sources` (`SourceGraphConceptID` /
 * `SourceGraphEdgeID`) for a graph concept or edge being deleted, rolling back open proposals
 * (`Status = 'Rolled Back'`) and canceling their linked open `MJ: AI Agent Requests` review requests
 * (`Status = 'Canceled'`) atomically in the same transaction while keeping proposal rows intact as
 * immutable audit history (Findings 455, 457 & 484).
 */
export async function DetachProposalReferencesForGraphTarget(
    kind: 'Concept' | 'Edge',
    recordID: string,
    contextUser: UserInfo | undefined,
    provider: IMetadataProvider,
): Promise<void> {
    if (!recordID || !HasProposalLedgerEntity(provider)) {
        return;
    }
    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    if (!adminUser) {
        throw new Error(`DetachProposalReferencesForGraphTarget requires a user context to detach references for ${kind} '${recordID}'.`);
    }
    const escaped = `'${EscapeSQLString(recordID)}'`;
    const sourceCol = kind === 'Concept' ? 'SourceGraphConceptID' : 'SourceGraphEdgeID';
    const appliedCol = kind === 'Concept' ? 'AppliedGraphConceptID' : 'AppliedGraphEdgeID';
    const targetEntityName = kind === 'Concept' ? 'MJ: Graph Concepts' : 'MJ: Graph Edges';
    const targetEntityID = provider.EntityByName?.(targetEntityName)?.ID ?? null;

    const rv = RunView.FromMetadataProvider(provider);
    const [sourcesRes, proposalsRes] = await rv.RunViews(
        [
            {
                EntityName: PROPOSAL_SOURCE_ENTITY,
                ExtraFilter: `[${sourceCol}] = ${escaped}`,
                ResultType: 'entity_object',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                ExtraFilter: `[${appliedCol}] = ${escaped}`,
                ResultType: 'entity_object',
                IgnoreMaxRows: true,
                BypassCache: true,
            },
        ],
        adminUser,
    );
    if (!sourcesRes?.Success) {
        throw new Error(`Failed reading proposal sources referencing ${kind} '${recordID}': ${sourcesRes?.ErrorMessage ?? 'unknown error'}`);
    }
    if (!proposalsRes?.Success) {
        throw new Error(`Failed reading proposals referencing ${kind} '${recordID}': ${proposalsRes?.ErrorMessage ?? 'unknown error'}`);
    }

    const sources = (sourcesRes.Results ?? []) as MJAIAgentLearningCycleProposalSourceEntity[];
    const proposals = (proposalsRes.Results ?? []) as MJAIAgentLearningCycleProposalEntity[];
    if (sources.length === 0 && proposals.length === 0) {
        return;
    }

    // Finding 484: require an entity-transaction-capable provider whenever proposal rows or sources
    // must be detached/rolled back so detachment, rollback, and request cancellation stay atomic.
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `DetachProposalReferencesForGraphTarget refuses to detach ${kind} '${recordID}' without an entity-transaction-capable provider.`,
        );
    }

    await RunInEntityTransaction(txProvider, async () => {
        for (const src of sources) {
            if (!targetEntityID || typeof src.Save !== 'function') {
                throw new Error(
                    `Failed detaching proposal source '${src.ID}' from deleted ${kind} '${recordID}': target entity metadata is unavailable (proposal sources cannot be deleted).`,
                );
            }
            if (!src.ProposalID || src.ProposalID.trim().length === 0) {
                throw new Error(
                    `Failed detaching proposal source '${src.ID}' from deleted ${kind} '${recordID}': ProposalID is missing.`,
                );
            }
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [PROPOSAL_SOURCE_ENTITY],
                    userId: adminUser.ID,
                    targetRecordId: src.ProposalID,
                },
                async () => {
                    if (kind === 'Concept') {
                        src.SourceGraphConceptID = null;
                    } else {
                        src.SourceGraphEdgeID = null;
                    }
                    src.SourceEntityID = targetEntityID;
                    src.SourceRecordID = recordID;
                    if (!(await src.Save())) {
                        throw new Error(
                            `Failed detaching proposal source '${src.ID}' from deleted ${kind} '${recordID}': ${src.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                },
            );
        }

        for (const proposal of proposals) {
            if (typeof proposal.Save !== 'function') {
                continue;
            }
            const hasApprovalReq = Boolean(proposal.ApprovalRequestID && proposal.ApprovalRequestID.trim().length > 0);
            const isTerminal =
                proposal.Status === 'Applied' ||
                proposal.Status === 'Rejected' ||
                proposal.Status === 'Rolled Back';
            const shouldRollBack =
                proposal.Status === 'Awaiting Approval' ||
                proposal.Status === 'Draft' ||
                (!isTerminal && hasApprovalReq);

            const detachAndSaveProposal = async (): Promise<void> => {
                if (kind === 'Concept') {
                    proposal.AppliedGraphConceptID = null;
                } else {
                    proposal.AppliedGraphEdgeID = null;
                }
                if (shouldRollBack) {
                    proposal.Status = 'Rolled Back';
                }
                if (!(await proposal.Save())) {
                    throw new Error(
                        `Failed detaching proposal '${proposal.ID}' from deleted ${kind} '${recordID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            };

            if (shouldRollBack) {
                // Finding 484: open proposals transition to 'Rolled Back' under withdraw + detach scopes
                // and cancel their open ApprovalRequestID review request in the SAME transaction.
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: adminUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    () =>
                        ServerOperationScopeManager.Instance.RunWithAuthority(
                            {
                                operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                                source: 'ServerEngine',
                                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                                userId: adminUser.ID,
                                targetRecordId: proposal.ID,
                            },
                            detachAndSaveProposal,
                        ),
                );
                if (hasApprovalReq) {
                    await cancelOpenProposalReviewRequest(proposal, adminUser, provider);
                }
            } else {
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_DETACH_TARGET_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: adminUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    detachAndSaveProposal,
                );
            }
        }
    });
}

/**
 * Batched D43 helper (Finding 426): checks all `inputs` for existing open `'Source Retraction'`
 * proposals in ONE `RunView` query (as system user when available so restricted callers never
 * duplicate open reviews) and creates proposals + non-waking review requests (neutral request text,
 * Finding 417; `RequestForUserID = null`, Finding 416) only for concepts lacking an open review.
 */
export async function RaiseCanonSourceRetractionReviews(
    inputs: readonly RaiseCanonSourceRetractionInput[],
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RaisedCanonSourceRetractionReview[]> {
    if (inputs.length === 0) {
        return [];
    }
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `RaiseCanonSourceRetractionReviews requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to skip retraction reviews.`,
        );
    }

    const dedupedInputs: RaiseCanonSourceRetractionInput[] = [];
    const seenInputConcepts = new Set<string>();
    for (const input of inputs) {
        const key = NormalizeUUID(input.ConceptID);
        if (!seenInputConcepts.has(key)) {
            seenInputConcepts.add(key);
            dedupedInputs.push(input);
        }
    }

    const conceptIDList = dedupedInputs
        .map((i) => `'${EscapeSQLString(i.ConceptID)}'`)
        .join(', ');
    const lookupUser = (await resolveSystemUser(provider)) ?? contextUser;
    const rv = RunView.FromMetadataProvider(provider);
    const existingRes = await rv.RunView<
        Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ApprovalRequestID' | 'AppliedGraphConceptID'>
    >(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID', 'ApprovalRequestID', 'AppliedGraphConceptID'],
            ExtraFilter:
                `[AppliedGraphConceptID] IN (${conceptIDList}) ` +
                `AND [SamplerStrategy] = 'Source Retraction' ` +
                `AND [Status] IN ('Draft', 'Awaiting Approval')`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        lookupUser,
    );
    if (!existingRes.Success) {
        throw new Error(`RaiseCanonSourceRetractionReviews failed checking open retraction proposals: ${existingRes.ErrorMessage}`);
    }

    const openByConcept = new Map<string, { ID: string; ApprovalRequestID: string }>();
    for (const row of existingRes.Results ?? []) {
        if (row.AppliedGraphConceptID && row.ApprovalRequestID) {
            const key = NormalizeUUID(row.AppliedGraphConceptID);
            if (!openByConcept.has(key)) {
                openByConcept.set(key, { ID: row.ID, ApprovalRequestID: row.ApprovalRequestID });
            }
        }
    }

    const results: RaisedCanonSourceRetractionReview[] = [];
    for (const input of dedupedInputs) {
        const existing = openByConcept.get(NormalizeUUID(input.ConceptID));
        if (existing) {
            results.push({
                ProposalID: existing.ID,
                ApprovalRequestID: existing.ApprovalRequestID,
                AlreadyExisted: true,
            });
            continue;
        }

        const problemKey = clampString(`canon:source-retraction:${NormalizeUUID(input.GraphID)}:${NormalizeUUID(input.ConceptID)}`, MAX_PROBLEM_KEY_LENGTH);
        const retractedSorted = [...input.RetractedRecordIDs].map((id) => id.trim()).filter((id) => id.length > 0).sort();
        const retractedList = retractedSorted.slice(0, 10).join(', ');
        // Finding 417: keep concept names and descriptions OUT of MJ: AI Agent Requests.Request and ResponseSchema title.
        const requestText =
            `Approved Canon concept (${input.ConceptID}) in graph (${input.GraphID}) lost its last SourcedFrom source document ` +
            `during retraction of ${input.RetractedEntityName} (${retractedList}). ` +
            `Per D43, the concept was kept and never auto-deprecated. ` +
            `Open the linked proposal record to attach a replacement source (keeps the concept Approved) or deprecate the concept.`;
        const recorded = await RecordCanonProposal(
            {
                ProposalType: 'Deprecate Concept',
                SamplerStrategy: 'Source Retraction',
                GraphID: input.GraphID,
                Title: `Source retracted for Approved Canon concept (${input.ConceptID})`,
                Claim: `Approved Canon concept (${input.ConceptID}) has no remaining SourcedFrom evidence after ${input.RetractedEntityName} retraction (${retractedList}).`,
                Rationale:
                    'D43 source retraction review: an Approved concept in a Canon graph is kept when its last source document is deleted; a person must decide whether to provide a new source or deprecate it.',
                ProblemKey: problemKey,
                SourceTrustCeiling: 'Approved Canon',
                AppliedGraphConceptID: input.ConceptID,
                ProposedPayload: {
                    proposalKind: 'SourceRetraction',
                    graphId: input.GraphID,
                    conceptId: input.ConceptID,
                    retractedEntityName: input.RetractedEntityName,
                    retractedRecordIds: retractedSorted,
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
                    RequestForUserID: input.RequestForUserID !== undefined ? input.RequestForUserID : null,
                    Priority: 75, // High priority: Approved Canon concept is now sourceless
                    ResponseSchemaObject: {
                        title: `Source Retraction Review (${input.ConceptID})`,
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
            throw new Error(`RaiseCanonSourceRetractionReviews: expected ApprovalRequestID for proposal '${recorded.ProposalID}'.`);
        }

        openByConcept.set(NormalizeUUID(input.ConceptID), {
            ID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
        });
        results.push({
            ProposalID: recorded.ProposalID,
            ApprovalRequestID: recorded.ApprovalRequestID,
            AlreadyExisted: false,
        });
    }

    return results;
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
    const [result] = await RaiseCanonSourceRetractionReviews([input], contextUser, provider);
    return result;
}
