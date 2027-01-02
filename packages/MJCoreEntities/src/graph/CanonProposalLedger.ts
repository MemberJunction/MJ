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
    type DatabasePlatform,
    type ExecuteSQLOptions,
    type IMetadataProvider,
    LogError,
    LogWarning,
    RunInEntityTransaction,
    RunView,
    type RunViewParams,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import {
    ComputeContentHashAsync,
    EscapeSQLString,
    GetGlobalObjectStore,
    IsValidUUID,
    NormalizeUUID,
    SafeJSONParse,
    UUIDSet,
    UUIDsEqual,
} from '@memberjunction/global';
import { GraphEngine } from './GraphEngine';
import {
    HasActiveDomainProposalWriterScope,
    INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY,
    INTERNAL_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    RunInSourceRetractionReviewScope,
} from './canonProposalInternalScopes';
import { AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION } from './canon-members/CoreCanonMemberAdapters';
import {
    GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
    GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
    StampProposalImpactAndConfidence,
} from './CanonProposalScorer';
import {
    EvaluateD61ProposalPolicy,
    PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET,
    ResolveCanonProposalScoringInput,
    ResolveSystemReadUserOrThrow,
    type CanonProposalScoringSignals,
} from './CanonProposalScoringInputsResolver';
import { TAXONOMY_IMPORT_SAMPLER_STRATEGY } from './CanonProposalOverrule';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJAISkillEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEntity,
    MJRecordChangeEntity,
} from '../generated/entity_subclasses';

/** Entity name constants used by the Canon proposal ledger. */
export const PROPOSAL_LEDGER_ENTITY = 'MJ: AI Agent Learning Cycle Proposals';
export const PROPOSAL_SOURCE_ENTITY = 'MJ: AI Agent Learning Cycle Proposal Sources';
export const AGENT_REQUESTS_ENTITY = 'MJ: AI Agent Requests';
export const AGENT_REQUEST_TYPES_ENTITY = 'MJ: AI Agent Request Types';
const AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';
const RECORD_CHANGES_ENTITY = 'MJ: Record Changes';
const CLAIM_HASH_LOCK_TIMEOUT_MS = 10_000; // Transaction-scoped sp_getapplock wait timeout (ms) serializing concurrent open-claim inserts

/** Metadata name and seeded ID of the disabled governance agent owning Canon review requests. */
export const CANON_REVIEWER_AGENT_NAME = 'Canon Reviewer';
export const CANON_REVIEWER_AGENT_ID = '8CC7BB7B-AA0A-4AE7-A9A0-261E4DE2A411';

/** Seeded request type names and IDs for non-waking Canon governance requests. */
export const LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME = 'Learning Cycle Proposal Approval';
export const LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID = 'D0DBD465-620A-445B-AB3C-EC93C3CA244D';
export const CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME = 'Canon Source Retraction Review';
export const CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID = INTERNAL_SOURCE_RETRACTION_REQUEST_TYPE_ID;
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
 * Server-only operation key authorizing creation of `'Ratify Provisional Item'` / `'Provisional Expiry'`
 * ratification proposals (Findings 761 & 763). Client callers cannot forge these values.
 */
export const GRAPH_PROPOSAL_PROVISIONAL_EXPIRY_OPERATION = 'Canon.LearningCycleProposal.ProvisionalExpiryCreate';

/**
 * Server-only operation key authorizing creation of `'Taxonomy Import'` proposals by
 * `RunCanonTaxonomyImport` (Wave 8 ADV-13 / D48 / MJ#6811). Client callers cannot forge this strategy.
 */
export const GRAPH_PROPOSAL_TAXONOMY_IMPORT_OPERATION = 'Canon.LearningCycleProposal.TaxonomyImportCreate';

/**
 * Server-only operation key authorizing server-engine reads/writes against the D41 blind-sample
 * holdout entity `MJ: AI Agent Proposal Blind Reviews` (Decision A50 / Finding 752).
 */
export const GRAPH_PROPOSAL_BLIND_REVIEW_OPERATION = 'Canon.LearningCycleProposal.BlindReviewAccess';

/**
 * Server-only read operation key authorizing D41 Fleet View and read-only autonomy suggestion
 * loaders to query settled proposal history across readable graphs (Finding 1129).
 */
export const GRAPH_PROPOSAL_FLEET_STATS_READ_OPERATION = 'Canon.LearningCycleProposal.FleetStatsRead';

/**
 * Server-only read operation key authorizing D28 Provisional extension count queries during
 * steward review queue loading and batch-settlement cap checks (Finding 1164).
 */
export const GRAPH_PROPOSAL_PROVISIONAL_EXTENSION_READ_OPERATION = 'Canon.LearningCycleProposal.ProvisionalExtensionRead';

/**
 * Server-only operation key authorizing an Owner or per-graph Approve steward to reset a `'Failed'`
 * AI review state back to `'Pending'` with `AIReviewAttemptCount = 0` (Finding 756).
 */
export const GRAPH_PROPOSAL_REVIEW_RESET_OPERATION = 'Canon.LearningCycleProposal.AIReviewReset';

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
 * Server-only operation key raised ONLY by `MJAIAgentRequestEntityServer.Save()` after the answered
 * `MJ: AI Agent Requests` row has been persisted inside the active entity transaction, immediately
 * before invoking `SettleProposalFromAgentRequest` (Finding 562).
 */
export const GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION = 'Canon.LearningCycleProposal.SettleFromAgentRequestSave';

/**
 * Server-only operation key authorizing creation of ANY Canon governance `MJ: AI Agent Requests` row
 * (proposal review, judged precision audit, source retraction review, instance constraint conflict,
 * constraint dispute review — Finding 541). Any client or un-scoped create is refused by
 * `MJAIAgentRequestEntityServer.Save()`.
 */
export const GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION = 'CanonGovernanceRequestCreate';

/** Authoritative `ResponseSchema` provenance keys stamped by `MJAIAgentRequestEntityServer.Save()` on create (Finding 541). */
export const CANON_GOVERNANCE_SERVER_CREATED_KEY = 'serverCreated';
export const CANON_GOVERNANCE_RAISED_BY_USER_KEY = 'raisedByUserId';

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

export const RETRACTED_CONCEPT_STATUSES: ReadonlySet<MJGraphConceptEntity['Status']> = new Set(['Deprecated', 'Rejected']);
export const RETRACTED_EDGE_STATUSES: ReadonlySet<MJGraphEdgeEntity['Status']> = new Set(['Rejected']);

const NON_WAKING_REQUEST_TYPE_NAMES_LOWER: ReadonlySet<string> = new Set([
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_AUDIT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME.toLowerCase(),
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME.toLowerCase(),
]);

/** All seeded Canon governance `MJ: AI Agent Request Types` IDs (Finding 541). */
export const CANON_GOVERNANCE_REQUEST_TYPE_IDS: readonly string[] = [
    LEARNING_CYCLE_PROPOSAL_REQUEST_TYPE_ID,
    CANON_SOURCE_RETRACTION_REQUEST_TYPE_ID,
    CANON_AUDIT_REQUEST_TYPE_ID,
    CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID,
    CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID,
];

const NON_WAKING_REQUEST_TYPE_IDS: readonly string[] = CANON_GOVERNANCE_REQUEST_TYPE_IDS;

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
    /** Optional structured generator provenance (e.g., promptRunIds, totalCostUSD) persisted to `GeneratorMetadata`. */
    readonly GeneratorMetadata?: ProposalJsonObject | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly AppliedNoteID?: string | null;
    readonly AppliedSkillID?: string | null;
    readonly AppliedEntityID?: string | null;
    readonly AppliedRecordID?: string | null;
    readonly Sources?: readonly CanonProposalSourceInput[];
    readonly ReviewRequest?: CreateProposalReviewRequestOptions;
    /**
     * When `true`, re-checks `HasOpenProposalWithClaimHash` inside the ledger transaction and
     * refuses duplicate open proposals (`Duplicate ClaimHash suppression: ...`).
     */
    readonly RejectOpenDuplicate?: boolean;
    /**
     * Optional initial cold-falsifier verification fields stamped atomically inside the same
     * transaction as the proposal row so a separate post-create save cannot strand a committed proposal.
     */
    readonly InitialFalsifierVerification?: {
        readonly Verdict: NonNullable<MJAIAgentLearningCycleProposalEntity['FalsifierVerdict']>;
        readonly Critique: string;
        readonly GateProbability: number;
    } | null;
    /**
     * Optional callback invoked inside the ledger transaction AFTER D61 policy evaluation and
     * atomic ClaimHash lock/duplicate checks, immediately before creating the proposal row.
     * Lets proposers (e.g. Dreaming `'Create Note'`) create a linked target record ONLY when
     * `EffectiveStatus === 'Awaiting Approval'` so `'Draft'` proposals or duplicate rollbacks
     * never leave orphaned `Pending` notes.
     */
    readonly BeforeCreateProposalInTx?: (decision: {
        readonly EffectiveStatus: ProposerInitialStatus;
        readonly ClaimHash: string;
    }) => Promise<{ readonly AppliedNoteID?: string | null } | void>;
    /** Optional distinct corroborating user count (defaults to 1 for the authenticated proposer). */
    readonly DistinctUserCount?: number | null;
    /** Optional D29 scoring hints used only when authoritative DB lookup is unavailable (Slice 5.1). */
    readonly ScoringSignals?: CanonProposalScoringSignals | null;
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

/**
 * True when `responseSchema` JSON carries the authoritative `serverCreated: true` stamp written
 * on server-authorized Canon governance request creation (Finding 541).
 */
export function IsServerCreatedCanonGovernanceSchema(responseSchema: string | null | undefined): boolean {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return false;
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(responseSchema);
    return Boolean(
        parsed &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed) &&
            parsed[CANON_GOVERNANCE_SERVER_CREATED_KEY] === true,
    );
}

/**
 * Authoritatively stamps `serverCreated: true` and `raisedByUserId` onto a Canon governance
 * request's `ResponseSchema` JSON, removing any caller-supplied alias raiser keys (Finding 541).
 */
