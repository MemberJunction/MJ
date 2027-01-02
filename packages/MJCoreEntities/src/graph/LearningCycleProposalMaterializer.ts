/**
 * @fileoverview Deterministic Materializer & Settlement Handler for `MJ: AI Agent Learning Cycle Proposals`
 * (Slice 4.2, D43, D68, §5.3 non-resuming settlement).
 *
 * Settles proposals either directly (`SettleCanonProposal`) or synchronously from an answered
 * `MJ: AI Agent Requests` row (`SettleProposalFromAgentRequest`) without ever waking or re-running
 * any AI agent.
 *
 * Key guarantees:
 * - Rejecting a `Create Canon Concept` proposal sets the linked `MJ: Graph Concepts` row to
 *   `Status = 'Rejected'` (D68).
 * - Rejecting a `Create Graph Edge` or `Resolve Graph Contradiction` proposal sets the linked
 *   `MJ: Graph Edges` row to `Status = 'Rejected'`.
 * - Rejecting a `Deprecate Concept` (`Source Retraction`) proposal keeps the concept `Approved`.
 * - Approving transitions the linked graph row to `Approved` (or `Provisional`), or deprecates
 *   only when explicitly chosen on a `Deprecate Concept` proposal — always saving as `contextUser`
 *   so `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer` enforce per-graph `Approve`
 *   permissions and server-owned D42 approval stamps.
 *
 * @module @memberjunction/core-entities
 */

import {
    type BaseEntity,
    CompositeKey,
    type IMetadataProvider,
    LogError,
    RunInEntityTransaction,
    RunView,
    ServerOperationScopeManager,
    type UserInfo,
    WellKnownUserSource,
} from '@memberjunction/core';
import { EscapeSQLString, GetGlobalObjectStore, IndexByUUID, IsValidUUID, NormalizeUUID, SafeJSONParse, UUIDSet, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentLearningCycleProposalSourceEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJAISkillEntity,
    MJGraphAuthorityTierEntity,
    MJGraphConceptEntity,
    MJGraphEdgeEntity,
    MJGraphEdgeTypeEntity,
} from '../generated/entity_subclasses';
import {
    AcquireCanonResourceLockInTx,
    AGENT_REQUESTS_ENTITY,
    BuildProvisionalTargetLockKey,
    CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY,
    type CanonProposalSettlementMetadata,
    FindProposalForApprovalRequest,
    GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION,
    GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION,
    LockAndReadAgentNoteRowInTx,
    LockAndReadAgentRequestAnswerInTx,
    LockAndReadAgentRequestStatusInTx,
    LockAndReadProposalRowInTx,
    type LockedCanonAgentNoteRow,
    type LockedCanonProposalRow,
    PROPOSAL_LEDGER_ENTITY,
    PROPOSAL_SOURCE_ENTITY,
    type ProposalJsonObject,
    type ProposalJsonValue,
    ResolveAuthoritativeProposalTargetGraphIDs,
    RunWithInMemoryProposalLock,
} from './CanonProposalLedger';
import {
    AppendProvisionalExtensionReasonToReviewBrief,
    ClassifyReviewBriefBlindSample,
    IsHumanDecisionOverrulingAI,
    IsUserProposerOfProposal,
    RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE,
    RevealBlindReviewInTx,
    TAXONOMY_IMPORT_SAMPLER_STRATEGY,
    type RevealedBlindReviewPayload,
} from './CanonProposalOverrule';
import { EvaluateAuthorizationChecks } from '../custom/operations/EvaluateAuthorizationChecks';
import {
    AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
    AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
} from './canon-members/CoreCanonMemberAdapters';
import { CanUserActAsDesignatedSourceApprover, ComputeProvisionalReviewByDate } from './CanonPromotionRouter';
import {
    ReadProvisionalMaxReviewWindowDays,
    ReadProvisionalReviewWindowDays,
    ValidateProvisionalReviewByDate,
} from './CanonProvisionalExpiry';
import {
    CountStoredProvisionalExtensions,
    FormatProvisionalExtensionCapError,
    ReadProvisionalMaxExtensions,
} from './CanonProvisionalExtensions';
import {
    EvaluateD61ProposalPolicy,
    IsUnbackedTaxonomyImport,
    ResolveAuthoritativeProposalFacts,
    ResolveSystemReadUserOrThrow,
    type AuthoritativeProposalFacts,
} from './CanonProposalScoringInputsResolver';
import {
    AssertUnbackedTaxonomyProposalTargetAllowed,
    BuildGraphEdgeEndpointMatchExpr,
    FindAppliedTaxonomyImportProposalEdgeIDs,
} from './CanonTaxonomyRatificationGuard';
import { GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION, GRAPH_PROPOSAL_SETTLEMENT_OPERATION, GraphEngine } from './GraphEngine';
import {
    RunInBackedTaxonomyRatificationScope,
    RunWithVerifiedNonTaxonomyEdgeSetScope,
} from './canonProposalInternalScopes';

const GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN = '___MJ_EXPIRE_INITIAL_PROVENANCE_TOKEN_FN___';
const GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN = '___MJ_MARK_INITIAL_PROVENANCE_FIRST_EDGE_SAVED_FN___';
let initialProvTokenSeq = 0;

function markInitialProvenanceFirstEdgeSaved(conceptId: string, user: UserInfo): void {
    const store = GetGlobalObjectStore();
    const fn = store?.[GLOBAL_KEY_INITIAL_PROV_MARK_SAVED_FN];
    if (typeof fn === 'function') {
        (fn as (id: string, actingUser: UserInfo) => void)(conceptId, user);
    }
}

function expireInitialProvenanceToken(token: string): void {
    const store = GetGlobalObjectStore();
    const fn = store?.[GLOBAL_KEY_INITIAL_PROV_EXPIRE_FN];
    if (typeof fn === 'function') {
        (fn as (operationToken: string) => void)(token);
    }
}

const CONCEPT_ENTITY = 'MJ: Graph Concepts';
const EDGE_ENTITY = 'MJ: Graph Edges';
const EDGE_TYPES_ENTITY = 'MJ: Graph Edge Types';
const NOTE_ENTITY = 'MJ: AI Agent Notes';
const AGENT_RUNS_ENTITY = 'MJ: AI Agent Runs';
const CONVERSATION_DETAILS_ENTITY = 'MJ: Conversation Details';
const SKILL_ENTITY = 'MJ: AI Skills';
const AUTHORITY_TIERS_ENTITY = 'MJ: Graph Authority Tiers';
const GRAPH_APPROVE_EDGES_AUTHORIZATION = 'Graph: Approve Edges';
const ANSWERED_AGENT_REQUEST_STATUSES: ReadonlySet<MJAIAgentRequestEntity['Status']> = new Set([
    'Approved',
    'Rejected',
    'Responded',
]);

/** Settlement decision applied to a ledger proposal. */
export type ProposalSettlementDecision = 'Approved' | 'Provisional' | 'Rejected';

/** Structured human edits or disposition answers parsed from `MJAIAgentRequest.ResponseData`. */
export interface ProposalSettlementResponseData {
    readonly decision?: string;
    readonly action?: string;
    readonly name?: string;
    readonly description?: string;
    readonly specification?: string;
    readonly synonyms?: string[];
    readonly authorityTierId?: string | null;
    readonly humanOverruleReason?: string;
    readonly extensionReason?: string;
    readonly replacementSourceNote?: string;
    readonly reviewByDate?: string | null;
}

/** Optional settlement inputs passed to {@link SettleCanonProposal}. */
export interface SettleCanonProposalOptions {
    readonly ResponseData?: ProposalSettlementResponseData | null;
    readonly HumanOverruleReason?: string | null;
    readonly ExtensionReason?: string | null;
}

/** Outcome returned by {@link SettleCanonProposal} and {@link SettleProposalFromAgentRequest}. */
export interface ProposalSettlementResult {
    readonly Found: boolean;
    readonly Settled: boolean;
    readonly AlreadySettled: boolean;
    readonly ProposalID: string | null;
    readonly Decision: ProposalSettlementDecision | null;
    readonly ProposalStatus: MJAIAgentLearningCycleProposalEntity['Status'] | null;
    readonly TargetEntityName: string | null;
    readonly TargetRecordID: string | null;
    readonly TargetStatus: string | null;
    readonly ErrorMessage?: string;
}

interface ParsedConceptPayload {
    readonly graphId?: string;
    readonly conceptId?: string;
    readonly name?: string;
    readonly conceptTypeId?: string;
    readonly authorityTierId?: string | null;
    readonly parentId?: string | null;
    readonly description?: string;
    readonly specification?: string | null;
    readonly synonyms?: string[];
    readonly proposedSynonym?: string;
}

interface ParsedEdgePayload {
    readonly graphId?: string;
    readonly edgeTypeId?: string;
    readonly sourceEntityId?: string;
    readonly sourceRecordId?: string | null;
    readonly sourceConceptName?: string | null;
    readonly targetEntityId?: string;
    readonly targetRecordId?: string | null;
    readonly targetConceptName?: string | null;
    readonly weight?: number;
    readonly confidence?: number | null;
    readonly description?: string | null;
    readonly attributes?: ProposalJsonObject | null;
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/**
 * Extracts {@link CanonProposalSettlementMetadata} embedded in an `MJ: AI Agent Requests.ResponseSchema`
 * JSON string, if present and structurally valid.
 */
export function ParseProposalSettlementMetadata(
    responseSchema: string | null | undefined,
): CanonProposalSettlementMetadata | null {
    if (!responseSchema || responseSchema.trim().length === 0) {
        return null;
    }
    const parsed = SafeJSONParse<ProposalJsonObject>(responseSchema);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return null;
    }
    const meta = parsed[CANON_PROPOSAL_SETTLEMENT_SCHEMA_KEY];
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
        return null;
    }
    const record = meta as ProposalJsonObject;
    if (typeof record.proposalId !== 'string' || record.proposalId.trim().length === 0) {
        return null;
    }
    return {
        proposalId: record.proposalId.trim(),
        proposalType: (typeof record.proposalType === 'string' ? record.proposalType : 'Create Canon Concept') as CanonProposalSettlementMetadata['proposalType'],
        graphId: typeof record.graphId === 'string' ? record.graphId : null,
        conceptId: typeof record.conceptId === 'string' ? record.conceptId : null,
        edgeId: typeof record.edgeId === 'string' ? record.edgeId : null,
    };
}

async function resolveSystemUser(provider: IMetadataProvider): Promise<UserInfo | null> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? null;
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`LearningCycleProposalMaterializer.resolveSystemUser failed: ${msg}`);
        return null;
    }
}

function endpointRecordMatchExpr(
    provider: IMetadataProvider,
    columnName: 'SourceRecordID' | 'TargetRecordID',
    recordID: string,
): string {
    return BuildGraphEdgeEndpointMatchExpr(provider, columnName, recordID);
}

function isOwnerOrGlobalGraphApprover(contextUser: UserInfo, provider: IMetadataProvider): boolean {
    if (contextUser.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    const [check] = EvaluateAuthorizationChecks([GRAPH_APPROVE_EDGES_AUTHORIZATION], contextUser, provider.Authorizations ?? []);
    return Boolean(check && !check.Unknown && check.Allowed);
}

interface SettlementGovernanceFacts {
    readonly AuthoritativeFacts: AuthoritativeProposalFacts | null;
    readonly StoredSamplerStrategy: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] | null;
}

/**
 * Authorizes `contextUser` to settle `proposal` strictly from server-derived targets via the
 * shared {@link ResolveAuthoritativeProposalTargetGraphIDs} resolver (Findings 416/A34, 463, 539).
 */
