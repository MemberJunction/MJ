/**
 * @fileoverview Canon Promotion Router — D28, D30, D31, D32, D41, D42, D54, D61 + Frozen Tests #9-#11.
 *
 * Centralizes:
 * - D61 source-kind defaults (`OrganizingPolicy`, `ProcessDocumentation`, `EmployeeStatement`,
 *   `GeneralReference`) and designated approver checks.
 * - D32 hard-floor auto-approval blocks (Frozen Test #11): `Policy`/`Process`, contradicting or
 *   superseding an `Approved` concept, `Untrusted External` sources, and external-audience graphs.
 * - D30/D41 per-graph `MJ: Graph Decision Classes` resolution defaulting to `'Review'`
 *   (Frozen Test #9: nothing becomes `Approved` or `Provisional` without a person in `'Review'`).
 * - D41/D50 strictly read-only autonomy upgrade suggestions (`DecisionCount >= 50` and
 *   `AgreementRate > 0.95`).
 * - D42/D31 governed non-human promotion (`ApplyAutomaticProposalPromotion`) inside narrow
 *   `ServerOperationScopeManager` scopes so `MJGraphConceptEntityServer`/`MJGraphEdgeEntityServer`
 *   stamp `ApprovalMode = 'Policy' | 'AI Reviewer'`, `ApprovedByUserID = null`, `ApprovedAt = now`
 *   (keeping D31 source-permission binding intact when `PublishNonHumanApprovals === false`,
 *   Frozen Test #10).
 * - D54 governed canonical note promotion (`PromoteAgentNoteToCanon`) opening
 *   `AI_AGENT_NOTE_CANON_PROMOTION_OPERATION`.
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
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentNoteEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import { EvaluateAuthorizationChecks } from '../custom/operations/EvaluateAuthorizationChecks';
import { AI_AGENT_NOTE_CANON_PROMOTION_OPERATION } from './canon-members/CoreCanonMemberAdapters';
import { AGENT_REQUESTS_ENTITY, GRAPH_PROPOSAL_WITHDRAW_OPERATION, PROPOSAL_LEDGER_ENTITY } from './CanonProposalLedger';
import { GRAPH_APPROVE_EDGES_AUTHORIZATION, GRAPH_PROPOSAL_SETTLEMENT_OPERATION, GraphEngine } from './GraphEngine';
import type { CanonSourceKind, GraphOverlaySourcePolicy } from './GraphOverlayConfig';

const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const AI_AGENT_NOTES_ENTITY = 'MJ: AI Agent Notes';

/**
 * Server-only `ServerOperationScopeManager` operation key authorizing policy-based non-human
 * promotion of a `Proposed` concept or edge to `Approved` or `Provisional` with
 * `ApprovalMode = 'Policy'`, `ApprovedByUserID = null`, `ApprovedAt = now` (D42 / D31).
 */
export const GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION = 'Canon.ProposalPromotion.PolicyApproval';

/**
 * Server-only `ServerOperationScopeManager` operation key authorizing independent AI-reviewer
 * non-human promotion of a `Proposed` concept or edge to `Approved` or `Provisional` with
 * `ApprovalMode = 'AI Reviewer'`, `ApprovedByUserID = null`, `ApprovedAt = now` (D42 / D31).
 */
export const GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION = 'Canon.ProposalPromotion.AIReviewerApproval';

/** Default provisional review window in days stamped onto `ReviewByDate` when none is supplied (D28 / D61). */
export const DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS = 30; // 30-day default review window before Provisional items require ratification
/** Minimum distinct corroborating users required to offer an `EmployeeStatement` proposal without document backing (D61). */
export const MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS = 2; // D61 requires >= 2 distinct users when no document source backs an employee statement
/** Minimum historical decision count required before suggesting a decision-class autonomy upgrade (D41 / D50). */
export const MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION = 50; // D41/D50 sample-size floor before recommending autonomy escalation
/** Strictly-greater-than human-AI agreement threshold required to suggest autonomy escalation (D41 / D50). */
export const MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION = 0.95; // D41/D50 requires AgreementRate > 0.95 (strict inequality)

/** Milliseconds in one UTC calendar day used for `ReviewByDate` offsets. */
const MILLIS_PER_DAY = 86_400_000; // 24 * 60 * 60 * 1000 ms in one calendar day

const D32_BLOCKED_CONCEPT_TYPES_LOWER: ReadonlySet<string> = new Set(['policy', 'process']);
const D32_CONFLICT_EDGE_TYPES_LOWER: ReadonlySet<string> = new Set(['contradicts', 'supersedes']);

/** Entity-derived decision class autonomy mode union (`'Auto' | 'Auto With Audit' | 'Review'`). */
export type GraphDecisionClassMode = MJGraphDecisionClassEntity['Mode'];
/** Entity-derived promotion route union (`'Approved by Policy' | 'Human' | 'Named Owner' | 'Provisional'`). */
export type CanonProposalPromotionRoute = NonNullable<MJAIAgentLearningCycleProposalEntity['PromotionRoute']>;
/** Entity-derived proposal type union. */
export type CanonPromotionProposalType = MJAIAgentLearningCycleProposalEntity['ProposalType'];
/** Entity-derived source trust ceiling union. */
export type CanonPromotionTrustCeiling = MJAIAgentLearningCycleProposalEntity['SourceTrustCeiling'];
/** Entity-derived AI reviewer decision union. */
export type CanonAIReviewerDecision = MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];
/** Entity-derived non-human approval mode union (`'Policy' | 'AI Reviewer'`). */
export type CanonNonHumanApprovalMode = Exclude<NonNullable<MJGraphConceptEntity['ApprovalMode']>, 'Person'>;