export function StampServerCreatedCanonGovernanceSchema(
    responseSchema: string | null | undefined,
    raisedByUserId: string,
): string {
    const parsed = responseSchema?.trim() ? SafeJSONParse<ProposalJsonObject>(responseSchema) : null;
    const base: Record<string, ProposalJsonValue | undefined> =
        parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? { ...parsed } : {};
    delete base['requestedByUserId'];
    delete base['createdByUserId'];
    delete base['proposedByUserId'];
    // Finding 706: strip any caller-supplied domain-writer marker; stamp it ONLY inside RunInDomainProposalWriterScope.
    delete base[INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY];
    if (HasActiveDomainProposalWriterScope()) {
        base[INTERNAL_DOMAIN_WRITER_VERIFIED_SCHEMA_KEY] = true;
    }
    base[CANON_GOVERNANCE_SERVER_CREATED_KEY] = true;
    base[CANON_GOVERNANCE_RAISED_BY_USER_KEY] = raisedByUserId.trim();
    return JSON.stringify(base);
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

/**
 * Optional scope qualifiers folded into non-graph `ClaimHash` values so independent agents,
 * users, companies, and primary-scope entity/record targets do not collide (Astra R3-H8 / Opus R3-M3).
 */
export interface CanonProposalClaimHashScope {
    readonly TargetAgentID?: string | null;
    readonly UserID?: string | null;
    readonly CompanyID?: string | null;
    readonly PrimaryScopeEntityID?: string | null;
    /** Preserved case-sensitively when non-UUID (e.g., composite or external record keys). */
    readonly PrimaryScopeRecordID?: string | null;
}

/**
 * Canonical target-scope builder shared by `RecordCanonProposal`, `MJAIAgentLearningCycleProposalEntityServer`,
 * `CanonDreamingCycleService`, and `CanonHarnessRefinerService` (Astra R4-H4 / Opus R4-M3).
 *
 * Hashes ONLY target scope (`TargetAgentID`, `CompanyID`, `PrimaryScopeEntityID`, `PrimaryScopeRecordID`)
 * and NEVER proposer `UserID`, so:
 * - Locking, pre-checks, ledger creation, and entity-server validation compute the exact same hash
 * - Admin runs on behalf of another user match duplicates
 * - Two distinct proposers submitting the same rejected claim hit the same D68 ClaimHash
 */
export function BuildCanonProposalClaimHashScope(params: {
    readonly GraphID?: string | null;
    readonly TargetAgentID?: string | null;
    readonly CompanyID?: string | null;
    readonly PrimaryScopeEntityID?: string | null;
    readonly PrimaryScopeRecordID?: string | null;
}): CanonProposalClaimHashScope | undefined {
    if (params.GraphID?.trim()) {
        return undefined;
    }
    const targetAgentID = params.TargetAgentID?.trim() || null;
    const companyID = params.CompanyID?.trim() || null;
    const primaryScopeEntityID = params.PrimaryScopeEntityID?.trim() || null;
    const primaryScopeRecordID = params.PrimaryScopeRecordID?.trim() || null;
    if (!targetAgentID && !companyID && !primaryScopeEntityID && !primaryScopeRecordID) {
        return undefined;
    }
    return {
        TargetAgentID: targetAgentID,
        CompanyID: companyID,
        PrimaryScopeEntityID: primaryScopeEntityID,
        PrimaryScopeRecordID: primaryScopeRecordID,
    };
}

/** Computes a deterministic 64-character SHA-256 hex digest for proposal deduplication. */
export async function ComputeCanonProposalClaimHash(
    proposalType: CanonProposalType,
    graphID: string | null | undefined,
    canonicalClaim: string,
    scope?: CanonProposalClaimHashScope,
): Promise<string> {
    const normalizedGraphID = graphID?.trim() ? NormalizeUUID(graphID) : '';
    const normalizedTargetAgentID = scope?.TargetAgentID?.trim() ? NormalizeUUID(scope.TargetAgentID) : '';
    const normalizedUserID = scope?.UserID?.trim() ? NormalizeUUID(scope.UserID) : '';
    const normalizedCompanyID = scope?.CompanyID?.trim() ? NormalizeUUID(scope.CompanyID) : '';
    const normalizedPrimaryScopeEntityID = scope?.PrimaryScopeEntityID?.trim()
        ? NormalizeUUID(scope.PrimaryScopeEntityID)
        : '';
    const rawPrimaryScopeRecordID = scope?.PrimaryScopeRecordID?.trim() ?? '';
    const normalizedPrimaryScopeRecordID =
        rawPrimaryScopeRecordID.length > 0 && IsValidUUID(rawPrimaryScopeRecordID)
            ? NormalizeUUID(rawPrimaryScopeRecordID)
            : rawPrimaryScopeRecordID;
    const hasNonGraphScope =
        normalizedTargetAgentID.length > 0 ||
        normalizedUserID.length > 0 ||
        normalizedCompanyID.length > 0 ||
        normalizedPrimaryScopeEntityID.length > 0 ||
        normalizedPrimaryScopeRecordID.length > 0;
    if (!normalizedGraphID && hasNonGraphScope) {
        return ComputeContentHashAsync({
            proposalType,
            graphID: '',
            targetAgentID: normalizedTargetAgentID,
            ...(normalizedUserID.length > 0 ? { userID: normalizedUserID } : {}),
            companyID: normalizedCompanyID,
            ...(normalizedPrimaryScopeEntityID.length > 0
                ? { primaryScopeEntityID: normalizedPrimaryScopeEntityID }
                : {}),
            ...(normalizedPrimaryScopeRecordID.length > 0
                ? { primaryScopeRecordID: normalizedPrimaryScopeRecordID }
                : {}),
            claim: canonicalClaim.trim().toLowerCase(),
        });
    }
    return ComputeContentHashAsync({
        proposalType,
        graphID: normalizedGraphID,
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

/** Proposal lifecycle statuses considered active/open before settlement, rejection, or withdrawal. */
export const OPEN_PROPOSAL_STATUSES: readonly CanonProposalStatus[] = [
    'Draft',
    'Verifying',
    'Awaiting Approval',
    'Approved',
];

const OPEN_PROPOSAL_STATUS_PRIORITY: Readonly<Record<string, number>> = {
    Approved: 0,
    'Awaiting Approval': 1,
    Verifying: 2,
    Draft: 3,
};

/** Single matched ledger row summary for duplicate ClaimHash suppression. */
export interface ClaimHashLedgerMatch {
    readonly ID: string;
    readonly Status: CanonProposalStatus;
}

/** Combined open and rejected ledger state keyed by normalized ClaimHash. */
export interface ClaimHashLedgerState {
    readonly OpenProposal: ClaimHashLedgerMatch | null;
    readonly RejectedProposal: ClaimHashLedgerMatch | null;
}

/** Batched ClaimHash state map plus caller readability set for zero-leak skip reporting. */
export interface ClaimHashLookupResult {
    readonly ByHash: ReadonlyMap<string, ClaimHashLedgerState>;
    readonly CallerVisibleProposalIDs: UUIDSet;
}

const CLAIM_HASH_LOOKUP_CHUNK_SIZE = 100; // Bounds SQL IN (...) parameter count across SQL Server and PostgreSQL
const UNRANKED_OPEN_STATUS_PRIORITY = 99; // Sentinel rank above all known OPEN_PROPOSAL_STATUS_PRIORITY values (0..3)
const NO_EXISTING_OPEN_PROPOSAL_PRIORITY = 999; // Initial sentinel priority before any open proposal matches a hash

/**
 * Checks whether an active/open proposal (`Draft`, `Verifying`, `Awaiting Approval`, or unapplied
 * `Approved`) already exists in `MJ: AI Agent Learning Cycle Proposals` for `claimHash` so repeated
 * imports or scans do not duplicate unapproved proposals.
 */
export async function HasOpenProposalWithClaimHash(
    claimHash: string,
    _contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!claimHash || claimHash.trim().length === 0) {
        return false;
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const normalizedHash = claimHash.trim().toLowerCase();
    const statusList = OPEN_PROPOSAL_STATUSES.map((s) => `'${EscapeSQLString(s)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID'],
            ExtraFilter: `[ClaimHash] = '${EscapeSQLString(normalizedHash)}' AND [Status] IN (${statusList})`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`HasOpenProposalWithClaimHash failed for claimHash '${claimHash}': ${res.ErrorMessage}`);
    }
    return (res.Results?.length ?? 0) > 0;
}

/**
 * Batch-looks up open (`Draft`, `Verifying`, `Awaiting Approval`, `Approved`) and `Rejected`
 * ledger entries for `claimHashes` as the system `readUser` (failing closed on DB error) and
 * separately checks which matched proposal IDs `callerUser` can read (never leaking hidden IDs
 * or statuses when caller lacks ledger read permission or unlinked proposal visibility).
 */
export async function LookupLedgerClaimHashStates(
    claimHashes: readonly string[],
    readUser: UserInfo,
    callerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ClaimHashLookupResult> {
    const byHash = new Map<string, { open: ClaimHashLedgerMatch | null; rejected: ClaimHashLedgerMatch | null }>();
    const callerVisible = new UUIDSet();
    const uniqueHashes = Array.from(
        new Set(claimHashes.map((h) => h.trim().toLowerCase()).filter((h) => h.length > 0)),
    );
    if (uniqueHashes.length === 0) {
        return { ByHash: new Map(), CallerVisibleProposalIDs: callerVisible };
    }

    const trackedStatuses: readonly CanonProposalStatus[] = [...OPEN_PROPOSAL_STATUSES, 'Rejected'];
    const statusClause = trackedStatuses.map((s) => `'${EscapeSQLString(s)}'`).join(', ');
    const rv = RunView.FromMetadataProvider(provider);
    const matchedIds = new UUIDSet();

    for (let i = 0; i < uniqueHashes.length; i += CLAIM_HASH_LOOKUP_CHUNK_SIZE) {
        const chunk = uniqueHashes.slice(i, i + CLAIM_HASH_LOOKUP_CHUNK_SIZE);
        const inList = chunk.map((h) => `'${EscapeSQLString(h)}'`).join(', ');
        const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ClaimHash' | 'Status'>>(
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID', 'ClaimHash', 'Status'],
                ExtraFilter: `[ClaimHash] IN (${inList}) AND [Status] IN (${statusClause})`,
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                ResultType: 'simple',
                BypassCache: true,
            },
            readUser,
        );
        if (!res.Success) {
            throw new Error(`LookupLedgerClaimHashStates failed: ${res.ErrorMessage ?? 'unknown error'}`);
        }
        for (const row of res.Results ?? []) {
            const hashKey = row.ClaimHash?.trim().toLowerCase();
            if (!hashKey || !row.ID) {
                continue;
            }
            matchedIds.Add(row.ID);
            const current = byHash.get(hashKey) ?? { open: null, rejected: null };
            if (row.Status === 'Rejected') {
                current.rejected = current.rejected ?? { ID: row.ID, Status: row.Status };
            } else {
                const candidatePriority = OPEN_PROPOSAL_STATUS_PRIORITY[row.Status] ?? UNRANKED_OPEN_STATUS_PRIORITY;
                const existingPriority = current.open
                    ? (OPEN_PROPOSAL_STATUS_PRIORITY[current.open.Status] ?? UNRANKED_OPEN_STATUS_PRIORITY)
                    : NO_EXISTING_OPEN_PROPOSAL_PRIORITY;
                if (candidatePriority < existingPriority) {
                    current.open = { ID: row.ID, Status: row.Status };
                }
            }
            byHash.set(hashKey, current);
        }
    }

    if (matchedIds.Size > 0) {
        const idList = Array.from(matchedIds);
        for (let i = 0; i < idList.length; i += CLAIM_HASH_LOOKUP_CHUNK_SIZE) {
            const chunk = idList.slice(i, i + CLAIM_HASH_LOOKUP_CHUNK_SIZE);
            const idInList = chunk.map((id) => `'${EscapeSQLString(id)}'`).join(', ');
            const callerRes = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID'],
                    ExtraFilter: `[ID] IN (${idInList})`,
                    IgnoreMaxRows: true,
                    SkipTotalRowCount: true,
                    ResultType: 'simple',
                    BypassCache: true,
                },
                callerUser,
            );
            // Fail closed on caller readability: log error and treat unreadable IDs as non-visible.
            if (!callerRes.Success) {
                LogError(
                    `LookupLedgerClaimHashStates: failed checking caller readability for ${matchedIds.Size} proposal(s): ${callerRes.ErrorMessage ?? 'unknown error'}`,
                );
            } else {
                for (const row of callerRes.Results ?? []) {
                    if (row.ID) {
                        callerVisible.Add(row.ID);
                    }
                }
            }
        }
    }

    const out = new Map<string, ClaimHashLedgerState>();
    for (const [k, v] of byHash) {
        out.set(k, { OpenProposal: v.open, RejectedProposal: v.rejected });
    }
    return { ByHash: out, CallerVisibleProposalIDs: callerVisible };
}

/**
 * Checks whether a previously `Rejected` proposal already exists in `MJ: AI Agent Learning Cycle Proposals`
 * for `claimHash` (D68 / Finding 423) so rejected content is never proposed again.
 */
export async function HasRejectedProposalWithClaimHash(
    claimHash: string,
    _contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!claimHash || claimHash.trim().length === 0) {
        return false;
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const normalizedHash = claimHash.trim().toLowerCase();
    const rv = RunView.FromMetadataProvider(provider);
    const res = await rv.RunView<Pick<MJAIAgentLearningCycleProposalEntity, 'ID'>>(
        {
            EntityName: PROPOSAL_LEDGER_ENTITY,
            Fields: ['ID'],
            ExtraFilter: `[ClaimHash] = '${EscapeSQLString(normalizedHash)}' AND [Status] = 'Rejected'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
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

interface ValidatedRecordProposalInput {
    readonly initialStatus: ProposerInitialStatus;
    readonly title: string;
    readonly claim: string;
    readonly rationale: string;
    readonly problemKey: string;
}

/**
 * Canonicalizes a proposal `ProblemKey` identically for pre-synthesis duplicate checks and
 * authoritative ledger persistence (Astra R5-M9).
 */
function computeProblemKeyTailHash16(text: string): string {
    // Two independent 32-bit FNV-1a passes (standard + reversed) -> 16 lowercase hex chars,
    // synchronous & browser-safe so distinct suffixes past MAX_PROBLEM_KEY_LENGTH (e.g. :user:<uuid>) never collide.
    let h1 = 0x811c9dc5;
    let h2 = 0x01000193;
    for (let i = 0; i < text.length; i++) {
        const c = text.charCodeAt(i);
        h1 ^= c;
        h1 = Math.imul(h1, 0x01000193);
        const r = text.charCodeAt(text.length - 1 - i);
        h2 ^= r;
        h2 = Math.imul(h2, 0x01000193);
    }
    return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function CanonicalizeCanonProposalProblemKey(problemKey: string): string {
    const trimmed = problemKey.trim();
    if (trimmed.length <= MAX_PROBLEM_KEY_LENGTH) {
        return trimmed;
    }
    const suffixLength = 17; // '~' + 16 hex chars
    const hash = computeProblemKeyTailHash16(trimmed);
    return `${trimmed.slice(0, MAX_PROBLEM_KEY_LENGTH - suffixLength)}~${hash}`;
}

function validateRecordProposalInput(
    input: RecordCanonProposalInput,
    provider: IMetadataProvider,
): ValidatedRecordProposalInput {
    if (!HasProposalLedgerEntity(provider)) {
        throw new Error(
            `RecordCanonProposal requires '${PROPOSAL_LEDGER_ENTITY}' metadata to be loaded; refusing to write unlinked rows.`,
        );
    }
    const initialStatus = assertProposerInitialStatus(input.InitialStatus ?? 'Awaiting Approval');
    const title = clampString(input.Title, MAX_TITLE_LENGTH);
    const claim = input.Claim.trim();
    const rationale = input.Rationale.trim();
    const problemKey = CanonicalizeCanonProposalProblemKey(input.ProblemKey);
    if (!title || !claim || !rationale || !problemKey) {
        throw new Error('RecordCanonProposal requires non-empty Title, Claim, Rationale, and ProblemKey.');
    }
    if (PROPOSAL_TYPES_REQUIRING_CONCEPT_TARGET.has(input.ProposalType) && !input.AppliedGraphConceptID?.trim()) {
        throw new Error(
            `RecordCanonProposal refused: ProposalType '${input.ProposalType}' requires relational AppliedGraphConceptID; payload-only conceptId targets are not permitted (Finding 624).`,
        );
    }
    return { initialStatus, title, claim, rationale, problemKey };
}

function resolveEffectiveProposalScope(
    input: RecordCanonProposalInput,
    title: string,
    graphsEntityID: string | null,
    resolvedGraphID: string | null,
    usersEntityID: string | null,
): { readonly primaryScopeEntityID: string | null; readonly primaryScopeRecordID: string | null } {
    const isGraphProposalType = SUPPORTED_GRAPH_PROPOSAL_TYPES.has(input.ProposalType);
    const targetsGraphRow = Boolean(input.AppliedGraphConceptID || input.AppliedGraphEdgeID);
    if (isGraphProposalType && !targetsGraphRow && resolvedGraphID && !graphsEntityID) {
        throw new Error(
            `RecordCanonProposal requires 'MJ: Graphs' entity metadata to stamp PrimaryScopeEntityID for brand-new graph proposal '${title}'.`,
        );
    }
    const shouldStampGraphScope =
        Boolean(graphsEntityID && resolvedGraphID) &&
        (isGraphProposalType ||
            targetsGraphRow ||
            !input.PrimaryScopeEntityID ||
            UUIDsEqual(input.PrimaryScopeEntityID, graphsEntityID!));
    if (shouldStampGraphScope) {
        return {
            primaryScopeEntityID: graphsEntityID,
            primaryScopeRecordID: resolvedGraphID,
        };
    }
    const explicitPrimaryEntity = input.PrimaryScopeEntityID?.trim() || null;
    const explicitPrimaryRecord = input.PrimaryScopeRecordID?.trim() || null;
    if (explicitPrimaryEntity || explicitPrimaryRecord) {
        return {
            primaryScopeEntityID: explicitPrimaryEntity,
            primaryScopeRecordID: explicitPrimaryRecord,
        };
    }
    // Target-user scoping for non-graph proposals (Astra R4-H4 / Opus R4-M3): record explicit
    // target user in PrimaryScope rather than mixing target user with proposer UserID.
    const explicitTargetUserId = input.UserID?.trim() || null;
    if (!resolvedGraphID && explicitTargetUserId) {
        return {
            primaryScopeEntityID: usersEntityID,
            primaryScopeRecordID: explicitTargetUserId,
        };
    }
    return {
        primaryScopeEntityID: null,
        primaryScopeRecordID: null,
    };
}

interface InitialProposalOfferingDecision {
    readonly effectiveStatus: ProposerInitialStatus;
    readonly effectiveReviewRequest: CreateProposalReviewRequestOptions | undefined;
    readonly promotionRoute: NonNullable<MJAIAgentLearningCycleProposalEntity['PromotionRoute']>;
}

/**
 * Writes a proposal row to `MJ: AI Agent Learning Cycle Proposals`, its exclusive-arc source rows
 * to `MJ: AI Agent Learning Cycle Proposal Sources`, and optionally a linked non-waking
 * `MJ: AI Agent Requests` review request — all atomically in one database transaction (Findings 412,
 * 414, 416, 423, 426, 586, 624, 628, 634, 636).
 */
export async function RecordCanonProposal(
    input: RecordCanonProposalInput,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<RecordedCanonProposal> {
    const validated = validateRecordProposalInput(input, provider);
    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;
    const usersEntityID = provider.EntityByName?.('MJ: Users')?.ID ?? null;
    const resolvedGraphID = await resolveProposalTargetGraphID(input, graphsEntityID, contextUser, provider);
    const scope = resolveEffectiveProposalScope(input, validated.title, graphsEntityID, resolvedGraphID, usersEntityID);
    const nonGraphClaimScope = BuildCanonProposalClaimHashScope({
        GraphID: resolvedGraphID,
        TargetAgentID: input.TargetAgentID,
        CompanyID: input.CompanyID,
        PrimaryScopeEntityID: scope.primaryScopeEntityID,
        PrimaryScopeRecordID: scope.primaryScopeRecordID,
    });
    const claimHash = await ComputeCanonProposalClaimHash(
        input.ProposalType,
        resolvedGraphID,
        `${validated.problemKey}|${validated.claim}`,
        nonGraphClaimScope,
    );
    const legacyUnscopedClaimHash = !resolvedGraphID
        ? await ComputeCanonProposalClaimHash(
              input.ProposalType,
              null,
              `${validated.problemKey}|${validated.claim}`,
          )
        : null;

    if (
        (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) ||
        (legacyUnscopedClaimHash &&
            legacyUnscopedClaimHash !== claimHash &&
            (await HasRejectedProposalWithClaimHash(legacyUnscopedClaimHash, contextUser, provider)))
    ) {
        throw new Error(
            `D68 duplicate rejection: a proposal with ClaimHash '${claimHash}' was previously Rejected and cannot be proposed again.`,
        );
    }

    const sources = input.Sources ?? [];
    const payloadWithProposer: ProposalJsonObject = {
        ...input.ProposedPayload,
        ...(resolvedGraphID ? { graphId: resolvedGraphID } : {}),
        proposedByUserId: contextUser.ID,
    };

    // Findings 634 & 636: derive SourceTrustCeiling, DistinctUserCount, and D61 policy strictly
    // from stored source rows via the single shared resolver — NEVER trusting caller hints!
    const { ScoringInput: scoringInput, Facts: facts } = await ResolveCanonProposalScoringInput(
        {
            ProposalType: input.ProposalType,
            GraphID: resolvedGraphID,
            SamplerStrategy: input.SamplerStrategy,
            SourceTrustCeiling: input.SourceTrustCeiling ?? null,
            AppliedGraphConceptID: input.AppliedGraphConceptID ?? null,
            AppliedGraphEdgeID: input.AppliedGraphEdgeID ?? null,
            ProposedPayload: payloadWithProposer,
            PendingSources: sources,
            ProposerUser: contextUser,
            ProposerUserID: contextUser.ID,
            ScoringSignals: input.ScoringSignals ?? null,
        },
        contextUser,
        provider,
    );
    // C2: Clamp downward monotonically when an importer/caller specifies a stricter upper bound ceiling
    // (e.g., SKOS/Ossie 'Untrusted External' or Bundle 'Provisional User'), while never elevating above sources.
    const effectiveTrustCeiling = input.SourceTrustCeiling
        ? ComputeMonotonicSourceTrustCeiling([facts.DerivedSourceTrustCeiling], input.SourceTrustCeiling)
        : facts.DerivedSourceTrustCeiling;
    const scoringInputWithCeiling =
        effectiveTrustCeiling === scoringInput.SourceTrustCeiling
            ? scoringInput
            : { ...scoringInput, SourceTrustCeiling: effectiveTrustCeiling };

    const d61Policy = EvaluateD61ProposalPolicy({
        SourceKind: facts.SourceKind,
        HasDocumentSource: facts.HasDocumentSource,
        DistinctUserCount: facts.DerivedDistinctUserCount,
        SamplerStrategy: input.SamplerStrategy,
    });
    const d61: InitialProposalOfferingDecision = {
        effectiveStatus: d61Policy.EligibleForApprovalOffering ? validated.initialStatus : 'Draft',
        effectiveReviewRequest: d61Policy.EligibleForApprovalOffering ? input.ReviewRequest : undefined,
        promotionRoute: d61Policy.DefaultPromotionRoute,
    };

    const derivedMaxAllowedStatus =
        effectiveTrustCeiling === 'Untrusted External' ? 'Provisional' : 'Approved';
    const payloadWithDerivedCeiling: ProposalJsonObject = {
        ...payloadWithProposer,
        sourceTrustCeiling: effectiveTrustCeiling,
        maxAllowedStatus: derivedMaxAllowedStatus,
    };
    const effectiveReviewRequestWithCeiling = d61.effectiveReviewRequest
        ? {
              ...d61.effectiveReviewRequest,
              RequestText: d61.effectiveReviewRequest.RequestText.includes('SourceTrustCeiling:')
                  ? d61.effectiveReviewRequest.RequestText
                  : `${d61.effectiveReviewRequest.RequestText} [SourceTrustCeiling: ${effectiveTrustCeiling}; maxStatus: ${derivedMaxAllowedStatus}]`,
          }
        : undefined;

    return persistProposalAndSourcesInTx({
        input,
        validated,
        claimHash,
        legacyUnscopedClaimHash,
        trustCeiling: effectiveTrustCeiling,
        derivedTrustTierBySourceIndex: facts.DerivedTrustTierByPendingIndex,
        payloadWithProposer: payloadWithDerivedCeiling,
        scope,
        effectiveDistinctUserCount: facts.DerivedDistinctUserCount,
        scoringInput: scoringInputWithCeiling,
        d61: {
            ...d61,
            effectiveReviewRequest: effectiveReviewRequestWithCeiling,
        },
        sources,
        contextUser,
        provider,
    });
}

/** Builds a deterministic database-wide advisory/applock resource key for one Provisional target (Astra R13-M8). */
export function BuildProvisionalTargetLockKey(targetKind: 'Concept' | 'Edge' | 'Note', targetId: string): string {
    return `mj:canon-provisional-target:${targetKind.toLowerCase()}:${NormalizeUUID(targetId)}`;
}

/**
 * Acquires a transaction-scoped exclusive database lock (`pg_advisory_xact_lock` on PostgreSQL,
 * `sp_getapplock` on SQL Server) keyed by `resourceKey` (Astra R3-H9 / R13-M5 / R13-M8; Opus R13-M2).
 * No-ops safely on non-SQL test providers without `ExecuteSQL`.
 */
export async function AcquireCanonResourceLockInTx(
    resourceKey: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: string = 'Canon resource serialization',
): Promise<void> {
    if (!HasExecuteSQLProvider(provider)) {
        return;
    }
    const p0 = sqlParamPlaceholder(provider, 0, PROPOSAL_LEDGER_ENTITY, operationLabel);
    if (p0.startsWith('$')) {
        await provider.ExecuteSQL(
            `SELECT pg_advisory_xact_lock(hashtextextended(${p0}, 0))`,
            [resourceKey],
            { isMutation: true, ignoreLogging: true },
            contextUser,
        );
        return;
    }
    const rows = await provider.ExecuteSQL<{ LockResult?: number }>(
        `DECLARE @lockRc INT; EXEC @lockRc = sp_getapplock @Resource = ${p0}, @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = ${CLAIM_HASH_LOCK_TIMEOUT_MS}; SELECT @lockRc AS LockResult;`,
        [resourceKey],
        { isMutation: true, ignoreLogging: true },
        contextUser,
    );
    const rc = Number(rows?.[0]?.LockResult ?? -999);
    if (!Number.isFinite(rc) || rc < 0) {
        throw new Error(
            `${operationLabel}: failed acquiring transaction lock for '${resourceKey}' (sp_getapplock rc=${rc}).`,
        );
    }
}

async function acquireClaimHashTransactionLockInTx(
    claimHash: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    await AcquireCanonResourceLockInTx(
        `mj:canon-proposal-claim:${claimHash.trim().toLowerCase()}`,
        contextUser,
        provider,
        'RecordCanonProposal',
    );
}

async function persistProposalAndSourcesInTx(ctx: {
    readonly input: RecordCanonProposalInput;
    readonly validated: ValidatedRecordProposalInput;
    readonly claimHash: string;
    readonly legacyUnscopedClaimHash: string | null;
    readonly trustCeiling: CanonProposalTrustCeiling;
    readonly derivedTrustTierBySourceIndex: ReadonlyMap<number, CanonProposalTrustCeiling>;
    readonly payloadWithProposer: ProposalJsonObject;
    readonly scope: { readonly primaryScopeEntityID: string | null; readonly primaryScopeRecordID: string | null };
    readonly effectiveDistinctUserCount: number;
    readonly scoringInput: Parameters<typeof StampProposalImpactAndConfidence>[1];
    readonly d61: InitialProposalOfferingDecision;
    readonly sources: readonly CanonProposalSourceInput[];
    readonly contextUser: UserInfo;
    readonly provider: IMetadataProvider;
}): Promise<RecordedCanonProposal> {
    const {
        input,
        validated,
        claimHash,
        legacyUnscopedClaimHash,
        trustCeiling,
        derivedTrustTierBySourceIndex,
        payloadWithProposer,
        scope,
        d61,
        sources,
        contextUser,
        provider,
    } = ctx;
    const enforceAtomicOpenDuplicate =
        input.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY || input.RejectOpenDuplicate === true;
    const executeInTx = () =>
        RunInEntityTransaction(toTransactableProvider(provider), async () => {
            if (enforceAtomicOpenDuplicate) {
                // Astra R3-H9: Transaction-scoped database lock (pg_advisory_xact_lock / sp_getapplock)
                // serializes concurrent first-time inserts sharing the same ClaimHash across processes.
                await acquireClaimHashTransactionLockInTx(claimHash, contextUser, provider);
                if (
                    (await HasRejectedProposalWithClaimHash(claimHash, contextUser, provider)) ||
                    (legacyUnscopedClaimHash &&
                        legacyUnscopedClaimHash !== claimHash &&
                        (await HasRejectedProposalWithClaimHash(legacyUnscopedClaimHash, contextUser, provider)))
                ) {
                    throw new Error(
                        `D68 duplicate rejection: a proposal with ClaimHash '${claimHash}' was previously Rejected and cannot be proposed again.`,
                    );
                }
                if (
                    (await HasOpenProposalWithClaimHash(claimHash, contextUser, provider)) ||
                    (legacyUnscopedClaimHash &&
                        legacyUnscopedClaimHash !== claimHash &&
                        (await HasOpenProposalWithClaimHash(legacyUnscopedClaimHash, contextUser, provider)))
                ) {
                    throw new Error(
                        `Duplicate ClaimHash suppression: an open proposal with ClaimHash '${claimHash}' already exists in ${PROPOSAL_LEDGER_ENTITY}.`,
                    );
                }
            }

            let resolvedAppliedNoteID = input.AppliedNoteID ?? null;
            let pendingNoteCreatedInTx = false;
            if (input.BeforeCreateProposalInTx) {
                const hookResult = await input.BeforeCreateProposalInTx({
                    EffectiveStatus: d61.effectiveStatus,
                    ClaimHash: claimHash,
                });
                if (hookResult && hookResult.AppliedNoteID !== undefined) {
                    resolvedAppliedNoteID = hookResult.AppliedNoteID;
                    pendingNoteCreatedInTx = Boolean(hookResult.AppliedNoteID?.trim());
                }
            }

            let approvalRequestID: string | null = null;
            if (d61.effectiveReviewRequest) {
                const request = await createNonWakingProposalReviewRequest(
                    d61.effectiveReviewRequest,
                    contextUser,
                    provider,
                );
                approvalRequestID = request.ID;
            }

            const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                contextUser,
            );
            proposal.NewRecord();
            proposal.LearningCycleID = input.LearningCycleID ?? null;
            proposal.TargetAgentID = input.TargetAgentID ?? null;
            proposal.CompanyID = input.CompanyID ?? null;
            proposal.UserID = contextUser.ID;
            proposal.PrimaryScopeEntityID = scope.primaryScopeEntityID;
            proposal.PrimaryScopeRecordID = scope.primaryScopeRecordID;
            proposal.ProposalType = input.ProposalType;
            proposal.SamplerStrategy = input.SamplerStrategy;
            proposal.Title = validated.title;
            proposal.Claim = validated.claim;
            proposal.TestablePrediction = input.TestablePrediction ?? null;
            proposal.ProposedPayload = JSON.stringify(payloadWithProposer);
            proposal.ClaimHash = claimHash;
            proposal.SourceTrustCeiling = trustCeiling;
            proposal.ProblemKey = validated.problemKey;
            proposal.ProblemSummary = input.ProblemSummary ?? null;
            proposal.Rationale = validated.rationale;
            proposal.ProposingModelID = input.ProposingModelID ?? null;
            if (input.GeneratorMetadata != null) {
                proposal.GeneratorMetadata = JSON.stringify(input.GeneratorMetadata);
            }
            proposal.Status = d61.effectiveStatus;
            proposal.ApprovalRequestID = approvalRequestID;
            proposal.AppliedGraphConceptID = input.AppliedGraphConceptID ?? null;
            proposal.AppliedGraphEdgeID = input.AppliedGraphEdgeID ?? null;
            proposal.AppliedNoteID = resolvedAppliedNoteID;
            proposal.AppliedSkillID = input.AppliedSkillID ?? null;
            proposal.AppliedEntityID = input.AppliedEntityID ?? null;
            proposal.AppliedRecordID = input.AppliedRecordID ?? null;
            proposal.DistinctUserCount = ctx.effectiveDistinctUserCount;
            proposal.PromotionRoute = d61.promotionRoute;
            StampProposalImpactAndConfidence(proposal, ctx.scoringInput);

            // Astra R3-C1 + Opus R3-H4: Create the proposal WITHOUT verification fields so server create
            // guards remain strict against client forgery, then stamp InitialFalsifierVerification
            // immediately inside the SAME transaction under record-specific verification authority.
            const saved = await saveCreatedProposalInServerScopes(proposal, approvalRequestID, contextUser.ID);
            if (!saved) {
                const msg = `RecordCanonProposal failed saving '${validated.title}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                LogError(msg);
                throw new Error(msg);
            }

            // Astra R5-H1 / Opus R5-M6: Validate and stamp OriginProposalID onto any Pending target/replacement
            // note linked to 'Create Note' or 'Supersede Notes' inside the SAME transaction under
            // AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION. Refuses notes owned by another proposal, non-Pending
            // notes, or notes whose scope conflicts with the proposal.
            if (
                resolvedAppliedNoteID?.trim() &&
                (input.ProposalType === 'Create Note' || input.ProposalType === 'Supersede Notes') &&
                typeof provider.GetEntityObject === 'function' &&
                provider.EntityByName?.(AGENT_NOTES_ENTITY)
            ) {
                // MJ: AI Agent Notes restricts write DML to System; link OriginProposalID as System
                // inside the authorized AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION frame after proposal
                // authorization has already been verified.
                const noteWriteUser = await WellKnownUserSource.Instance.GetSystemUserOr(provider, contextUser);
                const pendingNote = await provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, noteWriteUser);
                const loadedPending = await pendingNote.InnerLoad(CompositeKey.FromID(resolvedAppliedNoteID.trim())); // first-pk-ok: MJ: AI Agent Notes single PK ID
                if (!loadedPending) {
                    throw new Error(
                        `RecordCanonProposal failed linking OriginProposalID on pending note '${resolvedAppliedNoteID}': note not found inside transaction.`,
                    );
                }
                if (pendingNote.Status !== 'Pending') {
                    throw new Error(
                        `RecordCanonProposal refused linking note '${pendingNote.ID}' to ${input.ProposalType} proposal '${proposal.ID}': note status must be 'Pending' (found '${pendingNote.Status}').`,
                    );
                }
                if (pendingNote.OriginProposalID?.trim() && !UUIDsEqual(pendingNote.OriginProposalID, proposal.ID)) {
                    throw new Error(
                        `RecordCanonProposal refused linking note '${pendingNote.ID}' to proposal '${proposal.ID}': note is already owned by proposal '${pendingNote.OriginProposalID}'.`,
                    );
                }
                if (
                    (proposal.TargetAgentID?.trim() &&
                        (!pendingNote.AgentID?.trim() || !UUIDsEqual(pendingNote.AgentID, proposal.TargetAgentID))) ||
                    (proposal.CompanyID?.trim()
                        ? !pendingNote.CompanyID?.trim() || !UUIDsEqual(pendingNote.CompanyID, proposal.CompanyID)
                        : Boolean(pendingNote.CompanyID?.trim()))
                ) {
                    throw new Error(
                        `RecordCanonProposal refused linking note '${pendingNote.ID}' to proposal '${proposal.ID}': note scope does not match proposal TargetAgentID/CompanyID.`,
                    );
                }
                if (!pendingNote.OriginProposalID?.trim()) {
                    const linkSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                        {
                            operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                            source: 'ServerEngine',
                            allowedEntities: [AGENT_NOTES_ENTITY],
                            userId: noteWriteUser.ID,
                            targetRecordId: pendingNote.ID,
                        },
                        async () => {
                            pendingNote.OriginProposalID = proposal.ID;
                            return pendingNote.Save();
                        },
                    );
                    if (!linkSaved) {
                        throw new Error(
                            `RecordCanonProposal failed stamping OriginProposalID on pending note '${pendingNote.ID}': ${pendingNote.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                }
            }
            void pendingNoteCreatedInTx;

            if (input.InitialFalsifierVerification) {
                const verificationSaved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: GRAPH_PROPOSAL_VERIFICATION_STAMP_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                        userId: contextUser.ID,
                        targetRecordId: proposal.ID,
                    },
                    async () => {
                        proposal.FalsifierVerdict = input.InitialFalsifierVerification!.Verdict;
                        proposal.FalsifierCritique = input.InitialFalsifierVerification!.Critique;
                        proposal.GateProbability = input.InitialFalsifierVerification!.GateProbability;
                        return proposal.Save();
                    },
                );
                if (!verificationSaved) {
                    const msg = `RecordCanonProposal failed stamping InitialFalsifierVerification on '${proposal.ID}': ${proposal.LatestResult?.CompleteMessage ?? 'unknown error'}`;
                    LogError(msg);
                    throw new Error(msg);
                }
            }

            const sourceIDs = await saveInitialProposalSourcesInTx(
                proposal.ID,
                sources,
                derivedTrustTierBySourceIndex,
                contextUser,
                provider,
            );
            return {
                Proposal: proposal,
                ProposalID: proposal.ID,
                SourceIDs: sourceIDs,
                ApprovalRequestID: approvalRequestID,
                ClaimHash: claimHash,
            };
        });

    if (enforceAtomicOpenDuplicate) {
        return RunWithInMemoryProposalLock(
            `claim:${claimHash.trim().toLowerCase()}`,
            provider,
            `Duplicate ClaimHash suppression: an open proposal with ClaimHash '${claimHash}' is already being created concurrently in ${PROPOSAL_LEDGER_ENTITY}.`,
            executeInTx,
        );
    }
    return executeInTx();
}

function saveCreatedProposalInServerScopes(
    proposal: MJAIAgentLearningCycleProposalEntity,
    approvalRequestID: string | null,
    userId: string,
): Promise<boolean> {
    const runSave = (): Promise<boolean> =>
        approvalRequestID
            ? runWithLedgerCreatedApprovalRequestScope(approvalRequestID, userId, () =>
                  ServerOperationScopeManager.Instance.RunWithAuthority(
                      {
                          operationKey: GRAPH_PROPOSAL_BIND_APPROVAL_REQUEST_OPERATION,
                          source: 'ServerEngine',
                          allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                          userId,
                          operationToken: approvalRequestID,
                      },
                      () => proposal.Save(),
                  ),
              )
            : proposal.Save();

    return ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_SCORE_STAMP_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId,
        },
        runSave,
    );
}

async function saveInitialProposalSourcesInTx(
    proposalID: string,
    sources: readonly CanonProposalSourceInput[],
    derivedTrustTierBySourceIndex: ReadonlyMap<number, CanonProposalTrustCeiling>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string[]> {
    const sourceIDs: string[] = [];
    if (sources.length === 0) {
        return sourceIDs;
    }
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_CREATE_INITIAL_SOURCES_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_SOURCE_ENTITY],
            userId: contextUser.ID,
            targetRecordId: proposalID,
        },
        async () => {
            for (let i = 0; i < sources.length; i++) {
                // Finding 657: stamp server-derived trust tier, NEVER caller-supplied src.TrustTier!
                const derivedTier = derivedTrustTierBySourceIndex.get(i) ?? 'Untrusted External';
                const sourceRow = await saveProposalSource(proposalID, sources[i], derivedTier, contextUser, provider);
                sourceIDs.push(sourceRow.ID);
            }
        },
    );
    return sourceIDs;
}

async function saveProposalSource(
    proposalID: string,
    src: CanonProposalSourceInput,
    derivedTrustTier: CanonProposalTrustCeiling,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJAIAgentLearningCycleProposalSourceEntity> {
    const row = await provider.GetEntityObject<MJAIAgentLearningCycleProposalSourceEntity>(PROPOSAL_SOURCE_ENTITY, contextUser);
    row.NewRecord();
    row.ProposalID = proposalID;
    row.Role = src.Role;
    row.TrustTierAtSnapshot = derivedTrustTier;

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
    const targetRequestForUserID = options.RequestForUserID !== undefined ? options.RequestForUserID : null;
    // Unassigned Canon proposal review requests (RequestForUserID = null) are created BEFORE the
    // ledger row links ApprovalRequestID = request.ID on the very next statement inside the same
    // transaction; persist via the system user (matching AgentConstraintConflictRequests) after
    // CreateProposalReviewRequest has verified caller graph permission, while stamping contextUser.ID
    // as the authoritative server-created raiser on both ResponseSchema and the operation scope frame.
    const writeUser =
        targetRequestForUserID == null
            ? await WellKnownUserSource.Instance.GetSystemUserOr(provider, contextUser)
            : contextUser;

    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, writeUser);
    request.NewRecord();
    request.AgentID = CANON_REVIEWER_AGENT_ID;
    request.RequestTypeID = requestTypeID;
    request.RequestedAt = new Date();
    // Finding 416: Canon review requests are addressed to no single user (RequestForUserID = null);
    // settlement enforces per-graph Approve permission and refuses proposer self-settlement.
    request.RequestForUserID = targetRequestForUserID;
    request.Status = 'Requested';
    request.Priority = options.Priority ?? DEFAULT_REVIEW_REQUEST_PRIORITY;
    request.Request = options.RequestText;
    request.ResponseSchema = StampServerCreatedCanonGovernanceSchema(
        options.ResponseSchemaObject ? JSON.stringify(options.ResponseSchemaObject) : null,
        contextUser.ID,
    );
    request.OriginatingAgentRunID = null;
    request.OriginatingAgentRunStepID = null;
    request.OriginatingTaskID = null;

    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_GOVERNANCE_REQUEST_CREATE_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: contextUser.ID,
        },
        () => request.Save(),
    );
    if (!saved) {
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
            SkipTotalRowCount: true,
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
            SkipTotalRowCount: true,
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
            SkipTotalRowCount: true,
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
    // must agree, graph proposal types cannot target a non-graph PrimaryScopeEntityID, and the
    // proposer MUST hold Use permission on that graph (Findings 500 & 556).
    if (
        SUPPORTED_GRAPH_PROPOSAL_TYPES.has(input.ProposalType) &&
        graphsEntityID &&
        input.PrimaryScopeEntityID &&
        !UUIDsEqual(input.PrimaryScopeEntityID, graphsEntityID)
    ) {
        throw new Error(
            `RecordCanonProposal refused: PrimaryScopeEntityID '${input.PrimaryScopeEntityID}' must target MJ: Graphs for graph proposal type '${input.ProposalType}'.`,
        );
    }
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

/**
 * Standard `HumanOverruleReason` recorded when an open proposal is withdrawn (Finding 539)
 * so withdrawn `'Rolled Back'` rows can be distinguished from applied-then-reverted rows.
 */
export const CANON_PROPOSAL_WITHDRAWN_REASON = 'Withdrawn';

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const NOTE_ENTITY = 'MJ: AI Agent Notes';
const SKILL_ENTITY = 'MJ: AI Skills';

type SqlParamValue = string | number | boolean | Date | null | undefined;

/** Minimal SQL execution surface used for row-locking reads inside entity transactions. */
export interface LockedSqlProvider {
    ExecuteSQL<T>(
        query: string,
        parameters?: SqlParamValue[],
        options?: ExecuteSQLOptions,
        contextUser?: UserInfo,
    ): Promise<Array<T>>;
    PlatformKey?: DatabasePlatform;
    QuoteIdentifier?: (name: string) => string;
    QuoteSchemaAndView?: (schemaName: string, objectName: string) => string;
    BuildParameterPlaceholder?: (index: number) => string;
    ConfigData?: { MJCoreSchemaName?: string };
}

/** True when `provider` exposes a SQL execution channel supporting row-locking reads. */
export function HasExecuteSQLProvider(provider: IMetadataProvider): provider is IMetadataProvider & LockedSqlProvider {
    return 'ExecuteSQL' in provider && typeof (provider as Partial<LockedSqlProvider>).ExecuteSQL === 'function';
}

function quoteSqlCol(sqlProvider: LockedSqlProvider, name: string, entityName: string, operationLabel: string): string {
    if (typeof sqlProvider.QuoteIdentifier !== 'function') {
        throw new Error(
            `SQL provider for '${entityName}' must implement QuoteIdentifier during ${operationLabel}.`,
        );
    }
    return sqlProvider.QuoteIdentifier(name);
}

function quoteSqlSchemaAndTable(
    sqlProvider: LockedSqlProvider,
    schema: string,
    table: string,
    entityName: string,
    operationLabel: string,
): string {
    if (typeof sqlProvider.QuoteSchemaAndView === 'function') {
        return sqlProvider.QuoteSchemaAndView(schema, table);
    }
    return `${quoteSqlCol(sqlProvider, schema, entityName, operationLabel)}.${quoteSqlCol(sqlProvider, table, entityName, operationLabel)}`;
}

function sqlParamPlaceholder(sqlProvider: LockedSqlProvider, index: number, entityName: string, operationLabel: string): string {
    if (typeof sqlProvider.BuildParameterPlaceholder !== 'function') {
        throw new Error(
            `SQL provider for '${entityName}' must implement BuildParameterPlaceholder during ${operationLabel}.`,
        );
    }
    return sqlProvider.BuildParameterPlaceholder(index);
}

const GLOBAL_KEY_INFLIGHT_PROPOSAL_OPS = '___MJ_CANON_INFLIGHT_PROPOSAL_SETTLEMENTS___';

function getInFlightProposalOps(): Set<string> {
    const store = GetGlobalObjectStore();
    if (store) {
        const existing = store[GLOBAL_KEY_INFLIGHT_PROPOSAL_OPS];
        if (existing instanceof Set) {
            return existing as Set<string>;
        }
        const created = new Set<string>();
        store[GLOBAL_KEY_INFLIGHT_PROPOSAL_OPS] = created;
        return created;
    }
    return new Set<string>();
}

/**
 * In-memory per-proposal serialization helper intended ONLY for non-SQL unit-test mock providers
 * that do not implement `ExecuteSQL` (and therefore cannot execute database row locks).
 *
 * Whenever `provider` exposes `ExecuteSQL`, this helper is a no-op pass-through and cross-process
 * atomicity is enforced inside the transaction by database row locks (`WITH (UPDLOCK, ROWLOCK)` on
 * SQL Server / `FOR UPDATE` on PostgreSQL) via {@link LockAndReadProposalStatusInTx} and
 * {@link LockAndReadAgentRequestStatusInTx} (Finding 553).
 */
export async function RunWithInMemoryProposalLock<T>(
    proposalID: string,
    provider: IMetadataProvider,
    conflictMessage: string,
    fn: () => Promise<T>,
): Promise<T> {
    if (HasExecuteSQLProvider(provider)) {
        return fn();
    }
    const inFlight = getInFlightProposalOps();
    const proposalKey = NormalizeUUID(proposalID);
    if (inFlight.has(proposalKey)) {
        throw new Error(conflictMessage);
    }
    inFlight.add(proposalKey);
    try {
        return await fn();
    } finally {
        inFlight.delete(proposalKey);
    }
}

/** Locked answer snapshot read from `MJ: AI Agent Requests` inside an active transaction (Finding 577). */
export interface LockedAgentRequestAnswer {
    readonly ID: string;
    readonly Status: MJAIAgentRequestEntity['Status'];
    readonly ResponseData: MJAIAgentRequestEntity['ResponseData'];
    readonly Response: MJAIAgentRequestEntity['Response'];
    readonly Comments: MJAIAgentRequestEntity['Comments'];
}

/**
 * Module-private helper (Findings 553 & 577) that locks and reads selected columns of a single
 * row by `ID` inside an active `RunInEntityTransaction` (Findings 480, 499, 533, 534, 543, 577).
 *
 * On SQL providers, resolves `SchemaName`/`BaseTable` from `provider.EntityByName(entityName)`
 * (falling back to `provider.ConfigData.MJCoreSchemaName` only if entity metadata omits `SchemaName`,
 * never a hardcoded schema literal), quotes identifiers via `provider.QuoteIdentifier(...)`, issues
 * a parameterized row-locking `SELECT` (`WITH (UPDLOCK, ROWLOCK)` / `FOR UPDATE`), and fails closed
 * on missing metadata/quoting, invalid UUID, SQL failure, or missing row.
 */
async function lockAndReadRecordColumnsInTx<TRow>(
    entityName: string,
    fallbackTableName: string,
    columns: readonly string[],
    recordID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    recordLabel: string,
    operationLabel: string,
): Promise<TRow> {
    if (HasExecuteSQLProvider(provider)) {
        if (!IsValidUUID(recordID)) {
            throw new Error(`${recordLabel} ID '${recordID}' is not a valid UUID; refusing ${operationLabel}.`);
        }
        const entityInfo = provider.EntityByName?.(entityName);
        const schema = entityInfo?.SchemaName?.trim() || provider.ConfigData?.MJCoreSchemaName?.trim();
        if (!schema) {
            throw new Error(
                `Cannot resolve schema name for '${entityName}' (${recordLabel} '${recordID}') during ${operationLabel}.`,
            );
        }
        const baseTable = entityInfo?.BaseTable?.trim() || fallbackTableName;
        const tableRef = quoteSqlSchemaAndTable(provider, schema, baseTable, entityName, operationLabel);
        const colId = quoteSqlCol(provider, 'ID', entityName, operationLabel);
        const selectCols = columns.map((c) => quoteSqlCol(provider, c, entityName, operationLabel)).join(', ');
        const p0 = sqlParamPlaceholder(provider, 0, entityName, operationLabel);
        const lockSql =
            provider.PlatformKey === 'postgresql'
                ? `SELECT ${selectCols} FROM ${tableRef} WHERE ${colId} = ${p0} FOR UPDATE`
                : `SELECT ${selectCols} FROM ${tableRef} WITH (UPDLOCK, ROWLOCK) WHERE ${colId} = ${p0}`;

        let rows: Array<TRow>;
        try {
            rows = await provider.ExecuteSQL<TRow>(
                lockSql,
                [recordID],
                { isMutation: false, ignoreLogging: true },
                readUser,
            );
        } catch (err: unknown) {
            const msg = err instanceof Error ? err.message : String(err);
            LogError(`lockAndReadRecordColumnsInTx: locked read failed for ${recordLabel} '${recordID}': ${msg}`);
            throw new Error(`Failed locking ${recordLabel} '${recordID}' during ${operationLabel}: ${msg}`);
        }
        if (!Array.isArray(rows) || rows.length === 0) {
            throw new Error(`${recordLabel} '${recordID}' could not be locked or was not found during ${operationLabel}.`);
        }
        return rows[0];
    }

    const res = await RunView.FromMetadataProvider(provider).RunView<TRow>(
        {
            EntityName: entityName,
            Fields: [...columns],
            ExtraFilter: `[ID] = '${EscapeSQLString(recordID)}'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(
            `Failed verifying stored state for ${recordLabel} '${recordID}' during ${operationLabel}: ${res.ErrorMessage ?? 'unknown error'}`,
        );
    }
    const stored = res.Results?.[0];
    if (!stored) {
        throw new Error(`${recordLabel} '${recordID}' could not be reloaded from storage during ${operationLabel}.`);
    }
    return stored;
}

async function lockAndReadRecordStatusInTx<TStatus extends string>(
    entityName: string,
    fallbackTableName: string,
    recordID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    recordLabel: string,
    operationLabel: string,
): Promise<TStatus> {
    const row = await lockAndReadRecordColumnsInTx<{ ID: string; Status: TStatus }>(
        entityName,
        fallbackTableName,
        ['ID', 'Status'],
        recordID,
        readUser,
        provider,
        recordLabel,
        operationLabel,
    );
    return row.Status;
}

/** Locked snapshot of stored proposal columns read inside a promotion, settlement, or AI review transaction (Findings 590, 754 & 761). */
export type LockedCanonProposalRow = Pick<
    MJAIAgentLearningCycleProposalEntity,
    | 'ID'
    | 'Status'
    | 'ProposalType'
    | 'SamplerStrategy'
    | 'UserID'
    | 'PrimaryScopeEntityID'
    | 'PrimaryScopeRecordID'
    | 'ProposedPayload'
    | 'SourceTrustCeiling'
    | 'DistinctUserCount'
    | 'ProposingModelID'
    | 'AIReviewerModelID'
    | 'AIReviewerDecision'
    | 'AIReviewedAt'
    | 'AIReviewAttemptCount'
    | 'AIReviewState'
    | 'AIReviewLastError'
    | 'ReviewBrief'
    | 'AppliedGraphConceptID'
    | 'AppliedGraphEdgeID'
    | 'ApprovalRequestID'
>;

/** Shared locked row read for `MJ: AI Agent Learning Cycle Proposals` during settlement, AI review, and automatic promotion (Findings 590, 735, 740, 754 & 761). */
export function LockAndReadProposalRowInTx(
    proposalID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: string = 'automatic promotion',
): Promise<LockedCanonProposalRow> {
    return lockAndReadRecordColumnsInTx<LockedCanonProposalRow>(
        PROPOSAL_LEDGER_ENTITY,
        'AIAgentLearningCycleProposal',
        [
            'ID',
            'Status',
            'ProposalType',
            'SamplerStrategy',
            'UserID',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'ProposedPayload',
            'SourceTrustCeiling',
            'DistinctUserCount',
            'ProposingModelID',
            'AIReviewerModelID',
            'AIReviewerDecision',
            'AIReviewedAt',
            'AIReviewAttemptCount',
            'AIReviewState',
            'AIReviewLastError',
            'ReviewBrief',
            'AppliedGraphConceptID',
            'AppliedGraphEdgeID',
            'ApprovalRequestID',
        ],
        proposalID,
        readUser,
        provider,
        'proposal',
        operationLabel,
    );
}

/** Locked snapshot of stored `MJ: AI Agent Notes` scope & lifecycle columns read inside a settlement transaction (Astra R9-M7). */
export type LockedCanonAgentNoteRow = Pick<
    MJAIAgentNoteEntity,
    | 'ID'
    | 'Status'
    | 'AgentID'
    | 'CompanyID'
    | 'UserID'
    | 'PrimaryScopeEntityID'
    | 'PrimaryScopeRecordID'
    | 'SecondaryScopes'
    | 'OriginProposalID'
    | 'IsCanonical'
>;

/** Shared locked row read for `MJ: AI Agent Notes` inside an active transaction (Astra R9-M7 / R13-H9). */
export function LockAndReadAgentNoteRowInTx(
    noteID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: string = 'Supersede Notes settlement',
): Promise<LockedCanonAgentNoteRow> {
    return lockAndReadRecordColumnsInTx<LockedCanonAgentNoteRow>(
        'MJ: AI Agent Notes',
        'AIAgentNote',
        [
            'ID',
            'Status',
            'AgentID',
            'CompanyID',
            'UserID',
            'PrimaryScopeEntityID',
            'PrimaryScopeRecordID',
            'SecondaryScopes',
            'OriginProposalID',
            'IsCanonical',
        ],
        noteID,
        readUser,
        provider,
        'agent note',
        operationLabel,
    );
}

/** Shared locked status read for `MJ: AI Agent Learning Cycle Proposals` (Findings 499, 533 & 553). */
export function LockAndReadProposalStatusInTx(
    proposalID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: 'settlement' | 'withdrawal',
): Promise<CanonProposalStatus> {
    return lockAndReadRecordStatusInTx<CanonProposalStatus>(
        PROPOSAL_LEDGER_ENTITY,
        'AIAgentLearningCycleProposal',
        proposalID,
        readUser,
        provider,
        'proposal',
        operationLabel,
    );
}

/** Shared locked status read for `MJ: AI Agent Requests` (Findings 534, 543 & 553). */
export function LockAndReadAgentRequestStatusInTx(
    requestID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: 'settlement' | 'withdrawal',
): Promise<MJAIAgentRequestEntity['Status']> {
    return lockAndReadRecordStatusInTx<MJAIAgentRequestEntity['Status']>(
        AGENT_REQUESTS_ENTITY,
        'AIAgentRequest',
        requestID,
        readUser,
        provider,
        'governance request',
        operationLabel,
    );
}

/**
 * Shared locked answer read for `MJ: AI Agent Requests` inside an active transaction (Finding 577):
 * locks the row (`WITH (UPDLOCK, ROWLOCK)` / `FOR UPDATE` on SQL providers) and selects `ID`,
 * `Status`, `ResponseData`, `Response`, and `Comments` so settlement computes the decision
 * strictly from persisted storage rather than trusting caller-supplied in-memory fields.
 */
export async function LockAndReadAgentRequestAnswerInTx(
    requestID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
    operationLabel: 'settlement' | 'withdrawal',
): Promise<LockedAgentRequestAnswer> {
    const row = await lockAndReadRecordColumnsInTx<
        Partial<LockedAgentRequestAnswer> & { ID: string; Status: MJAIAgentRequestEntity['Status'] }
    >(
        AGENT_REQUESTS_ENTITY,
        'AIAgentRequest',
        ['ID', 'Status', 'ResponseData', 'Response', 'Comments'],
        requestID,
        readUser,
        provider,
        'governance request',
        operationLabel,
    );
    return {
        ID: row.ID,
        Status: row.Status,
        ResponseData: typeof row.ResponseData === 'string' ? row.ResponseData : null,
        Response: typeof row.Response === 'string' ? row.Response : null,
        Comments: typeof row.Comments === 'string' ? row.Comments : null,
    };
}

const SUPPORTED_GRAPH_PROPOSAL_TYPES: ReadonlySet<string> = new Set([
    'Create Canon Concept',
    'Create Graph Edge',
    'Resolve Graph Contradiction',
    'Add Synonym',
    'Revise Concept',
    'Update Concept Profile',
    'Deprecate Concept',
    'Ratify Provisional Item',
]);

/** Result of {@link ResolveAuthoritativeProposalTargetGraphIDs}. */
export interface ResolvedProposalTargetGraphs {
    readonly GraphIDs: readonly string[];
    readonly RequiresGlobalApproverIfNoGraph: boolean;
    readonly ScopeKind: 'graph' | 'note' | 'skill' | 'agent';
}

/**
 * Verifies that `graphID` resolves to an existing active `MJ: Graphs` row via `GraphEngine.Instance.GetGraph`
 * or direct `InnerLoad` (Finding 556). Fails closed when the graph does not exist or is not `'Active'`.
 */
async function verifyActiveGraphExists(
    graphID: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<boolean> {
    // Opus R15-M6 / Astra R15-M7: Never satisfy secondary-provider graph validation from primary GraphEngine.Instance.
    const cached = GraphEngine.Instance.IsSecondaryGraphProvider(provider)
        ? GraphEngine.Instance.GetGraphForProvider(graphID, provider)
        : GraphEngine.Instance.GetGraph(graphID);
    if (cached && UUIDsEqual(cached.ID, graphID) && cached.Status === 'Active') {
        return true;
    }
    if (typeof provider.GetEntityObject !== 'function') {
        return false;
    }
    try {
        const graph = await provider.GetEntityObject<MJGraphEntity>('MJ: Graphs', readUser);
        if (!(await graph.InnerLoad(CompositeKey.FromID(graphID)))) { // first-pk-ok: MJ: Graphs single PK ID
            return false;
        }
        return graph.Status === 'Active';
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogWarning(`CanonProposalLedger.verifyActiveGraphExists failed for graph '${graphID}': ${msg}`);
        return false;
    }
}

/**
 * Single authoritative server-derived target graph resolver shared by proposal settlement
 * (`LearningCycleProposalMaterializer`) and proposal withdrawal (`WithdrawCanonProposal`)
 * (Findings 416/A34, 463, 539, 556).
 *
 * - For `Create Note` / `Promote To Canon`: loads the stored note; returns its graph ID only when
 *   the note itself is scoped to `MJ: Graphs` (never trusting proposer-written payload/scope values).
 * - For `Draft Skill`: loads the stored skill and marks `RequiresGlobalApproverIfNoGraph = true`.
 * - For graph proposals: loads every referenced concept/edge row first and fails closed if any
 *   referenced row is missing or unscoped — NEVER falling back to proposer-written values.
 *   Brand-new concept/edge creations (no pre-existing concept/edge IDs) derive their target graph
 *   strictly from the relational `PrimaryScopeEntityID = MJ: Graphs` + `PrimaryScopeRecordID`
 *   columns (never falling back to unvalidated `ProposedPayload.graphId`), reject if
 *   `ProposedPayload.graphId` is present and disagrees, and verify `PrimaryScopeRecordID` resolves
 *   to an active `MJ: Graphs` row.
 */
export async function ResolveAuthoritativeProposalTargetGraphIDs(
    proposal: MJAIAgentLearningCycleProposalEntity,
    rawPayload: ProposalJsonObject,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ResolvedProposalTargetGraphs> {
    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;

    if (proposal.ProposalType === 'Create Note' || proposal.ProposalType === 'Promote To Canon') {
        if (!proposal.AppliedNoteID) {
            throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedNoteID.`);
        }
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, readUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: single PK ID
            throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
        }
        if (
            graphsEntityID &&
            note.PrimaryScopeEntityID &&
            note.PrimaryScopeRecordID &&
            UUIDsEqual(note.PrimaryScopeEntityID, graphsEntityID)
        ) {
            return { GraphIDs: [note.PrimaryScopeRecordID], RequiresGlobalApproverIfNoGraph: false, ScopeKind: 'note' };
        }
        return { GraphIDs: [], RequiresGlobalApproverIfNoGraph: true, ScopeKind: 'note' };
    }

    if (proposal.ProposalType === 'Draft Skill') {
        if (!proposal.AppliedSkillID) {
            throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedSkillID.`);
        }
        const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILL_ENTITY, readUser);
        if (!(await skill.InnerLoad(CompositeKey.FromID(proposal.AppliedSkillID)))) { // first-pk-ok: single PK ID
            throw new Error(`Linked skill '${proposal.AppliedSkillID}' for proposal '${proposal.ID}' not found.`);
        }
        return { GraphIDs: [], RequiresGlobalApproverIfNoGraph: true, ScopeKind: 'skill' };
    }

    if (proposal.ProposalType === 'Supersede Notes') {
        if (!proposal.AppliedNoteID?.trim()) {
            throw new Error(
                `Proposal '${proposal.ID}' (Supersede Notes) requires a persisted replacement AppliedNoteID.`,
            );
        }
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, readUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: single PK ID
            throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
        }
        return { GraphIDs: [], RequiresGlobalApproverIfNoGraph: true, ScopeKind: 'note' };
    }

    if (proposal.ProposalType === 'Prompt Revision') {
        if (!proposal.TargetAgentID?.trim()) {
            throw new Error(`Proposal '${proposal.ID}' (Prompt Revision) requires TargetAgentID.`);
        }
        return { GraphIDs: [], RequiresGlobalApproverIfNoGraph: true, ScopeKind: 'agent' };
    }

    // Opus R12-M9: Ratify Provisional Item targeting a Provisional note (e.g. Supersede Notes
    // or Create Note capped at Provisional) routes through note scope authorization.
    if (proposal.ProposalType === 'Ratify Provisional Item' && proposal.AppliedNoteID?.trim()) {
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, readUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID.trim())))) { // first-pk-ok: single PK ID
            throw new Error(`Linked provisional note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
        }
        if (
            graphsEntityID &&
            note.PrimaryScopeEntityID &&
            note.PrimaryScopeRecordID &&
            UUIDsEqual(note.PrimaryScopeEntityID, graphsEntityID)
        ) {
            return { GraphIDs: [note.PrimaryScopeRecordID], RequiresGlobalApproverIfNoGraph: false, ScopeKind: 'note' };
        }
        return { GraphIDs: [], RequiresGlobalApproverIfNoGraph: true, ScopeKind: 'note' };
    }

    if (!SUPPORTED_GRAPH_PROPOSAL_TYPES.has(proposal.ProposalType)) {
        throw new Error(
            `Unsupported ProposalType '${String(proposal.ProposalType)}' on proposal '${proposal.ID}': refusing settlement rather than silently marking Applied.`,
        );
    }

    const graphIDs = new UUIDSet();
    const { ConceptIDs: conceptIdsToCheck, EdgeIDs: edgeIdsToCheck } = ExtractProposalTargetRecordIDs(proposal, rawPayload);

    for (const cid of conceptIdsToCheck) {
        const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, readUser);
        if (!(await concept.InnerLoad(CompositeKey.FromID(cid))) || !concept.GraphID) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' references missing or unscoped concept '${cid}'; refusing operation (fail closed).`);
        }
        graphIDs.Add(concept.GraphID);
    }
    for (const eid of edgeIdsToCheck) {
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, readUser);
        if (!(await edge.InnerLoad(CompositeKey.FromID(eid))) || !edge.GraphID) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' references missing or unscoped edge '${eid}'; refusing operation (fail closed).`);
        }
        graphIDs.Add(edge.GraphID);
    }

    if (graphIDs.Size === 0) {
        const scopeGraphId =
            graphsEntityID &&
            proposal.PrimaryScopeEntityID &&
            proposal.PrimaryScopeRecordID &&
            UUIDsEqual(proposal.PrimaryScopeEntityID, graphsEntityID) &&
            proposal.PrimaryScopeRecordID.trim().length > 0
                ? proposal.PrimaryScopeRecordID.trim()
                : null;
        const payloadGraphId =
            (typeof rawPayload.graphId === 'string' && rawPayload.graphId.trim().length > 0 ? rawPayload.graphId.trim() : null) ??
            (typeof rawPayload.graphID === 'string' && rawPayload.graphID.trim().length > 0 ? rawPayload.graphID.trim() : null);
        if (scopeGraphId && payloadGraphId && !UUIDsEqual(scopeGraphId, payloadGraphId)) {
            throw new Error(
                `Proposal '${proposal.ID}' has conflicting graph scope ('${scopeGraphId}' vs '${payloadGraphId}'); refusing operation.`,
            );
        }
        // Finding 556: brand-new proposals derive target graph strictly from relational
        // PrimaryScopeEntityID = MJ: Graphs + PrimaryScopeRecordID (never falling back to
        // unvalidated ProposedPayload.graphId) and must resolve to an active MJ: Graphs row.
        if (scopeGraphId) {
            if (!(await verifyActiveGraphExists(scopeGraphId, readUser, provider))) {
                throw new Error(
                    `Proposal '${proposal.ID}' references missing or inactive target graph '${scopeGraphId}'; refusing operation (fail closed).`,
                );
            }
            graphIDs.Add(scopeGraphId);
        }
    }

    return { GraphIDs: Array.from(graphIDs), RequiresGlobalApproverIfNoGraph: false, ScopeKind: 'graph' };
}

