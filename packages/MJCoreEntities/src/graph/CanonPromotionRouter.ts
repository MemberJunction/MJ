/**
 * @fileoverview Canon Promotion Router — D28, D30, D31, D32, D41, D42, D61 + Frozen Tests #9-#11.
 *
 * Centralizes D61 source-kind defaults and designated approver checks, D32 hard-floor blocks
 * (Frozen Test #11), D30/D41 per-graph `MJ: Graph Decision Classes` resolution defaulting to
 * `'Review'` (Frozen Test #9), D41 read-only autonomy upgrade suggestions, and governed non-human
 * promotion (`ApplyAutomaticProposalPromotion`, Frozen Test #10).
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
} from '@memberjunction/core';
import { EscapeSQLString, UUIDsEqual } from '@memberjunction/global';
import type {
    MJAIAgentLearningCycleProposalEntity,
    MJAIAgentRequestEntity,
    MJGraphConceptEntity,
    MJGraphDecisionClassEntity,
    MJGraphEdgeEntity,
} from '../generated/entity_subclasses';
import {
    AGENT_REQUESTS_ENTITY,
    LockAndReadProposalRowInTx,
    PROPOSAL_LEDGER_ENTITY,
    type LockedCanonProposalRow,
} from './CanonProposalLedger';
import {
    ResolveAuthoritativeProposalFacts,
    ResolveSystemReadUserOrThrow,
    type AuthoritativeProposalFacts,
} from './CanonProposalScoringInputsResolver';
import { GRAPH_PROPOSAL_SETTLEMENT_OPERATION, GraphEngine } from './GraphEngine';
import type { CanonSourceKind, GraphOverlaySourcePolicy } from './GraphOverlayConfig';

const GRAPH_DECISION_CLASSES_ENTITY = 'MJ: Graph Decision Classes';
const GRAPH_CONCEPTS_ENTITY = 'MJ: Graph Concepts';
const GRAPH_EDGES_ENTITY = 'MJ: Graph Edges';
const EDITABLE_PROMOTABLE_CONCEPT_STATUSES: ReadonlySet<MJGraphConceptEntity['Status']> = new Set(['Proposed', 'Draft']);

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

/**
 * Server-only `ServerOperationScopeManager` operation key authorizing closing a linked open
 * `MJ: AI Agent Requests` review request with `Status = 'Approved'` and `ResponseByUserID = null`
 * when a proposal is promoted automatically (Finding 590 — distinguishes automatic approval from withdrawal).
 */
export const GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION = 'Canon.ProposalPromotion.CloseRequest';

/** Host setting keys for D41 autonomy-suggestion thresholds (Finding 610). */
export const AUTONOMY_SUGGESTION_SETTING_KEYS = {
    MinDecisionCount: 'canon.autonomySuggestion.minDecisionCount',
    MinAgreementRate: 'canon.autonomySuggestion.minAgreementRate',
} as const;

/** Default provisional review window in days stamped onto `ReviewByDate` when none is supplied (D28 / D61). */
export const DEFAULT_PROVISIONAL_REVIEW_WINDOW_DAYS = 30; // 30-day default review window before Provisional items require ratification
/** Minimum distinct corroborating users required to offer an `EmployeeStatement` proposal without document backing (D61). */
export const MIN_EMPLOYEE_STATEMENT_DISTINCT_USERS = 2; // D61 requires >= 2 distinct users when no document source backs an employee statement
/** Default operational minimum historical decision count before suggesting a D41 autonomy upgrade (Finding 610; overridable via config). */
export const MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION = 50; // D41 operational sample-size default (configurable via canon.autonomySuggestion.minDecisionCount)
/** Default operational strictly-greater-than human-AI agreement rate before suggesting a D41 autonomy upgrade (Finding 610; overridable via config). */
export const MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION = 0.95; // D41 operational agreement-rate default (configurable via canon.autonomySuggestion.minAgreementRate)

/** Configurable thresholds for {@link ComputeDecisionClassAutonomySuggestion} (Finding 610). */
export interface AutonomySuggestionThresholds {
    readonly MinDecisionCount?: number;
    readonly MinAgreementRate?: number;
}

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

/**
 * Parameters to {@link ApplyAutomaticProposalPromotion}.
 *
 * Security (Findings 587, 590, 591, 631): accepts NO caller-supplied decision-class mode,
 * concept type, D32 flags, or source policy — every routing & D32 fact is resolved strictly from
 * locked/authoritative DB records inside the entity transaction.
 */