/** Named D32 hard-floor trigger codes (Frozen Test #11). */
export type D32BlockRule =
    | 'PolicyOrProcessConceptType'
    | 'ContradictsOrSupersedesApproved'
    | 'UntrustedExternalSource'
    | 'ExternalAudienceGraph';

/** Input to {@link IsProposalEligibleForApprovalOffering} (D61). */
export interface ApprovalOfferingEligibilityInput {
    readonly SourceKind: CanonSourceKind;
    readonly HasDocumentSource?: boolean | null;
    readonly DistinctUserCount?: number | null;
}

/** Result of {@link IsProposalEligibleForApprovalOffering} (D61). */
export interface ApprovalOfferingEligibilityResult {
    readonly Eligible: boolean;
    readonly RequiredBacking: 'None' | 'DocumentOrCrossUser';
    readonly Reason: string;
}

/** Input to {@link EvaluateD32AutoApprovalBlock} (Frozen Test #11). */
export interface D32AutoApprovalCheckInput {
    readonly ProposalType: CanonPromotionProposalType;
    readonly ConceptTypeName?: string | null;
    readonly ContradictsApproved?: boolean | null;
    readonly SupersedesApproved?: boolean | null;
    readonly EdgeTypeName?: string | null;
    readonly EdgeTouchesApprovedConcept?: boolean | null;
    readonly SourceTrustCeiling?: CanonPromotionTrustCeiling | null;
    readonly IsUntrustedExternalSource?: boolean | null;
    readonly ExternalAudienceGraph?: boolean | null;
    readonly AllowAutoApprovalForExternalAudience?: boolean | null;
}

/** Result of {@link EvaluateD32AutoApprovalBlock}. */
export interface D32AutoApprovalBlockResult {
    readonly Blocked: boolean;
    readonly TriggeredRules: readonly D32BlockRule[];
    readonly Reasons: readonly string[];
}

/** Minimal `MJ: Graph Decision Classes` projection accepted by {@link ResolveDecisionClassModeFromRows}. */
export type GraphDecisionClassRow = Pick<MJGraphDecisionClassEntity, 'GraphID' | 'DecisionClass' | 'Mode'>;

/** Input to {@link EvaluatePromotionRoute}. */
export interface EvaluatePromotionRouteInput extends D32AutoApprovalCheckInput {
    readonly DecisionClassMode: GraphDecisionClassMode;
    readonly SourceKind?: CanonSourceKind | null;
    readonly SourceApproverUserID?: string | null;
    readonly SourceApproverRoleID?: string | null;
    readonly HasDocumentSource?: boolean | null;
    readonly DistinctUserCount?: number | null;
    readonly ProposingModelID?: string | null;
    readonly AIReviewerModelID?: string | null;
    readonly AIReviewerDecision?: CanonAIReviewerDecision | null;
    /** Optional preferred non-human approval mode when auto-promotion is eligible (defaults to `'AI Reviewer'`). */
    readonly PreferredNonHumanApprovalMode?: CanonNonHumanApprovalMode;
    /** Optional clock override for deterministic `ReviewByDate` calculation. */
    readonly Now?: Date;
}

/** Deterministic routing verdict returned by {@link EvaluatePromotionRoute}. */
export interface PromotionRouteEvaluation {
    readonly CanAutoPromote: boolean;
    readonly PromotionRoute: CanonProposalPromotionRoute;
    readonly TargetStatus: 'Approved' | 'Provisional' | 'Proposed';
    readonly ApprovalMode: CanonNonHumanApprovalMode | null;
    readonly RequiresAuditSample: boolean;
    readonly EligibleForApprovalOffering: boolean;
    readonly ReviewByDate: Date | null;
    readonly D32Block: D32AutoApprovalBlockResult;
    readonly Reasons: readonly string[];
}

/** Historical agreement statistics for one `(GraphID, DecisionClass)` pair (D41 / D50). */
export interface DecisionClassAgreementRecord {
    readonly GraphID: string;
    readonly DecisionClass: string;
    readonly CurrentMode: GraphDecisionClassMode;
    readonly DecisionCount: number;
    readonly AgreementCount?: number | null;
    readonly AgreementRate?: number | null;
    readonly D32Blocked?: boolean | null;
}

/** Read-only autonomy suggestion returned by {@link ComputeDecisionClassAutonomySuggestion}. */
export interface DecisionClassAutonomySuggestion {
    readonly GraphID: string;
    readonly DecisionClass: string;
    readonly CurrentMode: GraphDecisionClassMode;
    readonly SuggestedMode: GraphDecisionClassMode | null;
    readonly DecisionCount: number;
    readonly AgreementRate: number;
    readonly ShouldSuggest: boolean;
    readonly Reason: string;
}

