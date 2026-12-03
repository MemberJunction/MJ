/**
 * @fileoverview Single canonical D41 human-vs-AI overrule & blind-sample classification helpers
 * shared across server settlement, AI reviewer calibration, batch runner, and Angular Review Queue
 * / Fleet View (Findings 595, 596, 739, 740 & 741).
 *
 * Having one definition in `@memberjunction/core-entities` guarantees the UI prompt, Fleet View
 * agreement metrics, autonomy advisor, calibration memory, and server-side settlement enforcement
 * always agree on what constitutes an overrule or agreement.
 *
 * @module @memberjunction/core-entities
 */

import { SafeJSONParse, UUIDSet } from '@memberjunction/global';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';

/** Entity name for the server-only D41 blind-sample AI review holdout store (Decision A50 / Finding 752). */
export const PROPOSAL_BLIND_REVIEW_ENTITY = 'MJ: AI Agent Proposal Blind Reviews';

/** Server-only `ProposalType` for D28 expired-Provisional ratification requests (Findings 761 & 762). */
export const RATIFY_PROVISIONAL_ITEM_PROPOSAL_TYPE: MJAIAgentLearningCycleProposalEntity['ProposalType'] =
    'Ratify Provisional Item';

/** Dedicated `SamplerStrategy` for D28 expired-Provisional ratification requests (Finding 763). */
export const PROVISIONAL_EXPIRY_SAMPLER_STRATEGY: MJAIAgentLearningCycleProposalEntity['SamplerStrategy'] =
    'Provisional Expiry';

/** Human settlement decision applied to a Canon proposal. */
export type CanonHumanDecisionOutcome = 'Approved' | 'Provisional' | 'Rejected';

/** Derived AI reviewer decision type from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalAIDecision = MJAIAgentLearningCycleProposalEntity['AIReviewerDecision'];

/** Derived proposal status type from generated `MJAIAgentLearningCycleProposalEntity`. */
export type CanonProposalStatusValue = MJAIAgentLearningCycleProposalEntity['Status'];

/** Classification of a proposal's `ReviewBrief` D41 blind-sample marker (Finding 740). */
export type ReviewBriefBlindClassification = 'none' | 'visible' | 'blind' | 'invalid';

/**
 * Single canonical D41 overrule predicate (Finding 741):
 * - If `aiDecision` is null/undefined, returns `false` (no AI recommendation to overrule).
 * - Approving (`'Approved'` or `'Provisional'`) overrules `'Reject'` OR `'Needs Revision'`.
 * - Rejecting (`'Rejected'`) overrules `'Approve'` (agrees with `'Reject'` or `'Needs Revision'`).
 */
export function IsHumanDecisionOverrulingAI(
    aiDecision: CanonProposalAIDecision | undefined,
    humanDecision: CanonHumanDecisionOutcome,
): boolean {
    if (!aiDecision) {
        return false;
    }
    if (humanDecision === 'Rejected') {
        return aiDecision === 'Approve';
    }
    return aiDecision === 'Reject' || aiDecision === 'Needs Revision';
}

/**
 * Single canonical D41 agreement predicate (Finding 741):
 * Returns `false` when `aiDecision` is absent; otherwise exact complement of
 * {@link IsHumanDecisionOverrulingAI}.
 */
export function DidAIReviewerAgreeWithDecision(
    aiDecision: CanonProposalAIDecision | undefined,
    humanDecision: CanonHumanDecisionOutcome,
): boolean {
    if (!aiDecision) {
        return false;
    }
    return !IsHumanDecisionOverrulingAI(aiDecision, humanDecision);
}

/**
 * Maps a persisted proposal `Status` to a settled human decision outcome (`'Approved'` or `'Rejected'`),
 * returning `null` for unsettled or withdrawn (`Draft`, `Awaiting Approval`, `Rolled Back`, etc.) rows.
 */
export function MapProposalStatusToHumanDecision(
    status: CanonProposalStatusValue | null | undefined,
): 'Approved' | 'Rejected' | null {
    if (status === 'Approved' || status === 'Applied') {
        return 'Approved';
    }
    if (status === 'Rejected') {
        return 'Rejected';
    }
    return null;
}

/**
 * Classifies a stored `ReviewBrief` string for D41 blind-sample enforcement and calibration (Finding 740):
 * - `'none'` when null/empty/whitespace (no brief stored yet).
 * - `'invalid'` when non-empty text fails JSON parsing or is not a JSON object (security hooks MUST fail closed!).
 * - `'blind'` when parsed JSON has `IsRecommendationHidden === true`.
 * - `'visible'` when parsed JSON is a valid object without `IsRecommendationHidden === true`.
 */
export function ClassifyReviewBriefBlindSample(
    reviewBriefJson: string | null | undefined,
): ReviewBriefBlindClassification {
    if (reviewBriefJson == null || typeof reviewBriefJson !== 'string') {
        return 'none';
    }
    const trimmed = reviewBriefJson.trim();
    if (trimmed.length === 0) {
        return 'none';
    }
    const parsed = SafeJSONParse<Record<string, unknown>>(trimmed);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return 'invalid';
    }
    return parsed['IsRecommendationHidden'] === true ? 'blind' : 'visible';
}

/** Minimal settled proposal shape evaluated by {@link EvaluateHumanAIAgreement} (Finding 753). */
export interface HumanAgreementProposalInput {
    readonly Status: CanonProposalStatusValue | null | undefined;
    readonly AIReviewerDecision: CanonProposalAIDecision | undefined;
    readonly ReviewBrief?: string | null;
    readonly ApprovalRequestID?: string | null;
    readonly PromotionRoute?: MJAIAgentLearningCycleProposalEntity['PromotionRoute'] | null;
}