/**
 * Extracts the canonical target concept and edge IDs referenced by a proposal across relational
 * columns (`AppliedGraphConceptID`/`AppliedGraphEdgeID`) and `ProposedPayload` (`conceptId`/`edgeId`),
 * shared across settlement authorization and counterfactual replay governance (Finding 1195).
 */
export function ExtractProposalTargetRecordIDs(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ProposalType' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'>,
    rawPayload: ProposalJsonObject,
): { readonly ConceptIDs: readonly string[]; readonly EdgeIDs: readonly string[] } {
    const conceptIds = new UUIDSet();
    const edgeIds = new UUIDSet();
    if (proposal.AppliedGraphConceptID?.trim()) {
        conceptIds.Add(proposal.AppliedGraphConceptID.trim());
    }
    if (proposal.AppliedGraphEdgeID?.trim()) {
        edgeIds.Add(proposal.AppliedGraphEdgeID.trim());
    }
    const payloadConceptId =
        typeof rawPayload.conceptId === 'string' && rawPayload.conceptId.trim().length > 0 ? rawPayload.conceptId.trim() : null;
    const payloadEdgeId =
        typeof rawPayload.edgeId === 'string' && rawPayload.edgeId.trim().length > 0 ? rawPayload.edgeId.trim() : null;
    if (payloadConceptId && proposal.ProposalType !== 'Create Canon Concept') {
        conceptIds.Add(payloadConceptId);
    }
    if (payloadEdgeId && proposal.ProposalType !== 'Create Graph Edge' && proposal.ProposalType !== 'Resolve Graph Contradiction') {
        edgeIds.Add(payloadEdgeId);
    }
    return { ConceptIDs: Array.from(conceptIds), EdgeIDs: Array.from(edgeIds) };
}