/** Parameters to {@link ApplyAutomaticProposalPromotion}. */
export interface ApplyAutomaticProposalPromotionParams {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
    readonly GraphID: string;
    readonly ConceptTypeName?: string | null;
    readonly DecisionClassMode?: GraphDecisionClassMode;
    readonly SourceKind?: CanonSourceKind | null;
    readonly SourceApproverUserID?: string | null;
    readonly SourceApproverRoleID?: string | null;
    readonly HasDocumentSource?: boolean | null;
    readonly ContradictsApproved?: boolean | null;
    readonly SupersedesApproved?: boolean | null;
    readonly EdgeTypeName?: string | null;
    readonly EdgeTouchesApprovedConcept?: boolean | null;
    readonly IsUntrustedExternalSource?: boolean | null;
    readonly ExternalAudienceGraph?: boolean | null;
    readonly AllowAutoApprovalForExternalAudience?: boolean | null;
    readonly PreferredNonHumanApprovalMode?: CanonNonHumanApprovalMode;
    readonly Now?: Date;
}

/** Result returned by {@link ApplyAutomaticProposalPromotion}. */
export interface AutomaticProposalPromotionResult {
    readonly Promoted: boolean;
    readonly TargetEntityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges' | null;
    readonly TargetRecordID: string | null;
    readonly TargetStatus: 'Approved' | 'Provisional' | 'Proposed';
    readonly ApprovalMode: CanonNonHumanApprovalMode | null;
    readonly RequiresAuditSample: boolean;
    readonly ReviewByDate: Date | null;
    readonly Route: PromotionRouteEvaluation;
}

/** Parameters to {@link PromoteAgentNoteToCanon} (D54). */
export interface PromoteAgentNoteToCanonParams {
    readonly NoteID: string;
    readonly GraphID?: string | null;
    readonly Proposal?: MJAIAgentLearningCycleProposalEntity | null;
    /** Set true only by verified server settlement paths that already validated human approval. */
    readonly VerifiedHumanSettlement?: boolean;
}

/** Result returned by {@link PromoteAgentNoteToCanon} (D54). */
export interface PromoteAgentNoteToCanonResult {
    readonly Promoted: boolean;
    readonly NoteID: string;
    readonly IsCanonical: boolean;
    readonly Status: MJAIAgentNoteEntity['Status'];
}

type TransactableProvider = Parameters<typeof RunInEntityTransaction>[0];

function toTransactableProvider(provider: IMetadataProvider): TransactableProvider {
    return 'SupportsEntityTransactions' in provider &&
        (provider as { SupportsEntityTransactions?: boolean }).SupportsEntityTransactions === true &&
        'BeginEntityTransaction' in provider
        ? (provider as TransactableProvider)
        : undefined;
}

/** Computes a deterministic `ReviewByDate` offset from `now` by `windowDays` (default 30 days). */
export function ComputeProvisionalReviewByDate(
    now: Date = new Date(),
    windowDays: number = DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS,
): Date {
    const safeDays = Number.isFinite(windowDays) && windowDays > 0 ? Math.floor(windowDays) : DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS;
    return new Date(now.getTime() + safeDays * MILLIS_PER_DAY);
}

/**
 * Formats the canonical `MJ: Graph Decision Classes.DecisionClass` key:
 * `<ProposalType>:<ConceptType>` when `conceptTypeName` is non-empty, otherwise `<ProposalType>`.
 */
export function FormatDecisionClassKey(
    proposalType: CanonPromotionProposalType,
    conceptTypeName?: string | null,
): string {
    const base = proposalType.trim();
    const concept = conceptTypeName?.trim() ?? '';
    return concept.length > 0 ? `${base}:${concept}` : base;
}

/**
 * Pure D61 backing check: determines whether a proposal may be offered for approval.
 * `EmployeeStatement` proposals are proposal-only (`Eligible: false`) until backed by at least
 * one document source OR `DistinctUserCount >= 2`.
 */
export function IsProposalEligibleForApprovalOffering(
    input: ApprovalOfferingEligibilityInput,
): ApprovalOfferingEligibilityResult {
    if (input.SourceKind !== 'EmployeeStatement') {
        return {
            Eligible: true,
            RequiredBacking: 'None',
            Reason: `SourceKind '${input.SourceKind}' is eligible for approval offering.`,
        };
    }
    const hasDoc = input.HasDocumentSource === true;
    const distinctUsers =
        input.DistinctUserCount != null && Number.isFinite(input.DistinctUserCount)
            ? Math.max(0, Math.floor(input.DistinctUserCount))
            : 0;
    if (hasDoc || distinctUsers >= MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS) {
        return {
            Eligible: true,
            RequiredBacking: 'DocumentOrCrossUser',
            Reason: hasDoc
                ? 'EmployeeStatement proposal is backed by at least one document source.'
                : `EmployeeStatement proposal is corroborated by ${distinctUsers} distinct users (>= ${MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS}).`,
        };
    }
    return {
        Eligible: false,
        RequiredBacking: 'DocumentOrCrossUser',
        Reason: `EmployeeStatement proposals require backing by at least one document source or at least ${MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS} distinct users before approval offering (D61).`,
    };
}

/**
 * Verifies whether `user` may act as the designated source approver for a D61 source policy on
 * `graphId`: caller must hold `Approve` on `graphId` (or be `Owner`) AND match
 * `SourceApproverUserID` or `SourceApproverRoleID` when configured (Owner is always permitted).
 */
