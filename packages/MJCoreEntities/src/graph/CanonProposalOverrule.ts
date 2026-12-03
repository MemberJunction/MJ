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

import { SafeJSONParse } from '@memberjunction/global';
import type { MJAIAgentLearningCycleProposalEntity } from '../generated/entity_subclasses';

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