async function authorizeProposalSettlement(
    proposal: MJAIAgentLearningCycleProposalEntity,
    rawPayload: ProposalJsonObject,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<SettlementGovernanceFacts> {
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const resolved = await ResolveAuthoritativeProposalTargetGraphIDs(proposal, rawPayload, readUser, provider);

    if (resolved.GraphIDs.length > 0) {
        for (const graphId of resolved.GraphIDs) {
            const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, provider);
            if (!canApprove) {
                throw new Error(
                    `User '${contextUser.Name || contextUser.ID}' lacks Approve permission on graph '${graphId}' to settle proposal '${proposal.ID}'.`,
                );
            }
        }
        // Slice 5.3 / D61 (Findings 586, 636 & 658): ALWAYS reload stored proposal from DB (throw if missing —
        // never fall back to caller object) and enforce the single canonical EvaluateD61ProposalPolicy rule!
        const storedProposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            readUser,
        );
        const storedLoaded = await storedProposal.InnerLoad(CompositeKey.FromID(proposal.ID)); // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
        if (!storedLoaded) {
            const msg = `Cannot settle proposal '${proposal.ID}': stored proposal row could not be loaded from ${PROPOSAL_LEDGER_ENTITY}.`;
            LogError(`LearningCycleProposalMaterializer: ${msg}`);
            throw new Error(msg);
        }
        const facts = await ResolveAuthoritativeProposalFacts(
            {
                ProposalID: proposal.ID,
                ProposalType: storedProposal.ProposalType,
                GraphID: resolved.GraphIDs[0],
                SamplerStrategy: storedProposal.SamplerStrategy,
                AppliedGraphConceptID: storedProposal.AppliedGraphConceptID,
                AppliedGraphEdgeID: storedProposal.AppliedGraphEdgeID,
                ProposedPayload: storedProposal.ProposedPayload,
                ProposerUserID: storedProposal.UserID,
            },
            provider,
        );
        const d61 = EvaluateD61ProposalPolicy({
            SourceKind: facts.SourceKind,
            HasDocumentSource: facts.HasDocumentSource,
            DistinctUserCount: facts.DerivedDistinctUserCount,
            SamplerStrategy: storedProposal.SamplerStrategy,
        });
        if (d61.DefaultPromotionRoute === 'Named Owner' || storedProposal.PromotionRoute === 'Named Owner') {
            if (!facts.SourceApproverUserID && !facts.SourceApproverRoleID) {
                throw new Error(
                    `OrganizingPolicy proposal '${proposal.ID}' cannot be settled until a steward configures SourceApproverUserID or SourceApproverRoleID on its Content Source (D61).`,
                );
            }
            const isDesignated = await CanUserActAsDesignatedSourceApprover(
                contextUser,
                resolved.GraphIDs[0],
                {
                    SourceApproverUserID: facts.SourceApproverUserID,
                    SourceApproverRoleID: facts.SourceApproverRoleID,
                },
                provider,
            );
            if (!isDesignated) {
                throw new Error(
                    `User '${contextUser.Name || contextUser.ID}' is not a designated source approver (D61 Named Owner) for proposal '${proposal.ID}'.`,
                );
            }
        }
        if (decision !== 'Rejected') {
            if (!d61.EligibleForApprovalOffering) {
                throw new Error(
                    `Proposal '${proposal.ID}' cannot be settled as '${decision}': ${d61.OfferingReason} (D61).`,
                );
            }
            // Finding 678 & Q4: Refuse 'Approved' on the D61 Provisional route unless an EXISTING target
            // is ALREADY 'Provisional' (Create proposals with no applied target must settle Provisional first).
            const hasExistingTarget = facts.TargetConceptStatus != null || facts.TargetEdgeStatus != null;
            const targetAlreadyProvisional =
                hasExistingTarget &&
                (facts.TargetConceptStatus == null || facts.TargetConceptStatus === 'Provisional') &&
                (facts.TargetEdgeStatus == null || facts.TargetEdgeStatus === 'Provisional');
            if (d61.DefaultPromotionRoute === 'Provisional' && decision === 'Approved' && !targetAlreadyProvisional) {
                const isTaxonomyImport = storedProposal.SamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY;
                throw new Error(
                    isTaxonomyImport
                        ? `Taxonomy Import proposal '${proposal.ID}' follows the D61 Provisional cap (unbacked import) and must be settled as 'Provisional' before ratification to 'Approved'.`
                        : `ProcessDocumentation proposal '${proposal.ID}' follows the D61 Provisional route and must be settled as 'Provisional' before ratification to 'Approved'.`,
                );
            }
            // Note: unbacked Taxonomy Import ratification rules (1332 / 1354 / 1355) are enforced inside
            // settleApprovedOrProvisional under the transaction lock (single lock-scoped check, zero extra pre-lock round-trips).
        }
        return { AuthoritativeFacts: facts, StoredSamplerStrategy: storedProposal.SamplerStrategy };
    }

    if (resolved.RequiresGlobalApproverIfNoGraph) {
        if (!isOwnerOrGlobalGraphApprover(contextUser, provider)) {
            const label =
                resolved.ScopeKind === 'skill'
                    ? 'skill proposal'
                    : resolved.ScopeKind === 'agent'
                      ? 'agent-scoped proposal'
                      : 'non-graph-scoped note proposal';
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to settle ${label} '${proposal.ID}'.`,
            );
        }
        return { AuthoritativeFacts: null, StoredSamplerStrategy: proposal.SamplerStrategy ?? null };
    }

    throw new Error(`Proposal '${proposal.ID}' has no server-resolvable target graph ID; refusing settlement (fail closed).`);
}

type RevealedBlindReviewPatch = RevealedBlindReviewPayload;

interface LedgerSettlementPatch {
    readonly Status: MJAIAgentLearningCycleProposalEntity['Status'];
    readonly AppliedAt?: Date | null;
    readonly HumanOverruleReason?: string | null;
    readonly AppliedGraphConceptID?: string | null;
    readonly AppliedGraphEdgeID?: string | null;
    readonly ReviewByDate?: Date | null;
    readonly ReviewBrief?: string | null;
    readonly RevealedBlindReview?: RevealedBlindReviewPatch | null;
}

/**
 * Decision A50 (Findings 752, 771 & 781): delegates blind-sample reveal inside the active settlement
 * transaction to canonical {@link RevealBlindReviewInTx}.
 */
function revealBlindReviewInTx(
    proposalID: string,
    lockedReviewBrief: string | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    aiReviewedAt?: Date | string | null,
): Promise<RevealedBlindReviewPatch | null> {
    return RevealBlindReviewInTx(proposalID, lockedReviewBrief, contextUser, provider, aiReviewedAt);
}

/**
 * Findings 480, 499, 533 & 740: locks and reads the proposal's authoritative stored row inside
 * the active settlement transaction BEFORE applying any mutation via {@link LockAndReadProposalRowInTx},
 * refusing whenever stored `Status` is not `'Awaiting Approval'` and returning the unredacted
 * stored `AIReviewerDecision` and `ReviewBrief` for overrule evaluation.
 */
async function lockAndAssertStoredProposalAwaitingApprovalInTx(
    proposalID: string,
    _contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<LockedCanonProposalRow> {
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const stored = await LockAndReadProposalRowInTx(proposalID, readUser, provider, 'settlement');
    if (stored.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${proposalID}' has status '${stored.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
        );
    }
    return stored;
}

interface AgentRequestSettlementContext {
    readonly CallerRequestID: string;
    readonly CallerStatus: MJAIAgentRequestEntity['Status'];
    readonly CallerDecision: ProposalSettlementDecision;
}

interface AuthoritativeAgentRequestSettlement {
    readonly Decision: ProposalSettlementDecision;
    readonly Options: SettleCanonProposalOptions;
}

/**
 * Findings 562 & 577: locks and reads the persisted answer columns (`ID`, `Status`, `ResponseData`,
 * `Response`, `Comments`) on `proposal.ApprovalRequestID` inside the active settlement transaction,
 * refuses unless the stored status is answered (`Approved | Rejected | Responded`) AND matches both
 * the caller's status and resolved decision, and returns the authoritative settlement decision and
 * options computed STRICTLY from the stored row (ignoring caller-supplied `ResponseData`/`Response`).
 */
async function resolveAuthoritativeAgentRequestAnswerInTx(
    proposal: MJAIAgentLearningCycleProposalEntity,
    callerCtx: AgentRequestSettlementContext,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<AuthoritativeAgentRequestSettlement> {
    const requestID = proposal.ApprovalRequestID?.trim();
    if (!requestID) {
        throw new Error(
            `Proposal '${proposal.ID}' has no ApprovalRequestID; refusing mid-save settlement without a saved answered approval request.`,
        );
    }
    if (!UUIDsEqual(requestID, callerCtx.CallerRequestID)) {
        throw new Error(
            `Proposal '${proposal.ID}' ApprovalRequestID '${requestID}' does not match caller request '${callerCtx.CallerRequestID}'; refusing settlement.`,
        );
    }
    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    const stored = await LockAndReadAgentRequestAnswerInTx(requestID, adminUser, provider, 'settlement');
    if (!ANSWERED_AGENT_REQUEST_STATUSES.has(stored.Status)) {
        throw new Error(
            `Linked approval request '${requestID}' for proposal '${proposal.ID}' has stored status '${stored.Status}'; SettleProposalFromAgentRequest requires the request to already be saved in an answered status ('Approved', 'Rejected', or 'Responded').`,
        );
    }
    if (callerCtx.CallerStatus !== stored.Status) {
        throw new Error(
            `Linked approval request '${requestID}' for proposal '${proposal.ID}' has stored status '${stored.Status}', which disagrees with caller-supplied status '${callerCtx.CallerStatus}'; refusing settlement.`,
        );
    }
    const storedResponseData = stored.ResponseData
        ? SafeJSONParse<ProposalSettlementResponseData>(stored.ResponseData)
        : null;
    const storedDecision = resolveDecisionFromRequest(stored.Status, storedResponseData);
    if (!storedDecision) {
        throw new Error(
            `Linked approval request '${requestID}' for proposal '${proposal.ID}' stored status '${stored.Status}' did not map to a settlement decision; refusing settlement.`,
        );
    }
    if (callerCtx.CallerDecision !== storedDecision) {
        throw new Error(
            `Linked approval request '${requestID}' for proposal '${proposal.ID}' resolved stored decision '${storedDecision}', which disagrees with caller-supplied decision '${callerCtx.CallerDecision}'; refusing settlement.`,
        );
    }
    // Finding 596: NEVER fall back to stored.Response or stored.Comments — only an explicit
    // responseData.humanOverruleReason counts as an overrule reason.
    const storedOverruleReason = storedResponseData?.humanOverruleReason?.trim() || null;
    const storedExtensionReason = storedResponseData?.extensionReason?.trim() || null;
    return {
        Decision: storedDecision,
        Options: {
            ResponseData: storedResponseData,
            HumanOverruleReason: storedOverruleReason,
            ExtensionReason: storedExtensionReason,
        },
    };
}

/**
 * Evaluates D41 overrule rules on settlement strictly from the row-locked stored proposal
 * snapshot (Findings 595, 596, 740 & 741 — NEVER reads the caller's possibly-redacted entity):
 * - Uses single canonical {@link IsHumanDecisionOverrulingAI}.
 * - If no `AIReviewerDecision` is stored, or the human `decision` agrees with it, returns `null`.
 * - If the human `decision` overrules `AIReviewerDecision`:
 *   - For D41 blind-sampled proposals (`ClassifyReviewBriefBlindSample === 'blind'`), the human
 *     did not see the AI recommendation, so an overrule reason is NOT required (avoids leaking
 *     the hidden decision at answer time).
 *   - For visible recommendations (or invalid/unparseable briefs), an explicit non-empty
 *     `humanOverruleReason` is REQUIRED by the server.
 */
function resolveAuthoritativeOverruleReason(
    storedProposal: Pick<LockedCanonProposalRow, 'ID' | 'AIReviewerDecision' | 'ReviewBrief'>,
    humanDecision: ProposalSettlementDecision,
    explicitOverruleReason: string | null | undefined,
): string | null {
    const aiDecision = storedProposal.AIReviewerDecision;
    if (!aiDecision || !IsHumanDecisionOverrulingAI(aiDecision, humanDecision)) {
        return null;
    }
    const trimmed = explicitOverruleReason?.trim() || '';
    if (trimmed.length > 0) {
        return trimmed;
    }
    if (ClassifyReviewBriefBlindSample(storedProposal.ReviewBrief) === 'blind') {
        return null;
    }
    throw new Error(
        `Settling proposal '${storedProposal.ID}' as '${humanDecision}' overrules AI recommendation '${aiDecision}'; an explicit non-empty humanOverruleReason is required (D41 / Finding 596).`,
    );
}

/**
 * Finding 562: when `MJAIAgentRequestEntityServer.Save()` invokes `SettleProposalFromAgentRequest`
 * during a direct human client CRUD save, it enters a narrow `ServerEngine` frame for
 * {@link GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION} inside `ClientCrudBoundary`.
 * Returns `true` only when every frame above the innermost `ClientCrudBoundary` is that exact
 * save-settlement frame for `requestID` and `contextUser` (never across `RunAsServerWork` or
 * outside a client CRUD boundary).
 */
function isDirectClientUnderAgentRequestSaveSettlementFrame(
    requestID: string,
    contextUser: UserInfo,
): boolean {
    const allFrames = ServerOperationScopeManager.Instance.GetTracker().GetActiveFrames();
    let boundaryIdx = -1;
    for (let i = allFrames.length - 1; i >= 0; i--) {
        if (allFrames[i].source === 'ClientCrudBoundary') {
            boundaryIdx = i;
            break;
        }
    }
    if (boundaryIdx < 0) {
        return false;
    }
    const afterBoundary = allFrames.slice(boundaryIdx + 1);
    if (afterBoundary.length === 0) {
        return false;
    }
    const expectedOpLower = GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION.toLowerCase();
    const expectedEntityLower = AGENT_REQUESTS_ENTITY.toLowerCase();
    return afterBoundary.every((frame) => {
        if (
            frame.source !== 'ServerEngine' ||
            frame.operationKey.trim().toLowerCase() !== expectedOpLower ||
            !frame.targetRecordId ||
            !UUIDsEqual(frame.targetRecordId, requestID)
        ) {
            return false;
        }
        if (frame.userId && !UUIDsEqual(frame.userId, contextUser.ID)) {
            return false;
        }
        if (frame.allowedEntities && frame.allowedEntities.length > 0) {
            return frame.allowedEntities.some(
                (e) => e.trim() === '*' || e.trim().toLowerCase() === expectedEntityLower,
            );
        }
        return true;
    });
}

const PROPOSAL_REDACTED_STATE_CHECKER_KEY = '___MJ_CANON_PROPOSAL_REDACTED_STATE_CHECKER__';

/** Predicate returning `true` when `entity` was A69-redacted when loaded on behalf of the caller. */
export type ProposalRedactedStateChecker = (entity: BaseEntity) => boolean;

/**
 * Registers the server-side A69 redaction-state predicate (`IsProposalRedactedOnLoad` from
 * `@memberjunction/core-entities-server`) via `GetGlobalObjectStore()` so
 * `persistLedgerSettlement` never copies redacted text fields back onto a redacted caller copy.
 */
export function RegisterProposalRedactedStateChecker(checker: ProposalRedactedStateChecker | null): void {
    const store = GetGlobalObjectStore();
    if (!store) {
        return;
    }
    if (checker === null) {
        delete store[PROPOSAL_REDACTED_STATE_CHECKER_KEY];
    } else {
        store[PROPOSAL_REDACTED_STATE_CHECKER_KEY] = checker;
    }
}

function isCallerProposalRedacted(
    proposal: MJAIAgentLearningCycleProposalEntity,
    target: MJAIAgentLearningCycleProposalEntity,
): boolean {
    const store = GetGlobalObjectStore();
    const registered = store?.[PROPOSAL_REDACTED_STATE_CHECKER_KEY];
    if (typeof registered === 'function' && (registered as ProposalRedactedStateChecker)(proposal)) {
        return true;
    }
    // Structural fail-safe if registered hook is absent in minimal environments:
    return (
        proposal.ProposalType === 'Resolve Graph Contradiction' &&
        proposal.Title == null &&
        proposal.Claim == null &&
        proposal.Rationale == null &&
        (target.Title != null || target.Claim != null || target.Rationale != null)
    );
}

function clearRedactedProposalFieldInMemory(
    proposal: MJAIAgentLearningCycleProposalEntity,
    fieldName: 'HumanOverruleReason' | 'AIReviewerRationale' | 'ReviewBrief',
): void {
    const field = proposal.GetFieldByName(fieldName);
    if (field) {
        if (typeof field.ResetNeverSetFlag === 'function') {
            field.ResetNeverSetFlag();
        }
        field.Value = null;
        field.ResetOldValue();
    }
}

/**
 * Persists the terminal ledger update inside the narrow, proposal-scoped
 * {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} server authority frame using the MJ system user when
 * available (falling back to `contextUser`, NEVER skipping reload per Finding 480) so a plain
 * UI-role steward holding per-graph `Approve` succeeds without broader Update grants on
 * `MJ: AI Agent Learning Cycle Proposals` (Findings 415, 421 & 480).
 */
async function persistLedgerSettlement(
    proposal: MJAIAgentLearningCycleProposalEntity,
    patch: LedgerSettlementPatch,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const reloadUser = (await resolveSystemUser(provider)) ?? contextUser;
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [PROPOSAL_LEDGER_ENTITY],
            userId: contextUser.ID,
            targetRecordId: proposal.ID,
        },
        async () => {
            const target = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(PROPOSAL_LEDGER_ENTITY, reloadUser);
            if (!(await target.InnerLoad(CompositeKey.FromID(proposal.ID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                throw new Error(`Proposal '${proposal.ID}' could not be reloaded for settlement update.`);
            }
            if (target.Status !== 'Awaiting Approval') {
                throw new Error(
                    `Proposal '${proposal.ID}' has status '${target.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
                );
            }

            target.Status = patch.Status;
            if (patch.AppliedAt !== undefined) {
                target.AppliedAt = patch.AppliedAt;
            }
            if (patch.HumanOverruleReason !== undefined) {
                target.HumanOverruleReason = patch.HumanOverruleReason;
            }
            if (patch.AppliedGraphConceptID !== undefined) {
                target.AppliedGraphConceptID = patch.AppliedGraphConceptID;
            }
            if (patch.AppliedGraphEdgeID !== undefined) {
                target.AppliedGraphEdgeID = patch.AppliedGraphEdgeID;
            }
            if (patch.ReviewByDate !== undefined) {
                target.ReviewByDate = patch.ReviewByDate;
            }
            if (patch.RevealedBlindReview) {
                // Decision A50 (Finding 752): copy withheld blind review fields onto the ledger row inside settlement tx.
                target.AIReviewerDecision = patch.RevealedBlindReview.AIReviewerDecision;
                target.AIReviewerRationale = patch.RevealedBlindReview.AIReviewerRationale;
                target.AIReviewerConfidence = patch.RevealedBlindReview.AIReviewerConfidence;
                target.ReviewBrief = patch.ReviewBrief !== undefined ? patch.ReviewBrief : patch.RevealedBlindReview.ReviewBrief;
            } else if (patch.ReviewBrief !== undefined) {
                target.ReviewBrief = patch.ReviewBrief;
            }

            if (!(await target.Save())) {
                throw new Error(
                    `Failed saving '${patch.Status}' status on proposal '${proposal.ID}': ${target.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }

            const redactCallerCopy = isCallerProposalRedacted(proposal, target);
            proposal.Status = target.Status;
            proposal.AppliedAt = target.AppliedAt;
            proposal.AppliedGraphConceptID = target.AppliedGraphConceptID;
            proposal.AppliedGraphEdgeID = target.AppliedGraphEdgeID;
            proposal.ReviewByDate = target.ReviewByDate;
            if (redactCallerCopy) {
                // Finding 1256 / A69: never copy redacted free-text fields (`HumanOverruleReason`,
                // `AIReviewerRationale`, `ReviewBrief`) back onto a caller's redacted proposal copy.
                clearRedactedProposalFieldInMemory(proposal, 'HumanOverruleReason');
                clearRedactedProposalFieldInMemory(proposal, 'AIReviewerRationale');
                clearRedactedProposalFieldInMemory(proposal, 'ReviewBrief');
                if (patch.RevealedBlindReview) {
                    proposal.AIReviewerDecision = target.AIReviewerDecision;
                    proposal.AIReviewerConfidence = target.AIReviewerConfidence;
                }
            } else {
                proposal.HumanOverruleReason = target.HumanOverruleReason;
                if (patch.RevealedBlindReview) {
                    proposal.AIReviewerDecision = target.AIReviewerDecision;
                    proposal.AIReviewerRationale = target.AIReviewerRationale;
                    proposal.AIReviewerConfidence = target.AIReviewerConfidence;
                    proposal.ReviewBrief = target.ReviewBrief;
                } else if (patch.ReviewBrief !== undefined) {
                    proposal.ReviewBrief = target.ReviewBrief;
                }
            }
        },
    );
}

/**
 * Finding 535: when `SettleCanonProposal` is called directly, closes any still-`'Requested'`
 * linked `ApprovalRequestID` row atomically in the same transaction with the **matching responded
 * status** (`'Approved'`, `'Rejected'`, or `'Responded'` with `decision: 'provisional'`) and
 * `ResponseByUserID = contextUser.ID`, inside {@link GRAPH_PROPOSAL_SETTLEMENT_OPERATION} scoped
 * to `request.ID` on `'MJ: AI Agent Requests'` so `MJAIAgentRequestEntityServer` stamps the
 * settling user and skips recursive settlement.
 */
async function closeLinkedApprovalRequestInTx(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<void> {
    const requestID = proposal.ApprovalRequestID?.trim();
    if (!requestID || typeof provider.GetEntityObject !== 'function') {
        return;
    }
    const adminUser = (await resolveSystemUser(provider)) ?? contextUser;
    // Finding 543: acquire a row-locking read on the linked AIAgentRequest inside the settlement
    // transaction BEFORE loading or closing it so concurrent responders cannot interleave.
    const storedRequestStatus = await LockAndReadAgentRequestStatusInTx(requestID, adminUser, provider, 'settlement');
    if (storedRequestStatus !== 'Requested') {
        return;
    }
    const request = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, adminUser);
    if (!(await request.InnerLoad(CompositeKey.FromID(requestID)))) { // first-pk-ok: MJ: AI Agent Requests single PK ID
        return;
    }
    if (request.Status !== 'Requested') {
        return;
    }
    const respondedStatus: MJAIAgentRequestEntity['Status'] =
        decision === 'Rejected' ? 'Rejected' : decision === 'Provisional' ? 'Responded' : 'Approved';
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: contextUser.ID,
            targetRecordId: request.ID,
        },
        async () => {
            request.Status = respondedStatus;
            request.ResponseByUserID = contextUser.ID;
            request.RespondedAt = new Date();
            if (decision === 'Provisional') {
                request.ResponseData = JSON.stringify({ ...(options?.ResponseData ?? {}), decision: 'provisional' });
            } else if (options?.ResponseData && !request.ResponseData) {
                request.ResponseData = JSON.stringify(options.ResponseData);
            }
            const reason = options?.HumanOverruleReason?.trim() ?? options?.ResponseData?.humanOverruleReason?.trim() ?? '';
            if (reason.length > 0 && !request.Response) {
                request.Response = reason;
            }
            if (!(await request.Save())) {
                throw new Error(
                    `Failed closing linked approval request '${request.ID}' as '${respondedStatus}' after direct settlement of proposal '${proposal.ID}': ${request.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        },
    );
}

/**
 * Deterministically settles `proposal` with `decision` (`'Approved'`, `'Provisional'`, or `'Rejected'`),
 * updating both the linked target record (concept, edge, note, or skill) and the proposal ledger row
 * atomically when the provider supports entity transactions.
 *
 * Security invariants enforced on EVERY settlement branch (Findings 415, 416/A34, 419/A35, 422, 424, 425):
 * 1. Human boundary (424): requires `ServerOperationScopeManager.Instance.IsInDirectClientCrud()`
 *    or `options.AnsweredByHumanTaskProvider === true` so automated server/agent code cannot stamp
 *    a person's approval.
 * 2. Proposer separation (416): the user who proposed the row can NEVER settle their own proposal.
 * 3. Per-graph Approve (416): `GraphEngine.Instance.CanUserApproveGraph(contextUser, graphId, provider)`
 *    must allow EVERY target graph of the proposal — failing closed if the target graph cannot be
 *    resolved — even on branches that do not write a graph row (`keep`, `attach_source`, `Reject`).
 */
export async function SettleCanonProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    return settleCanonProposalInternal(proposal, decision, contextUser, provider, options, null);
}

/**
 * Module-internal settlement entry point (Findings 543 & 577): `agentRequestContext` is NEVER
 * exposed on public {@link SettleCanonProposalOptions} and is passed ONLY by
 * {@link SettleProposalFromAgentRequest} when `MJAIAgentRequestEntityServer.Save()` has already
 * persisted the answered approval request inside the same transaction.
 */