/**
 * Verifies none of the proposal's target concepts or edges (from relational columns or `ProposedPayload`)
 * are missing or retracted (`RETRACTED_CONCEPT_STATUSES` / `RETRACTED_EDGE_STATUSES`; Finding 1195).
 */
export async function AssertProposalTargetsNotRetracted(
    proposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'ProposalType' | 'AppliedGraphConceptID' | 'AppliedGraphEdgeID'>,
    rawPayload: ProposalJsonObject,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const { ConceptIDs, EdgeIDs } = ExtractProposalTargetRecordIDs(proposal, rawPayload);
    for (const cid of ConceptIDs) {
        const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, readUser);
        if (!(await concept.InnerLoad(CompositeKey.FromID(cid)))) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' target concept '${cid}' not found (Finding 1195).`);
        }
        if (concept.Status != null && RETRACTED_CONCEPT_STATUSES.has(concept.Status)) {
            throw new Error(`Proposal '${proposal.ID}' target concept '${cid}' has retracted status '${concept.Status}' (Finding 1195).`);
        }
    }
    for (const eid of EdgeIDs) {
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, readUser);
        if (!(await edge.InnerLoad(CompositeKey.FromID(eid)))) { // first-pk-ok: single PK ID
            throw new Error(`Proposal '${proposal.ID}' target edge '${eid}' not found (Finding 1195).`);
        }
        if (edge.Status != null && RETRACTED_EDGE_STATUSES.has(edge.Status)) {
            throw new Error(`Proposal '${proposal.ID}' target edge '${eid}' has retracted status '${edge.Status}' (Finding 1195).`);
        }
    }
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