export interface ApplyAutomaticProposalPromotionParams {
    readonly Proposal: MJAIAgentLearningCycleProposalEntity;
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
 * Strictly READ-ONLY D41 autonomy escalation advisor (Finding 610). Never writes to the database.
 * Suggests switching a decision class's mode ONLY when `DecisionCount >= minDecisionCount`
 * (default 50, configurable via `canon.autonomySuggestion.minDecisionCount`) AND
 * `AgreementRate > minAgreementRate` (default 0.95, configurable via
 * `canon.autonomySuggestion.minAgreementRate`) and the class is not D32-blocked or already `'Auto'`.
 */
export function ComputeDecisionClassAutonomySuggestion(
    records: readonly DecisionClassAgreementRecord[],
    thresholds?: AutonomySuggestionThresholds,
): DecisionClassAutonomySuggestion[] {
    const minCount =
        typeof thresholds?.MinDecisionCount === 'number' && Number.isFinite(thresholds.MinDecisionCount) && thresholds.MinDecisionCount > 0
            ? Math.floor(thresholds.MinDecisionCount)
            : MIN_DECISION_COUNT_FOR_AUTONOMY_SUGGESTION;
    const minRate =
        typeof thresholds?.MinAgreementRate === 'number' &&
        Number.isFinite(thresholds.MinAgreementRate) &&
        thresholds.MinAgreementRate > 0 &&
        thresholds.MinAgreementRate < 1
            ? thresholds.MinAgreementRate
            : MIN_AGREEMENT_RATE_FOR_AUTONOMY_SUGGESTION;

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
        const meetsCount = decisionCount >= minCount;
        const meetsRate = agreementRate > minRate;
        if (!meetsCount || !meetsRate) {
            return {
                GraphID: rec.GraphID,
                DecisionClass: rec.DecisionClass,
                CurrentMode: rec.CurrentMode,
                SuggestedMode: null,
                DecisionCount: decisionCount,
                AgreementRate: agreementRate,
                ShouldSuggest: false,
                Reason: `Threshold not met (need DecisionCount >= ${minCount} and AgreementRate > ${minRate}; observed ${decisionCount} decisions at ${agreementRate.toFixed(4)}).`,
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
            Reason: `Observed ${decisionCount} decisions with ${(agreementRate * 100).toFixed(2)}% agreement (> ${(minRate * 100).toFixed(1)}%); suggest switching from '${rec.CurrentMode}' to '${suggestedMode}' (requires direct human Approve action).`,
        };
    });
}

/** Encodes `proposalId` and `actingUserId` into the promotion scope's `operationToken` (Findings 587 & 590). */
export function FormatAutoPromotionOperationToken(proposalId: string, actingUserId: string): string {
    return `${proposalId.trim()}|${actingUserId.trim()}`;
}

/** Parses `proposalId` and `actingUserId` from a promotion scope's `operationToken`. */
export function ParseAutoPromotionOperationToken(
    token: string | null | undefined,
): { readonly ProposalID: string; readonly ActingUserID: string } | null {
    if (!token) {
        return null;
    }
    const parts = token.split('|').map((p) => p.trim());
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return null;
    }
    return { ProposalID: parts[0], ActingUserID: parts[1] };
}

async function closeAutoPromotedApprovalRequestInTx(
    requestID: string,
    route: PromotionRouteEvaluation,
    promotionTime: Date,
    writerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const req = await provider.GetEntityObject<MJAIAgentRequestEntity>(AGENT_REQUESTS_ENTITY, writerUser);
    if (!(await req.InnerLoad(CompositeKey.FromID(requestID))) || req.Status !== 'Requested') { // first-pk-ok: MJ: AI Agent Requests single PK ID
        return;
    }
    req.Status = 'Approved';
    req.RespondedAt = promotionTime;
    req.ResponseByUserID = null;
    req.Response = `Approved automatically via ${route.ApprovalMode} promotion (${route.PromotionRoute}).`;
    req.ResponseData = JSON.stringify({
        automaticPromotion: true,
        approvalMode: route.ApprovalMode,
        promotionRoute: route.PromotionRoute,
        targetStatus: route.TargetStatus,
    });
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey: GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION,
            source: 'ServerEngine',
            allowedEntities: [AGENT_REQUESTS_ENTITY],
            userId: writerUser.ID,
            targetRecordId: requestID,
        },
        async () => {
            if (!(await req.Save())) {
                throw new Error(
                    `Failed closing approval request '${requestID}' during automatic promotion: ${req.LatestResult?.CompleteMessage ?? 'unknown error'}`,
                );
            }
        },
    );
}