export async function CanUserActAsDesignatedSourceApprover(
    user: UserInfo | undefined,
    graphId: string,
    policy: Pick<GraphOverlaySourcePolicy, 'SourceApproverUserID' | 'SourceApproverRoleID'>,
    provider: IMetadataProvider,
): Promise<boolean> {
    if (!user?.ID || user.IsActive === false) {
        return false;
    }
    if (user.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    const canApproveGraph = await GraphEngine.Instance.CanUserApproveGraph(user, graphId, provider);
    if (!canApproveGraph) {
        return false;
    }
    const hasUserConstraint = Boolean(policy.SourceApproverUserID?.trim());
    const hasRoleConstraint = Boolean(policy.SourceApproverRoleID?.trim());
    if (!hasUserConstraint && !hasRoleConstraint) {
        return true;
    }
    if (hasUserConstraint && UUIDsEqual(user.ID, policy.SourceApproverUserID!)) {
        return true;
    }
    if (hasRoleConstraint) {
        const userRoles = user.UserRoles ?? [];
        return userRoles.some((ur) => ur.RoleID && UUIDsEqual(ur.RoleID, policy.SourceApproverRoleID!));
    }
    return false;
}

/**
 * D32 Hard Floor (Frozen Test #11): ALWAYS blocks auto-approval regardless of decision-class mode
 * if ANY of the four mandatory human-review rules trigger:
 * 1. Concept type is `Policy` or `Process` (case-insensitive)
 * 2. Contradicts or supersedes an `Approved` concept (`Resolve Graph Contradiction`,
 *    `ContradictsApproved`, `SupersedesApproved`, or a `Contradicts`/`Supersedes` edge touching an
 *    `Approved` concept)
 * 3. `SourceTrustCeiling === 'Untrusted External'` or `IsUntrustedExternalSource === true`
 * 4. `ExternalAudienceGraph === true` unless `AllowAutoApprovalForExternalAudience === true`
 */
export function EvaluateD32AutoApprovalBlock(input: D32AutoApprovalCheckInput): D32AutoApprovalBlockResult {
    const triggered: D32BlockRule[] = [];
    const reasons: string[] = [];

    const conceptTypeLower = input.ConceptTypeName?.trim().toLowerCase() ?? '';
    if (D32_BLOCKED_CONCEPT_TYPES_LOWER.has(conceptTypeLower)) {
        triggered.push('PolicyOrProcessConceptType');
        reasons.push(`D32 hard floor: concept type '${input.ConceptTypeName?.trim()}' always requires human approval.`);
    }

    const edgeTypeLower = input.EdgeTypeName?.trim().toLowerCase() ?? '';
    const conflictEdgeOnApproved =
        input.EdgeTouchesApprovedConcept === true && D32_CONFLICT_EDGE_TYPES_LOWER.has(edgeTypeLower);
    if (
        input.ProposalType === 'Resolve Graph Contradiction' ||
        input.ContradictsApproved === true ||
        input.SupersedesApproved === true ||
        conflictEdgeOnApproved
    ) {
        triggered.push('ContradictsOrSupersedesApproved');
        reasons.push('D32 hard floor: proposals contradicting or superseding an Approved concept always require human approval.');
    }

    if (input.SourceTrustCeiling === 'Untrusted External' || input.IsUntrustedExternalSource === true) {
        triggered.push('UntrustedExternalSource');
        reasons.push('D32 hard floor: proposals sourced from Untrusted External content can never be auto-approved.');
    }

    if (input.ExternalAudienceGraph === true && input.AllowAutoApprovalForExternalAudience !== true) {
        triggered.push('ExternalAudienceGraph');
        reasons.push(
            'D32 hard floor: external-audience graphs block auto-approval unless AllowAutoApprovalForExternalAudience is explicitly enabled.',
        );
    }

    return {
        Blocked: triggered.length > 0,
        TriggeredRules: triggered,
        Reasons: reasons,
    };
}

/**
 * Pure D30 / D41 decision-class lookup against loaded `MJ: Graph Decision Classes` rows.
 * Checks `<ProposalType>:<ConceptType>` first, then `<ProposalType>`, and defaults to `'Review'`
 * whenever no matching row exists for `graphId`.
 */
export function ResolveDecisionClassModeFromRows(
    graphId: string,
    proposalType: CanonPromotionProposalType,
    conceptTypeName: string | null | undefined,
    rows: readonly GraphDecisionClassRow[],
): GraphDecisionClassMode {
    const graphRows = rows.filter((r) => r.GraphID && UUIDsEqual(r.GraphID, graphId));
    if (graphRows.length === 0) {
        return 'Review';
    }
    const specificKey = FormatDecisionClassKey(proposalType, conceptTypeName).toLowerCase();
    const generalKey = FormatDecisionClassKey(proposalType).toLowerCase();

    if (specificKey !== generalKey) {
        const specificMatch = graphRows.find((r) => r.DecisionClass?.trim().toLowerCase() === specificKey);
        if (specificMatch?.Mode) {
            return specificMatch.Mode;
        }
    }
    const generalMatch = graphRows.find((r) => r.DecisionClass?.trim().toLowerCase() === generalKey);
    return generalMatch?.Mode ?? 'Review';
}

/**
 * Database-backed D30 / D41 decision-class mode resolver for `(graphId, proposalType, conceptTypeName)`.
 * Fails closed to `'Review'` when no row exists or if the query fails.
 */
export async function ResolveGraphDecisionClassMode(
    graphId: string,
    proposalType: CanonPromotionProposalType,
    conceptTypeName: string | null | undefined,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<GraphDecisionClassMode> {
    if (!graphId?.trim() || !provider) {
        return 'Review';
    }
    try {
        const rv = RunView.FromMetadataProvider(provider);
        const res = await rv.RunView<GraphDecisionClassRow>(
            {
                EntityName: GRAPH_DECISION_CLASSES_ENTITY,
                Fields: ['GraphID', 'DecisionClass', 'Mode'],
                ExtraFilter: `[GraphID] = '${EscapeSQLString(graphId.trim())}'`,
                ResultType: 'simple',
                BypassCache: true,
            },
            contextUser,
        );
        if (!res.Success || !res.Results) {
            return 'Review';
        }
        return ResolveDecisionClassModeFromRows(graphId, proposalType, conceptTypeName, res.Results);
    } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        LogError(`CanonPromotionRouter.ResolveGraphDecisionClassMode failed closed to Review: ${msg}`);
        return 'Review';
    }
}

function hasIndependentAIReviewerApproval(input: EvaluatePromotionRouteInput): boolean {
    if (input.AIReviewerDecision !== 'Approve') {
        return false;
    }
    const reviewerModel = input.AIReviewerModelID?.trim() ?? '';
    const proposingModel = input.ProposingModelID?.trim() ?? '';
    if (reviewerModel.length === 0 || proposingModel.length === 0) {
        return false;
    }
    return !UUIDsEqual(reviewerModel, proposingModel);
}

/**
 * Pure deterministic promotion router combining D61 source kinds, D32 hard floors, D30/D41
 * decision-class modes, and independent AI-reviewer separation (Frozen Tests #9 & #11).
 */
export function EvaluatePromotionRoute(input: EvaluatePromotionRouteInput): PromotionRouteEvaluation {
    const sourceKind: CanonSourceKind = input.SourceKind ?? 'GeneralReference';
    const offering = IsProposalEligibleForApprovalOffering({
        SourceKind: sourceKind,
        HasDocumentSource: input.HasDocumentSource,
        DistinctUserCount: input.DistinctUserCount,
    });
    const d32Block = EvaluateD32AutoApprovalBlock(input);
    const reasons: string[] = [];

    if (!offering.Eligible) {
        reasons.push(offering.Reason);
        return {
            CanAutoPromote: false,
            PromotionRoute: 'Human',
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            EligibleForApprovalOffering: false,
            ReviewByDate: null,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    if (sourceKind === 'OrganizingPolicy') {
        reasons.push(
            'D61 OrganizingPolicy sources always land as Proposed and require designated source approver sign-off (Named Owner).',
        );
        return {
            CanAutoPromote: false,
            PromotionRoute: 'Named Owner',
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            EligibleForApprovalOffering: true,
            ReviewByDate: null,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    if (d32Block.Blocked) {
        reasons.push(...d32Block.Reasons);
        return {
            CanAutoPromote: false,
            PromotionRoute: 'Human',
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            EligibleForApprovalOffering: true,
            ReviewByDate: null,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    if (input.DecisionClassMode === 'Review') {
        reasons.push(
            'D30 Review mode: no concept or edge may become Approved or Provisional without a person (Frozen Test #9).',
        );
        return {
            CanAutoPromote: false,
            PromotionRoute: 'Human',
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            EligibleForApprovalOffering: true,
            ReviewByDate: null,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    if (!hasIndependentAIReviewerApproval(input)) {
        reasons.push(
            'Auto promotion requires AIReviewerDecision = Approve from an AIReviewerModelID distinct from ProposingModelID.',
        );
        return {
            CanAutoPromote: false,
            PromotionRoute: 'Human',
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            EligibleForApprovalOffering: true,
            ReviewByDate: null,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    const requiresAuditSample = input.DecisionClassMode === 'Auto With Audit';
    const approvalMode: CanonNonHumanApprovalMode = input.PreferredNonHumanApprovalMode ?? 'AI Reviewer';

    if (sourceKind === 'ProcessDocumentation') {
        const reviewByDate = ComputeProvisionalReviewByDate(input.Now);
        reasons.push(
            'D61 ProcessDocumentation is eligible for Provisional promotion with ReviewByDate until the process owner confirms.',
        );
        return {
            CanAutoPromote: true,
            PromotionRoute: 'Provisional',
            TargetStatus: 'Provisional',
            ApprovalMode: approvalMode,
            RequiresAuditSample: requiresAuditSample,
            EligibleForApprovalOffering: true,
            ReviewByDate: reviewByDate,
            D32Block: d32Block,
            Reasons: reasons,
        };
    }

    reasons.push(
        requiresAuditSample
            ? `Eligible for automatic promotion under 'Auto With Audit' (audit sample required, ApprovalMode='${approvalMode}').`
            : `Eligible for automatic promotion under 'Auto' (ApprovalMode='${approvalMode}').`,
    );
    return {
        CanAutoPromote: true,
        PromotionRoute: 'Approved by Policy',
        TargetStatus: 'Approved',
        ApprovalMode: approvalMode,
        RequiresAuditSample: requiresAuditSample,
        EligibleForApprovalOffering: true,
        ReviewByDate: null,
        D32Block: d32Block,
        Reasons: reasons,
    };
}

/**
 * Strictly READ-ONLY D41 / D50 autonomy escalation advisor. Never writes to the database.
 * Suggests switching a decision class's mode ONLY when `DecisionCount >= 50` AND
 * `AgreementRate > 0.95` (strictly greater than 0.95) and the class is not D32-blocked or already `'Auto'`.
 */
export function ComputeDecisionClassAutonomySuggestion(
    records: readonly DecisionClassAgreementRecord[],
): DecisionClassAutonomySuggestion[] {
    return records.map((rec) => {
        const decisionCount = Number.isFinite(rec.DecisionCount) ? Math.max(0, Math.floor(rec.DecisionCount)) : 0;
        let agreementRate = 0;
        if (rec.AgreementRate != null && Number.isFinite(rec.AgreementRate)) {
            agreementRate = Math.max(0, Math.min(1, rec.AgreementRate));
        } else if (rec.AgreementCount != null && Number.isFinite(rec.AgreementCount) && decisionCount > 0) {
            agreementRate = Math.max(0, Math.min(1, rec.AgreementCount / decisionCount));
        }

        if (rec.D32Blocked === true) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: 'Decision class is subject to D32 hard floor and cannot be suggested for automatic approval.',
            };
        }
        if (rec.CurrentMode === 'Auto') {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: 'Decision class is already in Auto mode.',
            };
        }
        const meetsCount = decisionCount >= MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION;
        const meetsRate = agreementRate > MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION;
        if (!meetsCount || !meetsRate) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: `Threshold not met (need DecisionCount >= ${MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION} and AgreementRate > ${MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION}; observed ${decisionCount} decisions at ${agreementRate.toFixed(4)}).`,
            };
        }

        const suggestedMode: GraphDecisionClassMode = rec.CurrentMode === 'Review' ? 'Auto With Audit' : 'Auto';
        return {
            GraphID: rec.GraphID,
            DecisionClass: rec.DecisionClass,
            CurrentMode: rec.CurrentMode,
            SuggestedMode: suggestedMode,
            DecisionCount: decisionCount,
            AgreementRate: agreementRate,
            ShouldSuggest: true,
            Reason: `Observed ${decisionCount} decisions with ${(agreementRate * 100).toFixed(2)}% agreement (> 95%); suggest switching from '${rec.CurrentMode}' to '${suggestedMode}' (requires direct human Approve action).`,
        };
    });
}

async function resolveSystemOrContextUser(provider: IMetadataProvider, fallback: UserInfo): Promise<UserInfo> {
    try {
        return (await WellKnownUserSource.Instance.GetSystemUser(provider)) ?? fallback;
    } catch {
        return fallback;
    }
}

async function closeOpenApprovalRequestInTx(
    requestID: string,
    approvalMode: CanonNonHumanApprovalMode,
    writerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, writerUser);
    if (!(await req.InnerLoad(CompositeKey.FromID(requestID))) || req.Status !== 'Requested') { // first-pk-ok: MJ: AI Agent Requests single PK ID
        return;
    }
    req.Status = 'Canceled';
    req.Response = `Closed automatically via ${approvalMode} promotion.`;
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        { operationKey: GRAPH_PROPOSAL_WITHDRAW_OPERATION, source: 'ServerEngine', allowedEntities: [AGENT_REQUESTS_ENTITY], userId: writerUser.ID, targetRecordId: requestID },
        async () => {
            if (!(await req.Save())) {
                throw new Error(`Failed closing approval request '${requestID}' during automatic promotion: ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`);
            }
        },
    );
}

/**
 * D42 / D31 governed non-human proposal promotion.
 *
 * Verifies D30 mode (`!== 'Review'`), D32 hard floor, D61 backing, and independent AI reviewer
 * approval (`AIReviewerModelID !== ProposingModelID`), then promotes the linked `MJ: Graph Concepts`
 * or `MJ: Graph Edges` row inside a narrow `ServerOperationScopeManager` authority frame
 * (`GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION` or `GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION`).
 *
 * `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer` stamp `ApprovalMode = 'Policy' | 'AI Reviewer'`,
 * `ApprovedByUserID = null`, and `ApprovedAt = now`, preserving D31 source-permission visibility
 * whenever `Graph.PublishNonHumanApprovals === false` (Frozen Test #10).
 */
export async function ApplyAutomaticProposalPromotion(
    params: ApplyAutomaticProposalPromotionParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<AutomaticProposalPromotionResult> {
    const proposal = params.Proposal;
    if (proposal.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${proposal.ID}' has status '${proposal.Status}'; automatic promotion requires 'Awaiting Approval'.`,
        );
    }

    const mode =
        params.DecisionClassMode ??
        (await ResolveGraphDecisionClassMode(
            params.GraphID,
            proposal.ProposalType,
            params.ConceptTypeName,
            contextUser,
            provider,
        ));

    const route = EvaluatePromotionRoute({
        ProposalType: proposal.ProposalType,
        ConceptTypeName: params.ConceptTypeName,
        DecisionClassMode: mode,
        SourceKind: params.SourceKind,
        SourceApproverUserID: params.SourceApproverUserID,
        SourceApproverRoleID: params.SourceApproverRoleID,
        HasDocumentSource: params.HasDocumentSource,
        DistinctUserCount: proposal.DistinctUserCount,
        SourceTrustCeiling: proposal.SourceTrustCeiling,
        IsUntrustedExternalSource: params.IsUntrustedExternalSource,
        ContradictsApproved: params.ContradictsApproved,
        SupersedesApproved: params.SupersedesApproved,
        EdgeTypeName: params.EdgeTypeName,
        EdgeTouchesApprovedConcept: params.EdgeTouchesApprovedConcept,
        ExternalAudienceGraph: params.ExternalAudienceGraph,
        AllowAutoApprovalForExternalAudience: params.AllowAutoApprovalForExternalAudience,
        ProposingModelID: proposal.ProposingModelID,
        AIReviewerModelID: proposal.AIReviewerModelID,
        AIReviewerDecision: proposal.AIReviewerDecision,
        PreferredNonHumanApprovalMode: params.PreferredNonHumanApprovalMode,
        Now: params.Now,
    });

    if (!route.CanAutoPromote || !route.ApprovalMode || route.TargetStatus === 'Proposed') {
        return {
            Promoted: false,
            TargetEntityName: proposal.AppliedGraphConceptID
                ? GRAPH_CONCEPTS_ENTITY
                : proposal.AppliedGraphEdgeID
                  ? GRAPH_EDGES_ENTITY
                  : null,
            TargetRecordID: proposal.AppliedGraphConceptID ?? proposal.AppliedGraphEdgeID ?? null,
            TargetStatus: 'Proposed',
            ApprovalMode: null,
            RequiresAuditSample: false,
            ReviewByDate: null,
            Route: route,
        };
    }

    const targetEntityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges' | null = proposal.AppliedGraphConceptID
        ? GRAPH_CONCEPTS_ENTITY
        : proposal.AppliedGraphEdgeID
          ? GRAPH_EDGES_ENTITY
          : null;
    const targetRecordID = proposal.AppliedGraphConceptID ?? proposal.AppliedGraphEdgeID ?? null;
    if (!targetEntityName || !targetRecordID) {
        throw new Error(
            `Proposal '${proposal.ID}' lacks an AppliedGraphConceptID or AppliedGraphEdgeID for automatic promotion.`,
        );
    }

    const operationKey =
        route.ApprovalMode === 'Policy'
            ? GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION
            : GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION;
    const writerUser = await resolveSystemOrContextUser(provider, contextUser);
    const txProvider = toTransactableProvider(provider);
    const promotionTime = params.Now ?? new Date();

    const executePromotion = async (): Promise<void> => {
        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey,
                source: 'ServerEngine',
                allowedEntities: [targetEntityName],
                userId: writerUser.ID,
                targetRecordId: targetRecordID,
            },
            async () => {
                if (targetEntityName === GRAPH_CONCEPTS_ENTITY) {
                    const concept = await provider.GetEntityObject<MJGraphConceptEntity>(GRAPH_CONCEPTS_ENTITY, writerUser);
                    if (!(await concept.InnerLoad(CompositeKey.FromID(targetRecordID)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
                        throw new Error(`Target concept '${targetRecordID}' for proposal '${proposal.ID}' not found.`);
                    }
                    concept.Status = route.TargetStatus;
                    if (!(await concept.Save())) {
                        throw new Error(
                            `Automatic promotion failed saving concept '${concept.ID}': ${concept.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                } else {
                    const edge = await provider.GetEntityObject<MJGraphEdgeEntity>(GRAPH_EDGES_ENTITY, writerUser);
                    if (!(await edge.InnerLoad(CompositeKey.FromID(targetRecordID)))) { // first-pk-ok: MJ: Graph Edges single PK ID
                        throw new Error(`Target edge '${targetRecordID}' for proposal '${proposal.ID}' not found.`);
                    }
                    edge.Status = route.TargetStatus;
                    if (!(await edge.Save())) {
                        throw new Error(
                            `Automatic promotion failed saving edge '${edge.ID}': ${edge.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                        );
                    }
                }
            },
        );

        await ServerOperationScopeManager.Instance.RunWithAuthority(
            {
                operationKey: GRAPH_PROPOSAL_SETTLEMENT_OPERATION,
                source: 'ServerEngine',
                allowedEntities: [PROPOSAL_LEDGER_ENTITY],
                userId: writerUser.ID,
                targetRecordId: proposal.ID,
            },
            async () => {
                const target = await provider.GetEntityObject<MJAIAgentLearningCycleProposalEntity>(
                    PROPOSAL_LEDGER_ENTITY,
                    writerUser,
                );
                if (!(await target.InnerLoad(CompositeKey.FromID(proposal.ID)))) { // first-pk-ok: MJ: AI Agent Learning Cycle Proposals single PK ID
                    throw new Error(`Proposal '${proposal.ID}' could not be reloaded for automatic promotion settlement.`);
                }
                target.Status = 'Applied';
                target.AppliedAt = promotionTime;
                target.PromotionRoute = route.PromotionRoute;
                if (route.ReviewByDate) {
                    target.ReviewByDate = route.ReviewByDate;
                }
                if (!(await target.Save())) {
                    throw new Error(
                        `Failed saving Applied status on proposal '${proposal.ID}': ${target.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                    );
                }
                proposal.Status = target.Status;
                proposal.AppliedAt = target.AppliedAt;
                proposal.PromotionRoute = target.PromotionRoute;
                proposal.ReviewByDate = target.ReviewByDate;
            },
        );
        if (proposal.ApprovalRequestID) {
            await closeOpenApprovalRequestInTx(proposal.ApprovalRequestID, route.ApprovalMode!, writerUser, provider);
        }
    };

    if (txProvider) {
        await RunInEntityTransaction(txProvider, executePromotion);
    } else {
        await executePromotion();
    }

    return {
        Promoted: true,
        TargetEntityName: targetEntityName,
        TargetRecordID: targetRecordID,
        TargetStatus: route.TargetStatus,
        ApprovalMode: route.ApprovalMode,
        RequiresAuditSample: route.RequiresAuditSample,
        ReviewByDate: route.ReviewByDate,
        Route: route,
    };
}

function isOwnerOrGlobalApprover(contextUser: UserInfo, provider: IMetadataProvider): boolean {
    if (contextUser.Type?.trim().toLowerCase() === 'owner') {
        return true;
    }
    const [check] = EvaluateAuthorizationChecks(
        [GRAPH_APPROVE_EDGES_AUTHORIZATION],
        contextUser,
        provider.Authorizations ?? [],
    );
    return Boolean(check && !check.Unknown && check.Allowed);
}

/**
 * D54 governed canonical note promotion: verifies direct human boundary (or verified human
 * settlement) and Approve permission, then opens {@link AI_AGENT_NOTE_CANON_PROMOTION_OPERATION}
 * around setting `note.IsCanonical = true` and `note.Status = 'Active'` so
 * `MJAIAgentNoteEntityServer` stamps `CanonApprovedByUserID` and `CanonApprovedAt`.
 */
export async function PromoteAgentNoteToCanon(
    params: PromoteAgentNoteToCanonParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<PromoteAgentNoteToCanonResult> {
    if (!contextUser?.ID || contextUser.IsActive === false) {
        throw new Error('Promoting an AI Agent Note to Canon requires an authenticated active user.');
    }
    const inHumanBoundary =
        ServerOperationScopeManager.Instance.IsInDirectClientCrud() || params.VerifiedHumanSettlement === true;
    if (!inHumanBoundary) {
        throw new Error(
            `Promoting note '${params.NoteID}' to Canon requires a direct human client request or a verified settled human approval (D54).`,
        );
    }

    if (params.Proposal) {
        if (params.Proposal.ProposalType !== 'Promote To Canon') {
            throw new Error(
                `Proposal '${params.Proposal.ID}' has type '${params.Proposal.ProposalType}', expected 'Promote To Canon'.`,
            );
        }
        if (params.Proposal.AppliedNoteID && !UUIDsEqual(params.Proposal.AppliedNoteID, params.NoteID)) {
            throw new Error(
                `Proposal '${params.Proposal.ID}' targets note '${params.Proposal.AppliedNoteID}', not '${params.NoteID}'.`,
            );
        }
        if (params.Proposal.UserID && UUIDsEqual(params.Proposal.UserID, contextUser.ID)) {
            throw new Error(`Proposal '${params.Proposal.ID}' cannot be promoted to Canon by the user who proposed it.`);
        }
    }

    if (params.GraphID?.trim()) {
        const canApprove = await GraphEngine.Instance.CanUserApproveGraph(contextUser, params.GraphID.trim(), provider);
        if (!canApprove) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Approve permission on graph '${params.GraphID}' to promote note '${params.NoteID}' to Canon.`,
            );
        }
    } else if (!isOwnerOrGlobalApprover(contextUser, provider)) {
        throw new Error(
            `User '${contextUser.Name || contextUser.ID}' lacks Owner or "${GRAPH_APPROVE_EDGES_AUTHORIZATION}" authorization to promote note '${params.NoteID}' to Canon.`,
        );
    }

    const note = await provider.GetEntityObject<MJAIAgentNoteEntity>(AI_AGENT_NOTES_ENTITY, contextUser);
    if (!(await note.InnerLoad(CompositeKey.FromID(params.NoteID)))) { // first-pk-ok: MJ: AI Agent Notes single PK ID
        throw new Error(`AI Agent Note '${params.NoteID}' could not be loaded for Canon promotion.`);
    }

    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: AI_AGENT_NOTE_CANON_PROMOTION_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AI_AGENT_NOTES_ENTITY],
            userId: contextUser.ID,
            targetRecordId: note.ID,
        },
        async () => {
            if (params.Proposal?.ID) {
                note.OriginProposalID = params.Proposal.ID;
            }
            note.IsCanonical = true;
            note.Status = 'Active';
            if (!(await note.Save())) {
                throw new Error(
                    `Failed promoting note '${note.ID}' to Canon: ${note.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        },
    );

    return {
        Promoted: true,
        NoteID: note.ID,
        IsCanonical: note.IsCanonical === true,
        Status: note.Status,
    };
}