function isConstraintDisputeRequest(request: Pick<MJAIAgentRequestEntity, 'RequestType' | 'RequestTypeID'>): boolean {
    if (request.RequestTypeID && UUIDsEqual(request.RequestTypeID, CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_ID)) {
        return true;
    }
    return (
        typeof request.RequestType === 'string' &&
        request.RequestType.trim().toLowerCase() === CANON_CONSTRAINT_DISPUTE_REQUEST_TYPE_NAME.toLowerCase()
    );
}

function isInstanceConstraintConflictRequest(request: Pick<MJAIAgentRequestEntity, 'RequestType' | 'RequestTypeID'>): boolean {
    if (request.RequestTypeID && UUIDsEqual(request.RequestTypeID, CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_ID)) {
        return true;
    }
    return (
        typeof request.RequestType === 'string' &&
        request.RequestType.trim().toLowerCase() === CANON_INSTANCE_CONSTRAINT_CONFLICT_REQUEST_TYPE_NAME.toLowerCase()
    );
}

function isAuditRequest(request: Pick<MJAIAgentRequestEntity, 'RequestType' | 'RequestTypeID'>): boolean {
    if (request.RequestTypeID && UUIDsEqual(request.RequestTypeID, CANON_AUDIT_REQUEST_TYPE_ID)) {
        return true;
    }
    return (
        typeof request.RequestType === 'string' &&
        request.RequestType.trim().toLowerCase() === CANON_AUDIT_REQUEST_TYPE_NAME.toLowerCase()
    );
}