async function settleCanonProposalInternal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: ProposalSettlementDecision,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options: SettleCanonProposalOptions | undefined,
    agentRequestContext: AgentRequestSettlementContext | null,
): Promise<ProposalSettlementResult> {
    const skipApprovalRequestClose = agentRequestContext !== null;
    // Findings 424 & 463: require a direct human client CRUD boundary OR a server-only verified
    // human-task provider authority frame scoped to this exact proposal's ApprovalRequestID.
    const providerFrame = proposal.ApprovalRequestID
        ? ServerOperationScopeManager.Instance.GetActiveOperationFrame(
              [GRAPH_PROPOSAL_HUMAN_TASK_PROVIDER_SETTLEMENT_OPERATION],
              PROPOSAL_LEDGER_ENTITY,
              contextUser,
          )
        : null;
    const answeredByVerifiedProvider = Boolean(
        providerFrame?.targetRecordId &&
            proposal.ApprovalRequestID &&
            UUIDsEqual(providerFrame.targetRecordId, proposal.ApprovalRequestID),
    );
    const directClientUnderSaveSettlement =
        skipApprovalRequestClose &&
        Boolean(proposal.ApprovalRequestID) &&
        isDirectClientUnderAgentRequestSaveSettlementFrame(proposal.ApprovalRequestID!, contextUser);
    const isHumanBoundary =
        ServerOperationScopeManager.Instance.IsInDirectClientCrud() ||
        directClientUnderSaveSettlement ||
        answeredByVerifiedProvider;
    if (!isHumanBoundary) {
        throw new Error(
            `Proposal '${proposal.ID}' can only be settled from a direct human client request or a verified human-task provider response.`,
        );
    }

    // Finding 451: settlement refuses ANY starting proposal status other than 'Awaiting Approval'.
    if (proposal.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${proposal.ID}' has status '${proposal.Status}' and cannot be settled (only proposals in 'Awaiting Approval' status may be settled).`,
        );
    }

    // Finding 452: never settle without an entity-transaction-capable provider.
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `Refusing to settle proposal '${proposal.ID}' without an entity-transaction-capable provider.`,
        );
    }

    // Findings 1248 & ADV-3: reload the stored proposal as the system user before parsing
    // `ProposedPayload` or checking proposer identity so a caller who loaded a redacted contradiction
    // proposal (Decision A69) never feeds a stripped payload into settlement/materialization.
    let unredactedProposal: MJAIAgentLearningCycleProposalEntity | null = null;
    const hasProposalEntityMetadata =
        typeof provider.GetEntityObject === 'function' && Boolean(provider.EntityByName?.(PROPOSAL_LEDGER_ENTITY));
    const systemReadUser = await resolveSystemUser(provider);
    if (systemReadUser && hasProposalEntityMetadata) {
        const candidate = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            systemReadUser,
        );
        if (await candidate.InnerLoad(CompositeKey.FromID(proposal.ID))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
            unredactedProposal = candidate;
        }
    }
    const isContradictionProposal = proposal.ProposalType === 'Resolve Graph Contradiction';
    const isVisiblyRedacted =
        proposal.Title == null && proposal.Claim == null && proposal.Rationale == null;
    if (unredactedProposal === null && isContradictionProposal && (isVisiblyRedacted || hasProposalEntityMetadata)) {
        throw new Error(
            `Refusing to settle contradiction proposal '${proposal.ID}': unable to reload authoritative unredacted proposal as the system user.`,
        );
    }

    const authoritativePayloadText = unredactedProposal?.ProposedPayload ?? proposal.ProposedPayload;
    const rawPayload = SafeJSONParse<ProposalJsonObject>(authoritativePayloadText) ?? {};

    // Findings 416 & 1129: proposer can NEVER settle their own proposal (no Owner exemption).
    if (
        IsUserProposerOfProposal(proposal, contextUser.ID) ||
        (unredactedProposal !== null && IsUserProposerOfProposal(unredactedProposal, contextUser.ID))
    ) {
        throw new Error(
            `Proposal '${proposal.ID}' cannot be settled by the user who proposed it.`,
        );
    }

    // Findings 416 (A34), 463 & 658: derive target graph / D61 authorization strictly on the server before mutating.
    const settlementGovernance = await authorizeProposalSettlement(proposal, rawPayload, decision, contextUser, provider);

    // Findings 480, 499 & 533: on SQL providers, cross-process atomicity is enforced inside the
    // transaction by the shared row-locking SQL read (WITH (UPDLOCK, ROWLOCK) / FOR UPDATE).
    // For non-SQL in-memory unit-test mocks lacking row locks, RunWithInMemoryProposalLock serializes.
    return RunWithInMemoryProposalLock(
        proposal.ID,
        provider,
        `Proposal '${proposal.ID}' is already being settled concurrently and cannot be settled twice.`,
        () =>
            RunInEntityTransaction(txProvider, async () => {
                const lockedStoredProposal = await lockAndAssertStoredProposalAwaitingApprovalInTx(
                    proposal.ID,
                    contextUser,
                    provider,
                );
                // Decision A50 (Findings 752 & 806): reveal server-only blind review inside the settlement transaction.
                const revealedBlindReview = await revealBlindReviewInTx(
                    proposal.ID,
                    lockedStoredProposal.ReviewBrief,
                    contextUser,
                    provider,
                    lockedStoredProposal.AIReviewedAt ?? proposal.AIReviewedAt,
                );
                const effectiveStoredProposal: LockedCanonProposalRow = revealedBlindReview
                    ? {
                          ...lockedStoredProposal,
                          AIReviewerDecision: revealedBlindReview.AIReviewerDecision,
                          ReviewBrief: revealedBlindReview.ReviewBrief,
                      }
                    : lockedStoredProposal;
                let effectiveDecision = decision;
                let effectiveOptions = options;
                if (agentRequestContext) {
                    const authoritative = await resolveAuthoritativeAgentRequestAnswerInTx(
                        proposal,
                        agentRequestContext,
                        contextUser,
                        provider,
                    );
                    effectiveDecision = authoritative.Decision;
                    effectiveOptions = authoritative.Options;
                }
                const result =
                    effectiveDecision === 'Rejected'
                        ? await settleRejected(
                              proposal,
                              effectiveStoredProposal,
                              revealedBlindReview,
                              contextUser,
                              provider,
                              effectiveOptions,
                          )
                        : await settleApprovedOrProvisional(
                              proposal,
                              effectiveStoredProposal,
                              settlementGovernance,
                              revealedBlindReview,
                              effectiveDecision,
                              rawPayload,
                              contextUser,
                              provider,
                              effectiveOptions,
                          );
                if (!skipApprovalRequestClose) {
                    await closeLinkedApprovalRequestInTx(proposal, effectiveDecision, contextUser, provider, effectiveOptions);
                }
                return result;
            }),
    );
}

async function settleRejected(
    proposal: MJAIAgentLearningCycleProposalEntity,
    lockedStoredProposal: LockedCanonProposalRow,
    revealedBlindReview: RevealedBlindReviewPatch | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    let targetEntityName: string | null = null;
    let targetRecordID: string | null = null;
    let targetStatus: string | null = null;
    // Finding 761: bind ratification strictly to server-locked ProposalType (NEVER client-writable ProposedPayload.proposalKind!).
    const isExpiryRatification = lockedStoredProposal.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;

    if (isExpiryRatification && proposal.AppliedGraphConceptID) {
        // Finding 742: rejecting a D28 expired-Provisional ratification retires the Provisional concept
        // to 'Deprecated' so it is no longer Provisional and will not be re-raised by expiry scans.
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
        if (concept.Status !== 'Provisional') {
            throw new Error(
                `Cannot retire concept '${concept.ID}' for ratification proposal '${proposal.ID}': current status is '${concept.Status}' (expected 'Provisional').`,
            );
        }
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = concept.ID;
        concept.Status = 'Deprecated';
        if (!(await concept.Save())) {
            throw new Error(
                `Failed retiring Provisional concept '${concept.ID}' as Deprecated for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = concept.Status;
    } else if (isExpiryRatification && proposal.AppliedGraphEdgeID) {
        // Finding 742: rejecting a D28 expired-Provisional edge ratification retires the edge to 'Rejected'.
        const edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        if (edge.Status !== 'Provisional') {
            throw new Error(
                `Cannot retire edge '${edge.ID}' for ratification proposal '${proposal.ID}': current status is '${edge.Status}' (expected 'Provisional').`,
            );
        }
        targetEntityName = EDGE_ENTITY;
        targetRecordID = edge.ID;
        edge.Status = 'Rejected';
        if (!(await edge.Save())) {
            throw new Error(
                `Failed retiring Provisional edge '${edge.ID}' as Rejected for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = edge.Status;
    } else if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Create Canon Concept') {
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
        // Finding 422: only reject a concept whose current status is 'Proposed' or 'Draft'; refuse otherwise.
        if (concept.Status !== 'Proposed' && concept.Status !== 'Draft') {
            throw new Error(
                `Cannot reject concept '${concept.ID}' for proposal '${proposal.ID}': current status is '${concept.Status}' (only 'Proposed' or 'Draft' concepts may be rejected).`,
            );
        }
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = concept.ID;
        concept.Status = 'Rejected';
        if (!(await concept.Save())) {
            throw new Error(
                `Failed to mark linked concept '${concept.ID}' as Rejected for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = concept.Status;
    } else if (
        proposal.AppliedGraphEdgeID &&
        (proposal.ProposalType === 'Create Graph Edge' || proposal.ProposalType === 'Resolve Graph Contradiction')
    ) {
        const edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        if (edge.Status !== 'Proposed') {
            throw new Error(
                `Cannot reject edge '${edge.ID}' for proposal '${proposal.ID}': current status is '${edge.Status}' (only 'Proposed' edges may be rejected).`,
            );
        }
        targetEntityName = EDGE_ENTITY;
        targetRecordID = edge.ID;
        edge.Status = 'Rejected';
        if (!(await edge.Save())) {
            throw new Error(
                `Failed to mark linked edge '${edge.ID}' as Rejected for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        targetStatus = edge.Status;
    } else if (isExpiryRatification && proposal.AppliedNoteID) {
        // Opus R12-M9 / Astra R13-H9 / R13-M8: Acquire common target lock AND row lock BEFORE
        // loading/validating so rejection serializes cleanly against ratification & extension.
        const noteWriteUser = (await resolveSystemUser(provider)) ?? contextUser;
        await AcquireCanonResourceLockInTx(
            BuildProvisionalTargetLockKey('Note', proposal.AppliedNoteID),
            noteWriteUser,
            provider,
            'Reject Ratify Provisional Note',
        );
        let lockedNote: LockedCanonAgentNoteRow | null = null;
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            lockedNote = await LockAndReadAgentNoteRowInTx(
                proposal.AppliedNoteID,
                noteWriteUser,
                provider,
                'Reject Ratify Provisional Note',
            );
        }
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
            throw new Error(`Linked note '${proposal.AppliedNoteID}' for ratification proposal '${proposal.ID}' not found.`);
        }
        const effectiveStatus = lockedNote?.Status ?? note.Status;
        if (effectiveStatus !== 'Provisional') {
            throw new Error(
                `Cannot retire note '${note.ID}' for ratification proposal '${proposal.ID}': current status is '${effectiveStatus}' (expected 'Provisional').`,
            );
        }
        targetEntityName = NOTE_ENTITY;
        targetRecordID = note.ID;
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [NOTE_ENTITY],
                userId: noteWriteUser.ID,
                targetRecordId: note.ID,
            },
            async () => {
                note.Status = 'Archived';
                if (!(await note.Save())) {
                    throw new Error(
                        `Failed retiring provisional note '${note.ID}' for proposal '${proposal.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );
        targetStatus = note.Status;
    } else if (proposal.AppliedGraphConceptID && proposal.ProposalType === 'Deprecate Concept') {
        // Rejecting a Deprecate Concept / D43 Source Retraction proposal keeps the concept Approved.
        targetEntityName = CONCEPT_ENTITY;
        targetRecordID = proposal.AppliedGraphConceptID;
        targetStatus = 'Approved';
    } else if (
        proposal.AppliedNoteID &&
        (proposal.ProposalType === 'Create Note' || proposal.ProposalType === 'Supersede Notes')
    ) {
        // Opus HIGH-4 / R6-M5 / R6-L8 / Astra R13-H9: lock note row before loading & validating status/ownership.
        const noteWriteUser = (await resolveSystemUser(provider)) ?? contextUser;
        await AcquireCanonResourceLockInTx(
            BuildProvisionalTargetLockKey('Note', proposal.AppliedNoteID),
            noteWriteUser,
            provider,
            `Reject ${proposal.ProposalType}`,
        );
        let lockedNote: LockedCanonAgentNoteRow | null = null;
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            lockedNote = await LockAndReadAgentNoteRowInTx(
                proposal.AppliedNoteID,
                noteWriteUser,
                provider,
                `Reject ${proposal.ProposalType}`,
            );
        }
        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
            throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
        }
        targetEntityName = NOTE_ENTITY;
        targetRecordID = note.ID;
        const effectiveOriginProposalId = lockedNote?.OriginProposalID ?? note.OriginProposalID;
        const effectiveStatus = lockedNote?.Status ?? note.Status;
        const belongsToProposal =
            Boolean(effectiveOriginProposalId?.trim()) && UUIDsEqual(effectiveOriginProposalId, proposal.ID);
        if (belongsToProposal && (effectiveStatus === 'Pending' || effectiveStatus === 'Provisional')) {
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [NOTE_ENTITY],
                    userId: noteWriteUser.ID,
                    targetRecordId: note.ID,
                },
                async () => {
                    note.Status = 'Archived';
                    if (!(await note.Save())) {
                        throw new Error(
                            `Failed archiving rejected proposed note '${note.ID}' for proposal '${proposal.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                },
            );
        }
        targetStatus = note.Status;
    }

    const overruleReason = resolveAuthoritativeOverruleReason(
        lockedStoredProposal,
        'Rejected',
        options?.HumanOverruleReason ?? options?.ResponseData?.humanOverruleReason ?? null,
    );
    await persistLedgerSettlement(
        proposal,
        {
            Status: 'Rejected',
            ...(overruleReason ? { HumanOverruleReason: overruleReason } : {}),
            ...(revealedBlindReview ? { RevealedBlindReview: revealedBlindReview } : {}),
        },
        contextUser,
        provider,
    );

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: 'Rejected',
        ProposalStatus: proposal.Status,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: targetStatus,
    };
}