async function evaluateLockedProposalPromotionRouteInTx(
    stored: LockedCanonProposalRow,
    params: ApplyAutomaticProposalPromotionParams,
    writerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<{
    readonly facts: AuthoritativeProposalFacts;
    readonly route: PromotionRouteEvaluation;
    readonly targetEntityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges' | null;
    readonly targetRecordID: string | null;
}> {
    if (stored.Status !== 'Awaiting Approval') {
        throw new Error(
            `Proposal '${stored.ID}' has stored status '${stored.Status}'; automatic promotion requires 'Awaiting Approval'.`,
        );
    }
    const facts = await ResolveAuthoritativeProposalFacts(
        {
            ProposalID: stored.ID,
            ProposalType: stored.ProposalType,
            SourceTrustCeiling: stored.SourceTrustCeiling,
            AppliedGraphConceptID: stored.AppliedGraphConceptID,
            AppliedGraphEdgeID: stored.AppliedGraphEdgeID,
            ProposedPayload: stored.ProposedPayload,
            DistinctUserCount: stored.DistinctUserCount,
        },
        provider,
    );
    const mode = facts.GraphID
        ? await ResolveGraphDecisionClassMode(facts.GraphID, stored.ProposalType, facts.ConceptTypeName, writerUser, provider)
        : 'Review';
    const route = EvaluatePromotionRoute({
        ProposalType: stored.ProposalType,
        ConceptTypeName: facts.ConceptTypeName,
        DecisionClassMode: mode,
        SourceKind: facts.SourceKind,
        SourceApproverUserID: facts.SourceApproverUserID,
        SourceApproverRoleID: facts.SourceApproverRoleID,
        HasDocumentSource: facts.HasDocumentSource,
        DistinctUserCount: stored.DistinctUserCount,
        SourceTrustCeiling: stored.SourceTrustCeiling,
        ContradictsApproved: facts.ContradictsApproved,
        SupersedesApproved: facts.SupersedesApproved,
        EdgeTypeName: facts.TargetEdgeTypeName,
        EdgeTouchesApprovedConcept: facts.TargetEdgeTouchesApprovedConcept,
        ExternalAudienceGraph: facts.ExternalAudienceGraph,
        AllowAutoApprovalForExternalAudience: facts.AllowAutoApprovalForExternalAudience,
        ProposingModelID: stored.ProposingModelID,
        AIReviewerModelID: stored.AIReviewerModelID,
        AIReviewerDecision: stored.AIReviewerDecision,
        PreferredNonHumanApprovalMode: params.PreferredNonHumanApprovalMode,
        Now: params.Now,
    });
    const targetEntityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges' | null = stored.AppliedGraphConceptID
        ? GRAPH_CONCEPTS_ENTITY
        : stored.AppliedGraphEdgeID
          ? GRAPH_EDGES_ENTITY
          : null;
    const targetRecordID = stored.AppliedGraphConceptID ?? stored.AppliedGraphEdgeID ?? null;
    return { facts, route, targetEntityName, targetRecordID };
}

async function applyTargetStatusAutoPromotionInTx(
    stored: LockedCanonProposalRow,
    targetEntityName: 'MJ: Graph Concepts' | 'MJ: Graph Edges',
    targetRecordID: string,
    route: PromotionRouteEvaluation,
    actingUser: UserInfo,
    writerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
    const operationKey =
        route.ApprovalMode === 'Policy'
            ? GRAPH_PROPOSAL_POLICY_APPROVAL_OPERATION
            : GRAPH_PROPOSAL_AI_REVIEWER_APPROVAL_OPERATION;
    await ServerOperationScopeManager.Instance.RunWithAuthority(
        {
            operationKey,
            source: 'ServerEngine',
            allowedEntities: [targetEntityName],
            userId: writerUser.ID,
            targetRecordId: targetRecordID,
            operationToken: FormatAutoPromotionOperationToken(stored.ID, actingUser.ID),
        },
        async () => {
            if (targetEntityName === GRAPH_CONCEPTS_ENTITY) {
                const concept = await provider.GetEntityObject<MJGraphConceptEntity>(GRAPH_CONCEPTS_ENTITY, writerUser);
                if (!(await concept.InnerLoad(CompositeKey.FromID(targetRecordID)))) { // first-pk-ok: MJ: Graph Concepts single PK ID
                    throw new Error(`Target concept '${targetRecordID}' for proposal '${stored.ID}' not found.`);
                }
                if (!EDITABLE_PROMOTABLE_CONCEPT_STATUSES.has(concept.Status)) {
                    throw new Error(
                        `Cannot auto-promote concept '${concept.ID}': stored status is '${concept.Status}' (only 'Proposed' or 'Draft' concepts may be promoted; A43).`,
                    );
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
                    throw new Error(`Target edge '${targetRecordID}' for proposal '${stored.ID}' not found.`);
                }
                if (edge.Status !== 'Proposed') {
                    throw new Error(
                        `Cannot auto-promote edge '${edge.ID}': stored status is '${edge.Status}' (only 'Proposed' edges may be promoted; A43).`,
                    );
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
}

async function persistAutoPromotedProposalInTx(
    proposal: MJAIAgentLearningCycleProposalEntity,
    route: PromotionRouteEvaluation,
    promotionTime: Date,
    writerUser: UserInfo,
    provider: IMetadataProvider,
): Promise<void> {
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
}

/**
 * D42 / D31 governed non-human proposal promotion (Findings 587, 590, 591, 611, 618).
 *
 * Enforces:
 * - Entity-transaction-capable provider required (refuses non-transactional execution).
 * - System user resolved fail-closed via {@link ResolveSystemReadUserOrThrow}.
 * - Row-level lock (`LockAndReadProposalRowInTx`) re-reads stored `Status`, `AIReviewer*`, targets,
 *   and `SourceTrustCeiling` inside the transaction so a concurrent human rejection cannot be overtaken.
 * - `contextUser` must hold `Use` permission on the target's authoritative graph (A36).
 * - Target concept/edge stored status must be `'Proposed'`/`'Draft'` (never `'Deprecated'`, A43).
 * - D30 mode, D32 hard floors, and D61 rules are evaluated from stored DB facts (and re-verified
 *   independently inside `MJGraphConceptEntityServer` / `MJGraphEdgeEntityServer`).
 * - Linked open `ApprovalRequestID` is closed with `Status = 'Approved'`, `ResponseByUserID = null`,
 *   and automatic-promotion metadata under {@link GRAPH_PROPOSAL_AUTO_PROMOTION_CLOSE_REQUEST_OPERATION}.
 */
export async function ApplyAutomaticProposalPromotion(
    params: ApplyAutomaticProposalPromotionParams,
    contextUser: UserInfo,
    provider: IMetadataProvider,
): Promise<AutomaticProposalPromotionResult> {
    if (!contextUser?.ID || contextUser.IsActive === false) {
        throw new Error('ApplyAutomaticProposalPromotion requires an authenticated active contextUser (A36).');
    }
    const txProvider = toTransactableProvider(provider);
    if (!txProvider) {
        throw new Error(
            `Refusing automatic promotion for proposal '${params.Proposal.ID}' without an entity-transaction-capable provider (Finding 590).`,
        );
    }
    const writerUser = await ResolveSystemReadUserOrThrow(provider);
    const promotionTime = params.Now ?? new Date();

    return RunInEntityTransaction(txProvider, async () => {
        const stored = await LockAndReadProposalRowInTx(params.Proposal.ID, writerUser, provider);
        const { facts, route, targetEntityName, targetRecordID } = await evaluateLockedProposalPromotionRouteInTx(
            stored,
            params,
            writerUser,
            provider,
        );
        if (!facts.GraphID) {
            throw new Error(`Proposal '${stored.ID}' has no authoritative GraphID; refusing automatic promotion.`);
        }
        const canUse = await GraphEngine.Instance.CanUserUseGraph(contextUser, facts.GraphID, provider);
        if (!canUse) {
            throw new Error(
                `User '${contextUser.Name || contextUser.ID}' lacks Use permission on graph '${facts.GraphID}' for automatic promotion of proposal '${stored.ID}' (A36).`,
            );
        }

        if (!route.CanAutoPromote || !route.ApprovalMode || route.TargetStatus === 'Proposed') {
            return {
                Promoted: false,
                TargetEntityName: targetEntityName,
                TargetRecordID: targetRecordID,
                TargetStatus: 'Proposed',
                ApprovalMode: null,
                RequiresAuditSample: false,
                ReviewByDate: null,
                Route: route,
            };
        }
        if (!targetEntityName || !targetRecordID) {
            throw new Error(
                `Proposal '${stored.ID}' lacks an AppliedGraphConceptID or AppliedGraphEdgeID for automatic promotion.`,
            );
        }

        await applyTargetStatusAutoPromotionInTx(
            stored,
            targetEntityName,
            targetRecordID,
            route,
            contextUser,
            writerUser,
            provider,
        );
        await persistAutoPromotedProposalInTx(params.Proposal, route, promotionTime, writerUser, provider);
        if (stored.ApprovalRequestID) {
            await closeAutoPromotedApprovalRequestInTx(stored.ApprovalRequestID, route, promotionTime, writerUser, provider);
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
    });
}