/**
 * Resolves the server-recorded creator `UserID` for a pre-A42 `Canon Judged Precision Audit`
 * request lacking `serverCreated: true` in `ResponseSchema` by querying the earliest `'Create'`
 * row in `MJ: Record Changes` as `adminUser` (never trusting un-stamped `ResponseSchema`).
 */
async function resolveAuditRequestCreatorFromRecordChanges(
    request: Pick<MJAIAgentRequestEntity, 'ID'>,
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null> {
    const agentRequestsEntityID = provider.EntityByName?.(AGENT_REQUESTS_ENTITY)?.ID;
    const trimmedId = request.ID?.trim();
    if (!agentRequestsEntityID || !trimmedId) {
        return null;
    }
    const isPostgres =
        'PlatformKey' in provider &&
        (provider as { PlatformKey?: DatabasePlatform }).PlatformKey === 'postgresql';
    const candidateBare = isPostgres ? trimmedId.toLowerCase() : trimmedId;
    const candidatePrefixed = isPostgres ? `id|${candidateBare}` : `ID|${candidateBare}`;
    const recordIdExpr = isPostgres ? 'LOWER([RecordID])' : '[RecordID]';
    const extraFilter =
        `[EntityID] = '${EscapeSQLString(agentRequestsEntityID)}'` +
        ` AND [Type] = 'Create'` +
        ` AND ${recordIdExpr} IN ('${EscapeSQLString(candidateBare)}', '${EscapeSQLString(candidatePrefixed)}')`;

    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJRecordChangeEntity, 'UserID'>>(
        {
            EntityName: RECORD_CHANGES_ENTITY,
            Fields: ['UserID'],
            ExtraFilter: extraFilter,
            OrderBy: 'ChangedAt ASC',
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        adminUser,
    );
    if (!res.Success) {
        LogWarning(
            `CanonProposalLedger.resolveAuditRequestCreatorFromRecordChanges failed for request '${trimmedId}': ${res.ErrorMessage ?? 'unknown error'}`,
        );
        return null;
    }
    const creatorUserID = res.Results?.[0]?.UserID;
    return typeof creatorUserID === 'string' && creatorUserID.trim().length > 0 ? creatorUserID.trim() : null;
}

function readSchemaStringField(obj: ProposalJsonValue | undefined, keys: readonly string[]): string | null {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
        return null;
    }
    const rec = obj as ProposalJsonObject;
    for (const key of keys) {
        const val = rec[key];
        if (typeof val === 'string' && val.trim().length > 0) {
            return val.trim();
        }
    }
    return null;
}

const SCHEMA_GRAPH_KEYS = ['graphId', 'GraphID'] as const;

interface StandaloneGovernanceAuthContext {
    readonly RaiserUserID: string | null;
    readonly GraphID: string | null;
}

function extractStandaloneGovernanceAuthContext(
    request: Pick<MJAIAgentRequestEntity, 'RequestType' | 'RequestTypeID' | 'RequestForUserID' | 'ResponseSchema'>,
): StandaloneGovernanceAuthContext {
    if (!request.ResponseSchema?.trim()) {
        return { RaiserUserID: null, GraphID: null };
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(request.ResponseSchema);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { RaiserUserID: null, GraphID: null };
    }
    const containers: Array<ProposalJsonValue | undefined> = [
        parsed,
        parsed['canonAuditIdentity'],
        parsed['canonAudit'],
        parsed[CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY],
        parsed[CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY],
        parsed[CANON_INSTANCE_CONFLICT_SCHEMA_KEY],
    ];
    let graphID: string | null = null;
    for (const container of containers) {
        if (!graphID) {
            graphID = readSchemaStringField(container, SCHEMA_GRAPH_KEYS);
        }
    }

    // Finding 541: ONLY trust `raisedByUserId` (or `ownerUserId` on a Constraint Dispute Review)
    // when the request carries the server-stamped `serverCreated: true` marker. Un-stamped/forged
    // rows can NEVER authorize withdrawal by claimed raiser.
    const isServerCreated = parsed[CANON_GOVERNANCE_SERVER_CREATED_KEY] === true;
    let raiserUserID: string | null = null;
    if (isServerCreated) {
        raiserUserID = readSchemaStringField(parsed, [CANON_GOVERNANCE_RAISED_BY_USER_KEY]);
        // Finding 534 (A42): On a server-created Constraint Dispute Review, the disputing instance
        // owner (`ownerUserId`) IS the person who raised the dispute. Never treat `ownerUserId` or
        // `RequestForUserID` on `Canon Instance Constraint Conflict` as raiser — there the owner is the assignee!
        if (!raiserUserID && isConstraintDisputeRequest(request)) {
            raiserUserID = readSchemaStringField(parsed[CANON_CONSTRAINT_DISPUTE_SCHEMA_KEY], ['ownerUserId']);
        }
        if (
            raiserUserID &&
            isInstanceConstraintConflictRequest(request) &&
            request.RequestForUserID &&
            UUIDsEqual(raiserUserID, request.RequestForUserID)
        ) {
            raiserUserID = null;
        }
    }
    return { RaiserUserID: raiserUserID, GraphID: graphID };
}

async function authorizeProposalWithdrawal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    contextUser: UserInfo,
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const isProposer = Boolean(proposal.UserID && UUIDsEqual(proposal.UserID, contextUser.ID));
    if (isOwnerOrSystemUser(contextUser) || isProposer) {
        return;
    }
    const rawPayload = SafeJSONParse<ProposalJsonObject>(proposal.ProposedPayload) ?? {};
    const target = await ResolveAuthoritativeProposalTargetGraphIDs(proposal, rawPayload, adminUser, provider);
    if (target.GraphIDs.length > 0) {
        let canApproveAll = true;
        for (const graphID of target.GraphIDs) {
            if (!(await GraphEngine.Instance.CanUserApproveGraph(contextUser, graphID, provider))) {
                canApproveAll = false;
                break;
            }
        }
        if (canApproveAll) {
            return;
        }
    }
    throw new Error(
        `User '${contextUser.Name || contextUser.ID}' is not authorized to withdraw proposal '${proposal.ID}' (requires Owner, system user, original proposer, or Approve permission on the target graph).`,
    );
}