async function applyDeprecateConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{ readonly ID: string; readonly Status: string }> {
    const action = responseData?.action?.trim().toLowerCase();
    // Finding 624: require relational AppliedGraphConceptID — never fall back to payload.conceptId.
    const conceptID = proposal.AppliedGraphConceptID;
    if (!conceptID) {
        throw new Error(
            `Proposal '${proposal.ID}' (${proposal.ProposalType}) requires relational AppliedGraphConceptID (payload-only conceptId targets are refused).`,
        );
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    if (action === 'attach_source') {
        await verifyLiveSourcedFromEdgeExists(proposal.ID, concept, contextUser, provider);
        return { ID: concept.ID, Status: concept.Status };
    }
    if (action === 'keep') {
        return { ID: concept.ID, Status: concept.Status };
    }
    concept.Status = 'Deprecated';
    if (!(await concept.Save())) {
        throw new Error(`Failed deprecating concept '${concept.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`);
    }
    return { ID: concept.ID, Status: concept.Status };
}

interface DispatchedTargetSettlement {
    readonly TargetEntityName: string | null;
    readonly TargetRecordID: string | null;
    readonly TargetStatus: string | null;
    readonly AppliedConceptID: string | null;
    readonly AppliedEdgeID: string | null;
}

/** Dispatches the proposal-type-specific target mutation for `'Approved'` / `'Provisional'` settlement (Finding 784). */
async function dispatchProposalTargetSettlement(
    proposal: MJAIAgentLearningCycleProposalEntity,
    proposalType: MJAIAgentLearningCycleProposalEntity['ProposalType'],
    decision: 'Approved' | 'Provisional',
    rawPayload: ProposalJsonObject,
    responseData: ProposalSettlementResponseData | null,
    tierSettlementInfo: ConceptAuthorityTierSettlementInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    provisionalReviewByDate?: Date,
): Promise<DispatchedTargetSettlement> {
    let appliedConceptID = proposal.AppliedGraphConceptID;
    let appliedEdgeID = proposal.AppliedGraphEdgeID;

    switch (proposalType) {
        case 'Ratify Provisional Item': {
            const target = await applyRatifyProvisionalItemProposal(
                proposal,
                decision,
                tierSettlementInfo,
                contextUser,
                provider,
                provisionalReviewByDate,
            );
            if (target.EntityName === CONCEPT_ENTITY) {
                appliedConceptID = target.ID;
            } else if (target.EntityName === EDGE_ENTITY) {
                appliedEdgeID = target.ID;
            }
            return { TargetEntityName: target.EntityName, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: appliedConceptID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Create Canon Concept': {
            const target = await applyCreateConceptProposal(
                proposal,
                decision,
                rawPayload as ParsedConceptPayload,
                responseData,
                tierSettlementInfo,
                contextUser,
                provider,
            );
            return { TargetEntityName: CONCEPT_ENTITY, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: target.ID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Create Graph Edge':
        case 'Resolve Graph Contradiction': {
            const target = await applyCreateEdgeProposal(proposal, decision, rawPayload as ParsedEdgePayload, contextUser, provider);
            return { TargetEntityName: EDGE_ENTITY, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: appliedConceptID, AppliedEdgeID: target.ID };
        }
        case 'Add Synonym': {
            const target = await applyAddSynonymProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            return { TargetEntityName: CONCEPT_ENTITY, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: target.ID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Revise Concept':
        case 'Update Concept Profile': {
            const target = await applyReviseConceptProposal(proposal, rawPayload as ParsedConceptPayload, responseData, contextUser, provider);
            return { TargetEntityName: CONCEPT_ENTITY, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: target.ID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Deprecate Concept': {
            const target = await applyDeprecateConceptProposal(proposal, responseData, contextUser, provider);
            return { TargetEntityName: CONCEPT_ENTITY, TargetRecordID: target.ID, TargetStatus: target.Status, AppliedConceptID: target.ID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Create Note':
        case 'Promote To Canon': {
            if (!proposal.AppliedNoteID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedNoteID.`);
            }
            // MJ: AI Agent Notes restricts write DML to System; caller's Approve authority has
            // already been verified by SettleCanonProposal, while CanonApprovedByUserID records
            // the approving human steward via onBehalfOfUserId in the trusted scope frame.
            const noteWriteUser = (await resolveSystemUser(provider)) ?? contextUser;
            const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
            if (!(await note.InnerLoad(CompositeKey.FromID(proposal.AppliedNoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
                throw new Error(`Linked note '${proposal.AppliedNoteID}' for proposal '${proposal.ID}' not found.`);
            }
            // Astra R5-H1 / R6-M1 / Opus R5-M6 / R6-M4:
            // - For Create Note: require Status === 'Pending', exact OriginProposalID === proposal.ID,
            //   and TargetAgentID/CompanyID parity so a proposal can never hijack another proposal's note.
            // - For Promote To Canon: allow promoting an already-settled (non-Pending) note that was
            //   originally created by an earlier Create Note / Supersede Notes proposal, preserving its
            //   immutable OriginProposalID; still refuse hijacking another proposal's Pending draft!
            const hasForeignOrigin =
                Boolean(note.OriginProposalID?.trim()) && !UUIDsEqual(note.OriginProposalID, proposal.ID);
            if (proposal.ProposalType === 'Create Note') {
                if (hasForeignOrigin) {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Create Note) refused: note '${note.ID}' is owned by another proposal ('${note.OriginProposalID}').`,
                    );
                }
                if (note.Status !== 'Pending') {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Create Note) refused: linked note '${note.ID}' must be in 'Pending' status (found '${note.Status}').`,
                    );
                }
                if (!note.OriginProposalID?.trim() || !UUIDsEqual(note.OriginProposalID, proposal.ID)) {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Create Note) refused: linked note '${note.ID}' does not carry matching OriginProposalID '${proposal.ID}'.`,
                    );
                }
                if (
                    (proposal.TargetAgentID?.trim() &&
                        (!note.AgentID?.trim() || !UUIDsEqual(note.AgentID, proposal.TargetAgentID))) ||
                    (proposal.CompanyID?.trim()
                        ? !note.CompanyID?.trim() || !UUIDsEqual(note.CompanyID, proposal.CompanyID)
                        : Boolean(note.CompanyID?.trim()))
                ) {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Create Note) refused: linked note '${note.ID}' scope does not match proposal TargetAgentID/CompanyID.`,
                    );
                }
            } else if (proposal.ProposalType === 'Promote To Canon') {
                // Astra R6-M1 / R15-H6 / D54: Refuse foreign unsettled Pending drafts with explicit origin
                // detail, allow Active or standalone (unowned) Pending notes (D54 promotes standalone Pending
                // notes to Active + IsCanonical=true), and refuse Provisional/Archived/Deprecated/Revoked!
                if (hasForeignOrigin && note.Status === 'Pending') {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Promote To Canon) refused: note '${note.ID}' is an unsettled Pending draft owned by another proposal ('${note.OriginProposalID}').`,
                    );
                }
                if (note.Status !== 'Active' && note.Status !== 'Pending') {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Promote To Canon) refused: note '${note.ID}' must be in 'Active' or standalone 'Pending' status (found '${note.Status ?? 'unknown'}'${hasForeignOrigin ? `, owned by proposal '${note.OriginProposalID}'` : ''}).`,
                    );
                }
            } else if (hasForeignOrigin && (note.Status === 'Pending' || note.Status === 'Provisional')) {
                throw new Error(
                    `Proposal '${proposal.ID}' (${proposal.ProposalType}) refused: note '${note.ID}' is an unsettled ${note.Status} note owned by another proposal ('${note.OriginProposalID}').`,
                );
            }
            if (proposal.ProposalType === 'Promote To Canon' && decision === 'Approved') {
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [NOTE_ENTITY],
                        userId: noteWriteUser.ID,
                        onBehalfOfUserId: contextUser.ID,
                        targetRecordId: note.ID,
                    },
                    async () => {
                        if (!note.OriginProposalID?.trim()) {
                            note.OriginProposalID = proposal.ID;
                        }
                        note.IsCanonical = true;
                        note.Status = 'Active';
                        if (!(await note.Save())) {
                            throw new Error(`Failed updating note '${note.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                        }
                    },
                );
            } else {
                // Opus HIGH-4 / Astra R6-H1 / Opus R6-M5: activating a proposal-owned Pending draft
                // runs inside AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION.
                if (proposal.ProposalType === 'Create Note') {
                    await ServerOperationScopeManager.Instance.RunWithAuthority(
                        {
                            operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                            source: 'ServerEngine',
                            allowedEntities: [NOTE_ENTITY],
                            userId: noteWriteUser.ID,
                            targetRecordId: note.ID,
                        },
                        async () => {
                            note.Status = decision === 'Approved' ? 'Active' : 'Provisional';
                            // Opus R13-M4 / Astra R13-H8: Governance owns proposal-owned Provisional review
                            // via ReviewByDate + Ratify Provisional Item; never arm Memory Manager's 15-min
                            // ExpiresAt auto-archive on proposal-owned Provisional notes.
                            note.ExpiresAt = null;
                            if (!(await note.Save())) {
                                throw new Error(`Failed updating note '${note.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                            }
                        },
                    );
                } else if (!note.OriginProposalID?.trim()) {
                    const saved = await ServerOperationScopeManager.Instance.RunWithAuthority(
                        {
                            operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                            source: 'ServerEngine',
                            allowedEntities: [NOTE_ENTITY],
                            userId: noteWriteUser.ID,
                            targetRecordId: note.ID,
                        },
                        async () => {
                            note.OriginProposalID = proposal.ID;
                            return note.Save();
                        },
                    );
                    if (!saved) {
                        throw new Error(`Failed updating note '${note.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`);
                    }
                }
            }
            return { TargetEntityName: NOTE_ENTITY, TargetRecordID: note.ID, TargetStatus: note.Status, AppliedConceptID: appliedConceptID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Draft Skill': {
            if (!proposal.AppliedSkillID) {
                throw new Error(`Proposal '${proposal.ID}' (${proposal.ProposalType}) has no AppliedSkillID.`);
            }
            const skill = await provider.GetEntityObject<MJAISkillEntity>(SKILL_ENTITY, contextUser);
            if (!(await skill.InnerLoad(CompositeKey.FromID(proposal.AppliedSkillID)))) { // first-pk-ok: MJ: AI Skills single PK ID
                throw new Error(`Linked skill '${proposal.AppliedSkillID}' for proposal '${proposal.ID}' not found.`);
            }
            skill.OriginProposalID = proposal.ID;
            if (decision === 'Approved') {
                skill.IsCanonical = true;
                skill.Status = 'Active';
            }
            if (!(await skill.Save())) {
                throw new Error(`Failed updating skill '${skill.ID}': ${skill.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
            return { TargetEntityName: SKILL_ENTITY, TargetRecordID: skill.ID, TargetStatus: skill.Status, AppliedConceptID: appliedConceptID, AppliedEdgeID: appliedEdgeID };
        }
        case 'Supersede Notes': {
            const supersededIds = Array.isArray(rawPayload['supersededNoteIds'])
                ? (rawPayload['supersededNoteIds'] as ProposalJsonValue[]).filter(
                      (id): id is string => typeof id === 'string' && id.trim().length > 0,
                  )
                : [];
            const replacementId = proposal.AppliedNoteID?.trim() || null;
            // Astra R5-C1: Unconditionally require a persisted replacement AppliedNoteID for every
            // Supersede Notes settlement — never archive originals without an activated replacement.
            if (!replacementId) {
                throw new Error(
                    `Proposal '${proposal.ID}' (Supersede Notes) requires a persisted replacement AppliedNoteID; refusing to retire originals without a replacement.`,
                );
            }
            if (supersededIds.some((id) => UUIDsEqual(id, replacementId))) {
                throw new Error(
                    `Proposal '${proposal.ID}' (Supersede Notes) refused: replacement AppliedNoteID '${replacementId}' cannot also appear in supersededNoteIds.`,
                );
            }
            // Astra R9-M7: Verify proposal source backing first, then acquire deterministic row locks
            // (lowercase ascending UUID order) on replacement + all superseded notes BEFORE loading
            // and comparing visibility scopes, holding every row lock through transaction commit!
            const uniqueSupersededIds: string[] = [];
            const seenSuperseded = new UUIDSet();
            for (const sid of supersededIds) {
                if (!seenSuperseded.Has(sid)) {
                    seenSuperseded.Add(sid);
                    uniqueSupersededIds.push(sid);
                }
            }
            if (decision === 'Approved' && uniqueSupersededIds.length > 0) {
                const rv = RunView.FromMetadataProvider(provider);
                const srcRes = await rv.RunView<{ SourceNoteID: string | null }>(
                    {
                        EntityName: PROPOSAL_SOURCE_ENTITY,
                        Fields: ['SourceNoteID'],
                        ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposal.ID)}' AND [SourceNoteID] IS NOT NULL`,
                        ResultType: 'simple',
                        IgnoreMaxRows: true,
                    },
                    contextUser,
                );
                if (!srcRes.Success) {
                    throw new Error(
                        `Proposal '${proposal.ID}' (Supersede Notes) failed verifying proposal sources: ${srcRes.ErrorMessage ?? 'unknown error'}`,
                    );
                }
                const backedNoteIds = new UUIDSet(
                    (srcRes.Results ?? [])
                        .map((r) => r.SourceNoteID)
                        .filter((id): id is string => typeof id === 'string' && id.trim().length > 0),
                );
                for (const oldNoteId of uniqueSupersededIds) {
                    if (!backedNoteIds.Has(oldNoteId)) {
                        throw new Error(
                            `Proposal '${proposal.ID}' (Supersede Notes) refused: note '${oldNoteId}' is not linked in MJ: AI Agent Learning Cycle Proposal Sources.`,
                        );
                    }
                }
            }

            const noteWriteUser = (await resolveSystemUser(provider)) ?? contextUser;
            const lockedNoteRows = new Map<string, LockedCanonAgentNoteRow>();
            if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
                const lockTargets = [
                    replacementId,
                    ...uniqueSupersededIds,
                ].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
                for (const noteIdToLock of lockTargets) {
                    const lockedRow = await LockAndReadAgentNoteRowInTx(
                        noteIdToLock,
                        noteWriteUser,
                        provider,
                        'Supersede Notes settlement',
                    );
                    lockedNoteRows.set(NormalizeUUID(noteIdToLock), lockedRow);
                }
            }

            // Astra R5-H1 / Opus R5-M6 / Astra R9-M7: Load & validate replacement note ownership,
            // Pending lifecycle, and target scope strictly UNDER the held row locks.
            const replacement = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
            if (!(await replacement.InnerLoad(CompositeKey.FromID(replacementId)))) { // first-pk-ok: single PK ID
                throw new Error(
                    `Replacement note '${replacementId}' for Supersede Notes proposal '${proposal.ID}' not found; refusing to archive originals.`,
                );
            }
            const lockedReplacement = lockedNoteRows.get(NormalizeUUID(replacementId));
            const repStatus = lockedReplacement?.Status ?? replacement.Status;
            const repOriginProposalId = lockedReplacement?.OriginProposalID ?? replacement.OriginProposalID;
            const repAgentId = lockedReplacement?.AgentID ?? replacement.AgentID;
            const repCompanyId = lockedReplacement?.CompanyID ?? replacement.CompanyID;
            const repUserId = lockedReplacement?.UserID ?? replacement.UserID;
            const repPrimaryScopeEntityId = lockedReplacement?.PrimaryScopeEntityID ?? replacement.PrimaryScopeEntityID;
            const repPrimaryScopeRecordId = lockedReplacement?.PrimaryScopeRecordID ?? replacement.PrimaryScopeRecordID;
            const repSecondaryScopes = lockedReplacement?.SecondaryScopes ?? replacement.SecondaryScopes;

            if (repStatus !== 'Pending') {
                throw new Error(
                    `Replacement note '${replacementId}' for Supersede Notes proposal '${proposal.ID}' must be in 'Pending' status (found '${repStatus}').`,
                );
            }
            if (!repOriginProposalId?.trim() || !UUIDsEqual(repOriginProposalId, proposal.ID)) {
                throw new Error(
                    `Replacement note '${replacementId}' for Supersede Notes proposal '${proposal.ID}' does not match OriginProposalID (found '${repOriginProposalId ?? 'null'}'); refusing inconsistent ownership.`,
                );
            }
            if (
                (proposal.TargetAgentID?.trim() &&
                    (!repAgentId?.trim() || !UUIDsEqual(repAgentId, proposal.TargetAgentID))) ||
                (proposal.CompanyID?.trim()
                    ? !repCompanyId?.trim() || !UUIDsEqual(repCompanyId, proposal.CompanyID)
                    : Boolean(repCompanyId?.trim()))
            ) {
                throw new Error(
                    `Replacement note '${replacementId}' scope does not match proposal '${proposal.ID}' TargetAgentID/CompanyID.`,
                );
            }

            // Astra R5-C2 / R9-M7: Load and validate EVERY superseded original under held row locks
            // BEFORE mutating anything, verifying identical (AgentID, CompanyID, UserID,
            // PrimaryScopeEntityID, PrimaryScopeRecordID, SecondaryScopes) visibility scope.
            const originalsToArchive: MJAIAgentNoteEntity[] = [];
            if (uniqueSupersededIds.length > 0) {
                const sameNullableUuid = (a: string | null | undefined, b: string | null | undefined): boolean => {
                    const na = a?.trim() || null;
                    const nb = b?.trim() || null;
                    if (na === null && nb === null) return true;
                    if (na === null || nb === null) return false;
                    return UUIDsEqual(na, nb);
                };
                const sameNullableRecord = (a: string | null | undefined, b: string | null | undefined): boolean =>
                    (a?.trim() || null) === (b?.trim() || null);
                const canonicalSecondaryScopes = (raw: string | null | undefined): string | null => {
                    if (typeof raw !== 'string') return null;
                    const trimmed = raw.trim();
                    if (trimmed.length === 0 || trimmed === '{}') return null;
                    const sortValue = (v: unknown): unknown => {
                        if (Array.isArray(v)) return v.map(sortValue);
                        if (v && typeof v === 'object') {
                            const sorted: Record<string, unknown> = {};
                            for (const key of Object.keys(v as Record<string, unknown>).sort()) {
                                sorted[key] = sortValue((v as Record<string, unknown>)[key]);
                            }
                            return sorted;
                        }
                        return v;
                    };
                    try {
                        const parsed: unknown = JSON.parse(trimmed);
                        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                            const sorted = sortValue(parsed) as Record<string, unknown>;
                            return Object.keys(sorted).length === 0 ? null : JSON.stringify(sorted);
                        }
                        return `raw:${trimmed}`;
                    } catch {
                        return `raw:${trimmed}`;
                    }
                };

                for (const oldNoteId of uniqueSupersededIds) {
                    const oldNote = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
                    if (!(await oldNote.InnerLoad(CompositeKey.FromID(oldNoteId)))) { // first-pk-ok: single PK ID
                        throw new Error(`Superseded note '${oldNoteId}' for proposal '${proposal.ID}' not found.`);
                    }
                    const lockedOld = lockedNoteRows.get(NormalizeUUID(oldNoteId));
                    // Astra R13-H9: Never archive an approved canonical note (IsCanonical=true) via
                    // Supersede Notes settlement — canonical notes require explicit canonical retirement.
                    const oldIsCanonical = (lockedOld?.IsCanonical ?? oldNote.IsCanonical) === true;
                    if (oldIsCanonical) {
                        throw new Error(
                            `Proposal '${proposal.ID}' (Supersede Notes) refused: superseded note '${oldNote.ID}' is an approved canonical note (IsCanonical=true) and cannot be archived via note supersession.`,
                        );
                    }
                    // Astra R11-M10 / Opus R15-M12: Under held row locks, every superseded original
                    // MUST still be Active (or an unowned Provisional note). Refuse superseding an
                    // unsettled proposal-owned Provisional replacement note (OriginProposalID != null)
                    // so its originals are never stranded Active and its open ratification cannot deadlock.
                    const oldStatus = (lockedOld?.Status ?? oldNote.Status ?? '').trim();
                    const oldOriginProposalId = (lockedOld?.OriginProposalID ?? oldNote.OriginProposalID ?? '').trim();
                    if (oldStatus === 'Provisional' && oldOriginProposalId.length > 0) {
                        throw new Error(
                            `Proposal '${proposal.ID}' (Supersede Notes) refused: target note '${oldNote.ID}' is an unsettled proposal-owned Provisional note (OriginProposalID='${oldOriginProposalId}'); ratify or reject its owning proposal before superseding it.`,
                        );
                    }
                    if (oldStatus !== 'Active' && oldStatus !== 'Provisional') {
                        throw new Error(
                            `Proposal '${proposal.ID}' (Supersede Notes) refused: superseded note '${oldNote.ID}' is no longer eligible for retirement (Status='${oldStatus || 'unknown'}'; expected 'Active' or 'Provisional').`,
                        );
                    }
                    const oldAgentId = lockedOld?.AgentID ?? oldNote.AgentID;
                    const oldCompanyId = lockedOld?.CompanyID ?? oldNote.CompanyID;
                    const oldUserId = lockedOld?.UserID ?? oldNote.UserID;
                    const oldPrimaryScopeEntityId = lockedOld?.PrimaryScopeEntityID ?? oldNote.PrimaryScopeEntityID;
                    const oldPrimaryScopeRecordId = lockedOld?.PrimaryScopeRecordID ?? oldNote.PrimaryScopeRecordID;
                    const oldSecondaryScopes = lockedOld?.SecondaryScopes ?? oldNote.SecondaryScopes;

                    const scopeMatches =
                        sameNullableUuid(oldAgentId, repAgentId) &&
                        sameNullableUuid(oldCompanyId, repCompanyId) &&
                        sameNullableUuid(oldUserId, repUserId) &&
                        sameNullableUuid(oldPrimaryScopeEntityId, repPrimaryScopeEntityId) &&
                        sameNullableRecord(oldPrimaryScopeRecordId, repPrimaryScopeRecordId) &&
                        canonicalSecondaryScopes(oldSecondaryScopes) === canonicalSecondaryScopes(repSecondaryScopes);
                    if (!scopeMatches) {
                        throw new Error(
                            `Proposal '${proposal.ID}' (Supersede Notes) refused: superseded note '${oldNote.ID}' visibility scope (Agent/Company/User/PrimaryScope/SecondaryScopes) does not match replacement note '${replacement.ID}'; cannot retire shared or cross-scope knowledge into a different visibility scope.`,
                        );
                    }
                    if (decision === 'Approved') {
                        originalsToArchive.push(oldNote);
                    }
                }
            }

            // Astra R5-C1 / R6-H1: Activate replacement FIRST inside the transaction under
            // AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION, then retire originals!
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [NOTE_ENTITY],
                    userId: noteWriteUser.ID,
                    targetRecordId: replacement.ID,
                },
                async () => {
                    replacement.Status = decision === 'Approved' ? 'Active' : 'Provisional';
                    // Opus R13-M4 / Astra R13-H8: Governance owns proposal-owned Provisional review via
                    // ReviewByDate + Ratify Provisional Item; never set ExpiresAt so Memory Manager
                    // cannot archive the replacement before daily ratification runs.
                    replacement.ExpiresAt = null;
                    if (!(await replacement.Save())) {
                        throw new Error(
                            `Failed updating replacement note '${replacement.ID}': ${replacement.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                },
            );
            for (const oldNote of originalsToArchive) {
                await ServerOperationScopeManager.Instance.RunWithAuthority(
                    {
                        operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                        source: 'ServerEngine',
                        allowedEntities: [NOTE_ENTITY],
                        userId: noteWriteUser.ID,
                        targetRecordId: oldNote.ID,
                    },
                    async () => {
                        oldNote.Status = 'Archived';
                        if (!(await oldNote.Save())) {
                            throw new Error(
                                `Failed archiving superseded note '${oldNote.ID}': ${oldNote.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                            );
                        }
                    },
                );
            }
            return {
                TargetEntityName: NOTE_ENTITY,
                TargetRecordID: replacement.ID,
                TargetStatus: replacement.Status,
                AppliedConceptID: appliedConceptID,
                AppliedEdgeID: appliedEdgeID,
            };
        }
        case 'Prompt Revision': {
            if (!proposal.TargetAgentID?.trim()) {
                throw new Error(`Proposal '${proposal.ID}' (Prompt Revision) requires TargetAgentID.`);
            }
            const targetAgent = await provider.GetEntityObject('MJ: AI Agents', contextUser);
            if (!(await targetAgent.InnerLoad(CompositeKey.FromID(proposal.TargetAgentID)))) { // first-pk-ok: MJ: AI Agents single PK ID
                throw new Error(
                    `Target agent '${proposal.TargetAgentID}' for Prompt Revision proposal '${proposal.ID}' not found.`,
                );
            }
            // Prompt Revision records human approval of the revision candidate against the verified agent;
            // actual prompt template/configuration deployment is tracked separately by the host workflow.
            return {
                TargetEntityName: 'MJ: AI Agents',
                TargetRecordID: proposal.TargetAgentID,
                TargetStatus: decision,
                AppliedConceptID: appliedConceptID,
                AppliedEdgeID: appliedEdgeID,
            };
        }
        default: {
            throw new Error(
                `Unsupported ProposalType '${String(proposal.ProposalType)}' on proposal '${proposal.ID}': refusing settlement rather than silently marking Applied.`,
            );
        }
    }
}