/** Result of {@link EvaluateHumanAIAgreement} — single canonical definition across Fleet View, Calibration, and Batch Advisor (Finding 753). */
export interface HumanSettledProposalEvaluation {
    /** True ONLY when a human person (not Policy / AI Reviewer auto-promotion) settled this proposal. */
    readonly IsHumanSettled: boolean;
    /** True when the proposal's `ReviewBrief` was flagged as a D41 blind sample (`IsRecommendationHidden === true`). */
    readonly IsBlindSample: boolean;
    /** Settled outcome (`'Approved'` or `'Rejected'`) when human-settled, otherwise `null`. */
    readonly HumanOutcome: 'Approved' | 'Rejected' | null;
    /** `true` if human agreed with AI, `false` if human overruled AI, `null` when not human-settled or no AI decision exists. */
    readonly AgreedWithAI: boolean | null;
}

/**
 * Determines whether a settled proposal was decided by a **person** rather than automatic policy /
 * AI Reviewer promotion (Finding 753):
 * - Any row with `PromotionRoute === 'Approved by Policy'` is auto-promoted -> `false`.
 * - When `responseByUserId` is explicitly supplied, requires a non-empty user ID.
 * - When `humanSettledRequestIds` (loaded from `MJ: AI Agent Requests WHERE ResponseByUserID IS NOT NULL`)
 *   is supplied, requires `proposal.ApprovalRequestID` to be in that set.
 * - Otherwise requires `PromotionRoute === 'Human' || PromotionRoute === 'Named Owner'`.
 */
export function IsProposalHumanSettled(
    proposal: Pick<HumanAgreementProposalInput, 'ApprovalRequestID' | 'PromotionRoute'>,
    humanSettledRequestIds?: ReadonlySet<string> | UUIDSet | null,
    responseByUserId?: string | null,
): boolean {
    if (proposal.PromotionRoute === 'Approved by Policy') {
        return false;
    }
    if (responseByUserId !== undefined) {
        return typeof responseByUserId === 'string' && responseByUserId.trim().length > 0;
    }
    if (humanSettledRequestIds) {
        const reqId = proposal.ApprovalRequestID?.trim() ?? '';
        if (!reqId) {
            return false;
        }
        return humanSettledRequestIds instanceof UUIDSet
            ? humanSettledRequestIds.Has(reqId)
            : humanSettledRequestIds.has(reqId);
    }
    return proposal.PromotionRoute === 'Human' || proposal.PromotionRoute === 'Named Owner';
}

/**
 * Single canonical D41 "a person agreed with the AI reviewer" predicate shared by Fleet View,
 * AI Reviewer calibration, and the batch Autonomy Suggestion Advisor (Findings 739, 741 & 753).
 *
 * Auto-promoted rows (no human responder) always yield `IsHumanSettled: false, AgreedWithAI: null`
 * and are excluded from both visible and blind human-AI agreement rates.
 */
export function EvaluateHumanAIAgreement(
    proposal: HumanAgreementProposalInput,
    options?: {
        readonly HumanSettledRequestIds?: ReadonlySet<string> | UUIDSet | null;
        readonly ResponseByUserID?: string | null;
    },
): HumanSettledProposalEvaluation {
    const isBlind = ClassifyReviewBriefBlindSample(proposal.ReviewBrief) === 'blind';
    const outcome = MapProposalStatusToHumanDecision(proposal.Status);
    if (!outcome) {
        return { IsHumanSettled: false, IsBlindSample: isBlind, HumanOutcome: null, AgreedWithAI: null };
    }
    const isHuman = IsProposalHumanSettled(
        proposal,
        options?.HumanSettledRequestIds,
        options?.ResponseByUserID,
    );
    if (!isHuman) {
        return { IsHumanSettled: false, IsBlindSample: isBlind, HumanOutcome: null, AgreedWithAI: null };
    }
    if (!proposal.AIReviewerDecision) {
        return { IsHumanSettled: true, IsBlindSample: isBlind, HumanOutcome: outcome, AgreedWithAI: null };
    }
    return {
        IsHumanSettled: true,
        IsBlindSample: isBlind,
        HumanOutcome: outcome,
        AgreedWithAI: DidAIReviewerAgreeWithDecision(proposal.AIReviewerDecision, outcome),
    };
}

/**
 * Splices a revealed blind-sample `Recommendation` JSON object back into a proposal's `ReviewBrief`
 * JSON inside the settlement transaction (Decision A50 / Finding 752), preserving
 * `IsRecommendationHidden: true` and `DisplayedRecommendation: null` so audit analytics retain
 * that the human reviewed blind while revealing the stored AI recommendation after settlement.
 */
export function SpliceBlindRecommendationIntoReviewBrief(
    reviewBriefJson: string | null | undefined,
    recommendationJson: string,
): string {
    const parsedRec = SafeJSONParse<Record<string, unknown>>(recommendationJson);
    const parsedBrief = reviewBriefJson ? SafeJSONParse<Record<string, unknown>>(reviewBriefJson) : null;
    if (parsedBrief && typeof parsedBrief === 'object' && !Array.isArray(parsedBrief)) {
        return JSON.stringify({
            ...parsedBrief,
            IsRecommendationHidden: true,
            Recommendation: parsedRec ?? null,
            DisplayedRecommendation: null,
        });
    }
    return JSON.stringify({
        IsRecommendationHidden: true,
        Recommendation: parsedRec ?? null,
        DisplayedRecommendation: null,
    });
}