async function authorizeStandaloneGovernanceRequestWithdrawal(
    request: MJAIAgentRequestEntity,
    contextUser: UserInfo,
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (isOwnerOrSystemUser(contextUser)) {
        return;
    }
    const { RaiserUserID, GraphID } = extractStandaloneGovernanceAuthContext(request);
    if (RaiserUserID && UUIDsEqual(RaiserUserID, contextUser.ID)) {
        return;
    }
    if (GraphID && (await GraphEngine.Instance.CanUserApproveGraph(contextUser, GraphID, provider))) {
        return;
    }
    // Pre-A42 D69 audit requests lack `serverCreated: true` in ResponseSchema: resolve the
    // server-recorded creator from `MJ: Record Changes` as `adminUser` (never trusting un-stamped
    // `ResponseSchema.raisedByUserId`; assignee-only callers remain strictly refused).
    if (isAuditRequest(request) && !IsServerCreatedCanonGovernanceSchema(request.ResponseSchema)) {
        const recordChangeCreatorID = await resolveAuditRequestCreatorFromRecordChanges(request, adminUser, provider);
        if (recordChangeCreatorID && UUIDsEqual(recordChangeCreatorID, contextUser.ID)) {
            return;
        }
    }
    throw new Error(
        `User '${contextUser.Name || contextUser.ID}' is not authorized to withdraw Canon governance request '${request.ID}' (requires raiser, Approve permission on the request's graph, Owner, or system user; assignee status alone never authorizes withdrawal).`,
    );
}