interface ConceptAuthorityTierSettlementInfo {
    readonly isTaxonomyImport: boolean;
    readonly sourceAuthorityTierId: string | null;
    readonly approverAuthorityTierId: string | null | undefined;
}

async function resolveVerifiedApproverAuthorityTierId(
    rawTierId: string | null | undefined,
    proposalId: string,
    _contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<string | null | undefined> {
    if (rawTierId === undefined) {
        return undefined;
    }
    if (rawTierId === null) {
        return null;
    }
    const trimmed = typeof rawTierId === 'string' ? rawTierId.trim() : '';
    if (!trimmed || !IsValidUUID(trimmed)) {
        throw new Error(
            `Settlement of proposal '${proposalId}' received invalid authorityTierId; expected a valid active tier UUID or null.`,
        );
    }
    if (typeof (provider as { RunView?: unknown }).RunView !== 'function' || !provider.EntityByName?.(AUTHORITY_TIERS_ENTITY)) {
        throw new Error(
            `Settlement of proposal '${proposalId}' cannot verify authorityTierId '${trimmed}' because ${AUTHORITY_TIERS_ENTITY} metadata or RunView is unavailable (fail closed).`,
        );
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphAuthorityTierEntity, 'ID' | 'Name' | 'Status'>>(
        {
            EntityName: AUTHORITY_TIERS_ENTITY,
            Fields: ['ID', 'Name', 'Status'],
            ExtraFilter: `[ID] = '${EscapeSQLString(trimmed)}' AND [Status] = 'Active'`,
            MaxRows: 1,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success || !res.Results || res.Results.length === 0) {
        throw new Error(
            `Settlement of proposal '${proposalId}' referenced unknown or inactive authorityTierId '${trimmed}' in ${AUTHORITY_TIERS_ENTITY}.`,
        );
    }
    const tier = res.Results[0];
    if (tier.Status !== 'Active') {
        throw new Error(
            `Settlement of proposal '${proposalId}' cannot assign non-Active authority tier '${tier.Name}' (${tier.ID}, Status=${tier.Status ?? 'unknown'}).`,
        );
    }
    return tier.ID;
}

async function settleApprovedOrProvisional(
    proposal: MJAIAgentLearningCycleProposalEntity,
    lockedStoredProposal: LockedCanonProposalRow,
    settlementGovernance: SettlementGovernanceFacts,
    revealedBlindReview: RevealedBlindReviewPatch | null,
    decision: 'Approved' | 'Provisional',
    rawPayload: ProposalJsonObject,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    options?: SettleCanonProposalOptions,
): Promise<ProposalSettlementResult> {
    const responseData = options?.ResponseData ?? null;
    const isExpiryRatification = lockedStoredProposal.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
    const effectiveSamplerStrategy = settlementGovernance.StoredSamplerStrategy ?? proposal.SamplerStrategy;

    // ADV-6: Enforce monotonic SourceTrustCeiling at settlement time. Any learning/memory/skill
    // proposal whose server-derived stored SourceTrustCeiling is 'Untrusted External' may NEVER
    // settle as 'Approved' (only 'Provisional' or 'Rejected').
    const UNTRUSTED_CEILING_ENFORCED_TYPES: ReadonlySet<MJAIAgentLearningCycleProposalEntity['ProposalType']> = new Set([
        'Supersede Notes',
        'Draft Skill',
        'Promote To Canon',
        'Create Note',
        'Prompt Revision',
    ]);
    if (
        decision === 'Approved' &&
        lockedStoredProposal.SourceTrustCeiling === 'Untrusted External' &&
        UNTRUSTED_CEILING_ENFORCED_TYPES.has(lockedStoredProposal.ProposalType)
    ) {
        throw new Error(
            `Proposal '${proposal.ID}' (${lockedStoredProposal.ProposalType}) has server-derived SourceTrustCeiling 'Untrusted External' and cannot settle as 'Approved' (maximum allowed status is 'Provisional').`,
        );
    }

    // Q4 + 1332 defense-in-depth inside transaction lock: unbacked Taxonomy Import proposals are
    // capped at 'Provisional', and ratifying an existing unbacked Taxonomy Import Provisional target
    // to 'Approved' without document backing requires a second independent person distinct from the initial approver.
    const facts = settlementGovernance.AuthoritativeFacts;
    const hasExistingTarget = facts != null && (facts.TargetConceptStatus != null || facts.TargetEdgeStatus != null);
    const targetAlreadyProvisional =
        hasExistingTarget &&
        (facts.TargetConceptStatus == null || facts.TargetConceptStatus === 'Provisional') &&
        (facts.TargetEdgeStatus == null || facts.TargetEdgeStatus === 'Provisional');
    const hasUnapprovedExistingTarget =
        facts != null &&
        ((facts.TargetConceptStatus != null && facts.TargetConceptStatus !== 'Approved') ||
            (facts.TargetEdgeStatus != null && facts.TargetEdgeStatus !== 'Approved'));
    let proposalHasStrictTaxonomyExternalBacking = false;
    if (decision === 'Approved' && facts) {
        if (
            !targetAlreadyProvisional &&
            (lockedStoredProposal.ProposalType === 'Create Canon Concept' ||
                lockedStoredProposal.ProposalType === 'Create Graph Edge') &&
            IsUnbackedTaxonomyImport({
                SamplerStrategy: effectiveSamplerStrategy,
                HasDocumentSource: facts.HasDocumentSource,
                DistinctUserCount: facts.DerivedDistinctUserCount,
            })
        ) {
            throw new Error(
                `Taxonomy Import proposal '${proposal.ID}' lacks external D61 backing and cannot settle directly as 'Approved' (capped at 'Provisional').`,
            );
        }
        if (hasUnapprovedExistingTarget) {
            proposalHasStrictTaxonomyExternalBacking = await AssertUnbackedTaxonomyProposalTargetAllowed(
                {
                    Proposal: {
                        ID: lockedStoredProposal.ID,
                        UserID: lockedStoredProposal.UserID,
                        SamplerStrategy: effectiveSamplerStrategy,
                        AppliedGraphConceptID: lockedStoredProposal.AppliedGraphConceptID ?? proposal.AppliedGraphConceptID,
                        AppliedGraphEdgeID: lockedStoredProposal.AppliedGraphEdgeID ?? proposal.AppliedGraphEdgeID,
                    },
                    Facts: facts,
                    ActingUser: contextUser,
                },
                provider,
            );
        }
    }

    const approverAuthorityTierId =
        lockedStoredProposal.ProposalType === 'Create Canon Concept' ||
        (isExpiryRatification && proposal.AppliedGraphConceptID != null)
            ? await resolveVerifiedApproverAuthorityTierId(
                  responseData?.authorityTierId,
                  proposal.ID,
                  contextUser,
                  provider,
              )
            : undefined;
    const tierSettlementInfo: ConceptAuthorityTierSettlementInfo = {
        isTaxonomyImport: effectiveSamplerStrategy === TAXONOMY_IMPORT_SAMPLER_STRATEGY,
        sourceAuthorityTierId: settlementGovernance.AuthoritativeFacts?.SourceAuthorityTierID ?? null,
        approverAuthorityTierId,
    };

    // Findings 764, 785 & 841: extending a Provisional ratification window requires a dedicated non-empty
    // `extensionReason`, stored inside `ReviewBrief.ProvisionalExtensions`, and is capped at
    // `canon.provisional.maxExtensions` (default 2) counted strictly from stored DB rows.
    let ratificationExtensionReason: string | null = null;
    if (isExpiryRatification && decision === 'Provisional') {
        const trimmedReason = (options?.ExtensionReason ?? responseData?.extensionReason ?? '').trim();
        if (trimmedReason.length === 0) {
            throw new Error(
                `Extending Provisional ratification proposal '${proposal.ID}' requires a non-empty written 'extensionReason' (Findings 764 & 785).`,
            );
        }
        const [maxExtensions, priorExtensions] = await Promise.all([
            ReadProvisionalMaxExtensions(contextUser, provider),
            CountStoredProvisionalExtensions(
                {
                    AppliedGraphConceptID: proposal.AppliedGraphConceptID,
                    AppliedGraphEdgeID: proposal.AppliedGraphEdgeID,
                    AppliedNoteID: proposal.AppliedNoteID,
                    ExcludeProposalID: proposal.ID,
                },
                contextUser,
                provider,
            ),
        ]);
        if (priorExtensions >= maxExtensions) {
            throw new Error(FormatProvisionalExtensionCapError(proposal.ID, priorExtensions, maxExtensions));
        }
        ratificationExtensionReason = trimmedReason;
    }

    const now = new Date();
    const maxReviewWindowDays = await ReadProvisionalMaxReviewWindowDays(contextUser, provider);
    const parsedResponseReviewBy =
        typeof responseData?.reviewByDate === 'string' && responseData.reviewByDate.trim().length > 0
            ? ValidateProvisionalReviewByDate(responseData.reviewByDate, now, maxReviewWindowDays)
            : null;
    const provisionalReviewByDate =
        decision === 'Provisional'
            ? (proposal.ReviewByDate ??
                  parsedResponseReviewBy ??
                  ComputeProvisionalReviewByDate(now, await ReadProvisionalReviewWindowDays(contextUser, provider)))
            : undefined;

    const runTargetSettlement = (): ReturnType<typeof dispatchProposalTargetSettlement> =>
        dispatchProposalTargetSettlement(
            proposal,
            lockedStoredProposal.ProposalType,
            decision,
            rawPayload,
            responseData,
            tierSettlementInfo,
            contextUser,
            provider,
            provisionalReviewByDate,
        );
    const dispatchWithBackedRatificationScope = (): ReturnType<typeof dispatchProposalTargetSettlement> => {
        if (decision !== 'Approved' || !hasUnapprovedExistingTarget || !proposalHasStrictTaxonomyExternalBacking) {
            return runTargetSettlement();
        }
        const withEdgeScope =
            facts?.TargetEdgeStatus != null && facts.TargetEdgeStatus !== 'Approved' && proposal.AppliedGraphEdgeID
                ? () =>
                      RunInBackedTaxonomyRatificationScope(
                          'Edge',
                          proposal.AppliedGraphEdgeID!,
                          contextUser.ID,
                          runTargetSettlement,
                      )
                : runTargetSettlement;
        if (
            facts?.TargetConceptStatus != null &&
            facts.TargetConceptStatus !== 'Approved' &&
            proposal.AppliedGraphConceptID
        ) {
            return RunInBackedTaxonomyRatificationScope(
                'Concept',
                proposal.AppliedGraphConceptID,
                contextUser.ID,
                withEdgeScope,
            );
        }
        return withEdgeScope();
    };
    const dispatched = await dispatchWithBackedRatificationScope();

    const overruleReason = resolveAuthoritativeOverruleReason(
        lockedStoredProposal,
        decision,
        options?.HumanOverruleReason ?? responseData?.humanOverruleReason ?? null,
    );
    const baseReviewBrief = revealedBlindReview?.ReviewBrief ?? lockedStoredProposal.ReviewBrief;
    const updatedReviewBrief = ratificationExtensionReason
        ? AppendProvisionalExtensionReasonToReviewBrief(baseReviewBrief, ratificationExtensionReason, now.toISOString())
        : undefined;

    await persistLedgerSettlement(
        proposal,
        {
            Status: 'Applied',
            AppliedAt: now,
            AppliedGraphConceptID: dispatched.AppliedConceptID,
            AppliedGraphEdgeID: dispatched.AppliedEdgeID,
            ...(provisionalReviewByDate !== undefined ? { ReviewByDate: provisionalReviewByDate } : {}),
            ...(overruleReason ? { HumanOverruleReason: overruleReason } : {}),
            ...(updatedReviewBrief !== undefined ? { ReviewBrief: updatedReviewBrief } : {}),
            ...(revealedBlindReview ? { RevealedBlindReview: revealedBlindReview } : {}),
        },
        contextUser,
        provider,
    );

    return {
        Found: true,
        Settled: true,
        AlreadySettled: false,
        ProposalID: proposal.ID,
        Decision: decision,
        ProposalStatus: proposal.Status,
        TargetEntityName: dispatched.TargetEntityName,
        TargetRecordID: dispatched.TargetRecordID,
        TargetStatus: dispatched.TargetStatus,
    };
}

/**
 * Verifies via `RunView` that `concept` has at least one live (`Status NOT IN ('Rejected', 'Deprecated')`)
 * `SourcedFrom` edge pointing to an existing readable source record before permitting D43 `attach_source`
 * settlement (Finding 416 / A34).
 */
async function verifyLiveSourcedFromEdgeExists(
    proposalID: string,
    concept: MJGraphConceptEntity,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const rv = RunView.FromMetadataProvider(provider);
    const conceptEntityID = provider.EntityByName?.(CONCEPT_ENTITY)?.ID;
    const sourceEntityClause = conceptEntityID ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` : '';
    const edgeRes = await rv.RunView<Pick<MJGraphEdgeEntity, 'ID' | 'TargetEntityID' | 'TargetRecordID' | 'Status'>>(
        {
            EntityName: EDGE_ENTITY,
            Fields: ['ID', 'TargetEntityID', 'TargetRecordID', 'Status'],
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(concept.GraphID)}'` +
                `${sourceEntityClause}` +
                ` AND ${endpointRecordMatchExpr(provider, 'SourceRecordID', concept.ID)}` +
                ` AND [EdgeType] = 'SourcedFrom'` +
                ` AND [Status] NOT IN ('Rejected', 'Deprecated')`,
            ResultType: 'simple',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        contextUser,
    );
    if (!edgeRes.Success) {
        throw new Error(
            `Cannot settle proposal '${proposalID}' as 'attach_source': failed checking SourcedFrom edges on concept '${concept.ID}': ${edgeRes.ErrorMessage}`,
        );
    }
    const candidates = edgeRes.Results ?? [];
    if (candidates.length === 0) {
        throw new Error(
            `Cannot settle proposal '${proposalID}' as 'attach_source': concept '${concept.ID}' has no live SourcedFrom edge.`,
        );
    }

    const entitiesById = IndexByUUID(provider.Entities ?? []);
    for (const edge of candidates) {
        if (!edge.TargetEntityID || !edge.TargetRecordID?.trim()) {
            continue;
        }
        const targetEntity =
            provider.EntityByID?.(edge.TargetEntityID) ??
            entitiesById.Get(edge.TargetEntityID);
        if (!targetEntity) {
            continue;
        }
        const pkFields = targetEntity.PrimaryKeys ?? [];
        const pkFieldNames = pkFields.map((pk) => pk.Name);
        if (pkFieldNames.length === 0) {
            continue;
        }
        let targetFilter: string;
        if (pkFieldNames.length === 1) {
            targetFilter = `[${pkFieldNames[0]}] = '${EscapeSQLString(edge.TargetRecordID.trim())}'`;
        } else {
            const compositeKey = new CompositeKey();
            compositeKey.LoadFromURLSegment(targetEntity, edge.TargetRecordID.trim());
            targetFilter = compositeKey.ToWhereClause();
        }
        const targetRes = await rv.RunView<Record<string, unknown>>(
            {
                EntityName: targetEntity.Name,
                Fields: pkFieldNames,
                ExtraFilter: targetFilter,
                MaxRows: 1,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (targetRes.Success && (targetRes.Results?.length ?? 0) > 0) {
            return;
        }
    }

    throw new Error(
        `Cannot settle proposal '${proposalID}' as 'attach_source': no live SourcedFrom edge on concept '${concept.ID}' points to an existing readable source record.`,
    );
}

/**
 * Finding 419 (A35): promotes `Inferred` `SourcedFrom` edges on `concept` from `fromStatus` to
 * `targetStatus` in the SAME settlement transaction so subsequent evidence retraction treats them
 * consistently across `'Approved'`, `'Provisional'`, and ratification settlements.
 */
async function promoteConceptSourcedFromEdges(
    proposalID: string,
    concept: MJGraphConceptEntity,
    fromStatus: 'Proposed' | 'Provisional',
    targetStatus: 'Approved' | 'Provisional',
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (fromStatus === targetStatus || typeof (provider as { RunView?: unknown }).RunView !== 'function' || !provider.EntityByName?.(EDGE_ENTITY)) {
        return;
    }
    const rv = RunView.FromMetadataProvider(provider);
    const conceptEntityID = provider.EntityByName?.(CONCEPT_ENTITY)?.ID;
    const sourceEntityClause = conceptEntityID ? ` AND [SourceEntityID] = '${EscapeSQLString(conceptEntityID)}'` : '';
    const res = await rv.RunView<MJGraphEdgeEntity>(
        {
            EntityName: EDGE_ENTITY,
            ExtraFilter:
                `[GraphID] = '${EscapeSQLString(concept.GraphID)}'` +
                `${sourceEntityClause}` +
                ` AND ${endpointRecordMatchExpr(provider, 'SourceRecordID', concept.ID)}` +
                ` AND [EdgeType] = 'SourcedFrom'` +
                ` AND [Origin] = 'Inferred'` +
                ` AND [Status] = '${fromStatus}'`,
            ResultType: 'entity_object',
            IgnoreMaxRows: true,
            BypassCache: true,
        },
        contextUser,
    );
    if (!res.Success) {
        throw new Error(
            `Failed loading ${fromStatus} SourcedFrom edges for concept '${concept.ID}' during proposal '${proposalID}' settlement: ${res.ErrorMessage}`,
        );
    }
    const edges = res.Results ?? [];
    if (edges.length === 0) {
        return;
    }
    const saveEdgeStatus = async (edge: MJGraphEdgeEntity): Promise<void> => {
        edge.Status = targetStatus;
        if (!(await edge.Save())) {
            throw new Error(
                `Failed promoting SourcedFrom edge '${edge.ID}' to '${targetStatus}' for concept '${concept.ID}' in proposal '${proposalID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
    };
    if (targetStatus === 'Approved') {
        const taxonomyOriginEdgeIds = await FindAppliedTaxonomyImportProposalEdgeIDs(
            edges.map((e) => e.ID),
            provider,
        );
        const nonTaxonomyEdges = edges.filter((e) => !taxonomyOriginEdgeIds.Has(e.ID));
        const taxonomyEdges = edges.filter((e) => taxonomyOriginEdgeIds.Has(e.ID));
        await RunWithVerifiedNonTaxonomyEdgeSetScope(
            nonTaxonomyEdges.map((e) => e.ID),
            contextUser.ID,
            async () => {
                for (const edge of nonTaxonomyEdges) {
                    await saveEdgeStatus(edge);
                }
            },
        );
        for (const edge of taxonomyEdges) {
            await saveEdgeStatus(edge);
        }
        return;
    }
    for (const edge of edges) {
        await saveEdgeStatus(edge);
    }
}

interface ProposalSourceEdgeTarget {
    readonly TargetEntityID: string;
    readonly TargetRecordID: string;
}

function collectProposalSourceEdgeTargets(
    sourceRows: ReadonlyArray<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceEntityID'
            | 'SourceRecordID'
        >
    >,
    conceptId: string,
    conceptEntityID: string,
    provider: IMetadataProvider,
): ProposalSourceEdgeTarget[] {
    const targets: ProposalSourceEdgeTarget[] = [];
    const seen = new Set<string>();
    const addTarget = (entityId: string | null | undefined, recordId: string | null | undefined): void => {
        const cleanEntityId = entityId?.trim();
        const cleanRecordId = recordId?.trim();
        if (!cleanEntityId || !cleanRecordId) {
            return;
        }
        if (UUIDsEqual(cleanEntityId, conceptEntityID) && UUIDsEqual(cleanRecordId, conceptId)) {
            return;
        }
        const key = `${NormalizeUUID(cleanEntityId)}|${cleanRecordId.toLowerCase()}`;
        if (seen.has(key)) {
            return;
        }
        seen.add(key);
        targets.push({ TargetEntityID: cleanEntityId, TargetRecordID: cleanRecordId });
    };

    const notesEntityID = provider.EntityByName?.(NOTE_ENTITY)?.ID ?? null;
    const convEntityID = provider.EntityByName?.(CONVERSATION_DETAILS_ENTITY)?.ID ?? null;
    const runsEntityID = provider.EntityByName?.(AGENT_RUNS_ENTITY)?.ID ?? null;
    const edgesEntityID = provider.EntityByName?.(EDGE_ENTITY)?.ID ?? null;

    for (const row of sourceRows) {
        addTarget(notesEntityID, row.SourceNoteID);
        addTarget(convEntityID, row.SourceConversationDetailID);
        addTarget(runsEntityID, row.SourceAgentRunID);
        addTarget(conceptEntityID, row.SourceGraphConceptID);
        addTarget(edgesEntityID, row.SourceGraphEdgeID);
        if (row.SourceEntityID && row.SourceRecordID) {
            addTarget(row.SourceEntityID, row.SourceRecordID);
        }
    }
    return targets;
}

async function resolveSourcedFromEdgeTypeForGraph(
    graphId: string,
    readUser: UserInfo,
    provider: IMetadataProvider,
): Promise<Pick<MJGraphEdgeTypeEntity, 'ID' | 'DefaultWeight'> | null> {
    // Astra R15-M7 / Opus R15-M6: Use provider-scoped EdgeTypes on secondary providers so DB A's SourcedFrom ID/weight never leaks into DB B.
    const scopedEdgeTypes = GraphEngine.Instance.GetGraphMetadataForProvider(provider).EdgeTypes;
    const engineMatch =
        scopedEdgeTypes.find((t) => t.Name.trim().toLowerCase() === 'sourcedfrom' && t.GraphID != null && UUIDsEqual(t.GraphID, graphId)) ??
        scopedEdgeTypes.find((t) => t.Name.trim().toLowerCase() === 'sourcedfrom' && t.GraphID == null);
    if (engineMatch) {
        return engineMatch;
    }
    if (!provider.EntityByName?.(EDGE_TYPES_ENTITY)) {
        return null;
    }
    const res = await RunView.FromMetadataProvider(provider).RunView<Pick<MJGraphEdgeTypeEntity, 'ID' | 'GraphID' | 'DefaultWeight'>>(
        {
            EntityName: EDGE_TYPES_ENTITY,
            Fields: ['ID', 'GraphID', 'DefaultWeight'],
            ExtraFilter: `[Name] = 'SourcedFrom' AND ([GraphID] IS NULL OR [GraphID] = '${EscapeSQLString(graphId)}')`,
            MaxRows: 5,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!res.Success) {
        throw new Error(`Failed resolving 'SourcedFrom' edge type for graph '${graphId}': ${res.ErrorMessage}`);
    }
    const rows = res.Results ?? [];
    return rows.find((r) => r.GraphID != null && UUIDsEqual(r.GraphID, graphId)) ?? rows[0] ?? null;
}

interface LoadedInitialSourceEdgeContext {
    readonly Targets: readonly ProposalSourceEdgeTarget[];
    readonly EdgeType: Pick<MJGraphEdgeTypeEntity, 'ID' | 'DefaultWeight'>;
    readonly ConceptEntityID: string;
}

async function loadInitialProposalSourceEdgeContext(
    proposalID: string,
    graphId: string,
    provider: IMetadataProvider,
): Promise<LoadedInitialSourceEdgeContext | null> {
    if (
        typeof (provider as { RunView?: unknown }).RunView !== 'function' ||
        !provider.EntityByName?.(PROPOSAL_SOURCE_ENTITY) ||
        !provider.EntityByName?.(EDGE_ENTITY) ||
        !provider.EntityByName?.(CONCEPT_ENTITY)
    ) {
        return null;
    }
    const conceptEntityID = provider.EntityByName(CONCEPT_ENTITY)?.ID ?? null;
    if (!conceptEntityID) {
        return null;
    }
    const readUser = await ResolveSystemReadUserOrThrow(provider);
    const rv = RunView.FromMetadataProvider(provider);
    const srcRes = await rv.RunView<
        Pick<
            MJAIAgentLearningCycleProposalSourceEntity,
            | 'SourceNoteID'
            | 'SourceAgentRunID'
            | 'SourceConversationDetailID'
            | 'SourceGraphConceptID'
            | 'SourceGraphEdgeID'
            | 'SourceEntityID'
            | 'SourceRecordID'
        >
    >(
        {
            EntityName: PROPOSAL_SOURCE_ENTITY,
            Fields: [
                'SourceNoteID',
                'SourceAgentRunID',
                'SourceConversationDetailID',
                'SourceGraphConceptID',
                'SourceGraphEdgeID',
                'SourceEntityID',
                'SourceRecordID',
            ],
            ExtraFilter: `[ProposalID] = '${EscapeSQLString(proposalID)}'`,
            IgnoreMaxRows: true,
            SkipTotalRowCount: true,
            ResultType: 'simple',
            BypassCache: true,
        },
        readUser,
    );
    if (!srcRes.Success) {
        throw new Error(`Failed loading proposal sources for '${proposalID}': ${srcRes.ErrorMessage}`);
    }
    const targets = collectProposalSourceEdgeTargets(srcRes.Results ?? [], '', conceptEntityID, provider);
    if (targets.length === 0) {
        return null;
    }
    const edgeType = await resolveSourcedFromEdgeTypeForGraph(graphId, readUser, provider);
    if (!edgeType) {
        return null;
    }
    return { Targets: targets, EdgeType: edgeType, ConceptEntityID: conceptEntityID };
}

/**
 * Finding #1 (Slice 5): saves each `Proposal Sources` link as an `Inferred` `Proposed`
 * `SourcedFrom` edge inside the active {@link GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION} frame so
 * brand-new `Inferred` concepts acquire real provenance edges before promoting to `'Approved'` or
 * `'Provisional'` (satisfying `CoreVisibilityRules` for both statuses).
 */
async function saveInitialProposedSourcedFromEdges(
    proposalID: string,
    concept: MJGraphConceptEntity,
    initialContext: LoadedInitialSourceEdgeContext,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    let firstSaved = false;
    for (const target of initialContext.Targets) {
        if (UUIDsEqual(target.TargetEntityID, initialContext.ConceptEntityID) && UUIDsEqual(target.TargetRecordID, concept.ID)) {
            continue;
        }
        const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
        edge.NewRecord();
        edge.GraphID = concept.GraphID;
        edge.EdgeTypeID = initialContext.EdgeType.ID;
        edge.SourceEntityID = initialContext.ConceptEntityID;
        edge.SourceRecordID = concept.ID;
        edge.TargetEntityID = target.TargetEntityID;
        edge.TargetRecordID = target.TargetRecordID;
        edge.Origin = 'Inferred';
        edge.Status = 'Proposed';
        edge.Weight = initialContext.EdgeType.DefaultWeight ?? 0.9;
        if (!(await edge.Save())) {
            throw new Error(
                `Failed materializing SourcedFrom edge for concept '${concept.ID}' in proposal '${proposalID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        if (!firstSaved) {
            firstSaved = true;
            markInitialProvenanceFirstEdgeSaved(concept.ID, contextUser);
        }
    }
}

/**
 * Finding 578: derives the target graph strictly from relational `PrimaryScopeEntityID = MJ: Graphs`
 * + non-empty `PrimaryScopeRecordID` for brand-new concept/edge creation (never falling back to
 * unvalidated `ProposedPayload.graphId`).
 */
function resolveRequiredScopeGraphId(
    proposal: MJAIAgentLearningCycleProposalEntity,
    provider: IMetadataProvider,
    targetLabel: 'concept' | 'edge',
): string {
    const graphsEntityID = provider.EntityByName?.('MJ: Graphs')?.ID ?? null;
    const scopeGraphId =
        graphsEntityID &&
        proposal.PrimaryScopeEntityID &&
        proposal.PrimaryScopeRecordID &&
        UUIDsEqual(proposal.PrimaryScopeEntityID, graphsEntityID) &&
        proposal.PrimaryScopeRecordID.trim().length > 0
            ? proposal.PrimaryScopeRecordID.trim()
            : null;
    if (!scopeGraphId) {
        throw new Error(
            `Proposal '${proposal.ID}' lacks required graph scope (PrimaryScopeEntityID = MJ: Graphs with non-empty PrimaryScopeRecordID) for brand-new ${targetLabel} creation.`,
        );
    }
    return scopeGraphId;
}

async function applyCreateConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    tierSettlementInfo: ConceptAuthorityTierSettlementInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const hadAppliedConceptId = Boolean(proposal.AppliedGraphConceptID);
    const applyResponseEdits = (target: MJGraphConceptEntity): void => {
        if (responseData?.name && responseData.name.trim().length > 0) {
            target.Name = responseData.name.trim();
        }
        if (responseData?.description && responseData.description.trim().length > 0) {
            target.Description = responseData.description.trim();
        }
        if (responseData?.specification !== undefined) {
            target.Specification = responseData.specification;
        }
        if (Array.isArray(responseData?.synonyms)) {
            const cleaned = responseData.synonyms.map((s) => s.trim()).filter((s) => s.length > 0);
            target.Synonyms = cleaned.length > 0 ? JSON.stringify(cleaned) : null;
        }
    };

    if (hadAppliedConceptId) {
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID!, contextUser, provider);
        if (tierSettlementInfo.approverAuthorityTierId !== undefined) {
            concept.AuthorityTierID = tierSettlementInfo.approverAuthorityTierId;
        } else if (!concept.AuthorityTierID && tierSettlementInfo.sourceAuthorityTierId) {
            concept.AuthorityTierID = tierSettlementInfo.sourceAuthorityTierId;
        }
        applyResponseEdits(concept);
        concept.Status = decision;
        if (!(await concept.Save())) {
            throw new Error(
                `Failed saving concept '${concept.Name}' (${concept.ID}) as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        await promoteConceptSourcedFromEdges(proposal.ID, concept, 'Proposed', decision, contextUser, provider);
        return concept;
    }

    const targetGraphId = resolveRequiredScopeGraphId(proposal, provider, 'concept');
    if (!payload.name || !payload.conceptTypeId) {
        throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphConceptID and complete concept creation payload.`);
    }
    const buildNewConcept = (): Promise<MJGraphConceptEntity> =>
        provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser).then((c) => {
            c.NewRecord();
            c.GraphID = targetGraphId;
            c.Name = payload.name!;
            c.ConceptTypeID = payload.conceptTypeId!;
            // Q3: For Taxonomy Import, authority tier NEVER comes from ProposedPayload/file —
            // only from the human approver (ResponseData) or the verified Content Source.
            c.AuthorityTierID =
                tierSettlementInfo.approverAuthorityTierId !== undefined
                    ? tierSettlementInfo.approverAuthorityTierId
                    : tierSettlementInfo.isTaxonomyImport
                      ? tierSettlementInfo.sourceAuthorityTierId
                      : (tierSettlementInfo.sourceAuthorityTierId ?? payload.authorityTierId ?? null);
            c.ParentID = payload.parentId ?? null;
            c.Description = payload.description ?? proposal.Claim;
            c.Specification = payload.specification ?? null;
            c.Synonyms = payload.synonyms && payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
            c.Origin = 'Inferred';
            applyResponseEdits(c);
            return c;
        });

    const initialSourceCtx = await loadInitialProposalSourceEdgeContext(proposal.ID, targetGraphId, provider);
    if (!initialSourceCtx) {
        const concept = await buildNewConcept();
        concept.Status = decision;
        if (!(await concept.Save())) {
            throw new Error(
                `Failed saving concept '${concept.Name}' (${concept.ID}) as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return concept;
    }

    const concept = await buildNewConcept();
    const operationToken = `canon-settle-prov-${++initialProvTokenSeq}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    try {
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PIPELINE_INITIAL_PROVENANCE_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [CONCEPT_ENTITY, EDGE_ENTITY],
                userId: contextUser.ID,
                operationToken,
            },
            async () => {
                concept.Status = 'Proposed';
                if (!(await concept.Save())) {
                    throw new Error(
                        `Failed creating initial Proposed concept '${concept.Name}' (${concept.ID}) for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
                await saveInitialProposedSourcedFromEdges(proposal.ID, concept, initialSourceCtx, contextUser, provider);
            },
        );
    } finally {
        expireInitialProvenanceToken(operationToken);
    }

    concept.Status = decision;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed saving concept '${concept.Name}' (${concept.ID}) as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    await promoteConceptSourcedFromEdges(proposal.ID, concept, 'Proposed', decision, contextUser, provider);
    return concept;
}

async function applyCreateEdgeProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    payload: ParsedEdgePayload,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    let edge: MJGraphEdgeEntity;
    if (proposal.AppliedGraphEdgeID) {
        edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        // Finding 762: Create Graph Edge / Resolve Graph Contradiction can NEVER resurrect a Rejected/Approved edge.
        if (edge.Status !== 'Proposed') {
            throw new Error(
                `Cannot promote edge '${edge.ID}' for proposal '${proposal.ID}': current status is '${edge.Status}' (expected 'Proposed').`,
            );
        }
    } else {
        const targetGraphId = resolveRequiredScopeGraphId(proposal, provider, 'edge');
        const conceptsEntityId = provider.EntityByName(CONCEPT_ENTITY)?.ID ?? '';
        let resolvedSourceRecordId = payload.sourceRecordId?.trim() || null;
        let resolvedTargetRecordId = payload.targetRecordId?.trim() || null;

        // Wave 8 ADV-1 & ADV-14: Imported edge proposals between newly imported concepts carry sourceConceptName/targetConceptName
        // because the concepts do not have UUIDs until approved. Resolve both endpoints in ONE targeted SQL query
        // with deterministic status precedence (Approved > Provisional > Proposed > Draft > Deprecated).
        const needSourceLookup = Boolean(
            !resolvedSourceRecordId &&
                payload.sourceConceptName?.trim() &&
                conceptsEntityId &&
                payload.sourceEntityId &&
                UUIDsEqual(payload.sourceEntityId, conceptsEntityId),
        );
        const needTargetLookup = Boolean(
            !resolvedTargetRecordId &&
                payload.targetConceptName?.trim() &&
                conceptsEntityId &&
                payload.targetEntityId &&
                UUIDsEqual(payload.targetEntityId, conceptsEntityId),
        );
        if (needSourceLookup || needTargetLookup) {
            const wantedNamesLower = Array.from(
                new Set(
                    [
                        needSourceLookup ? payload.sourceConceptName!.trim().toLowerCase() : null,
                        needTargetLookup ? payload.targetConceptName!.trim().toLowerCase() : null,
                    ].filter((n): n is string => Boolean(n)),
                ),
            );
            const inList = wantedNamesLower.map((n) => `'${EscapeSQLString(n)}'`).join(', ');
            const rv = RunView.FromMetadataProvider(provider);
            const res = await rv.RunView<{ ID: string; Name: string; Status: MJGraphConceptEntity['Status'] }>(
                {
                    EntityName: CONCEPT_ENTITY,
                    ExtraFilter: `[GraphID] = '${EscapeSQLString(targetGraphId)}' AND [Status] <> 'Rejected' AND LOWER([Name]) IN (${inList})`,
                    Fields: ['ID', 'Name', 'Status'],
                    OrderBy: '[Status] ASC, __mj_CreatedAt DESC', // Alphabetical puts Approved ahead of Deprecated/Draft/Proposed/Provisional
                    MaxRows: 100, // Generous cap for at most 2 endpoint concept names while avoiding full-graph scans
                    ResultType: 'simple',
                    BypassCache: true,
                },
                contextUser,
            );
            const statusRank: Record<string, number> = {
                Approved: 0,
                Provisional: 1,
                Proposed: 2,
                Draft: 3,
                Deprecated: 4,
            };
            const pickBestMatch = (wantedLower: string): string | null => {
                const matches = (res.Results ?? [])
                    .filter((r) => r.Name.trim().toLowerCase() === wantedLower)
                    .sort((a, b) => (statusRank[a.Status] ?? 99) - (statusRank[b.Status] ?? 99));
                return matches[0]?.ID ?? null;
            };
            if (needSourceLookup) {
                resolvedSourceRecordId = pickBestMatch(payload.sourceConceptName!.trim().toLowerCase());
            }
            if (needTargetLookup) {
                resolvedTargetRecordId = pickBestMatch(payload.targetConceptName!.trim().toLowerCase());
            }
        }

        if (
            !payload.edgeTypeId ||
            !payload.sourceEntityId ||
            !resolvedSourceRecordId ||
            !payload.targetEntityId ||
            !resolvedTargetRecordId
        ) {
            throw new Error(`Proposal '${proposal.ID}' lacks AppliedGraphEdgeID and complete edge creation payload.`);
        }
        edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
        edge.NewRecord();
        edge.GraphID = targetGraphId;
        edge.EdgeTypeID = payload.edgeTypeId;
        edge.SourceEntityID = payload.sourceEntityId;
        edge.SourceRecordID = resolvedSourceRecordId;
        edge.TargetEntityID = payload.targetEntityId;
        edge.TargetRecordID = resolvedTargetRecordId;
        edge.Weight = payload.weight ?? 1.0;
        edge.Confidence = payload.confidence ?? null;
        edge.Description = payload.description ?? proposal.Claim;
        edge.Attributes = payload.attributes ? JSON.stringify(payload.attributes) : null;
        edge.Origin = 'Inferred';
    }

    edge.Status = decision;
    if (!(await edge.Save())) {
        throw new Error(
            `Failed saving edge '${edge.ID}' as '${decision}' for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return edge;
}

async function applyAddSynonymProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    // Finding 624: require relational AppliedGraphConceptID — never fall back to payload.conceptId.
    const conceptID = proposal.AppliedGraphConceptID;
    if (!conceptID) {
        throw new Error(`Add Synonym proposal '${proposal.ID}' requires relational AppliedGraphConceptID (payload-only conceptId targets are refused).`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    const existing = parseSynonymsArray(concept.Synonyms);
    const toAdd = [
        ...(payload.proposedSynonym ? [payload.proposedSynonym] : []),
        ...(payload.synonyms ?? []),
        ...(responseData?.synonyms ?? []),
    ]
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    const seen = new Set(existing.map((s) => s.toLowerCase()));
    seen.add(concept.Name.trim().toLowerCase());
    const merged = [...existing];
    for (const candidate of toAdd) {
        const key = candidate.toLowerCase();
        if (!seen.has(key)) {
            seen.add(key);
            merged.push(candidate);
        }
    }
    concept.Synonyms = merged.length > 0 ? JSON.stringify(merged) : null;
    if (!(await concept.Save())) {
        throw new Error(
            `Failed adding synonym to concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

async function assertIndependentRatificationApprover(
    proposalId: string,
    originProposal: Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'UserID' | 'ApprovalRequestID' | 'SourceTrustCeiling'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    forceUntrustedCheck = false,
): Promise<void> {
    if (originProposal.UserID && UUIDsEqual(originProposal.UserID, contextUser.ID)) {
        throw new Error(
            `Ratification proposal '${proposalId}' refused: user '${contextUser.ID}' proposed the originating proposal '${originProposal.ID}' and cannot self-ratify it (Opus R15-M14 / R16-H2).`,
        );
    }
    if ((forceUntrustedCheck || originProposal.SourceTrustCeiling === 'Untrusted External') && originProposal.ApprovalRequestID) {
        const readUser = (await resolveSystemUser(provider)) ?? contextUser;
        const reqRes = await RunView.FromMetadataProvider(provider).RunView<
            Pick<MJAIAgentRequestEntity, 'ID' | 'ResponseByUserID'>
        >(
            {
                EntityName: AGENT_REQUESTS_ENTITY,
                Fields: ['ID', 'ResponseByUserID'],
                ExtraFilter: `[ID] = '${EscapeSQLString(originProposal.ApprovalRequestID)}'`,
                MaxRows: 1,
                SkipTotalRowCount: true,
                BypassCache: true,
                ResultType: 'simple',
            },
            readUser,
        );
        if (!reqRes.Success) {
            throw new Error(
                `Ratification proposal '${proposalId}' refused: failed verifying initial provisional approver on ApprovalRequestID '${originProposal.ApprovalRequestID}': ${reqRes.ErrorMessage ?? 'RunView failed'} (Opus R15-M14).`,
            );
        }
        const initialApproverId = reqRes.Results?.[0]?.ResponseByUserID ?? null;
        if (initialApproverId && UUIDsEqual(initialApproverId, contextUser.ID)) {
            throw new Error(
                `Ratification proposal '${proposalId}' refused: ratifying an 'Untrusted External' Provisional item requires a second independent human steward distinct from initial approver '${initialApproverId}' (Opus R15-M14 / R16-H2).`,
            );
        }
    }
}

/** Bounds extension-chain traversal well above canon.provisional.maxExtensions (default 2) to guard against malformed loops (Opus R16-H2). */
const MAX_RATIFICATION_ORIGIN_CHAIN_DEPTH = 32; // Cycle/depth guard >10x default provisional extension limit (2)

function extractOriginIdsFromRatificationPayload(
    proposalId: string,
    payload: string | null | undefined,
    strictJsonRequired: boolean,
): string[] {
    if (!payload || payload.trim().length === 0) {
        return [];
    }
    let parsed: unknown;
    try {
        parsed = JSON.parse(payload) as unknown;
    } catch {
        if (strictJsonRequired) {
            throw new Error(
                `Ratification proposal '${proposalId}' refused: ProposedPayload is malformed JSON while verifying origin provenance (Opus R16-H2).`,
            );
        }
        return [];
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        if (strictJsonRequired) {
            throw new Error(
                `Ratification proposal '${proposalId}' refused: ProposedPayload must be a JSON object when verifying origin provenance (Opus R16-H2).`,
            );
        }
        return [];
    }
    const obj = parsed as ProposalJsonObject;
    const ids: string[] = [];
    for (const key of ['originProposalId', 'rootOriginProposalId'] as const) {
        if (!(key in obj) || obj[key] === undefined || obj[key] === null) {
            continue;
        }
        const raw = obj[key];
        if (typeof raw !== 'string' || raw.trim().length === 0) {
            throw new Error(
                `Ratification proposal '${proposalId}' refused: '${key}' in ProposedPayload must be a non-empty string (Opus R16-H2).`,
            );
        }
        ids.push(raw.trim());
    }
    return ids;
}

async function enforcePayloadOriginRatificationSeparation(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    if (decision !== 'Approved') {
        return;
    }
    const readUser = (await resolveSystemUser(provider)) ?? contextUser;
    const seedIds = extractOriginIdsFromRatificationPayload(proposal.ID, proposal.ProposedPayload, true);

    // Opus R16-H2: If ProposedPayload omitted origin IDs, check Applied proposals targeting the
    // same concept/edge so an 'Untrusted External' origin can never be bypassed by omitting originProposalId.
    if (seedIds.length === 0) {
        const targetCol = proposal.AppliedGraphConceptID
            ? 'AppliedGraphConceptID'
            : proposal.AppliedGraphEdgeID
              ? 'AppliedGraphEdgeID'
              : null;
        const targetId = proposal.AppliedGraphConceptID ?? proposal.AppliedGraphEdgeID ?? null;
        if (targetCol && targetId) {
            const originLookup = await RunView.FromMetadataProvider(provider).RunView<
                Pick<MJAIAgentLearningCycleProposalEntity, 'ID' | 'SourceTrustCeiling'>
            >(
                {
                    EntityName: PROPOSAL_LEDGER_ENTITY,
                    Fields: ['ID', 'SourceTrustCeiling'],
                    ExtraFilter: `[Status] = 'Applied' AND [${targetCol}] = '${EscapeSQLString(targetId)}'`,
                    OrderBy: '[__mj_CreatedAt] ASC, [ID] ASC',
                    MaxRows: MAX_RATIFICATION_ORIGIN_CHAIN_DEPTH,
                    SkipTotalRowCount: true,
                    BypassCache: true,
                    ResultType: 'simple',
                },
                readUser,
            );
            if (!originLookup.Success) {
                throw new Error(
                    `Ratification proposal '${proposal.ID}' refused: failed resolving origin proposal history for ${targetCol}='${targetId}': ${originLookup.ErrorMessage ?? 'RunView failed'} (Opus R16-H2).`,
                );
            }
            for (const row of originLookup.Results ?? []) {
                if (row.ID) {
                    seedIds.push(row.ID);
                }
            }
        }
        if (seedIds.length === 0) {
            if (proposal.SourceTrustCeiling === 'Untrusted External') {
                throw new Error(
                    `Ratification proposal '${proposal.ID}' refused: 'Untrusted External' ratification requires a verifiable origin proposal (Opus R16-H2).`,
                );
            }
            return;
        }
    }

    // Opus R16-H2: Follow originProposalId and rootOriginProposalId through every extension link
    // back to the root creating proposal (with cycle guard), fail closed if any link cannot be
    // loaded, and enforce independent approver separation against EVERY proposal along the chain!
    const visited = new UUIDSet([proposal.ID]);
    const queue: string[] = [];
    for (const id of seedIds) {
        if (!visited.Has(id)) {
            visited.Add(id);
            queue.push(id);
        }
    }
    const chain: MJAIAgentLearningCycleProposalEntity[] = [];
    while (queue.length > 0) {
        if (chain.length >= MAX_RATIFICATION_ORIGIN_CHAIN_DEPTH) {
            throw new Error(
                `Ratification proposal '${proposal.ID}' refused: origin proposal chain exceeded maximum depth (${MAX_RATIFICATION_ORIGIN_CHAIN_DEPTH}) (Opus R16-H2).`,
            );
        }
        const currentId = queue.shift()!;
        const loadedOrigin = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
            PROPOSAL_LEDGER_ENTITY,
            readUser,
        );
        if (!(await loadedOrigin.InnerLoad(CompositeKey.FromID(currentId)))) { // first-pk-ok: single PK ID
            throw new Error(
                `Ratification proposal '${proposal.ID}' refused: origin proposal '${currentId}' could not be loaded while verifying ratification separation (Opus R16-H2).`,
            );
        }
        chain.push(loadedOrigin);
        const isRatifyLink = loadedOrigin.ProposalType === RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE;
        const parentIds = extractOriginIdsFromRatificationPayload(
            loadedOrigin.ID,
            loadedOrigin.ProposedPayload,
            isRatifyLink,
        );
        for (const nextId of parentIds) {
            if (!visited.Has(nextId)) {
                visited.Add(nextId);
                queue.push(nextId);
            }
        }
    }

    const hasUntrustedCeiling =
        proposal.SourceTrustCeiling === 'Untrusted External' ||
        chain.some((ancestor) => ancestor.SourceTrustCeiling === 'Untrusted External');
    for (const ancestor of chain) {
        await assertIndependentRatificationApprover(proposal.ID, ancestor, contextUser, provider, hasUntrustedCeiling);
    }
}

/**
 * Finding 762: dedicated settlement handler for server-bound `'Ratify Provisional Item'` proposals.
 * Strictly requires the target concept or edge to still have `Status === 'Provisional'` — refuses
 * when already `Approved`, `Deprecated`, `Rejected`, or `Proposed` (never resurrects a Rejected edge
 * and never silently succeeds on a non-Provisional concept).
 */
async function applyRatifyProvisionalItemProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    decision: 'Approved' | 'Provisional',
    tierSettlementInfo: ConceptAuthorityTierSettlementInfo,
    contextUser: UserInfo,
    provider: IMetadataProvider,
    _provisionalReviewByDate?: Date,
): Promise<{ readonly EntityName: typeof CONCEPT_ENTITY | typeof EDGE_ENTITY | typeof NOTE_ENTITY; readonly ID: string; readonly Status: string }> {
    if (proposal.AppliedGraphConceptID) {
        await enforcePayloadOriginRatificationSeparation(proposal, decision, contextUser, provider);
        // Astra R13-M8: Serialize against concurrent ProcessExpiredProvisionalProposals on the same concept.
        await AcquireCanonResourceLockInTx(
            BuildProvisionalTargetLockKey('Concept', proposal.AppliedGraphConceptID),
            contextUser,
            provider,
            'Ratify Provisional Concept',
        );
        const concept = await loadConceptOrThrow(proposal.AppliedGraphConceptID, contextUser, provider);
        if (concept.Status !== 'Provisional') {
            throw new Error(
                `Cannot ratify concept '${concept.ID}' for proposal '${proposal.ID}': current status is '${concept.Status}' (expected 'Provisional', Finding 762).`,
            );
        }
        if (tierSettlementInfo.approverAuthorityTierId !== undefined) {
            concept.AuthorityTierID = tierSettlementInfo.approverAuthorityTierId;
        }
        concept.Status = decision;
        if (!(await concept.Save())) {
            throw new Error(
                `Failed saving ratified concept '${concept.ID}' as '${decision}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        if (decision === 'Approved') {
            await promoteConceptSourcedFromEdges(proposal.ID, concept, 'Provisional', 'Approved', contextUser, provider);
        }
        return { EntityName: CONCEPT_ENTITY, ID: concept.ID, Status: concept.Status };
    }
    if (proposal.AppliedGraphEdgeID) {
        await enforcePayloadOriginRatificationSeparation(proposal, decision, contextUser, provider);
        // Astra R13-M8: Serialize against concurrent ProcessExpiredProvisionalProposals on the same edge.
        await AcquireCanonResourceLockInTx(
            BuildProvisionalTargetLockKey('Edge', proposal.AppliedGraphEdgeID),
            contextUser,
            provider,
            'Ratify Provisional Edge',
        );
        const edge = await loadEdgeOrThrow(proposal.AppliedGraphEdgeID, contextUser, provider);
        if (edge.Status !== 'Provisional') {
            throw new Error(
                `Cannot ratify edge '${edge.ID}' for proposal '${proposal.ID}': current status is '${edge.Status}' (expected 'Provisional', Finding 762).`,
            );
        }
        edge.Status = decision;
        if (!(await edge.Save())) {
            throw new Error(
                `Failed saving ratified edge '${edge.ID}' as '${decision}' for proposal '${proposal.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
            );
        }
        return { EntityName: EDGE_ENTITY, ID: edge.ID, Status: edge.Status };
    }
    if (proposal.AppliedNoteID) {
        // Opus R12-M9 / R13-L6 / Astra R13-H8 / R13-H9 / R13-M8:
        // 1. Acquire shared target lock so extension & expiry sweeps serialize cleanly.
        // 2. Determine full mutation note-ID set (replacement + origin's verified superseded originals),
        //    acquire row locks in deterministic lowercase UUID order BEFORE loading/validating, and
        //    validate locked status, ownership, source membership, scope, and canonical protection
        //    without ever silently skipping missing, archived, or canonical originals.
        const noteWriteUser = (await resolveSystemUser(provider)) ?? contextUser;
        const replacementNoteId = proposal.AppliedNoteID;
        await AcquireCanonResourceLockInTx(
            BuildProvisionalTargetLockKey('Note', replacementNoteId),
            noteWriteUser,
            provider,
            'Ratify Provisional Note',
        );

        // Astra R14-H6: Establish authoritative root origin proposal from the replacement note's
        // OriginProposalID (not from an intermediate extension proposal in ProposedPayload), validate
        // any differing payload originProposalId as an extension on the same note, and fail closed if
        // the root origin proposal cannot be loaded!
        let payloadOriginProposalId: string | null = null;
        if (proposal.ProposedPayload) {
            try {
                const rawRatify = JSON.parse(proposal.ProposedPayload) as unknown;
                if (rawRatify && typeof rawRatify === 'object' && !Array.isArray(rawRatify)) {
                    const orig = (rawRatify as ProposalJsonObject)['originProposalId'];
                    if (typeof orig === 'string' && orig.trim().length > 0) {
                        payloadOriginProposalId = orig.trim();
                    }
                }
            } catch {
                // ignore malformed payload; authoritative origin comes from the locked replacement note
            }
        }
        let noteOriginProposalId: string | null = null;
        if (decision === 'Approved') {
            const probeNote = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
            if (!(await probeNote.InnerLoad(CompositeKey.FromID(replacementNoteId)))) { // first-pk-ok: single PK ID
                throw new Error(`Linked note '${replacementNoteId}' for ratification proposal '${proposal.ID}' not found.`);
            }
            noteOriginProposalId = probeNote.OriginProposalID?.trim() || null;
        }
        const authoritativeOriginProposalId = noteOriginProposalId ?? payloadOriginProposalId;

        let uniqueSuperseded: string[] = [];
        let originSupersedeProposalId: string | null = null;
        if (decision === 'Approved' && authoritativeOriginProposalId) {
            let validatedExtProposal: MJAIAgentLearningCycleProposalEntity | null = null;
            if (payloadOriginProposalId && noteOriginProposalId && !UUIDsEqual(payloadOriginProposalId, noteOriginProposalId)) {
                // Verify payloadOriginProposalId is an Applied/extended ratification proposal for this same note.
                const extProposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    PROPOSAL_LEDGER_ENTITY,
                    noteWriteUser,
                );
                const extLoaded = await extProposal.InnerLoad(CompositeKey.FromID(payloadOriginProposalId)); // first-pk-ok: single PK ID
                if (
                    !extLoaded ||
                    extProposal.ProposalType !== 'Ratify Provisional Item' ||
                    !extProposal.AppliedNoteID ||
                    !UUIDsEqual(extProposal.AppliedNoteID, replacementNoteId)
                ) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: payload originProposalId '${payloadOriginProposalId}' does not match replacement note '${replacementNoteId}' OriginProposalID '${noteOriginProposalId}' and is not a valid extension proposal for that note.`,
                    );
                }
                validatedExtProposal = extProposal;
            }
            const originProposal = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                PROPOSAL_LEDGER_ENTITY,
                noteWriteUser,
            );
            // Astra R14-H6: Refuse approval fail-closed if the authoritative root origin proposal
            // cannot be loaded — never activate a replacement while silently leaving originals active!
            if (!(await originProposal.InnerLoad(CompositeKey.FromID(authoritativeOriginProposalId)))) { // first-pk-ok: single PK ID
                throw new Error(
                    `Ratification proposal '${proposal.ID}' refused: authoritative origin proposal '${authoritativeOriginProposalId}' for replacement note '${replacementNoteId}' could not be loaded.`,
                );
            }
            // Opus R15-M14 / R16-H2: Enforce proposer separation (and independent second steward for
            // Untrusted External) across both the root origin proposal AND any extension proposal.
            const isUntrustedNoteChain =
                proposal.SourceTrustCeiling === 'Untrusted External' ||
                originProposal.SourceTrustCeiling === 'Untrusted External' ||
                validatedExtProposal?.SourceTrustCeiling === 'Untrusted External';
            await assertIndependentRatificationApprover(proposal.ID, originProposal, contextUser, provider, isUntrustedNoteChain);
            if (validatedExtProposal && isUntrustedNoteChain) {
                await assertIndependentRatificationApprover(proposal.ID, validatedExtProposal, contextUser, provider, true);
            }
            if (originProposal.ProposalType === 'Supersede Notes') {
                if (!originProposal.ProposedPayload) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: origin Supersede Notes proposal '${originProposal.ID}' is missing ProposedPayload.`,
                    );
                }
                originSupersedeProposalId = originProposal.ID;
                let parsedOrigin: ProposalJsonObject | null = null;
                try {
                    const raw = JSON.parse(originProposal.ProposedPayload) as unknown;
                    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
                        parsedOrigin = raw as ProposalJsonObject;
                    }
                } catch {
                    parsedOrigin = null;
                }
                if (!parsedOrigin) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: origin Supersede Notes proposal '${originProposal.ID}' has malformed ProposedPayload.`,
                    );
                }
                const rawSuperseded = Array.isArray(parsedOrigin['supersededNoteIds'])
                    ? (parsedOrigin['supersededNoteIds'] as ProposalJsonValue[]).filter(
                          (id): id is string => typeof id === 'string' && id.trim().length > 0,
                      )
                    : [];
                if (rawSuperseded.some((id) => UUIDsEqual(id, replacementNoteId))) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: replacement note '${replacementNoteId}' appears in its own supersededNoteIds.`,
                    );
                }
                if (rawSuperseded.length > 0) {
                    uniqueSuperseded = Array.from(new UUIDSet(rawSuperseded)).sort((a, b) =>
                        a.toLowerCase().localeCompare(b.toLowerCase()),
                    );
                    const srcRes = await RunView.FromMetadataProvider(provider).RunView<{ SourceNoteID: string | null }>(
                        {
                            EntityName: PROPOSAL_SOURCE_ENTITY,
                            Fields: ['SourceNoteID'],
                            ExtraFilter: `[ProposalID] = '${EscapeSQLString(originProposal.ID)}' AND [SourceNoteID] IS NOT NULL`,
                            ResultType: 'simple',
                            IgnoreMaxRows: true,
                            BypassCache: true,
                        },
                        noteWriteUser,
                    );
                    if (!srcRes.Success) {
                        throw new Error(
                            `Ratification proposal '${proposal.ID}' failed verifying superseded note sources on origin proposal '${originProposal.ID}': ${srcRes.ErrorMessage ?? 'unknown error'}`,
                        );
                    }
                    const linkedSources = new UUIDSet(
                        (srcRes.Results ?? []).map((r) => r.SourceNoteID).filter((id): id is string => Boolean(id)),
                    );
                    for (const oldId of uniqueSuperseded) {
                        if (!linkedSources.Has(oldId)) {
                            throw new Error(
                                `Ratification proposal '${proposal.ID}' refused: superseded note '${oldId}' is not linked in ${PROPOSAL_SOURCE_ENTITY} for origin proposal '${originProposal.ID}'.`,
                            );
                        }
                    }
                }
            }
        }

        // Lock ALL affected notes in deterministic lowercase UUID order BEFORE loading/validating!
        const lockedNoteRows = new Map<string, LockedCanonAgentNoteRow>();
        if (typeof (provider as { ExecuteSQL?: unknown }).ExecuteSQL === 'function') {
            const lockOrder = [replacementNoteId, ...uniqueSuperseded].sort((a, b) =>
                a.toLowerCase().localeCompare(b.toLowerCase()),
            );
            for (const idToLock of lockOrder) {
                const locked = await LockAndReadAgentNoteRowInTx(
                    idToLock,
                    noteWriteUser,
                    provider,
                    'Ratify Provisional Note',
                );
                lockedNoteRows.set(NormalizeUUID(idToLock), locked);
            }
        }

        const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
        if (!(await note.InnerLoad(CompositeKey.FromID(replacementNoteId)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
            throw new Error(`Linked note '${replacementNoteId}' for ratification proposal '${proposal.ID}' not found.`);
        }
        const lockedRep = lockedNoteRows.get(NormalizeUUID(replacementNoteId));
        const repStatus = lockedRep?.Status ?? note.Status;
        if (repStatus !== 'Provisional') {
            throw new Error(
                `Cannot ratify note '${note.ID}' for proposal '${proposal.ID}': current status is '${repStatus}' (expected 'Provisional').`,
            );
        }
        const repOriginProposalId = lockedRep?.OriginProposalID ?? note.OriginProposalID;
        if (
            decision === 'Approved' &&
            repOriginProposalId?.trim() &&
            (!authoritativeOriginProposalId || !UUIDsEqual(repOriginProposalId, authoritativeOriginProposalId))
        ) {
            throw new Error(
                `Ratification proposal '${proposal.ID}' refused: locked replacement note '${note.ID}' OriginProposalID '${repOriginProposalId}' changed concurrently from '${authoritativeOriginProposalId ?? 'null'}'.`,
            );
        }
        if (
            originSupersedeProposalId &&
            (!repOriginProposalId?.trim() || !UUIDsEqual(repOriginProposalId, originSupersedeProposalId))
        ) {
            throw new Error(
                `Ratification proposal '${proposal.ID}' refused: replacement note '${note.ID}' OriginProposalID '${repOriginProposalId ?? 'null'}' does not match origin proposal '${originSupersedeProposalId}'.`,
            );
        }

        const repAgentId = lockedRep?.AgentID ?? note.AgentID;
        const repCompanyId = lockedRep?.CompanyID ?? note.CompanyID;
        const repUserId = lockedRep?.UserID ?? note.UserID;
        const repPrimaryScopeEntityId = lockedRep?.PrimaryScopeEntityID ?? note.PrimaryScopeEntityID;
        const repPrimaryScopeRecordId = lockedRep?.PrimaryScopeRecordID ?? note.PrimaryScopeRecordID;
        const repSecondaryScopes = lockedRep?.SecondaryScopes ?? note.SecondaryScopes;

        const originalsToArchive: MJAIAgentNoteEntity[] = [];
        if (decision === 'Approved' && uniqueSuperseded.length > 0) {
            const sameNullableUuid = (a: string | null | undefined, b: string | null | undefined): boolean => {
                const na = a?.trim() || null;
                const nb = b?.trim() || null;
                if (na === null && nb === null) return true;
                if (na === null || nb === null) return false;
                return UUIDsEqual(na, nb);
            };
            const canonicalSecondaryScopes = (raw: string | null | undefined): string | null => {
                if (typeof raw !== 'string') return null;
                const trimmed = raw.trim();
                if (trimmed.length === 0 || trimmed === '{}') return null;
                const sortValue = (v: unknown): unknown => {
                    if (Array.isArray(v)) return v.map(sortValue);
                    if (v && typeof v === 'object') {
                        const sorted: Record<string, unknown> = {};
                        for (const key of Object.keys(v as Record<string, unknown>).sort()) {
                            sorted[key] = sortValue((v as Record<string, unknown>)[key]);
                        }
                        return sorted;
                    }
                    return v;
                };
                try {
                    const parsed: unknown = JSON.parse(trimmed);
                    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                        const sorted = sortValue(parsed) as Record<string, unknown>;
                        return Object.keys(sorted).length === 0 ? null : JSON.stringify(sorted);
                    }
                    return `raw:${trimmed}`;
                } catch {
                    return `raw:${trimmed}`;
                }
            };
            for (const oldNoteId of uniqueSuperseded) {
                const oldNote = await provider.GetEntityObject<MJAIAgentNoteEntity>(NOTE_ENTITY, noteWriteUser);
                if (!(await oldNote.InnerLoad(CompositeKey.FromID(oldNoteId)))) { // first-pk-ok: single PK ID
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: superseded original note '${oldNoteId}' was not found.`,
                    );
                }
                const lockedOld = lockedNoteRows.get(NormalizeUUID(oldNoteId));
                if ((lockedOld?.IsCanonical ?? oldNote.IsCanonical) === true) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: superseded original note '${oldNote.ID}' is an approved canonical note (IsCanonical=true) and cannot be archived via note ratification.`,
                    );
                }
                const oldStatus = (lockedOld?.Status ?? oldNote.Status ?? '').trim();
                if (oldStatus !== 'Active' && oldStatus !== 'Provisional') {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: superseded original note '${oldNote.ID}' is no longer eligible for retirement (Status='${oldStatus || 'unknown'}'; expected 'Active' or 'Provisional').`,
                    );
                }
                const oldAgentId = lockedOld?.AgentID ?? oldNote.AgentID;
                const oldCompanyId = lockedOld?.CompanyID ?? oldNote.CompanyID;
                const oldUserId = lockedOld?.UserID ?? oldNote.UserID;
                const oldPrimaryScopeEntityId = lockedOld?.PrimaryScopeEntityID ?? oldNote.PrimaryScopeEntityID;
                const oldPrimaryScopeRecordId = lockedOld?.PrimaryScopeRecordID ?? oldNote.PrimaryScopeRecordID;
                const oldSecondaryScopes = lockedOld?.SecondaryScopes ?? oldNote.SecondaryScopes;
                const scopeMatches =
                    sameNullableUuid(oldAgentId, repAgentId) &&
                    sameNullableUuid(oldCompanyId, repCompanyId) &&
                    sameNullableUuid(oldUserId, repUserId) &&
                    sameNullableUuid(oldPrimaryScopeEntityId, repPrimaryScopeEntityId) &&
                    (oldPrimaryScopeRecordId?.trim() || null) === (repPrimaryScopeRecordId?.trim() || null) &&
                    canonicalSecondaryScopes(oldSecondaryScopes) === canonicalSecondaryScopes(repSecondaryScopes);
                if (!scopeMatches) {
                    throw new Error(
                        `Ratification proposal '${proposal.ID}' refused: superseded original note '${oldNote.ID}' visibility scope does not match replacement note '${note.ID}'.`,
                    );
                }
                originalsToArchive.push(oldNote);
            }
        }
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [NOTE_ENTITY],
                userId: noteWriteUser.ID,
                targetRecordId: note.ID,
            },
            async () => {
                note.Status = decision === 'Approved' ? 'Active' : 'Provisional';
                // Opus R13-M4 / Astra R13-H8: Governance owns proposal-owned Provisional notes; clear ExpiresAt.
                note.ExpiresAt = null;
                if (!(await note.Save())) {
                    throw new Error(
                        `Failed saving ratified note '${note.ID}' as '${note.Status}' for proposal '${proposal.ID}': ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
            },
        );
        for (const oldNote of originalsToArchive) {
            await ServerOperationScopeManager.Instance.RunWithAuthority(
                {
                    operationKey: AI_AGENT_NOTE_PROPOSAL_LINK_OPERATION,
                    source: 'ServerEngine',
                    allowedEntities: [NOTE_ENTITY],
                    userId: noteWriteUser.ID,
                    targetRecordId: oldNote.ID,
                },
                async () => {
                    oldNote.Status = 'Archived';
                    if (!(await oldNote.Save())) {
                        throw new Error(
                            `Failed archiving superseded note '${oldNote.ID}' upon ratification of '${note.ID}': ${oldNote.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                },
            );
        }
        return { EntityName: NOTE_ENTITY, ID: note.ID, Status: note.Status };
    }
    throw new Error(
        `Ratify Provisional Item proposal '${proposal.ID}' lacks AppliedGraphConceptID, AppliedGraphEdgeID, and AppliedNoteID.`,
    );
}

async function applyReviseConceptProposal(
    proposal: MJAIAgentLearningCycleProposalEntity,
    payload: ParsedConceptPayload,
    responseData: ProposalSettlementResponseData | null,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    // Finding 624: require relational AppliedGraphConceptID — never fall back to payload.conceptId.
    const conceptID = proposal.AppliedGraphConceptID;
    if (!conceptID) {
        throw new Error(`${proposal.ProposalType} proposal '${proposal.ID}' requires relational AppliedGraphConceptID (payload-only conceptId targets are refused).`);
    }
    const concept = await loadConceptOrThrow(conceptID, contextUser, provider);
    if (responseData?.description ?? payload.description) {
        concept.Description = (responseData?.description ?? payload.description)!.trim();
    }
    if (responseData?.specification !== undefined) {
        concept.Specification = responseData.specification;
    } else if (payload.specification !== undefined) {
        concept.Specification = payload.specification;
    }
    if (Array.isArray(responseData?.synonyms)) {
        concept.Synonyms = responseData.synonyms.length > 0 ? JSON.stringify(responseData.synonyms) : null;
    } else if (Array.isArray(payload.synonyms)) {
        concept.Synonyms = payload.synonyms.length > 0 ? JSON.stringify(payload.synonyms) : null;
    }
    if (!(await concept.Save())) {
        throw new Error(
            `Failed revising concept '${concept.ID}' for proposal '${proposal.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
        );
    }
    return concept;
}

/**
 * Synchronously settles the ledger proposal linked to an answered `MJ: AI Agent Requests` row
 * (`Status` = `'Approved' | 'Rejected' | 'Responded'`), without ever waking or re-running any agent.
 *
 * Finding 412: binds strictly by `proposal.ApprovalRequestID = request.ID` via
 * {@link FindProposalForApprovalRequest} — never falls back to `ResponseSchema` JSON metadata.
 */
export async function SettleProposalFromAgentRequest(
    request: Pick<MJAIAgentRequestEntity, 'ID' | 'Status' | 'Response' | 'ResponseSchema' | 'ResponseData'>,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<ProposalSettlementResult> {
    // Finding 562: SettleProposalFromAgentRequest skips closing the linked approval request because
    // MJAIAgentRequestEntityServer.Save() has already persisted the answered status in the same tx.
    // Assert that the narrow ServerEngine mid-save authority frame for this exact request is active.
    const saveFrame = ServerOperationScopeManager.Instance.GetActiveOperationFrame(
        [GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION],
        AGENT_REQUESTS_ENTITY,
        contextUser,
    );
    if (
        !saveFrame ||
        saveFrame.source !== 'ServerEngine' ||
        !saveFrame.targetRecordId ||
        !UUIDsEqual(saveFrame.targetRecordId, request.ID)
    ) {
        throw new Error(
            `SettleProposalFromAgentRequest for request '${request.ID}' can only be called from within MJAIAgentRequestEntityServer.Save() inside an active '${GRAPH_PROPOSAL_AGENT_REQUEST_SAVE_SETTLEMENT_OPERATION}' ServerEngine scope.`,
        );
    }

    const proposal = await FindProposalForApprovalRequest(request.ID, contextUser, provider);

    if (!proposal) {
        return {
            Found: false,
            Settled: false,
            AlreadySettled: false,
            ProposalID: null,
            Decision: null,
            ProposalStatus: null,
            TargetEntityName: null,
            TargetRecordID: null,
            TargetStatus: null,
            ErrorMessage: `No proposal ledger row is linked via ApprovalRequestID to request '${request.ID}'.`,
        };
    }

    const callerParsedData = request.ResponseData ? SafeJSONParse<ProposalSettlementResponseData>(request.ResponseData) : null;
    const callerDecision = resolveDecisionFromRequest(request.Status, callerParsedData);
    if (!callerDecision) {
        return {
            Found: true,
            Settled: false,
            AlreadySettled: false,
            ProposalID: proposal.ID,
            Decision: null,
            ProposalStatus: proposal.Status,
            TargetEntityName: resolveTargetEntityName(proposal),
            TargetRecordID: resolveTargetRecordID(proposal),
            TargetStatus: null,
            ErrorMessage: `Request '${request.ID}' status '${request.Status}' did not map to a settlement decision.`,
        };
    }

    try {
        return await settleCanonProposalInternal(
            proposal,
            callerDecision,
            contextUser,
            provider,
            undefined,
            {
                CallerRequestID: request.ID,
                CallerStatus: request.Status,
                CallerDecision: callerDecision,
            },
        );
    } catch (error: unknown) {
        const message = error instanceof Error ? error.message : String(error);
        LogError(`SettleProposalFromAgentRequest failed for request '${request.ID}' / proposal '${proposal.ID}': ${message}`);
        throw error;
    }
}

function resolveDecisionFromRequest(
    requestStatus: MJAIAgentRequestEntity['Status'],
    responseData: ProposalSettlementResponseData | null,
): ProposalSettlementDecision | null {
    if (requestStatus === 'Rejected') {
        return 'Rejected';
    }
    if (requestStatus === 'Approved') {
        return 'Approved';
    }
    if (requestStatus === 'Responded') {
        const rawDecision = (responseData?.decision ?? responseData?.action ?? '').trim().toLowerCase();
        if (rawDecision === 'reject' || rawDecision === 'rejected') {
            return 'Rejected';
        }
        if (rawDecision === 'provisional') {
            return 'Provisional';
        }
        if (
            rawDecision === 'approve' ||
            rawDecision === 'approved' ||
            rawDecision === 'deprecate' ||
            rawDecision === 'attach_source' ||
            rawDecision === 'keep'
        ) {
            return 'Approved';
        }
    }
    return null;
}

async function loadConceptOrThrow(
    conceptID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphConceptEntity> {
    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(CONCEPT_ENTITY, contextUser);
    if (!(await concept.InnerLoad(CompositeKey.FromID(conceptID)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
        throw new Error(`Linked MJ: Graph Concepts record '${conceptID}' could not be loaded.`);
    }
    return concept;
}

async function loadEdgeOrThrow(
    edgeID: string,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<MJGraphEdgeEntity> {
    const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(EDGE_ENTITY, contextUser);
    if (!(await edge.InnerLoad(CompositeKey.FromID(edgeID)))) { // first-pk-ok: MJ: Graph Edges single PK ID
        throw new Error(`Linked MJ: Graph Edges record '${edgeID}' could not be loaded.`);
    }
    return edge;
}

function parseSynonymsArray(raw: string | null | undefined): string[] {
    if (!raw || raw.trim().length === 0) {
        return [];
    }
    const parsed = SafeJSONParse<ProposalJsonValue>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
}

function resolveTargetEntityName(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    if (proposal.AppliedGraphConceptID) return CONCEPT_ENTITY;
    if (proposal.AppliedGraphEdgeID) return EDGE_ENTITY;
    if (proposal.AppliedNoteID) return NOTE_ENTITY;
    if (proposal.AppliedSkillID) return SKILL_ENTITY;
    return proposal.AppliedEntity ?? null;
}

function resolveTargetRecordID(proposal: MJAIAgentLearningCycleProposalEntity): string | null {
    return (
        proposal.AppliedGraphConceptID ??
        proposal.AppliedGraphEdgeID ??
        proposal.AppliedNoteID ??
        proposal.AppliedSkillID ??
        proposal.AppliedRecordID ??
        null
    );
}