async function persistProposalWithdrawalInTx(
    proposal: MJAIAgentLearningCycleProposalEntity,
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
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
            const existingReason = proposal.HumanOverruleReason?.trim() ?? '';
            if (!existingReason) {
                proposal.HumanOverruleReason = CANON_PROPOSAL_WITHDRAWN_REASON;
            } else if (
                existingReason !== CANON_PROPOSAL_WITHDRAWN_REASON &&
                !existingReason.endsWith(`[${CANON_PROPOSAL_WITHDRAWN_REASON}]`)
            ) {
                proposal.HumanOverruleReason = `${existingReason} [${CANON_PROPOSAL_WITHDRAWN_REASON}]`;
            }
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
    // Opus R3-H3, Astra R4-M11 & Opus R4-L14: Archive linked Pending target/replacement note for
    // 'Create Note' and 'Supersede Notes' proposals inside the same transaction. Fail the transaction
    // when note metadata is unavailable or the linked note cannot be loaded, and verify ownership so
    // an arbitrary client-supplied note belonging to another proposal or agent is never archived.
    if (
        (proposal.ProposalType === 'Create Note' || proposal.ProposalType === 'Supersede Notes') &&
        proposal.AppliedNoteID?.trim()
    ) {
        if (typeof provider.GetEntityObject !== 'function' || !provider.EntityByName?.(AGENT_NOTES_ENTITY)) {
            throw new Error(
                `WithdrawCanonProposal requires '${AGENT_NOTES_ENTITY}' metadata to retire linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}'.`,
            );
        }
        const linkedNote = await provider.GetEntityObject<MJAIAgentNoteEntity>(AGENT_NOTES_ENTITY, adminUser);
        const loaded = await linkedNote.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID.trim())); // first-pk-ok: MJ: AI Agent Notes single PK ID
        if (!loaded) {
            throw new Error(
                `WithdrawCanonProposal could not load linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}'; refusing partial rollback.`,
            );
        }
        // Astra R5-H1 / Opus R5-M6: Require explicit OriginProposalID ownership match before archiving
        // (no broad ownerless fallback that could archive an unrelated note).
        const belongsToThisProposal =
            Boolean(linkedNote.OriginProposalID?.trim()) && UUIDsEqual(linkedNote.OriginProposalID, proposal.ID);
        if (linkedNote.Status === 'Pending' && belongsToThisProposal) {
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [AGENT_NOTES_ENTITY],
                    userId: adminUser.ID,
                    targetRecordId: linkedNote.ID,
                },
                async () => {
                    linkedNote.Status = 'Archived';
                    if (!(await linkedNote.Save())) {
                        throw new Error(
                            `WithdrawCanonProposal failed archiving linked Pending note '${linkedNote.ID}': ${linkedNote.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                },
            );
        }
    }
}

/**
 * Product withdrawal path for an open Canon learning-cycle proposal (Findings 522, 533, 539):
 * acquires a row lock on `AIAgentLearningCycleProposal` as the first statement inside
 * `RunInEntityTransaction`, authorizes `contextUser` (Owner, system user, original proposer, or
 * `Approve` on the server-derived target graph), refuses any stored status other than `'Draft'`
 * or `'Awaiting Approval'`, transitions the proposal to `'Rolled Back'` with
 * `HumanOverruleReason = 'Withdrawn'` under {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION}, and
 * cancels its linked open `ApprovalRequestID` (`Status = 'Canceled'`) atomically.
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
    return RunWithInMemoryProposalLock(
        trimmedProposalId,
        provider,
        `Proposal '${trimmedProposalId}' is already being settled or withdrawn concurrently.`,
        () =>
            RunInEntityTransaction(txProvider, async () => {
                const storedStatus = await LockAndReadProposalStatusInTx(trimmedProposalId, adminUser, provider, 'withdrawal');
                const proposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    PROPOSAL_LEDGER_ENTITY,
                    adminUser,
                );
                if (!(await proposal.InnerLoad(CompositeKey.FromID(trimmedProposalId)))) { // first-pk-ok: single PK ID
                    throw new Error(`WithdrawCanonProposal: proposal '${trimmedProposalId}' was not found.`);
                }
                await authorizeProposalWithdrawal(proposal, contextUser, adminUser, provider);
                if (storedStatus !== 'Draft' && storedStatus !== 'Awaiting Approval') {
                    throw new Error(
                        `WithdrawCanonProposal: proposal '${proposal.ID}' has status '${storedStatus}' and cannot be withdrawn (only proposals in 'Draft' or 'Awaiting Approval' status may be withdrawn).`,
                    );
                }
                await persistProposalWithdrawalInTx(proposal, adminUser, provider);
                return true;
            }),
    );
}

/**
 * Product withdrawal path for standalone Canon governance requests (`Canon Judged Precision Audit`,
 * `Canon Source Retraction Review`, `Canon Instance Constraint Conflict`,
 * `Canon Constraint Dispute Review`) (Findings 522 & 534 / Ruling A42):
 * requires an entity-transaction-capable provider, acquires a row lock on `AIAgentRequest` as the
 * first statement in the transaction, authorizes ONLY the raiser, an `Approve` holder on the
 * request's graph, an Owner, or the system user (NEVER `RequestForUserID` as such), refuses
 * requests linked to an open proposal or non-standalone types or any status other than
 * `'Requested'`, and cancels the request inside {@link GRAPH_PROPOSAL_WITHDRAW_OPERATION}.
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
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `Refusing to withdraw Canon governance request '${trimmedRequestId}' without an entity-transaction-capable provider.`,
        );
    }

    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    return RunInEntityTransaction(txProvider, async () => {
        const storedStatus = await LockAndReadAgentRequestStatusInTx(
            trimmedRequestId,
            adminUser,
            provider,
            'withdrawal',
        );
        const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
        if (!(await request.InnerLoad(CompositeKey.FromID(trimmedRequestId)))) { // first-pk-ok: single PK ID
            throw new Error(`WithdrawCanonGovernanceRequest: request '${trimmedRequestId}' was not found.`);
        }
        await authorizeStandaloneGovernanceRequestWithdrawal(request, contextUser, adminUser, provider);
        await assertStandaloneGovernanceRequestWithdrawable(request, storedStatus, adminUser, provider);
        await cancelStandaloneGovernanceRequestInTx(request, adminUser);
        return true;
    });
}

async function assertStandaloneGovernanceRequestWithdrawable(
    request: MJAIAgentRequestEntity,
    storedStatus: MJAIAgentRequestEntity['Status'],
    adminUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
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
    if (storedStatus !== 'Requested') {
        throw new Error(
            `WithdrawCanonGovernanceRequest: request '${request.ID}' has status '${storedStatus}' and cannot be withdrawn (only requests in 'Requested' status may be withdrawn).`,
        );
    }
}

async function cancelStandaloneGovernanceRequestInTx(
    request: MJAIAgentRequestEntity,
    adminUser: UserInfo,
): Promise<void> {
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
    // Finding 1236: probe IDs first with a narrow projection so deleting edges/concepts with 0
    // referencing proposals skips the full 65-column vwAIAgentLearningCycleProposals view join.
    const [sourceIdRes, proposalIdRes] = await rv.RunViews<{ ID?: string }>(
        [
            {
                EntityName: PROPOSAL_SOURCE_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[${sourceCol}] = ${escaped}`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                BypassCache: true,
            },
            {
                EntityName: PROPOSAL_LEDGER_ENTITY,
                Fields: ['ID'],
                ExtraFilter: `[${appliedCol}] = ${escaped}`,
                ResultType: 'simple',
                IgnoreMaxRows: true,
                SkipTotalRowCount: true,
                BypassCache: true,
            },
        ],
        adminUser,
    );
    if (!sourceIdRes?.Success) {
        throw new Error(`Failed reading proposal sources referencing ${kind} '${recordID}': ${sourceIdRes?.ErrorMessage ?? 'unknown error'}`);
    }
    if (!proposalIdRes?.Success) {
        throw new Error(`Failed reading proposals referencing ${kind} '${recordID}': ${proposalIdRes?.ErrorMessage ?? 'unknown error'}`);
    }

    const sourceIds = (sourceIdRes.Results ?? [])
        .map((r) => (typeof r?.ID === 'string' ? r.ID.trim() : ''))
        .filter((id) => id.length > 0);
    const proposalIds = (proposalIdRes.Results ?? [])
        .map((r) => (typeof r?.ID === 'string' ? r.ID.trim() : ''))
        .filter((id) => id.length > 0);
    if (sourceIds.length === 0 && proposalIds.length === 0) {
        return;
    }

    const loadQueries: RunViewParams[] = [];
    let sourceLoadIdx = -1;
    let proposalLoadIdx = -1;
    if (sourceIds.length > 0) {
        sourceLoadIdx = loadQueries.length;
        loadQueries.push({
            EntityName: PROPOSAL_SOURCE_ENTITY,
            ExtraFilter: `[ID] IN (${sourceIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            BypassCache: true,
        });
    }
    if (proposalIds.length > 0) {
        proposalLoadIdx = loadQueries.length;
        loadQueries.push({
            EntityName: PROPOSAL_LEDGER_ENTITY,
            ExtraFilter: `[ID] IN (${proposalIds.map((id) => `'${EscapeSQLString(id)}'`).join(', ')})`,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            BypassCache: true,
        });
    }
    const loadedResults = await rv.RunViews(loadQueries, adminUser);
    const sourcesRes = sourceLoadIdx >= 0 ? loadedResults[sourceLoadIdx] : undefined;
    const proposalsRes = proposalLoadIdx >= 0 ? loadedResults[proposalLoadIdx] : undefined;
    if (sourcesRes && !sourcesRes.Success) {
        throw new Error(`Failed reading proposal sources referencing ${kind} '${recordID}': ${sourcesRes.ErrorMessage ?? 'unknown error'}`);
    }
    if (proposalsRes && !proposalsRes.Success) {
        throw new Error(`Failed reading proposals referencing ${kind} '${recordID}': ${proposalsRes.ErrorMessage ?? 'unknown error'}`);
    }

    const sources = (sourcesRes?.Results ?? []) as MJAIAgentLearningCycleProposalSourceEntity[];
    const proposals = (proposalsRes?.Results ?? []) as MJAIAgentLearningCycleProposalEntity[];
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
        const recorded = await RunInSourceRetractionReviewScope(input.ConceptID, contextUser.ID, () =>
            RecordCanonProposal(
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
            ),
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
